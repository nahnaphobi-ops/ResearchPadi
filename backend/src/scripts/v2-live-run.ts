/**
 * Live end-to-end run of the v2 research pipeline on five test topics.
 *
 *   npx tsx src/scripts/v2-live-run.ts
 *   npx tsx src/scripts/v2-live-run.ts --only 1,3 --cap-usd 13 --concurrency 2 --phone +233200000000
 *
 * Runs in-process, without BullMQ, the same steps as the paper and citations
 * workers: research and plan, the citation agent's library, keyed drafting,
 * the review loop, then the hold for the final check. Each paper is a real row
 * for the test student (the demo phone by default). No wallet is charged, so
 * nothing is refunded. Finished steps are stored, so a second attempt reuses them.
 *
 * Makes real Anthropic API calls and costs real money. It stops once the model
 * spend logged since it started passes --cap-usd (default 13).
 * Prints ids, statuses, counts and costs only, never paper text.
 */
import 'dotenv/config';
import { supabase } from '../db/supabase.js';
import { persistVerification } from '../services/citations/verify/store.service.js';
import { holdReasons } from '../services/pipeline-v2/final-check.js';
import { draftingStarted, holdForFinalCheck } from '../services/pipeline-v2/final-check.service.js';
import { buildPaperLibrary, writeResearchPaperV2, type CitationsStepOutput, type V2Outcome, type V2PaperData } from '../services/pipeline-v2/research-paper.js';

// Exit after a short pause: on Windows, process.exit while the logger's worker
// thread is still starting aborts Node with a libuv assertion.
const finish = (code: number) => new Promise<never>(() => setTimeout(() => process.exit(code), 300));
const say = (...parts: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);

type Topic = Omit<V2PaperData, 'paperId'>;

/** Invented test orders: no real student, supervisor or patient. */
const TOPICS: Topic[] = [
  {
    topic: 'The effect of mobile money services on the growth of small and medium enterprises in the Kumasi Metropolis',
    course: 'Business Administration', programme: 'BSc Business Administration',
    institution_name: 'Kwame Nkrumah University of Science and Technology', institution_type: 'university',
  },
  {
    topic: 'Factors influencing exclusive breastfeeding among mothers attending postnatal clinics in the Tamale Metropolis',
    course: 'Public Health Nursing', programme: 'BSc Nursing',
    institution_name: 'University for Development Studies', institution_type: 'university',
  },
  {
    topic: "Teachers' use of information and communication technology in teaching mathematics in junior high schools in the Cape Coast Metropolis",
    course: 'Mathematics Education', programme: 'BEd Mathematics',
    institution_name: 'University of Cape Coast', institution_type: 'university',
  },
  {
    topic: 'The impact of illegal small-scale mining (galamsey) on cocoa farming livelihoods in the Western North Region of Ghana',
    course: 'Agricultural Economics', programme: 'BSc Agribusiness',
    institution_name: 'University of Ghana', institution_type: 'university',
  },
  {
    topic: 'Cybersecurity awareness and practices among undergraduate students at a public university in Ghana',
    course: 'Information Technology', programme: 'BSc Information Technology',
    institution_name: 'Ghana Communication Technology University', institution_type: 'university',
  },
];

const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const capUsd = Number(option('--cap-usd') ?? 13);
const concurrency = Math.max(1, Number(option('--concurrency') ?? 2));
const phone = option('--phone') ?? '+233200000000';
const only = option('--only')?.split(',').map((n) => Number(n.trim()));
const selected = TOPICS.map((t, i) => ({ n: i + 1, t })).filter(({ n }) => !only || only.includes(n));
const ATTEMPTS = 2;

/** "RateLimitError (429): ..." with the message cut short; API messages do not quote the paper. */
function describe(err: unknown): string {
  const e = err as { name?: string; status?: number; message?: string };
  return `${e?.name ?? 'Error'}${typeof e?.status === 'number' ? ` (${e.status})` : ''}: ${String(e?.message ?? '').slice(0, 200)}`;
}

