import { Queue, QueueEvents } from 'bullmq';
import { getRedis, redisSupportsBullmq } from './redis.js';
import { childLogger } from './logger.js';

const log = childLogger('queue');

function getQueueOpts() {
  return {
    connection: getRedis() as any,
    defaultJobOptions: {
      removeOnComplete: { count: 50, age: 86400 },
      removeOnFail: { count: 100, age: 604800 },
      attempts: 3,
      backoff: { type: 'exponential' as const, delay: 5000 },
    },
  };
}

function createQueue(name: string): Queue | null {
  const connection = getRedis();
  if (!connection) {
    log.warn({ queue: name }, 'Redis not configured — queue disabled');
    return null;
  }
  return new Queue(name, getQueueOpts());
}

export let paperQueue: Queue | null = null;
export let researchQueue: Queue | null = null;
export let embeddingQueue: Queue | null = null;
// AI review of finished papers. Its own queue, so a failed review never reaches
// the paper worker's failure handler (which refunds the fee).
export let reviewQueue: Queue | null = null;
// v2 papers: builds each paper's verified source library before drafting. Its
// own queue, so its concurrency and API use are capped apart from drafting.
export let citationsQueue: Queue | null = null;

export async function initQueues(): Promise<void> {
  if (!(await redisSupportsBullmq())) return;
  paperQueue = createQueue('papers');
  researchQueue = createQueue('research');
  embeddingQueue = createQueue('embeddings');
  reviewQueue = createQueue('reviews');
  citationsQueue = createQueue('citations');
}

export function setupQueueEvents() {
  const connection = getRedis();
  if (!connection || !paperQueue) return null;

  const paperEvents = new QueueEvents('papers', { connection: connection as any });

  paperEvents.on('completed', ({ jobId }) => {
    log.info({ jobId }, 'Paper job completed');
  });

  paperEvents.on('failed', ({ jobId, failedReason }) => {
    log.error({ jobId, failedReason }, 'Paper job failed');
  });

  return paperEvents;
}
