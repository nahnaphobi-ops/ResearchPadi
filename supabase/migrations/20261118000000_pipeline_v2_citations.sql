-- Pipeline v2, Phase 1: resumable steps and the verified source library.
-- The backend (service role) writes these tables; students can read their own
-- paper's library and nothing else. Safe to re-run.

-- 1. Which pipeline a paper was submitted to. Set once at submit time, so a
--    paper never switches pipeline halfway through when the flag changes.
ALTER TABLE papers
  ADD COLUMN IF NOT EXISTS pipeline_version TEXT NOT NULL DEFAULT 'v1';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'papers_pipeline_version_check') THEN
    ALTER TABLE papers ADD CONSTRAINT papers_pipeline_version_check CHECK (pipeline_version IN ('v1', 'v2'));
  END IF;
END $$;

-- 2. One row per paper and step. A finished step's output is reused when the
--    job is retried or restarted, so finished model calls are never paid twice.
CREATE TABLE IF NOT EXISTS paper_pipeline_steps (
  paper_id UUID NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  step TEXT NOT NULL CHECK (step ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
  output JSONB,
  -- Error type and HTTP status only (for example "RateLimitError (429)"): an
  -- error message can quote paper or patient text.
  error TEXT,
  attempts INT NOT NULL DEFAULT 0,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (paper_id, step)
);
CREATE INDEX IF NOT EXISTS paper_pipeline_steps_status_idx ON paper_pipeline_steps (status, updated_at);

-- 3. Scholarly records the citation agent has checked, shared by all papers
--    (a cache: the same DOI is checked once, then reused until it goes stale).
CREATE TABLE IF NOT EXISTS verified_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- "doi:<lowercase doi>" when there is a DOI, else "title:<normalised title>|<year>".
  cache_key TEXT NOT NULL UNIQUE,
  doi TEXT,
  title TEXT NOT NULL,
  -- [{ "family": "Mensah", "given": "Ama" }, ...]
  authors JSONB NOT NULL DEFAULT '[]',
  year INT,
  container_title TEXT,
  volume TEXT,
  issue TEXT,
  pages TEXT,
  publisher TEXT,
  type TEXT,
  url TEXT,
  abstract TEXT,
  -- Where the record came from: crossref, openalex or rag (the Ghanaian repositories).
  origin TEXT NOT NULL CHECK (origin IN ('crossref', 'openalex', 'rag')),
  -- Knowledge-base document, for repository items without a DOI.
  rag_document_id TEXT,
  -- true: doi.org resolved the DOI; false: it did not; null: no DOI or not checked.
  doi_resolves BOOLEAN,
  -- verified: two databases agree; single_source: found in one database only;
  -- mismatch: the databases disagree on title, year or authors.
  metadata_status TEXT NOT NULL CHECK (metadata_status IN ('verified', 'single_source', 'mismatch')),
  -- Databases that returned this record, for example {crossref,openalex}.
  checked_sources TEXT[] NOT NULL DEFAULT '{}',
  -- Fields the databases disagreed on, for example {year}.
  mismatch_fields TEXT[] NOT NULL DEFAULT '{}',
  -- The record as CSL JSON, ready for export and for Pandoc's citeproc.
  csl JSONB NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS verified_sources_doi_idx ON verified_sources (doi) WHERE doi IS NOT NULL;

-- 4. Each paper's library: the only sources drafting may cite, by library key.
CREATE TABLE IF NOT EXISTS paper_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  paper_id UUID NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  source_id UUID NOT NULL REFERENCES verified_sources(id) ON DELETE RESTRICT,
  -- Citation key used in the draft, for example mensah2021 or mensah2021a.
  library_key TEXT NOT NULL CHECK (library_key ~ '^[a-z0-9]{1,64}$'),
  -- What the source was judged to support, per claim of the plan:
  -- [{ "claimId": "c3", "level": "direct" | "partial" | "background", "model": "..." }]
  support JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (paper_id, library_key),
  UNIQUE (paper_id, source_id)
);
CREATE INDEX IF NOT EXISTS paper_sources_paper_idx ON paper_sources (paper_id);

ALTER TABLE paper_pipeline_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE verified_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE paper_sources ENABLE ROW LEVEL SECURITY;

-- Students read their own paper's library; steps and the shared cache are backend only.
DROP POLICY IF EXISTS "Own paper sources only" ON paper_sources;
CREATE POLICY "Own paper sources only" ON paper_sources
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM papers p
      WHERE p.id = paper_sources.paper_id AND p.user_id::text = auth.uid()::text
    )
  );

-- 5. The final re-check of a v2 paper checks citations against its library.
ALTER TABLE citation_verifications DROP CONSTRAINT IF EXISTS citation_verifications_matched_source_check;
ALTER TABLE citation_verifications ADD CONSTRAINT citation_verifications_matched_source_check
  CHECK (matched_source IN ('rag', 'openalex', 'semantic_scholar', 'crossref', 'library', 'none', 'api_unavailable'));

-- 6. Model spend per paper and stage, from the usage log. Pipeline calls put
--    paperId and stage in the metadata (never paper text).
CREATE OR REPLACE VIEW paper_ai_costs AS
SELECT
  metadata->>'paperId' AS paper_id,
  COALESCE(metadata->>'stage', metadata->>'action', 'unknown') AS stage,
  model,
  COUNT(*) AS calls,
  SUM(input_tokens) AS input_tokens,
  SUM(output_tokens) AS output_tokens,
  SUM(COALESCE((metadata->>'cacheReadTokens')::INT, 0)) AS cache_read_tokens,
  SUM(cost_usd) AS cost_usd,
  MIN(created_at) AS first_call_at,
  MAX(created_at) AS last_call_at
FROM ai_usage_logs
WHERE metadata ? 'paperId'
GROUP BY 1, 2, 3;

CREATE INDEX IF NOT EXISTS idx_ai_usage_paper ON ai_usage_logs ((metadata->>'paperId')) WHERE metadata ? 'paperId';

-- A view runs with its owner's rights by default, skipping RLS underneath.
DO $$
BEGIN
  IF current_setting('server_version_num')::int >= 150000 THEN
    EXECUTE 'ALTER VIEW paper_ai_costs SET (security_invoker = true)';
  END IF;
END $$;
REVOKE ALL ON paper_ai_costs FROM anon, authenticated;
