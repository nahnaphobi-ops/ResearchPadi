import { citationsQueue } from '../../lib/queue.js';
import { supabase } from '../../db/supabase.js';
import { parseAuthors } from '../../lib/authors.js';
import { childLogger } from '../../lib/logger.js';
import { CHAPTER_STRUCTURE } from '../ai/prompts.js';
import { buildLibrary, type ClaimOutcome, type LibraryResult, type SeedWork, type Spend } from '../citations/agent/agent.js';
import { loadLibrary, saveLibrary } from '../citations/agent/store.js';
import type { VerificationSummary } from '../citations/verify/types.js';
import { assembleFullPaper, generateAbstract, generateReferences } from '../pipeline/assemble.service.js';
import { draftChapter } from '../pipeline/draft.service.js';
import { STANDARD_METHOD_SOURCES, citationKey, type PaperSource } from '../pipeline/paper-source.js';
import { applyPlanToSections, formatPlan, generatePaperPlan, type PaperPlan } from '../pipeline/plan.service.js';
import { performResearch } from '../pipeline/research.service.js';
import { superviseChapters, type ChapterInfo } from '../pipeline/supervise.service.js';
import { reviewConfig } from '../review/config.js';
import { citationAgentDeps } from './citation-deps.js';
import { pipelineConfig, type PipelineConfig } from './config.js';
import { liveWriter, type ChapterSpec } from './draft-keys.js';
import { holdReasons, type HoldReason } from './final-check.js';
import { saveVersion } from './final-check.service.js';
import { writeKeyedPaper } from './keyed-paper.js';
import { evidenceBrief, libraryToPaperSources, recheckAgainstLibrary } from './library-bridge.js';
import { reviewLoopDeps } from './review-deps.js';
import { stepRunner, supabaseStepStore, type StepStore } from './steps.js';

const log = childLogger('pipeline-v2');

/**
 * A v2 research paper: research and plan, then (on the citations queue) the
 * verified source library, then drafting from that library only, cited by key
 * and reviewed before the supervisor's final check. Every step is stored as it
 * finishes, so a retried or resumed job never pays twice. Nothing here
 * delivers the paper: every v2 paper ends in the final check (decision D2).
 */

export interface V2PaperData {
  paperId: string;
  topic: string;
  course: string;
  institution_name: string;
  institution_type: string;
  programme: string;
  supervisor_name?: string;
  target_word_count?: number;
  research_questions?: string;
}

export type Progress = (percent: number, step: string) => Promise<void>;

/** Not waiting: the paper's versions are saved and it is ready to hold for the final check. */
export type V2Outcome =
  | { waiting: true }
  | { waiting: false; abstract: string; verification: VerificationSummary | null; reasons: HoldReason[] };

/** What the citations step keeps; the library itself is in paper_sources. */
export interface CitationsStepOutput {
  claims: ClaimOutcome[];
  spend: Spend;
  stoppedBy: LibraryResult['stoppedBy'];
  unavailable: string[];
  rejected: LibraryResult['rejected'];
  sources: { total: number; verified: number; singleSource: number };
  /** Standard methods texts that could not be found and checked, so are not in the library. */
  seedsMissing?: number;
}

export class PlanUnusableError extends Error {
  constructor() {
    super('The paper plan was not usable or listed no claims');
    this.name = 'PlanUnusableError';
  }
}

/** Settings for a paper already on v2: its stages follow their own flags. */
const v2Config = () => pipelineConfig({ ...process.env, PIPELINE_V2: 'true' });

/** The standard methods texts (Creswell, Krejcie and Morgan, Cochran), looked up and checked like any other source. */
export function standardSeeds(): SeedWork[] {
  return STANDARD_METHOD_SOURCES.map((s) => ({
    title: s.title,
    authors: parseAuthors(s.authors),
    year: s.year ?? null,
    ...(s.doi ? { doi: s.doi } : {}),
  }));
}

