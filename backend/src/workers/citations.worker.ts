import { Worker, Job } from 'bullmq';
import { supabase } from '../db/supabase.js';
import { childLogger } from '../lib/logger.js';
import { paperQueue } from '../lib/queue.js';
import { getRedis, redisSupportsBullmq } from '../lib/redis.js';
import { refundPaperFee } from '../lib/wallet.js';
import { CONFIG } from '../config/index.js';
import { pipelineConfig } from '../services/pipeline-v2/config.js';
import { buildPaperLibrary } from '../services/pipeline-v2/research-paper.js';
import { errorLabel } from '../services/pipeline-v2/steps.js';
import type { PaperJobData } from './paper.worker.js';

/**
 * Builds a v2 paper's verified source library (services/citations/agent),
 * then queues the paper job again to draft from it. Logs carry ids, counts
 * and error types only: never paper text.
 */

const log = childLogger('citations-worker');

let citationsWorker: Worker | null = null;

async function runCitations(job: Job<PaperJobData>) {
  const d = job.data;
  const summary = await buildPaperLibrary(d.paperId);
  log.info({ paperId: d.paperId, sources: summary.sources, stoppedBy: summary.stoppedBy }, 'Library ready; resuming the paper');
  if (!paperQueue) throw new Error('The paper queue is not available');
  // Same id on a retry, so the paper is never queued twice.
  await paperQueue.add('generate-paper', d, { jobId: `${d.paperId}-resume` });
}

export async function startCitationsWorker(): Promise<Worker | null> {
  if (citationsWorker) return citationsWorker;
  const connection = getRedis();
  if (!connection || !(await redisSupportsBullmq())) {
    log.warn('Citations worker disabled: Redis missing or too old for BullMQ');
    return null;
  }

  const concurrency = pipelineConfig().citationsConcurrency;
  citationsWorker = new Worker<PaperJobData>('citations', runCitations, {
    connection: connection as any,
    concurrency,
    limiter: { max: concurrency * 2, duration: 60000 },
  });

  citationsWorker.on('failed', async (job, err) => {
    log.error({ jobId: job?.id, paperId: job?.data.paperId, err: errorLabel(err) }, 'Citations job failed');
    if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) return;
    // Failed before drafting began: refund automatically (decision D6).
    const paperId = job.data.paperId;
    const refund = await refundPaperFee(paperId);
    await supabase.from('papers').update({
      status: 'failed',
      progress_step: refund === 'refunded'
        ? `Generation failed. GHS ${CONFIG.PRICING.FULL_PAPER_GHS} has been refunded to your wallet.`
        : 'Generation failed.',
    }).eq('id', paperId);
  });

  citationsWorker.on('ready', () => log.info('Citations worker ready'));
  return citationsWorker;
}

export async function stopCitationsWorker(): Promise<void> {
  if (citationsWorker) {
    await citationsWorker.close();
    citationsWorker = null;
  }
}
