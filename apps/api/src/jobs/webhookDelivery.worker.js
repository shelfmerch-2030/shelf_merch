import { Worker } from 'bullmq';
import { getRedis } from '../config/redis.js';
import { bullmqPrefix, webhookWorkerHeartbeatKey } from '../config/deployment.js';
import { logger } from '../config/logger.js';
import {
  CATALOG_SWEEP_EVERY_MS,
  CATALOG_SWEEP_JOB,
  TRACKING_SYNC_EVERY_MS,
  TRACKING_SYNC_JOB,
  WEBHOOK_QUEUE,
  WEBHOOK_SWEEP_EVERY_MS,
  WEBHOOK_SWEEP_JOB,
} from '../modules/webhooks/webhooks.constants.js';
import { attemptDelivery, sweepDueDeliveries } from '../modules/webhooks/webhooks.service.js';
import { sweepCatalogChanges } from '../modules/catalogSync/catalogChanges.service.js';
import { syncDelhiveryTracking } from '../modules/shipments/trackingSync.service.js';
import { getWebhookQueue } from './queues.js';

export async function processWebhookJob(job) {
  if (job?.name === WEBHOOK_SWEEP_JOB) return sweepDueDeliveries();
  if (job?.name === CATALOG_SWEEP_JOB) return sweepCatalogChanges();
  if (job?.name === TRACKING_SYNC_JOB) return syncDelhiveryTracking();
  if (!job?.data?.deliveryId) return { skipped: true };
  return attemptDelivery(job.data.deliveryId);
}

/** Redis key refreshed while any webhook worker runs; /health reports it (services/opsWatch.service.js). */
export const WEBHOOK_WORKER_HEARTBEAT_KEY = webhookWorkerHeartbeatKey();
const HEARTBEAT_EVERY_MS = 30_000;
const HEARTBEAT_TTL_SEC = 90;

/**
 * Webhook delivery worker. Started by the worker process (`npm run worker`) AND by the API process
 * (API_RUNS_WEBHOOK_WORKER), so deliveries never stall when one of them isn't running. BullMQ job
 * locks make several consumers safe; each delivery is also locked in Mongo (DELIVERY_LOCK_MS).
 */
export function startWebhookDeliveryWorker({ label = 'worker' } = {}) {
  const worker = new Worker(WEBHOOK_QUEUE, processWebhookJob, {
    connection: getRedis(),
    prefix: bullmqPrefix(),
    // Deliveries are I/O-bound (10s timeout each); a slow client must not stall others.
    concurrency: 10,
  });
  worker.on('failed', (job, err) => logger.error({ jobId: job?.id, err: err?.message }, 'Webhook job failed'));
  worker.on('error', (err) => logger.error({ err: err.message }, 'Webhook worker error'));

  const beat = () =>
    getRedis()
      .set(webhookWorkerHeartbeatKey(), JSON.stringify({ at: new Date().toISOString(), pid: process.pid, label }), 'EX', HEARTBEAT_TTL_SEC)
      .catch(() => {});
  void beat();
  const heartbeat = setInterval(beat, HEARTBEAT_EVERY_MS);
  heartbeat.unref?.();
  worker.on('closed', () => clearInterval(heartbeat));

  void getWebhookQueue()
    .upsertJobScheduler(
      'webhook-sweep',
      { every: WEBHOOK_SWEEP_EVERY_MS },
      { name: WEBHOOK_SWEEP_JOB, data: {}, opts: { removeOnComplete: true, removeOnFail: 20 } },
    )
    .catch((err) => logger.error({ err: err?.message }, 'Webhook sweep schedule registration failed'));
  // Catalog changes → catalog.product.* events for tenants that imported the product.
  void getWebhookQueue()
    .upsertJobScheduler(
      'catalog-change-sweep',
      { every: CATALOG_SWEEP_EVERY_MS },
      { name: CATALOG_SWEEP_JOB, data: {}, opts: { removeOnComplete: true, removeOnFail: 20 } },
    )
    .catch((err) => logger.error({ err: err?.message }, 'Catalog sweep schedule registration failed'));
  // Courier tracking → shipment events → order.shipped / order.delivered (Delhivery).
  void getWebhookQueue()
    .upsertJobScheduler(
      'shipment-tracking-sync',
      { every: TRACKING_SYNC_EVERY_MS },
      { name: TRACKING_SYNC_JOB, data: {}, opts: { removeOnComplete: true, removeOnFail: 20 } },
    )
    .catch((err) => logger.error({ err: err?.message }, 'Tracking sync schedule registration failed'));
  return worker;
}
