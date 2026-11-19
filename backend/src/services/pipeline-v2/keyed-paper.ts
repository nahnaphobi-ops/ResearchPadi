import { buildAbstractPrompt } from '../ai/prompts.js';
import type { ClaimOutcome, LibraryResult } from '../citations/agent/agent.js';
import type { LibraryItem } from '../citations/agent/library.js';
import type { VerificationSummary } from '../citations/verify/types.js';
import { assembleFullPaper } from '../pipeline/assemble.service.js';
import type { PipelineConfig } from './config.js';
import { draftKeyedChapter, keyedDraftSystem, keyedEvidenceBrief, type ChapterSpec, type KeyedChapter, type PaperInfo, type Writer } from './draft-keys.js';
import { holdReasons, type HoldReason, type VersionStage } from './final-check.js';
import { CITATION_NEEDED, referenceListFor, renderStudentCopy } from './keys.js';
import { recheckKeyedDraft } from './library-bridge.js';
import { runReviewLoop, type ReviewLoopDeps, type ReviewLoopResult, type ReviewRound } from './review-loop.js';

/**
 * A keyed v2 paper from its verified library: chapters cited by key (checked
 * and retried), the review loop, the abstract, then the keyed source for
 * Pandoc and the author-date copy students read. Model and database calls
 * come in through `deps`, so this file is tested without either.
 */

export interface KeyedPaperInput {
  paper: PaperInfo;
  chapters: ChapterSpec[];
  library: (LibraryItem & { support: { claimId: string }[] })[];
  /** The plan as text; the per-claim evidence brief is added here. */
  planText: string;
  claims: ClaimOutcome[];
  claimText: ReadonlyMap<string, string>;
  libraryStoppedBy: LibraryResult['stoppedBy'];
  cfg: PipelineConfig;
  maxSuggestions: number;
}

export interface KeyedPaperDeps {
  write: Writer;
  /** null: no review loop. */
  review: ReviewLoopDeps | null;
  saveVersion: (stage: VersionStage, content: string, studentCopy: string) => Promise<void>;
  /** Stores a finished step, so a retried job does not pay for it again. */
  runStep: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
  progress: (percent: number, step: string) => Promise<void>;
}

export interface KeyedPaperResult {
  /** Abstract and chapters with citation keys: the source Pandoc builds from (Phase 4). */
  finalMarkdown: string;
  /** Author-date citations and an APA reference list: what students read and download today. */
  studentCopy: string;
  abstract: string;
  verification: VerificationSummary;
  reasons: HoldReason[];
  review: ReviewLoopResult | null;
}

const count = (text: string, needle: string) => text.split(needle).length - 1;

export async function writeKeyedPaper(input: KeyedPaperInput, deps: KeyedPaperDeps): Promise<KeyedPaperResult> {
  const { paper, library, cfg } = input;
  const supportByKey = new Map(library.map((i) => [i.key, i.support.map((s) => s.claimId)]));
  const system = keyedDraftSystem(`${input.planText}\n\n${keyedEvidenceBrief(input.claims, input.claimText)}`, library, supportByKey);

  const drafted: KeyedChapter[] = [];
  for (const [i, ch] of input.chapters.entries()) {
    await deps.progress(15 + Math.floor((i / input.chapters.length) * 40), `Drafting Chapter ${ch.num}...`);
    const previous = drafted.map((c) => c.text).join('\n\n');
    drafted.push(await deps.runStep(`keyed-ch${ch.num}`, () =>
      draftKeyedChapter({ chapter: ch, paper, system, library, previous, retries: cfg.drafting.keyRetries, write: deps.write })));
  }
  let body = drafted.map((c) => c.text).join('\n\n');
  await deps.saveVersion('draft', body, renderStudentCopy(body, library));

  let review: ReviewLoopResult | null = null;
  if (cfg.reviewLoop && deps.review) {
    await deps.progress(60, 'Reviewing the draft...');
    review = await runReviewLoop(
      {
        content: body,
        allowedKeys: new Set(library.map((i) => i.key)),
        maxRounds: cfg.review.maxRounds,
        maxSuggestions: input.maxSuggestions,
        fixesBy: cfg.review.fixesBy,
        timeoutMs: cfg.review.timeoutMs,
        runStep: (name, fn) => deps.runStep<ReviewRound>(name, fn),
      },
      deps.review,
    );
    for (const r of review.rounds) await deps.saveVersion(`review-r${r.round}` as VersionStage, r.content, renderStudentCopy(r.content, library));
    body = review.content;
  }

  await deps.progress(85, 'Writing the abstract...');
  const studentBody = renderStudentCopy(body, library);
  const abstract = await deps.runStep('abstract', async () => (await deps.write({
    system: '',
    user: buildAbstractPrompt(studentBody, paper.topic, paper.institution_type),
    maxTokens: 1200,
    meta: { paperId: paper.paperId, stage: 'abstract' },
  })).text.trim());

  const finalMarkdown = `${abstract}\n\n${body}`;
  const studentCopy = assembleFullPaper([studentBody], abstract, referenceListFor(body, library));
  await deps.saveVersion('final', finalMarkdown, studentCopy);

  const reasons = holdReasons({
    citation_keys: drafted.reduce((n, c) => n + c.unknownKeys.length, 0),
    author_year: drafted.reduce((n, c) => n + c.authorYear, 0),
    chapter_cut_off: drafted.filter((c) => c.truncated).length,
    citation_needed: count(body, CITATION_NEEDED),
    review_open_issues: review?.openIssues.length ?? 0,
    review_failed: review?.stoppedBy === 'failed' ? 1 : 0,
    review_timeout: review?.stoppedBy === 'timeout' ? 1 : 0,
    library_stopped: input.libraryStoppedBy ? 1 : 0,
    claims_left_out: input.claims.filter((c) => c.action === 'remove_or_flag').length,
  });

  return { finalMarkdown, studentCopy, abstract, verification: recheckKeyedDraft(paper.paperId, body, library), reasons, review };
}
