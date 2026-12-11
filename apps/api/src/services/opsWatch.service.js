import mongoose from 'mongoose';
import { logger } from '../config/logger.js';
import { ensureRedisReady, getRedis } from '../config/redis.js';
import { WebhookDelivery } from '../modules/webhooks/webhook.models.js';
import { notifyPlatformAdmins } from '../modules/notifications/notifications.service.js';
import { serverErrorRate } from '../modules/apiKeys/apiRequestLog.service.js';
import { appEnv, webhookAlertEmails, webhookWorkerHeartbeatKey } from '../config/deployment.js';

/**
 * Operational self-checks run by the API process. Today: webhook delivery health — a delivery that
 * should have been attempted >10 minutes ago means no worker is consuming the queue, and clients
 * stop hearing about their orders. Operators are alerted (rate-limited), never tenants.
 */

export const OVERDUE_AFTER_MS = 10 * 60 * 1000;
const CHECK_EVERY_MS = 5 * 60 * 1000;
export const ALERT_COOLDOWN_MS = 60 * 60 * 1000;

const opsAlertCooldownSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    env: { type: String, required: true },
    alertType: { type: String, required: true },
    lastAlertAt: { type: Date, required: true },
    nextAllowedAt: { type: Date, required: true },
  },
  { timestamps: true, collection: 'ops_alert_cooldowns' },
);

export const OpsAlertCooldown =
  mongoose.models.OpsAlertCooldown ||
  mongoose.model('OpsAlertCooldown', opsAlertCooldownSchema);

const processLastAlertAt = new Map();

/**
 * Durable, environment-scoped cooldown claim. Prevents duplicate alert emails
 * across process restarts and multiple replicas while isolating staging/prod.
 */
export async function claimAlertCooldown(alertType, { now = Date.now(), cooldownMs = ALERT_COOLDOWN_MS } = {}) {
  const currentEnv = appEnv();
  const key = `${currentEnv}:${alertType}`;
  const nowDate = new Date(now);
  const nextAllowedAt = new Date(now + cooldownMs);

  // Fast process-local short-circuit when we know we're still in cooldown.
  const localUntil = processLastAlertAt.get(key) || 0;
  if (now < localUntil) return false;

  if (mongoose.connection.readyState === 1) {
    try {
      const claimed = await OpsAlertCooldown.findOneAndUpdate(
        {
          key,
          $or: [{ nextAllowedAt: { $lte: nowDate } }, { nextAllowedAt: { $exists: false } }],
        },
        {
          $set: {
            key,
            env: currentEnv,
            alertType,
            lastAlertAt: nowDate,
            nextAllowedAt,
          },
        },
        { upsert: true, returnDocument: 'after' },
      );
      if (claimed) {
        processLastAlertAt.set(key, nextAllowedAt.getTime());
        return true;
      }
      return false;
    } catch (err) {
      // E11000 duplicate key means another replica/prior run already holds an active cooldown.
      if (err?.code === 11000) {
        const existing = await OpsAlertCooldown.findOne({ key }).select('nextAllowedAt').lean().catch(() => null);
        if (existing?.nextAllowedAt) {
          processLastAlertAt.set(key, new Date(existing.nextAllowedAt).getTime());
        }
        return false;
      }
      logger.warn({ err: err?.message, key }, 'Durable alert cooldown check failed; falling back to process cooldown');
    }
  }

  processLastAlertAt.set(key, nextAllowedAt.getTime());
  return true;
}

/** → { worker: 'up'|'down'|'unknown', workerLastSeenAt, overdueDeliveries } */
export async function webhookHealth({ now = new Date() } = {}) {
  let worker = 'unknown';
  let workerLastSeenAt = null;
  if (await ensureRedisReady(1_500)) {
    const raw = await getRedis().get(webhookWorkerHeartbeatKey()).catch(() => null);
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

/** One check; alerts operators when deliveries are overdue (durable once per hour per environment). */
export async function checkWebhookHealth({ now = Date.now(), alert = notifyPlatformAdmins } = {}) {
  const health = await webhookHealth({ now: new Date(now) });
  if (health.overdueDeliveries > 0 && (await claimAlertCooldown('ops_webhooks_stalled', { now }))) {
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

export async function checkApiErrorSpike({ now = Date.now(), alert = notifyPlatformAdmins } = {}) {
  const { total, serverErrors } = await serverErrorRate({ since: new Date(now - SPIKE_WINDOW_MS) });
  const spiking = serverErrors >= SPIKE_MIN_ERRORS && serverErrors / Math.max(1, total) >= SPIKE_MIN_RATE;
  if (spiking && (await claimAlertCooldown('ops_api_errors', { now }))) {
    logger.error({ total, serverErrors }, 'Public API 5xx spike');
    await alert({
      type: 'ops_api_errors',
      title: `Public API: ${serverErrors} server errors in the last 10 minutes`,
      body: `${serverErrors} of ${total} public API requests failed with 5xx. Clients' orders may be failing — check the API logs and error tracking.`,
    });
  }
  return { total, serverErrors, spiking };
}

/** For tests (simulates a process restart when called without clearing Mongo). */
export function resetOpsWatchState() {
  processLastAlertAt.clear();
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
