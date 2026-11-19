-- Pipeline v2, Phase 2: keyed drafting, the review loop and the final check.
-- Every v2 paper waits in the final check until an admin releases it; until
-- then papers.final_content stays empty, so nothing (download, share, editor)
-- can reach the text early. The backend (service role) writes all of this.
-- Students can read the new papers columns on their own rows (codes, counts
-- and times only), never paper_versions. Safe to re-run.

-- 1. A paper waiting for the supervisor's final check.
ALTER TABLE papers DROP CONSTRAINT IF EXISTS papers_status_check;
ALTER TABLE papers ADD CONSTRAINT papers_status_check CHECK (status IN (
  'processing', 'researching', 'drafting', 'supervising', 'in_final_check', 'completed', 'failed'
));

-- Why the paper needs a closer look, for example
-- [{ "code": "review_open_issues", "count": 2 }]. Codes and counts only, never paper text.
ALTER TABLE papers ADD COLUMN IF NOT EXISTS final_check_reasons JSONB NOT NULL DEFAULT '[]';
ALTER TABLE papers ADD COLUMN IF NOT EXISTS held_at TIMESTAMPTZ;
ALTER TABLE papers ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ;
ALTER TABLE papers ADD COLUMN IF NOT EXISTS released_by UUID REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_papers_final_check ON papers (held_at) WHERE status = 'in_final_check';

-- 2. Every version of a v2 paper: the keyed Markdown (the source Pandoc will
--    build from) and the copy students read, so the supervisor can see what
--    changed at each stage and why (the review rounds hold the reasons).
CREATE TABLE IF NOT EXISTS paper_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  paper_id UUID NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  -- draft: the chapters as drafted; review-r1 / review-r2: after each round's
  -- fixes; final: with abstract and references, as sent to the final check;
  -- supervisor-edit: the supervisor's latest change before release (each
  -- edit is also in the audit log).
  stage TEXT NOT NULL CHECK (stage IN ('draft', 'review-r1', 'review-r2', 'final', 'supervisor-edit')),
  content TEXT NOT NULL,
  student_copy TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- One row per stage, so a retried job overwrites rather than duplicates.
  UNIQUE (paper_id, stage)
);
CREATE INDEX IF NOT EXISTS paper_versions_paper_idx ON paper_versions (paper_id, created_at);

ALTER TABLE paper_versions ENABLE ROW LEVEL SECURITY;
