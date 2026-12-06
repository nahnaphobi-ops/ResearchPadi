import { supabase } from '../../db/supabase.js';

/**
 * Resumable pipeline steps. Each step's output is stored once it finishes
 * (table paper_pipeline_steps), so a retried or restarted job picks up where
 * it stopped instead of paying for finished model calls again.
 */
export type StepStatus = 'running' | 'done' | 'failed';

export interface StepRow {
  status: StepStatus;
  /** JSON-safe output of a finished step. */
  output: unknown;
  /** Error type and status only: messages can quote paper text. */
  error: string | null;
  attempts: number;
}

export interface StepStore {
  load(paperId: string, step: string): Promise<StepRow | null>;
  save(paperId: string, step: string, row: StepRow): Promise<void>;
}

const STEP_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** "SyntaxError" or "RateLimitError (429)": enough to tell failures apart, nothing from the paper. */
export function errorLabel(err: unknown): string {
  const e = err as { name?: unknown; status?: unknown } | null;
  const name = typeof e?.name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(e.name) ? e.name : 'Error';
  return typeof e?.status === 'number' ? `${name} (${e.status})` : name;
}

export function stepRunner(store: StepStore, paperId: string) {
  return {
    /** Runs `fn` unless this step already finished for this paper; then hands back the stored output. */
    async run<T>(step: string, fn: () => Promise<T>): Promise<T> {
      if (!STEP_NAME.test(step)) throw new Error(`Invalid pipeline step name: ${JSON.stringify(step).slice(0, 80)}`);
      const prior = await store.load(paperId, step);
      if (prior?.status === 'done') return prior.output as T;

      const attempts = (prior?.attempts ?? 0) + 1;
      await store.save(paperId, step, { status: 'running', output: null, error: null, attempts });
      let output: T;
      try {
        output = await fn();
      } catch (err) {
        await store.save(paperId, step, { status: 'failed', output: null, error: errorLabel(err), attempts });
        throw err;
      }
      await store.save(paperId, step, { status: 'done', output: output ?? null, error: null, attempts });
      return output;
    },
  };
}

/** Steps in Supabase (migration 20261118000000_pipeline_v2_citations.sql). */
export const supabaseStepStore: StepStore = {
  async load(paperId, step) {
    const { data, error } = await supabase
      .from('paper_pipeline_steps')
      .select('status, output, error, attempts')
      .eq('paper_id', paperId)
      .eq('step', step)
      .maybeSingle();
    if (error) throw new Error(`Could not read pipeline step ${step}: ${error.message}`);
    return (data as StepRow | null) ?? null;
  },
  async save(paperId, step, row) {
    const now = new Date().toISOString();
    const { error } = await supabase.from('paper_pipeline_steps').upsert(
      {
        paper_id: paperId,
        step,
        status: row.status,
        output: row.output,
        error: row.error,
        attempts: row.attempts,
        updated_at: now,
        ...(row.status === 'running' ? { started_at: now, finished_at: null } : { finished_at: now }),
      },
      { onConflict: 'paper_id,step' },
    );
    if (error) throw new Error(`Could not save pipeline step ${step}: ${error.message}`);
  },
};
