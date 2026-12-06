import { supabase } from '../../db/supabase.js';
import { CONFIG } from '../../config/index.js';
import { paperQueue } from '../../lib/queue.js';
import { refundPaperFee } from '../../lib/wallet.js';
import { loadLibrary } from '../citations/agent/store.js';
import type { PaperPlan } from '../pipeline/plan.service.js';
import type { PrivacyFlag } from '../care-study/privacy-agent.js';
import { holdReasons, type HoldReason, type VersionStage } from './final-check.js';
import type { ReviewRound } from './review-loop.js';
import { supabaseStepStore } from './steps.js';

/**
 * The final check in the database: versions of each v2 paper, the hold that
 * ends every v2 pipeline, and the admin's release, edit, refund and retry.
 * papers.final_content is written only on release.
 */

export class FinalCheckError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'FinalCheckError';
  }
}

export async function saveVersion(paperId: string, stage: VersionStage, content: string, studentCopy: string, createdBy?: string): Promise<void> {
  const { error } = await supabase.from('paper_versions').upsert(
    { paper_id: paperId, stage, content, student_copy: studentCopy, created_by: createdBy ?? null, created_at: new Date().toISOString() },
    { onConflict: 'paper_id,stage' },
  );
  if (error) throw new Error(`Could not save the ${stage} version: ${error.message}`);
}

/**
 * The pipeline's last step for a v2 paper: wait for the supervisor. No paper
 * text goes into the papers row (students can read their own row), not even
 * the abstract: both are written on release.
 */
export async function holdForFinalCheck(paperId: string, reasons: HoldReason[]): Promise<void> {
  const { error } = await supabase.from('papers').update({
    status: 'in_final_check',
    progress_step: 'In final check',
    final_content: null,
    final_check_reasons: reasons,
    held_at: new Date().toISOString(),
  }).eq('id', paperId);
  if (error) throw new Error(`Could not hold the paper for the final check: ${error.message}`);
}

/**
 * Phase 3: a generated care study the privacy check flagged. The text waits
 * as the final version; the flags are stored by place and kind, never the
 * flagged text; the paper waits until every flag is cleared or fixed.
 */
export async function holdForPrivacy(paperId: string, content: string, flags: PrivacyFlag[]): Promise<void> {
  await saveVersion(paperId, 'final', content, content);
  // A retried job replaces the flags rather than adding to them.
  const { error: delError } = await supabase.from('privacy_flags').delete().eq('paper_id', paperId);
  if (delError) throw new Error(`Could not clear the old privacy flags: ${delError.message}`);
  const { error: flagError } = await supabase.from('privacy_flags').insert(
    flags.map((f) => ({ paper_id: paperId, category: f.category, source: f.source, location: f.location })),
  );
  if (flagError) throw new Error(`Could not save the privacy flags: ${flagError.message}`);
  const { error } = await supabase.from('papers').update({
    status: 'held_for_privacy',
    progress_step: 'In privacy check',
    final_content: null,
    final_check_reasons: holdReasons({ privacy_flags: flags.length }),
    held_at: new Date().toISOString(),
  }).eq('id', paperId);
  if (error) throw new Error(`Could not hold the paper for the privacy check: ${error.message}`);
}

/** D6: a stage failed after drafting started. No refund; the supervisor retries or refunds. */
export async function draftingStarted(paperId: string): Promise<boolean> {
  for (const step of ['keyed-ch1', 'draft-ch1']) {
    if ((await supabaseStepStore.load(paperId, step))?.status === 'done') return true;
  }
  return false;
}

// ---- admin ----

const LIST_COLUMNS = 'id, user_id, topic, status, held_at, final_check_reasons, citation_status, target_word_count, created_at';

/** Both ways a paper waits for a person: the v2 final check and the care study privacy check. */
const HELD_STATUSES = ['in_final_check', 'held_for_privacy'] as const;

export async function listFinalCheck(limit = 50) {
  const { data, error } = await supabase
    .from('papers')
    .select(LIST_COLUMNS)
    .in('status', [...HELD_STATUSES])
    .order('held_at', { ascending: true })
    .limit(limit);
  if (error) throw new Error(`Could not list the final check: ${error.message}`);
  return data ?? [];
}

