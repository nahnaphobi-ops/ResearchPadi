-- Phase 3: the care study privacy check (decision D5).
-- A generated care study the check flags waits, status held_for_privacy,
-- until an admin clears or fixes every flag and releases it; until then
-- papers.final_content stays empty, so nothing can download it. A flag stores
-- where it is and what kind it is, never the flagged text. The backend
-- (service role) writes all of this; students cannot read privacy_flags.
-- Safe to re-run.

-- 1. A paper waiting for its privacy flags to be cleared.
ALTER TABLE papers DROP CONSTRAINT IF EXISTS papers_status_check;
ALTER TABLE papers ADD CONSTRAINT papers_status_check CHECK (status IN (
  'processing', 'researching', 'drafting', 'supervising', 'in_final_check', 'held_for_privacy', 'completed', 'failed'
));
DROP INDEX IF EXISTS idx_papers_final_check;
CREATE INDEX IF NOT EXISTS idx_papers_final_check ON papers (held_at) WHERE status IN ('in_final_check', 'held_for_privacy');

-- 2. One row per flag. location is {"paragraph": 3, "start": 812, "length": 12}
--    for a rule, {"paragraph": 3} for the model, or null when a person must
--    read the whole paper (the model check failed). Never paper text.
CREATE TABLE IF NOT EXISTS privacy_flags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  paper_id UUID NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN (
    'date', 'facility', 'ward_bed', 'contact', 'id_number', 'address', 'full_name', 'other', 'check_failed'
  )),
  source TEXT NOT NULL CHECK (source IN ('rules', 'model')),
  location JSONB,
  -- cleared: not a problem; fixed: the supervisor changed the text.
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'cleared', 'fixed')),
  resolved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS privacy_flags_paper_idx ON privacy_flags (paper_id, status);

-- No policies: only the service role reads or writes flags.
ALTER TABLE privacy_flags ENABLE ROW LEVEL SECURITY;
