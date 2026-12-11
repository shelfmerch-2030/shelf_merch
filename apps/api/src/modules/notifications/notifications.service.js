import crypto from 'node:crypto';
import { Notification } from './notification.model.js';
import { getNotificationQueue } from '../../jobs/queues.js';
import { ensureRedisReady } from '../../config/redis.js';
import { env, emailConfigured } from '../../config/env.js';
import { ApiError } from '../../utils/errors.js';
import { logger } from '../../config/logger.js';
import { sendSms } from '../../services/msg91.service.js';
import {
  sendNotificationEmail,
  sendRedemptionInviteEmail,
  sendSurpriseGiftEmail,
} from '../../services/email.service.js';

/**
 * §7.12 — delivery handler used by the notification worker.
 * In-app: writes a Notification doc. Email: SMTP when credentials are set.
 * SMS: MSG91 when credentials are set; otherwise structured logs (tests/dev).
 */

/** Invite types are email-only — SMS must not fire (MSG91 OTP template is not transactional). */
const EMAIL_ONLY_NOTIFICATION_TYPES = new Set(['redemption_invite', 'surprise_gift']);

const DEFINITE_PRE_ENQUEUE_ERROR_RE =
  /connection is closed|econnrefused|readonly|oom command not allowed|loading|noauth|wrongpass|not ready/i;

function isDefinitePreEnqueueError(err) {
  const msg = String(err?.message || err || '');
  return DEFINITE_PRE_ENQUEUE_ERROR_RE.test(msg);
}

function scheduleInlineDelivery(deliver) {
  if (env.NODE_ENV === 'test') return deliver();
  setImmediate(deliver);
  return undefined;
}

export async function deliverNotification({
  type,
  tenantId = null,
  userId = null,
  email = null,
  phone = null,
  title,
  body = '',
  link = '',
  meta = null,
}, { requireEmailAcknowledgement = false } = {}) {
  if (userId) {
    await Notification.create({ tenantId, userId, type, title, body, link });
  }
  let emailResult;
  if (email) {
    if (type === 'surprise_gift' && meta) {
      emailResult = await sendSurpriseGiftEmail({
        to: email,
        recipientName: meta.recipientName ?? '',
        senderName: meta.senderName ?? title,
        message: meta.message ?? body,
        giftName: meta.giftName ?? 'Your gift',
        companyName: meta.companyName ?? 'your company',
      });
    } else if (type === 'redemption_invite' && meta) {
      emailResult = await sendRedemptionInviteEmail({
        to: email,
        recipientName: meta.recipientName ?? '',
        senderName: meta.senderName ?? title,
        message: meta.message ?? body,
        giftName: meta.giftName ?? 'Your gift',
        companyName: meta.companyName ?? 'your company',
        link,
        campaignType: meta.campaignType ?? 'kit',
        pointsScope: meta.pointsScope ?? 'shop',
        shopName: meta.shopName ?? '',
        shopLogoUrl: meta.shopLogoUrl ?? '',
        shopBannerTheme: meta.shopBannerTheme ?? '',
        shopBannerPreset: meta.shopBannerPreset ?? '',
        shopCurrencyMode: meta.shopCurrencyMode ?? 'points',
      });
    } else {
      emailResult = await sendNotificationEmail({ to: email, title, body, link });
    }
  }
  if (requireEmailAcknowledgement && emailResult?.success !== true) {
    throw new ApiError(503, 'Invitation submission was not acknowledged', 'INVITATION_ACK_UNCERTAIN');
  }
  if (phone && !EMAIL_ONLY_NOTIFICATION_TYPES.has(type)) {
    const message = [title, body, link].filter(Boolean).join(' — ');
    await sendSms(phone, message);
  }
  return emailResult;
}

/**
 * Persist in-app notifications immediately, then enqueue external delivery via
 * BullMQ when Redis is up. Never block the HTTP request on SMTP/SMS — that was making campaign launch
 * (send points) feel hung while emails sent one-by-one in-process.
 * Falls back to async inline delivery when Redis/worker is unavailable;
 * tests still await delivery so assertions stay deterministic.
 */
