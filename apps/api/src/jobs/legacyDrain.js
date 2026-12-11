import { Queue, Worker } from 'bullmq';
import { getRedis } from '../config/redis.js';
import { legacyDrainQueuePrefix } from '../config/deployment.js';
import { logger } from '../config/logger.js';
import { processCsvImport } from '../modules/imports/imports.service.js';
import { runShopifyImportJob } from '../modules/catalog/shopifyImportJob.service.js';
import { deliverNotification } from '../modules/notifications/notifications.service.js';
import { MERGE_HRIS_SYNC_QUEUE } from '../modules/integrations/merge/merge.constants.js';
import {
  CATALOG_SWEEP_JOB,
  TRACKING_SYNC_JOB,
  WEBHOOK_QUEUE,
  WEBHOOK_SWEEP_JOB,
} from '../modules/webhooks/webhooks.constants.js';
import { SCHEDULED_CAMPAIGN_QUEUE } from './queues.js';
import { processScheduledJob } from './scheduledCampaign.worker.js';
import { processMergeHrisSyncJob } from './mergeHrisSync.worker.js';
import { processWebhookJob } from './webhookDelivery.worker.js';

export const LEGACY_DRAIN_QUEUE_NAMES = [
  'csv-import',
  'shopify-import',
  'notifications',
  SCHEDULED_CAMPAIGN_QUEUE,
  MERGE_HRIS_SYNC_QUEUE,
  WEBHOOK_QUEUE,
];

const LEGACY_WEBHOOK_SCHEDULER_JOBS = new Set([
  WEBHOOK_SWEEP_JOB,
  CATALOG_SWEEP_JOB,
  TRACKING_SYNC_JOB,
]);

const LEGACY_WEBHOOK_SCHEDULER_IDS = [
  'webhook-sweep',
  'catalog-change-sweep',
  'shipment-tracking-sync',
];

/** Process only real delivery jobs from legacy webhook queue; never re-run recurring sweeps. */
export async function processLegacyWebhookJob(job) {
  if (!job?.data?.deliveryId || LEGACY_WEBHOOK_SCHEDULER_JOBS.has(job?.name)) {
    return { skipped: true, reason: 'legacy_scheduler_job' };
  }
  return processWebhookJob(job);
}

/** Process only explicit per-campaign delayed jobs from legacy scheduled-campaigns queue. */
export async function processLegacyScheduledJob(job) {
  if (!job?.data?.campaignId || !job?.data?.tenantId) {
    return { skipped: true, reason: 'legacy_poll_job' };
  }
  return processScheduledJob(job);
}

/**
 * Drain-only BullMQ workers for a legacy prefix (e.g. "bull") during prefix cutover.
 * Consumes existing waiting/delayed/active jobs without registering schedulers or
 * enqueueing new work to the legacy prefix. Removes legacy webhook job schedulers
 * so bull:webhook-delivery drains cleanly to zero instead of rescheduling forever.
 */
export function startLegacyQueueDrainWorkers({
  WorkerCtor = Worker,
  QueueCtor = Queue,
  connection = getRedis(),
} = {}) {
  const prefix = legacyDrainQueuePrefix();
  if (!prefix) return [];

  // Remove recurring schedulers from the legacy webhook queue so they do not
  // duplicate the new environment-scoped schedulers or re-enqueue delayed jobs forever.
  try {
    const legacyWebhookQueue = new QueueCtor(WEBHOOK_QUEUE, { connection, prefix });
    Promise.all(
      LEGACY_WEBHOOK_SCHEDULER_IDS.map((id) =>
        legacyWebhookQueue.removeJobScheduler?.(id).catch(() => {}),
      ),
    )
      .catch(() => {})
      .finally(() => legacyWebhookQueue.close?.().catch(() => {}));
  } catch (err) {
    logger.warn({ err: err?.message, prefix }, 'Could not clean legacy webhook job schedulers');
  }

  const specs = [
    { name: 'csv-import', processor: (job) => processCsvImport(job.data), concurrency: 2 },
    { name: 'shopify-import', processor: (job) => runShopifyImportJob(job.data), concurrency: 2 },
    { name: 'notifications', processor: (job) => deliverNotification(job.data), concurrency: 5 },
    { name: SCHEDULED_CAMPAIGN_QUEUE, processor: processLegacyScheduledJob, concurrency: 2 },
    { name: MERGE_HRIS_SYNC_QUEUE, processor: processMergeHrisSyncJob, concurrency: 2 },
    { name: WEBHOOK_QUEUE, processor: processLegacyWebhookJob, concurrency: 5 },
  ];

  const workers = specs.map(({ name, processor, concurrency }) => {
    const worker = new WorkerCtor(name, processor, { connection, prefix, concurrency });
    worker.on?.('failed', (job, err) =>
      logger.error({ queue: name, prefix, jobId: job?.id, err: err?.message }, 'Legacy drain job failed'),
    );
    worker.on?.('error', (err) =>
      logger.error({ queue: name, prefix, err: err?.message }, 'Legacy drain worker error'),
    );
    return worker;
  });

  logger.info(
    { prefix, queues: specs.map((s) => s.name) },
    'Legacy BullMQ drain workers running',
  );
  return workers;
}