/** Model spend logged since `since` (all rows, so calls without a paper id count too). */
async function spendSince(since: string): Promise<number> {
  let total = 0;
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('ai_usage_logs')
      .select('cost_usd')
      .gte('created_at', since)
      .order('created_at')
      .range(from, from + 999);
    if (error) throw new Error(`Could not read ai_usage_logs: ${error.message}`);
    for (const r of data ?? []) total += Number(r.cost_usd) || 0;
    if (!data || data.length < 1000) return total;
  }
}

/**
 * The worker's v2 flow without the queues: the first pass stops where the
 * worker would queue the library build, so build it here and run again.
 */
async function runV2(d: V2PaperData, progress: (percent: number, step: string) => Promise<void>): Promise<Exclude<V2Outcome, { waiting: true }>> {
  try {
    const first = await writeResearchPaperV2(d, progress);
    if (!first.waiting) return first;
  } catch (err) {
    if (!(err instanceof Error && err.message === 'The citations queue is not available')) throw err;
  }
  await progress(12, 'Finding and checking sources for each claim...');
  await buildPaperLibrary(d.paperId);
  const out = await writeResearchPaperV2(d, progress);
  if (out.waiting) throw new Error('Still waiting for the library after it was built');
  return out;
}

interface RunResult {
  n: number;
  paperId: string;
  outcome: 'in_final_check' | 'held_after_failure' | 'failed';
  error?: string;
  minutes: number;
}

async function runTopic(n: number, t: Topic, userId: string): Promise<RunResult> {
  const started = Date.now();
  const { data: row, error } = await supabase
    .from('papers')
    .insert({ user_id: userId, ...t, status: 'processing', progress_step: 'Queued', pipeline_version: 'v2' })
    .select('id')
    .single();
  if (error || !row) throw new Error(`Could not create test paper ${n}: ${error?.message}`);
  const d: V2PaperData = { paperId: row.id, ...t };
  say(`#${n} paper ${d.paperId} started`);

  let lastStep = '';
  const progress = async (_percent: number, step: string) => {
    if (step !== lastStep) say(`#${n} ${step}`);
    lastStep = step;
    await supabase.from('papers').update({ progress_step: step }).eq('id', d.paperId);
  };

  let lastError: string | undefined;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const out = await runV2(d, progress);
      if (out.verification) {
        await persistVerification(d.paperId, out.verification).catch((err) => say(`#${n} could not save the citation report: ${describe(err)}`));
      }
      await holdForFinalCheck(d.paperId, out.reasons);
      say(`#${n} held for the final check, reasons ${JSON.stringify(out.reasons)}`);
      return { n, paperId: d.paperId, outcome: 'in_final_check', minutes: (Date.now() - started) / 60000 };
    } catch (err) {
      lastError = describe(err);
      say(`#${n} attempt ${attempt} failed: ${lastError}`);
    }
  }
  if (await draftingStarted(d.paperId)) {
    await holdForFinalCheck(d.paperId, holdReasons({ pipeline_failed: 1 }));
    return { n, paperId: d.paperId, outcome: 'held_after_failure', error: lastError, minutes: (Date.now() - started) / 60000 };
  }
  await supabase.from('papers').update({ status: 'failed', progress_step: 'Generation failed.' }).eq('id', d.paperId);
  return { n, paperId: d.paperId, outcome: 'failed', error: lastError, minutes: (Date.now() - started) / 60000 };
}

const words = (s: string) => (s.match(/\S+/g) ?? []).length;