export async function notify(payload, { durableInvitation = false } = {}) {
  // PointsDelivery owns the durable submission permit. Bypass the Redis queue
  // and its uncertain-enqueue fallback: one direct attempt, errors propagate.
  if (durableInvitation) {
    if (payload.type !== 'redemption_invite' || !payload.email || payload.userId || payload.phone) {
      throw new ApiError(422, 'Invalid durable points invitation', 'INVITATION_PAYLOAD_INVALID');
    }
    if (env.NODE_ENV !== 'test' && !emailConfigured()) {
      throw new ApiError(503, 'Invitation email delivery is not configured', 'INVITATION_DELIVERY_UNAVAILABLE');
    }
    return deliverNotification(payload, { requireEmailAcknowledgement: true });
  }
  if (payload.userId) {
    await Notification.create({
      tenantId: payload.tenantId ?? null,
      userId: payload.userId,
      type: payload.type,
      title: payload.title,
      body: payload.body ?? '',
      link: payload.link ?? '',
    });
  }

  // Persist the in-app notification before queuing external delivery.
  // Clearing userId prevents the worker from creating a duplicate record.
  const deliveryPayload = { ...payload, userId: null };
  if (!deliveryPayload.email && !deliveryPayload.phone) return;

  const deliver = () =>
    deliverNotification(deliveryPayload).catch((err) =>
      logger.error({ err }, 'Direct notification delivery failed'),
    );

  // Check Redis readiness BEFORE enqueueing so we know whether to queue or deliver inline.
  const redisReady = await ensureRedisReady().catch(() => false);
  if (!redisReady) {
    await scheduleInlineDelivery(deliver);
    return;
  }

  const jobId =
    typeof payload.dedupeKey === 'string' && payload.dedupeKey.trim()
      ? `notif-${payload.dedupeKey.trim().replace(/[:\s]+/g, '-')}`
      : `notif-${crypto.randomUUID()}`;
  const queue = getNotificationQueue();

  try {
    await queue.add(payload.type, deliveryPayload, {
      jobId,
      attempts: 1,
      removeOnComplete: 100,
      removeOnFail: 50,
    });
  } catch (err) {
    // Verify whether Redis actually persisted the job before deciding to fall back:
    // - Confirmed absent (getJob === null) or definite pre-enqueue rejection → inline fallback (no silent loss).
    // - Confirmed present or genuinely uncertain mid-write failure → skip inline fallback (no duplicate send).
    let jobConfirmedMissing = false;
    if (typeof queue.getJob === 'function') {
      try {
        const existing = await queue.getJob(jobId);
        if (existing) {
          logger.warn(
            { err: err?.message, type: payload.type, jobId },
            'Notification queue enqueue errored after job was persisted; skipping inline fallback',
          );
          return;
        }
        jobConfirmedMissing = true;
      } catch {
        jobConfirmedMissing = false;
      }
    }

    if (jobConfirmedMissing || isDefinitePreEnqueueError(err)) {
      logger.warn(
        { err: err?.message, type: payload.type, jobId },
        'Notification queue rejected job before persistence; falling back to inline delivery',
      );
      await scheduleInlineDelivery(deliver);
      return;
    }

    logger.error(
      { err: err?.message, type: payload.type, jobId, deliveryUncertain: true },
      'Notification queue enqueue failed with uncertain persistence; skipping inline fallback to prevent duplicate delivery',
    );
  }
}

/** Platform roles that receive operational alerts (stuck webhooks, API error spikes, …). */
export const OPS_ALERT_ROLES = ['platform_super_admin', 'platform_ops_admin'];

/**
 * Alert ShelfMerch's own operators (never tenants or their customers). In-app + email to every
 * active super admin / ops admin. Never throws: alerts are best-effort from background checks.
 */
export async function notifyPlatformAdmins({ type = 'ops_alert', title, body = '', link = '', sendEmail = true }) {
  try {
    const { RoleAssignment } = await import('../roles/roleAssignment.model.js');
    const { User } = await import('../users/user.model.js');
    const assignments = await RoleAssignment.find({ role: { $in: OPS_ALERT_ROLES }, scopeType: 'platform' })
      .setOptions({ skipTenantGuard: true })
      .select('userId')
      .lean();
    const userIds = [...new Set(assignments.map((a) => String(a.userId)))];
    if (!userIds.length) return { notified: 0 };
    const users = await User.find({ _id: { $in: userIds }, status: 'active' }).select('_id email').lean();
    const seenEmails = new Set();
    for (const u of users) {
      const normalizedEmail = typeof u.email === 'string' ? u.email.trim().toLowerCase() : '';
      const shouldEmail = Boolean(sendEmail && normalizedEmail && !seenEmails.has(normalizedEmail));
      if (shouldEmail) seenEmails.add(normalizedEmail);
      // sendEmail: false (or duplicate admin email) → in-app notification only.
      await notify({ tenantId: null, userId: u._id, email: shouldEmail ? u.email : undefined, type, title, body, link });
    }
    return { notified: users.length };
  } catch (err) {
    logger.error({ err: err?.message, title }, 'Platform admin alert failed');
    return { notified: 0 };
  }
}