async function heldPaper(paperId: string) {
  const { data, error } = await supabase
    .from('papers')
    .select(`${LIST_COLUMNS}, course, institution_name, institution_type, programme, supervisor_name, research_questions, document_type, pipeline_version, citation_report, abstract`)
    .eq('id', paperId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the paper: ${error.message}`);
  if (!data) throw new FinalCheckError('Paper not found', 404);
  return data as Record<string, any>;
}

async function versions(paperId: string) {
  const { data, error } = await supabase
    .from('paper_versions')
    .select('stage, content, student_copy, created_by, created_at')
    .eq('paper_id', paperId)
    .order('created_at', { ascending: true });
  if (error) throw new Error(`Could not read the paper's versions: ${error.message}`);
  return (data ?? []) as { stage: VersionStage; content: string; student_copy: string | null; created_by: string | null; created_at: string }[];
}

/** The copy that will be released: the supervisor's edit when there is one, else the final version. */
function releasable(list: Awaited<ReturnType<typeof versions>>) {
  return list.find((v) => v.stage === 'supervisor-edit') ?? list.find((v) => v.stage === 'final') ?? null;
}

/** A held paper's privacy flags: place, kind and status only. */
async function privacyFlags(paperId: string) {
  const { data, error } = await supabase
    .from('privacy_flags')
    .select('id, category, source, location, status, resolved_at')
    .eq('paper_id', paperId)
    .order('created_at', { ascending: true });
  if (error) throw new Error(`Could not read the privacy flags: ${error.message}`);
  return data ?? [];
}

async function openPrivacyFlags(paperId: string): Promise<number> {
  const { data, error } = await supabase.from('privacy_flags').select('id').eq('paper_id', paperId).eq('status', 'open');
  if (error) throw new Error(`Could not read the privacy flags: ${error.message}`);
  return (data ?? []).length;
}

/** Everything the supervisor needs: reasons, versions, the review rounds, the library, the claims and any privacy flags. */
export async function finalCheckDetail(paperId: string) {
  const paper = await heldPaper(paperId);
  const [list, library, rounds, citations, plan, flags] = await Promise.all([
    versions(paperId),
    loadLibrary(paperId).catch(() => []),
    Promise.all([1, 2].map((n) => supabaseStepStore.load(paperId, `review-r${n}`))),
    supabaseStepStore.load(paperId, 'citations'),
    supabaseStepStore.load(paperId, 'plan'),
    // Only care studies have flags; a database without the Phase 3 migration has none to show.
    paper.document_type === 'care_study' ? privacyFlags(paperId) : Promise.resolve([]),
  ]);
  const claimText = new Map(((plan?.output as PaperPlan | undefined)?.claims ?? []).map((c) => [c.id, c.text]));
  const claims = ((citations?.output as { claims?: { id: string; section: string; status: string; action: string; keys: string[] }[] } | undefined)?.claims ?? [])
    .map((c) => ({ ...c, text: claimText.get(c.id) ?? '' }));
  return {
    paper,
    versions: list,
    reviewRounds: rounds
      .filter((r) => r?.status === 'done' && r.output)
      .map((r) => {
        const { content: _content, ...round } = r!.output as ReviewRound;
        return round;
      }),
    library: library.map((i) => ({
      key: i.key,
      title: i.record.title,
      authors: i.record.authors.map((a) => a.family).filter(Boolean),
      year: i.record.year,
      doi: i.record.doi ?? null,
      origin: i.record.origin,
      status: i.status,
      support: i.support,
    })),
    claims,
    privacyFlags: flags,
  };
}

async function requireHeld(paperId: string) {
  const paper = await heldPaper(paperId);
  if (!(HELD_STATUSES as readonly string[]).includes(paper.status)) throw new FinalCheckError('This paper is not waiting for the final check', 409);
  return paper;
}

export async function releasePaper(paperId: string, adminId: string): Promise<void> {
  const paper = await requireHeld(paperId);
  if (paper.status === 'held_for_privacy' && (await openPrivacyFlags(paperId)) > 0) {
    throw new FinalCheckError('Clear or fix every privacy flag before releasing this paper', 409);
  }
  const copy = releasable(await versions(paperId));
  if (!copy?.student_copy) throw new FinalCheckError('This paper has no finished text to release; retry or refund it', 409);
  // Both v2 paths store the abstract as the 'abstract' step.
  const abstract = (await supabaseStepStore.load(paperId, 'abstract'))?.output;
  const now = new Date().toISOString();
  const { data, error } = await supabase.from('papers').update({
    status: 'completed',
    progress_step: 'Completed',
    final_content: copy.student_copy,
    ...(typeof abstract === 'string' ? { abstract } : {}),
    completed_at: now,
    released_at: now,
    released_by: adminId,
    // Only while it is still held the same way, so a second release (or a refund in between) changes nothing.
  }).eq('id', paperId).eq('status', paper.status).select('id');
  if (error) throw new Error(`Could not release the paper: ${error.message}`);
  if (!data?.length) throw new FinalCheckError('This paper is not waiting for the final check', 409);
}

/** The supervisor's corrected copy, released in place of the final version. */
export async function saveSupervisorEdit(paperId: string, adminId: string, studentCopy: string): Promise<void> {
  await requireHeld(paperId);
  if (!studentCopy.trim()) throw new FinalCheckError('The text is empty', 400);
  if (studentCopy.length > 600_000) throw new FinalCheckError('The text is too long', 413);
  await saveVersion(paperId, 'supervisor-edit', studentCopy, studentCopy, adminId);
}

export async function refundHeldPaper(paperId: string): Promise<'refunded' | 'not_charged'> {
  const paper = await requireHeld(paperId);
  const refund = await refundPaperFee(paperId);
  if (refund === 'error') throw new Error('The refund could not be made');
  const { error } = await supabase.from('papers').update({
    status: 'failed',
    progress_step: refund === 'refunded'
      ? `This paper could not be completed. GHS ${CONFIG.PRICING.FULL_PAPER_GHS} has been refunded to your wallet.`
      : 'This paper could not be completed.',
  }).eq('id', paperId).eq('status', paper.status);
  if (error) throw new Error(`Could not update the paper: ${error.message}`);
  return refund;
}

export type FlagResolution = 'cleared' | 'fixed';

/** The supervisor's answer to one privacy flag: not a problem (cleared), or changed in the text (fixed). */
export async function resolvePrivacyFlag(paperId: string, flagId: string, adminId: string, status: FlagResolution): Promise<void> {
  if (status !== 'cleared' && status !== 'fixed') throw new FinalCheckError('A flag is either cleared or fixed', 400);
  const paper = await requireHeld(paperId);
  if (paper.status !== 'held_for_privacy') throw new FinalCheckError('This paper is not held for the privacy check', 409);
  const { data, error } = await supabase.from('privacy_flags')
    .update({ status, resolved_by: adminId, resolved_at: new Date().toISOString() })
    .eq('id', flagId)
    .eq('paper_id', paperId)
    .select('id');
  if (error) throw new Error(`Could not update the flag: ${error.message}`);
  if (!data?.length) throw new FinalCheckError('Flag not found', 404);
}

/** A paper held because a stage failed after drafting: run the pipeline again; finished steps are reused. */
export async function retryHeldPaper(paperId: string): Promise<void> {
  const paper = await requireHeld(paperId);
  if (!(paper.final_check_reasons as HoldReason[]).some((r) => r.code === 'pipeline_failed')) {
    throw new FinalCheckError('Only a paper whose generation failed can be retried', 409);
  }
  if (!paperQueue) throw new FinalCheckError('The paper queue is not available', 503);
  const { error } = await supabase.from('papers').update({
    status: 'processing', progress_step: 'Retrying...', final_check_reasons: [], held_at: null,
  }).eq('id', paperId).eq('status', 'in_final_check');
  if (error) throw new Error(`Could not update the paper: ${error.message}`);
  await paperQueue.add('generate-paper', {
    paperId,
    topic: paper.topic,
    course: paper.course,
    institution_name: paper.institution_name,
    institution_type: paper.institution_type,
    programme: paper.programme,
    supervisor_name: paper.supervisor_name ?? undefined,
    target_word_count: paper.target_word_count ?? undefined,
    research_questions: paper.research_questions ?? undefined,
    document_type: 'research',
    pipeline_version: 'v2',
  }, { jobId: `${paperId}-retry-${Date.now()}` });
}
