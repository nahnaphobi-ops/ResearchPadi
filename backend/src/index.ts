import './config/runtime-env.js';
import app, { ORIGINS } from './app.js';
import { alertOps, sendAlert } from './lib/alerts.js';
import { attachCollab, flushCollab } from './lib/collab.js';
import { CONFIG } from './config/index.js';
import { validateEnv } from './config/env.js';
import { logger } from './lib/logger.js';
import { flushErrorTracking, initErrorTracking } from './lib/error-tracking.js';
import { startPaperWorker, stopPaperWorker } from './workers/paper.worker.js';
import { startReviewWorker, stopReviewWorker } from './workers/review.worker.js';
import { startCitationsWorker, stopCitationsWorker } from './workers/citations.worker.js';
import { startSpendAlerts, stopSpendAlerts } from './services/pipeline-v2/spend-alert.js';
import { initQueues, setupQueueEvents } from './lib/queue.js';
import { closeRedis } from './lib/redis.js';
import { closePools } from './db/supabase.js';
import './jobs/harvest.job.js';
import './jobs/keepalive.job.js';

const log = logger.child({ module: 'index' });

// Errors nothing caught. A rejected promise is logged (so reported to Sentry) and texted, and the
// server keeps running. A thrown exception leaves the process in an unknown state, so
// after the alert (at most 3 s) the process exits and Render starts it again.
process.on('unhandledRejection', (reason) => {
  log.error({ err: reason instanceof Error ? reason.message : String(reason) }, 'Unhandled promise rejection');
  alertOps('server_error', { ids: { kind: 'rejection' } });
});
process.on('uncaughtException', (err) => {
  log.fatal({ err: err.message, stack: err.stack }, 'Uncaught exception');
  const alerted = Promise.race([sendAlert('server_error', { ids: { kind: 'exception' } }), new Promise((r) => setTimeout(r, 3000))]);
  void alerted.then(() => flushErrorTracking(2000)).finally(() => process.exit(1));
});

async function bootstrap() {
  // First, so a failed start is reported too.
  const tracking = await initErrorTracking();

  const env = validateEnv();

  if (!env.valid) {
    log.fatal({ missing: env.missing }, 'Missing required environment variables');
    await flushErrorTracking();
    process.exit(1);
  }

  log.info({ tracking }, tracking ? 'Error tracking on' : 'Error tracking off (SENTRY_DSN not set)');

  if (env.warnings.length > 0) {
    log.warn({ missing: env.warnings }, 'Recommended environment variables not set');
  }

  const enableApi = process.env.API_ENABLED !== 'false';
  const enableWorker = process.env.WORKER_ENABLED !== 'false';

  log.info({ nodeEnv: CONFIG.NODE_ENV, port: CONFIG.PORT, enableApi, enableWorker }, 'Starting ResearchPadi');

  await initQueues();
  if (enableWorker) {
    setupQueueEvents();
    await startPaperWorker();
    await startReviewWorker();
    await startCitationsWorker();
    startSpendAlerts();
  }

  let server: ReturnType<typeof app.listen> | null = null;
  if (enableApi) {
    server = app.listen(CONFIG.PORT, () => {
      log.info({ port: CONFIG.PORT }, 'Server running');
    });
    attachCollab(server, ORIGINS);
  }

  const shutdown = async (signal: string) => {
    log.info({ signal }, 'Shutting down gracefully');
    await flushCollab();
    if (server) server.close();
    await stopPaperWorker();
    await stopReviewWorker();
    await stopCitationsWorker();
    stopSpendAlerts();
    await closeRedis();
    await closePools();
    await flushErrorTracking();
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch(async (err) => {
  log.fatal({ err: err.message }, 'Failed to start ResearchPadi');
  await flushErrorTracking();
  process.exit(1);
});
