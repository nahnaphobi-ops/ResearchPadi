import { STAGE_MODEL_DEFAULTS } from '../ai/models.js';

/**
 * Settings for the v2 paper pipeline, read at call time so tests and scripts
 * can change env first. Every stage sits behind its own flag; with
 * PIPELINE_V2 off, papers go through today's pipeline unchanged.
 */
export interface PipelineConfig {
  /** PIPELINE_V2: new papers run the resumable, citation-first pipeline. */
  v2: boolean;
  /** CITATION_AGENT_ENABLED (on by default inside v2): build a verified library before drafting. */
  citationAgent: boolean;
  /** DRAFT_KEYS_ENABLED (on by default with the citation agent): draft in Markdown citing only library keys. */
  draftKeys: boolean;
  /** REVIEW_LOOP_ENABLED (on by default with keyed drafting): notes, review and fixes before the final check. */
  reviewLoop: boolean;
  drafting: {
    /** Rewrites of a chapter whose citation keys fail the check (DRAFT_KEY_RETRIES). */
    keyRetries: number;
  };
  review: {
    /** Review rounds, at most 2 (REVIEW_LOOP_MAX_ROUNDS). */
    maxRounds: number;
    /** sonnet: the drafting model applies the fixes; supervisor: fixes wait for the human (REVIEW_FIXES_BY). */
    fixesBy: 'sonnet' | 'supervisor';
    /** Output tokens for one round's fixes (REVIEW_FIX_MAX_TOKENS). */
    fixMaxTokens: number;
    /** Wall-clock limit for the whole loop (REVIEW_LOOP_TIMEOUT_MS). */
    timeoutMs: number;
  };
  /** Model per stage: DRAFT_MODEL, NOTES_MODEL, REVIEW_MODEL, CITATION_CHECK_MODEL, PRIVACY_MODEL. */
  models: { -readonly [K in keyof typeof STAGE_MODEL_DEFAULTS]: string };
  citations: {
    /** Search, judge, refine rounds per claim (CITATION_MAX_ROUNDS). */
    maxRoundsPerClaim: number;
    /** Claims taken from the plan (CITATION_MAX_CLAIMS); the rest are flagged, not searched. */
    maxClaims: number;
    /** Candidates verified and judged per claim per round (CITATION_CANDIDATES_PER_ROUND). */
    candidatesPerRound: number;
    /** Database queries per paper, all providers together (CITATION_MAX_SEARCHES). */
    maxSearches: number;
    /** Model calls per paper (CITATION_MAX_JUDGE_CALLS). */
    maxJudgeCalls: number;
    /** Model tokens per paper, input plus output (CITATION_MAX_JUDGE_TOKENS). */
    maxJudgeTokens: number;
    /** Wall-clock limit for one paper's library (CITATION_TIMEOUT_MS). */
    timeoutMs: number;
    /** Claims searched at the same time (CITATION_CLAIM_CONCURRENCY). */
    claimConcurrency: number;
    /** Verified records younger than this are reused without checking again (CITATION_CACHE_DAYS). */
    cacheDays: number;
    /** Sent to Crossref and OpenAlex as their docs ask (CROSSREF_MAILTO, else OPENALEX_EMAIL). */
    contactEmail: string;
  };
  /** Papers whose libraries are built at the same time (CITATIONS_CONCURRENCY). */
  citationsConcurrency: number;
  /** Attempts per model call on 429, overloaded or connection errors (PIPELINE_RETRY_ATTEMPTS). */
  retryAttempts: number;
}

type Env = Record<string, string | undefined>;

/** A whole number at or above `min`; anything else keeps the default, so a typo never lifts a cap. */
function int(env: Env, name: string, fallback: number, min = 1): number {
  const raw = env[name]?.trim();
  const n = raw && /^-?\d+$/.test(raw) ? Number(raw) : NaN;
  return Number.isSafeInteger(n) && n >= min ? n : fallback;
}

const model = (env: Env, name: string, fallback: string) => env[name]?.trim() || fallback;

export function pipelineConfig(env: Env = process.env): PipelineConfig {
  const v2 = env.PIPELINE_V2 === 'true';
  const citationAgent = v2 && env.CITATION_AGENT_ENABLED !== 'false';
  const draftKeys = citationAgent && env.DRAFT_KEYS_ENABLED !== 'false';
  return {
    v2,
    citationAgent,
    draftKeys,
    reviewLoop: draftKeys && env.REVIEW_LOOP_ENABLED !== 'false',
    drafting: { keyRetries: int(env, 'DRAFT_KEY_RETRIES', 2, 0) },
    review: {
      maxRounds: Math.min(int(env, 'REVIEW_LOOP_MAX_ROUNDS', 2), 2),
      fixesBy: env.REVIEW_FIXES_BY?.trim() === 'supervisor' ? 'supervisor' : 'sonnet',
      fixMaxTokens: int(env, 'REVIEW_FIX_MAX_TOKENS', 8000, 1024),
      timeoutMs: int(env, 'REVIEW_LOOP_TIMEOUT_MS', 30 * 60 * 1000, 1000),
    },
    models: {
      draft: model(env, 'DRAFT_MODEL', STAGE_MODEL_DEFAULTS.draft),
      notes: model(env, 'NOTES_MODEL', STAGE_MODEL_DEFAULTS.notes),
      review: model(env, 'REVIEW_MODEL', STAGE_MODEL_DEFAULTS.review),
      citationCheck: model(env, 'CITATION_CHECK_MODEL', STAGE_MODEL_DEFAULTS.citationCheck),
      privacy: model(env, 'PRIVACY_MODEL', STAGE_MODEL_DEFAULTS.privacy),
    },
    citations: {
      maxRoundsPerClaim: int(env, 'CITATION_MAX_ROUNDS', 3),
      maxClaims: int(env, 'CITATION_MAX_CLAIMS', 24),
      candidatesPerRound: int(env, 'CITATION_CANDIDATES_PER_ROUND', 5),
      maxSearches: int(env, 'CITATION_MAX_SEARCHES', 300),
      maxJudgeCalls: int(env, 'CITATION_MAX_JUDGE_CALLS', 90),
      maxJudgeTokens: int(env, 'CITATION_MAX_JUDGE_TOKENS', 500_000),
      timeoutMs: int(env, 'CITATION_TIMEOUT_MS', 20 * 60 * 1000, 1000),
      claimConcurrency: int(env, 'CITATION_CLAIM_CONCURRENCY', 3),
      cacheDays: int(env, 'CITATION_CACHE_DAYS', 30),
      contactEmail: env.CROSSREF_MAILTO?.trim() || env.OPENALEX_EMAIL?.trim() || 'hello@researchpadi.com',
    },
    citationsConcurrency: int(env, 'CITATIONS_CONCURRENCY', 2),
    retryAttempts: int(env, 'PIPELINE_RETRY_ATTEMPTS', 4),
  };
}
