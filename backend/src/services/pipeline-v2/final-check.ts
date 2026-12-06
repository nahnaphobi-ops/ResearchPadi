/**
 * The supervisor's final check (decision D2). Every v2 paper waits here,
 * status in_final_check, until an admin releases it; papers.final_content
 * stays empty until then. The reasons tell the admin where to look; they are
 * codes and counts, never paper text.
 */

export type HoldCode =
  /** Citation keys outside the library survived the chapter retries and were taken out. */
  | 'citation_keys'
  /** Author-year citations survived the chapter retries. */
  | 'author_year'
  /** A chapter stopped at the token limit. */
  | 'chapter_cut_off'
  /** Places where a citation was taken out and marked [citation needed]. */
  | 'citation_needed'
  /** High-severity review issues the loop could not settle. */
  | 'review_open_issues'
  /** The review model or the editor failed; the loop stopped early. */
  | 'review_failed'
  /** The review loop hit its time limit. */
  | 'review_timeout'
  /** The citation agent stopped at its budget or time limit. */
  | 'library_stopped'
  /** Claims from the plan no source supported; the drafter was told to leave them out. */
  | 'claims_left_out'
  /** A stage failed after drafting had started (D6): no paper text yet; retry or refund. */
  | 'pipeline_failed'
  /** The care study privacy check found something that could identify someone (Phase 3). */
  | 'privacy_flags';

export interface HoldReason {
  code: HoldCode;
  count: number;
}

export type VersionStage = 'draft' | 'review-r1' | 'review-r2' | 'final' | 'supervisor-edit';

const ORDER: HoldCode[] = [
  'pipeline_failed', 'privacy_flags', 'citation_keys', 'author_year', 'chapter_cut_off', 'citation_needed',
  'review_open_issues', 'review_failed', 'review_timeout', 'library_stopped', 'claims_left_out',
];

/** Non-zero counts only, in a fixed order (most serious first). */
export function holdReasons(counts: Partial<Record<HoldCode, number>>): HoldReason[] {
  return ORDER.filter((code) => (counts[code] ?? 0) > 0).map((code) => ({ code, count: counts[code]! }));
}