function uniqueSources(list: PaperSource[]): PaperSource[] {
  const seen = new Set<string>();
  return list.filter((s) => {
    const key = (s.doi || s.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()).slice(0, 120);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function summarizeLibrary(result: LibraryResult): CitationsStepOutput {
  return {
    claims: result.claims,
    spend: result.spend,
    stoppedBy: result.stoppedBy,
    unavailable: result.unavailable,
    rejected: result.rejected,
    sources: {
      total: result.entries.length,
      verified: result.entries.filter((e) => e.decision.status === 'verified').length,
      singleSource: result.entries.filter((e) => e.decision.status === 'single_source').length,
    },
    seedsMissing: result.seedsMissing,
  };
}

/** Runs on the citations queue: the plan's claims become the paper's verified library. */
export async function buildPaperLibrary(paperId: string, store: StepStore = supabaseStepStore): Promise<CitationsStepOutput> {
  const plan = await store.load(paperId, 'plan');
  if (plan?.status !== 'done' || !plan.output) throw new PlanUnusableError();
  const cfg = v2Config();
  return stepRunner(store, paperId).run('citations', async () => {
    const result = await buildLibrary(
      { claims: (plan.output as PaperPlan).claims, caps: cfg.citations, seeds: cfg.draftKeys ? standardSeeds() : undefined },
      citationAgentDeps(paperId, cfg),
    );
    await saveLibrary(paperId, result.checked, result.entries);
    const summary = summarizeLibrary(result);
    log.info({ paperId, ...summary.sources, seedsMissing: summary.seedsMissing, spend: summary.spend, stoppedBy: summary.stoppedBy, unavailable: summary.unavailable }, 'Source library built');
    return summary;
  });
}

/** The five chapters, their sections shaped by the plan; the student's word target split evenly. */
function chapterSpecs(d: V2PaperData, plan: PaperPlan): ChapterSpec[] {
  const userWordTarget = d.target_word_count ? Math.floor(d.target_word_count / 5) : undefined;
  return [1, 2, 3, 4, 5].map((num) => {
    const ch = CHAPTER_STRUCTURE[`chapter${num}` as keyof typeof CHAPTER_STRUCTURE];
    return { num, title: ch.title, sections: applyPlanToSections(ch.sections, plan), wordTarget: userWordTarget || ch.wordTarget };
  });
}

type Steps = ReturnType<typeof stepRunner>;

/** Phase 2: chapters cite library keys, the review loop runs, and the versions are saved for the final check. */
async function writeKeyed(
  d: V2PaperData,
  plan: PaperPlan,
  summary: CitationsStepOutput,
  library: Awaited<ReturnType<typeof loadLibrary>>,
  cfg: PipelineConfig,
  steps: Steps,
  progress: Progress,
): Promise<V2Outcome> {
  await supabase.from('papers').update({ progress_step: 'Drafting chapters...', sources_used: libraryToPaperSources(library) }).eq('id', d.paperId);
  const out = await writeKeyedPaper(
    {
      paper: { paperId: d.paperId, topic: d.topic, course: d.course, institution_name: d.institution_name, institution_type: d.institution_type, programme: d.programme },
      chapters: chapterSpecs(d, plan),
      library,
      planText: formatPlan(plan),
      claims: summary.claims,
      claimText: new Map(plan.claims.map((c) => [c.id, c.text])),
      libraryStoppedBy: summary.stoppedBy,
      cfg,
      maxSuggestions: reviewConfig().maxSuggestions,
    },
    {
      write: liveWriter(cfg.models.draft),
      review: cfg.reviewLoop ? reviewLoopDeps(d.paperId, cfg, library) : null,
      saveVersion: (stage, content, studentCopy) => saveVersion(d.paperId, stage, content, studentCopy),
      runStep: (name, fn) => steps.run(name, fn),
      progress,
    },
  );
  log.info({ paperId: d.paperId, reasons: out.reasons, reviewRounds: out.review?.rounds.length ?? 0 }, 'Keyed paper ready for the final check');
  return { waiting: false, abstract: out.abstract, verification: out.verification, reasons: out.reasons };
}

export async function writeResearchPaperV2(d: V2PaperData, progress: Progress, store: StepStore = supabaseStepStore): Promise<V2Outcome> {
  const steps = stepRunner(store, d.paperId);
  const cfg = v2Config();

  await progress(5, 'Researching sources...');
  // No web search (D1) and no Semantic Scholar (D8).
  const research = await steps.run('research', () => performResearch(d.topic, { webSearch: false, semanticScholar: false }));

  await progress(10, 'Planning the paper...');
  const planSources = uniqueSources([...research.citations, ...research.ghanaian.map((g) => g.source), ...STANDARD_METHOD_SOURCES]);
  const plan = await steps.run('plan', async () => {
    const p = await generatePaperPlan({
      topic: d.topic,
      course: d.course,
      institution: d.institution_name,
      programme: d.programme,
      institutionType: d.institution_type,
      researchQuestions: d.research_questions,
      sources: planSources.map((s) => ({ key: citationKey(s), title: s.title, summary: s.abstract })),
      withClaims: true,
    });
    if (!p || !p.claims.length) throw new PlanUnusableError();
    return p;
  });
  const { error: briefErr } = await supabase.from('papers').update({ brief: { plan } }).eq('id', d.paperId);
  if (briefErr) log.warn({ paperId: d.paperId, err: briefErr.message }, 'Could not save the paper plan');

  let allSources: PaperSource[];
  let librarySources: PaperSource[] | null = null;
  let summary: CitationsStepOutput | null = null;
  let planText = formatPlan(plan);
  if (cfg.citationAgent) {
    const done = await store.load(d.paperId, 'citations');
    if (done?.status !== 'done') {
      if (!citationsQueue) throw new Error('The citations queue is not available');
      await progress(12, 'Finding and checking sources for each claim...');
      await citationsQueue.add('build-library', d, { jobId: `${d.paperId}-citations` });
      return { waiting: true };
    }
    summary = done.output as CitationsStepOutput;
    const library = await loadLibrary(d.paperId);
    if (cfg.draftKeys) return writeKeyed(d, plan, summary, library, cfg, steps, progress);
    librarySources = libraryToPaperSources(library);
    allSources = uniqueSources([...librarySources, ...STANDARD_METHOD_SOURCES]);
    planText += `\n\n${evidenceBrief(summary.claims, new Map(plan.claims.map((c) => [c.id, c.text])), library)}`;
  } else {
    allSources = planSources;
  }
  await supabase.from('papers').update({ progress_step: 'Drafting chapters...', sources_used: allSources }).eq('id', d.paperId);

  // Keyed drafting switched off (DRAFT_KEYS_ENABLED=false): the Phase 1 path, held for the final check all the same.
  const chaptersToDraft = chapterSpecs(d, plan);
  const chapters: string[] = [];
  const chapterInfo: ChapterInfo[] = [];
  for (const [i, ch] of chaptersToDraft.entries()) {
    await progress(15 + Math.floor((i / chaptersToDraft.length) * 45), `Drafting Chapter ${ch.num}...`);
    chapterInfo.push({ num: ch.num, title: ch.title, wordTarget: ch.wordTarget });
    const previous = chapters.join('\n\n');
    chapters.push(await steps.run(`draft-ch${ch.num}`, () =>
      draftChapter(ch.num, ch.title, ch.sections, ch.wordTarget, d, '', previous, allSources, planText)));
  }

  await progress(65, 'Supervisor review...');
  const supervised = await steps.run('supervise', () => superviseChapters(chapters, chapterInfo, d, allSources, planText));

  await progress(85, 'Assembling and refining...');
  const body = supervised.join('\n\n');
  const abstract = await steps.run('abstract', () => generateAbstract(body, d));
  const references = generateReferences(body, allSources);
  const content = assembleFullPaper(supervised, abstract, references);

  await saveVersion(d.paperId, 'final', content, content);

  const verification = librarySources ? recheckAgainstLibrary(d.paperId, body, librarySources, STANDARD_METHOD_SOURCES) : null;
  const reasons = holdReasons({
    library_stopped: summary?.stoppedBy ? 1 : 0,
    claims_left_out: summary?.claims.filter((c) => c.action === 'remove_or_flag').length ?? 0,
  });
  return { waiting: false, abstract, verification, reasons };
}
