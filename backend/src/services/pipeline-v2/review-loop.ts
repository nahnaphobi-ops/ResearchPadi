import type { ReaderNotes } from '../review/schema.js';
import { applySuggestion, guardSuggestions, type DropCounts, type Suggestion } from '../review/spans.js';
import { citedKeys, countAuthorYear } from './keys.js';
import { errorLabel } from './steps.js';

/**
 * The pre-delivery review loop of a v2 paper (Phase 2). Each round: the notes
 * model reads the paper and its library, the review model suggests edits
 * anchored to exact passages (it never rewrites the paper), and the drafting
 * model rewrites only those passages. At most maxRounds rounds; round 2 runs
 * only when round 1 found high-severity problems. What is still serious at
 * the end goes to the supervisor's final check with the issue list.
 */

/** Spend of one stage of one round. */
export interface StageSpend {
  usd: number;
  inputTokens: number;
  outputTokens: number;
}

/**
 * applied: the passage was replaced. stale / ambiguous: the passage was no longer
 * in the text exactly once (an earlier fix changed it). rejected_keys: the fix added
 * a citation key the passage did not have, or an author-year citation, or was empty.
 * declined: the editor kept the passage as it was. no_fix: the editor returned nothing
 * for it. not_applied: fixes are left to the supervisor (REVIEW_FIXES_BY=supervisor).
 */
export type FixStatus = 'applied' | 'stale' | 'ambiguous' | 'rejected_keys' | 'declined' | 'no_fix' | 'not_applied';

export interface RoundSuggestion extends Suggestion {
  fix: FixStatus;
  /** The text that replaced the passage (applied), for the supervisor's diff. */
  replacement?: string;
}

export interface ReviewRound {
  round: number;
  notes: ReaderNotes | null;
  /** Error type when the notes model failed; the review model then read the paper alone. */
  notesError: string | null;
  suggestions: RoundSuggestion[];
  drops: DropCounts | null;
  /** Error type when the review model or the editor failed; the loop stopped. */
  error: string | null;
  spend: { notes: StageSpend | null; suggest: StageSpend | null; fix: StageSpend | null };
  /** The paper after this round's fixes. */
  content: string;
}

export interface ReviewLoopResult {
  content: string;
  rounds: ReviewRound[];
  /** High-severity issues the supervisor must look at. */
  openIssues: RoundSuggestion[];
  stoppedBy: 'timeout' | 'failed' | null;
}

export interface ReviewLoopDeps {
  notes: (paper: string, round: number) => Promise<{ notes: ReaderNotes; spend: StageSpend }>;
  suggest: (paper: string, notes: ReaderNotes | null, round: number) => Promise<{ items: unknown[]; spend: StageSpend }>;
  /** Replacement text per suggestion id, for the suggestions it was given. */
  fix: (paper: string, suggestions: Suggestion[], round: number) => Promise<{ replacements: Map<string, string>; spend: StageSpend }>;
  now?: () => number;
}

export interface ReviewLoopInput {
  content: string;
  /** The paper's library keys. */
  allowedKeys: ReadonlySet<string>;
  maxRounds: number;
  maxSuggestions: number;
  fixesBy: 'sonnet' | 'supervisor';
  timeoutMs: number;
  /** Stores each round, so a retried job does not pay for a finished round again. */
  runStep: (name: string, fn: () => Promise<ReviewRound>) => Promise<ReviewRound>;
}

const spendOf = (err: unknown): StageSpend | null => (err as { partial?: { cost?: { usd: number }; usage?: { inputTokens: number; outputTokens: number } } } | null)?.partial
  ? {
    usd: (err as any).partial.cost?.usd ?? 0,
    inputTokens: (err as any).partial.usage?.inputTokens ?? 0,
    outputTokens: (err as any).partial.usage?.outputTokens ?? 0,
  }
  : null;

/**
 * A fix may only use citation keys the passage or the reviewer's wording already
 * has, all of them in the library, and no author-year citations. It may be empty
 * only when the reviewer suggested deleting the passage.
 */