/** Counts and codes for one paper: what the final check would show, without the text. */
async function describePaper(r: RunResult) {
  const [paper, versions, steps, costs] = await Promise.all([
    supabase.from('papers').select('status, final_check_reasons, final_content, abstract, citation_status').eq('id', r.paperId).single(),
    supabase.from('paper_versions').select('stage, content, student_copy').eq('paper_id', r.paperId),
    supabase.from('paper_pipeline_steps').select('step, status, attempts, output').eq('paper_id', r.paperId),
    supabase.from('paper_ai_costs').select('stage, model, calls, cost_usd').eq('paper_id', r.paperId),
  ]);
  const final = (versions.data ?? []).find((v) => v.stage === 'final');
  const copy = final?.student_copy ?? '';
  const citations = (steps.data ?? []).find((s) => s.step === 'citations')?.output as CitationsStepOutput | undefined;
  const actions: Record<string, number> = {};
  for (const c of citations?.claims ?? []) actions[c.action] = (actions[c.action] ?? 0) + 1;
  const byStage: Record<string, number> = {};
  for (const c of costs.data ?? []) byStage[c.stage] = Number(((byStage[c.stage] ?? 0) + Number(c.cost_usd)).toFixed(4));
  return {
    n: r.n,
    paperId: r.paperId,
    outcome: r.outcome,
    error: r.error,
    minutes: Number(r.minutes.toFixed(1)),
    status: paper.data?.status,
    reasons: paper.data?.final_check_reasons,
    releaseGate: { finalContentEmpty: paper.data?.final_content == null, abstractEmpty: paper.data?.abstract == null },
    citationStatus: paper.data?.citation_status ?? null,
    versions: (versions.data ?? []).map((v) => v.stage).sort(),
    studentCopyWords: words(copy),
    citationNeeded: (copy.match(/\[citation needed\]/g) ?? []).length,
    keysLeftInStudentCopy: (copy.match(/\[@[^\]]*\]|(?<![\w.])@[a-z][\w-]*\d{4}[a-z]?/gi) ?? []).length,
    library: citations ? { ...citations.sources, stoppedBy: citations.stoppedBy, seedsMissing: citations.seedsMissing ?? 0, unavailable: citations.unavailable, claimActions: actions } : null,
    steps: (steps.data ?? []).map((s) => `${s.step}:${s.status}${s.attempts > 1 ? `x${s.attempts}` : ''}`).sort(),
    costUsd: Number(Object.values(byStage).reduce((a, b) => a + b, 0).toFixed(4)),
    costByStage: byStage,
  };
}

// --- main ---
if (!process.env.ANTHROPIC_API_KEY) {
  console.error('ANTHROPIC_API_KEY is not set (backend/.env). This run calls the real API.');
  await finish(1);
}
if (process.env.ANTHROPIC_BASE_URL) {
  console.error('ANTHROPIC_BASE_URL is set in this shell. Unset it: this run must call the Anthropic API directly.');
  await finish(1);
}
if (!selected.length || !(capUsd > 0)) {
  console.error('Nothing to run: check --only and --cap-usd.');
  await finish(1);
}

const { data: student, error: studentErr } = await supabase.from('users').select('id').eq('phone', phone).maybeSingle();
if (studentErr || !student) {
  console.error(`No test student with phone ${phone}.`);
  await finish(1);
}

const runStart = new Date().toISOString();
say(`Running ${selected.length} topic(s), ${concurrency} at a time, cap USD ${capUsd}. Real API calls.`);

const monitor = setInterval(async () => {
  try {
    const spent = await spendSince(runStart);
    say(`spend so far USD ${spent.toFixed(4)}`);
    if (spent > capUsd) {
      say(`STOPPED: spend USD ${spent.toFixed(4)} passed the cap of USD ${capUsd}. Papers still running are left as they are.`);
      await finish(3);
    }
  } catch (err) {
    say(`spend check failed: ${describe(err)}`);
  }
}, 60_000);

const pending = [...selected];
const results: RunResult[] = [];
await Promise.all(
  Array.from({ length: Math.min(concurrency, pending.length) }, async () => {
    for (let next = pending.shift(); next; next = pending.shift()) {
      try {
        results.push(await runTopic(next.n, next.t, student!.id));
      } catch (err) {
        say(`#${next.n} could not run: ${describe(err)}`);
      }
    }
  }),
);
clearInterval(monitor);

const summary = [];
for (const r of results.sort((a, b) => a.n - b.n)) summary.push(await describePaper(r));
const total = await spendSince(runStart);
console.log('\n=== Summary (no paper text) ===');
console.log(JSON.stringify({ runStart, totalSpendUsd: Number(total.toFixed(4)), papers: summary }, null, 2));
await finish(0);
