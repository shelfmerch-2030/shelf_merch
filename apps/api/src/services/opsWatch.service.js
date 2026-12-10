import { logger } from '../config/logger.js';
import { ensureRedisReady, getRedis } from '../config/redis.js';
import { WebhookDelivery } from '../modules/webhooks/webhook.models.js';
import { notifyPlatformAdmins } from '../modules/notifications/notifications.service.js';
import { serverErrorRate } from '../modules/apiKeys/apiRequestLog.service.js';
import { webhookAlertEmails } from '../config/deployment.js';

/**
 * Operational self-checks run by the API process. Today: webhook delivery health — a delivery that
 * should have been attempted >10 minutes ago means no worker is consuming the queue, and clients
 * stop hearing about their orders. Operators are alerted (rate-limited), never tenants.
 */

export const OVERDUE_AFTER_MS = 10 * 60 * 1000;
const CHECK_EVERY_MS = 5 * 60 * 1000;
const ALERT_COOLDOWN_MS = 60 * 60 * 1000;
const HEARTBEAT_KEY = 'heartbeat:webhook-worker';

/** → { worker: 'up'|'down'|'unknown', workerLastSeenAt, overdueDeliveries } */
export async function webhookHealth({ now = new Date() } = {}) {
  let worker = 'unknown';
  let workerLastSeenAt = null;
  if (await ensureRedisReady(1_500)) {
    const raw = await getRedis().get(HEARTBEAT_KEY).catch(() => null);
    worker = raw ? 'up' : 'down';
    try {
      workerLastSeenAt = raw ? JSON.parse(raw).at : null;
    } catch {
      workerLastSeenAt = null;
    }
  }
  const overdueDeliveries = await WebhookDelivery.countDocuments({
    status: 'pending',
    nextAttemptAt: { $lte: new Date(now.getTime() - OVERDUE_AFTER_MS) },
  }).setOptions({ skipTenantGuard: true });
  return { worker, workerLastSeenAt, overdueDeliveries };
}

let lastAlertAt = 0;

/** One check; alerts operators when deliveries are overdue (at most once per hour per process). */
export async function checkWebhookHealth({ now = Date.now(), alert = notifyPlatformAdmins } = {}) {
  const health = await webhookHealth({ now: new Date(now) });
  if (health.overdueDeliveries > 0 && now - lastAlertAt >= ALERT_COOLDOWN_MS) {
    lastAlertAt = now;
    logger.error(health, 'Webhook deliveries are overdue');
    await alert({
      type: 'ops_webhooks_stalled',
      sendEmail: webhookAlertEmails(),
      title: `${health.overdueDeliveries} webhook deliveries are overdue`,
      body:
        `Webhook worker: ${health.worker}. Clients are not receiving order/catalog events. ` +
        'Check that Redis is reachable and a webhook worker is running (API process or `npm run worker`).',
    });
  }
  return health;
}

/** Public API 5xx spike: ≥ SPIKE_MIN_ERRORS server errors that are ≥ SPIKE_MIN_RATE of requests in the window. */
export const SPIKE_WINDOW_MS = 10 * 60 * 1000;
export const SPIKE_MIN_ERRORS = 10;
export const SPIKE_MIN_RATE = 0.05;
let lastSpikeAlertAt = 0;

export async function checkApiErrorSpike({ now = Date.now(), alert = notifyPlatformAdmins } = {}) {
  const { total, serverErrors } = await serverErrorRate({ since: new Date(now - SPIKE_WINDOW_MS) });
  const spiking = serverErrors >= SPIKE_MIN_ERRORS && serverErrors / Math.max(1, total) >= SPIKE_MIN_RATE;
  if (spiking && now - lastSpikeAlertAt >= ALERT_COOLDOWN_MS) {
    lastSpikeAlertAt = now;
    logger.error({ total, serverErrors }, 'Public API 5xx spike');
    await alert({
      type: 'ops_api_errors',
      title: `Public API: ${serverErrors} server errors in the last 10 minutes`,
      body: `${serverErrors} of ${total} public API requests failed with 5xx. Clients' orders may be failing — check the API logs and error tracking.`,
    });
  }
  return { total, serverErrors, spiking };
}

/** For tests. */
export function resetOpsWatchState() {
  lastAlertAt = 0;
  lastSpikeAlertAt = 0;
}

/** Start the periodic check (API process). Returns a stop function. */
export function startOpsWatch() {
  const timer = setInterval(() => {
    checkWebhookHealth().catch((err) => logger.error({ err: err?.message }, 'Ops watch check failed'));
    checkApiErrorSpike().catch((err) => logger.error({ err: err?.message }, 'API error spike check failed'));
  }, CHECK_EVERY_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