export function validateFix(s: Suggestion, replacement: string, allowed: ReadonlySet<string>): 'ok' | 'rejected_keys' {
  if (!replacement.trim() && s.suggested.trim()) return 'rejected_keys';
  const mayUse = new Set([...citedKeys(s.original), ...citedKeys(s.suggested)].filter((k) => allowed.has(k)));
  if (citedKeys(replacement).some((k) => !mayUse.has(k))) return 'rejected_keys';
  if (countAuthorYear(replacement) > countAuthorYear(s.original)) return 'rejected_keys';
  return 'ok';
}

async function oneRound(input: ReviewLoopInput, deps: ReviewLoopDeps, content: string, round: number): Promise<ReviewRound> {
  const result: ReviewRound = {
    round, notes: null, notesError: null, suggestions: [], drops: null, error: null,
    spend: { notes: null, suggest: null, fix: null }, content,
  };

  try {
    const n = await deps.notes(content, round);
    result.notes = n.notes;
    result.spend.notes = n.spend;
  } catch (err) {
    result.notesError = errorLabel(err);
    result.spend.notes = spendOf(err);
  }

  let kept: Suggestion[];
  try {
    const s = await deps.suggest(content, result.notes, round);
    result.spend.suggest = s.spend;
    const guard = guardSuggestions(content, s.items, input.maxSuggestions);
    kept = guard.kept;
    result.drops = guard.drops;
  } catch (err) {
    result.error = errorLabel(err);
    result.spend.suggest = spendOf(err);
    return result;
  }

  if (input.fixesBy === 'supervisor' || kept.length === 0) {
    result.suggestions = kept.map((s) => ({ ...s, fix: 'not_applied' as const }));
    return result;
  }

  let replacements: Map<string, string>;
  try {
    const f = await deps.fix(content, kept, round);
    replacements = f.replacements;
    result.spend.fix = f.spend;
  } catch (err) {
    result.error = errorLabel(err);
    result.spend.fix = spendOf(err);
    result.suggestions = kept.map((s) => ({ ...s, fix: 'not_applied' as const }));
    return result;
  }

  let text = content;
  for (const s of kept) {
    const replacement = replacements.get(s.id);
    if (replacement === undefined) {
      result.suggestions.push({ ...s, fix: 'no_fix' });
      continue;
    }
    if (replacement === s.original) {
      result.suggestions.push({ ...s, fix: 'declined' });
      continue;
    }
    if (validateFix(s, replacement, input.allowedKeys) !== 'ok') {
      result.suggestions.push({ ...s, fix: 'rejected_keys', replacement });
      continue;
    }
    const applied = applySuggestion(text, s.original, replacement);
    if (applied.outcome === 'accepted') {
      text = applied.content;
      result.suggestions.push({ ...s, fix: 'applied', replacement });
    } else {
      result.suggestions.push({ ...s, fix: applied.outcome });
    }
  }
  result.content = text;
  return result;
}

export async function runReviewLoop(input: ReviewLoopInput, deps: ReviewLoopDeps): Promise<ReviewLoopResult> {
  const now = deps.now ?? Date.now;
  const deadline = now() + input.timeoutMs;
  const rounds: ReviewRound[] = [];
  let content = input.content;
  let stoppedBy: ReviewLoopResult['stoppedBy'] = null;

  for (let round = 1; round <= input.maxRounds; round++) {
    if (now() >= deadline) {
      stoppedBy = 'timeout';
      break;
    }
    const r = await input.runStep(`review-r${round}`, () => oneRound(input, deps, content, round));
    rounds.push(r);
    content = r.content;
    if (r.error) {
      stoppedBy = 'failed';
      break;
    }
    // Fixes left to the supervisor: a second round would only see the same text.
    if (input.fixesBy === 'supervisor') break;
    if (!r.suggestions.some((s) => s.severity === 'high')) break;
  }

  // Serious issues the loop could not settle: high-severity suggestions not applied
  // in any round, and those of the last round, whose fixes nobody reviewed again.
  const last = rounds[rounds.length - 1];
  const reachedEnd = !!last && last.round === input.maxRounds && input.fixesBy === 'sonnet' && !stoppedBy;
  const openIssues = rounds.flatMap((r) =>
    r.suggestions.filter((s) => s.severity === 'high' && (s.fix !== 'applied' || (reachedEnd && r === last))),
  );
  return { content, rounds, openIssues, stoppedBy };
}
