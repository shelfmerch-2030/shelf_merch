import { env } from './env.js';

/**
 * Deployment-environment guards. Kept in one place so every safety check agrees on
 * "where am I running?".
 */

/** Infer non-production environment from APP_URL hostname when APP_ENV is accidentally unset. */
function inferEnvFromAppUrl() {
  try {
    const host = new URL(String(env.APP_URL || '')).hostname.toLowerCase();
    if (!host) return null;
    if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local')) return 'local';
    if (/(^|[.-])(staging|stage|uat|preview|qa)([.-]|$)/i.test(host)) return 'staging';
  } catch {
    // Ignore malformed APP_URL and fall back to NODE_ENV.
  }
  return null;
}

/** local | staging | production. Defaults from APP_URL / NODE_ENV when APP_ENV is not set. */
export function appEnv() {
  if (env.APP_ENV) return env.APP_ENV;
  if (env.NODE_ENV !== 'production') return 'local';
  return inferEnvFromAppUrl() || 'production';
}

/**
 * Whether webhook alerts (deliveries stalled, endpoint auto-disabled) are also emailed. In-app
 * notifications are always created. WEBHOOK_ALERT_EMAILS=true|false overrides; unset = production only.
 */
export function webhookAlertEmails() {
  if (env.WEBHOOK_ALERT_EMAILS === 'true') return true;
  if (env.WEBHOOK_ALERT_EMAILS === 'false') return false;
  return appEnv() === 'production';
}

/** True when DELHIVERY_BASE_URL points at Delhivery's staging system (no real shipments). */
export function delhiveryIsStaging() {
  return /staging/i.test(String(env.DELHIVERY_BASE_URL || ''));
}

/**
 * Whether this process may create a shipment on Delhivery. A local process may only book against
 * Delhivery staging, unless DELHIVERY_ALLOW_LIVE=true is set deliberately.
 */
export function delhiveryBookingAllowed() {
  if (delhiveryIsStaging()) return true;
  return appEnv() !== 'local' || env.DELHIVERY_ALLOW_LIVE === 'true';
}

/** Database names a local process must not connect to (PROTECTED_DB_NAMES). */
export function protectedDbNames() {
  return String(env.PROTECTED_DB_NAMES || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Throws when a local process is about to use a protected (shared) database. */
export function assertDatabaseAllowed(dbName) {
  if (appEnv() !== 'local' || env.ALLOW_SHARED_DB === 'true') return;
  if (protectedDbNames().includes(dbName)) {
    throw new Error(
      `Refusing to use database "${dbName}" from a local process: it is listed in PROTECTED_DB_NAMES. ` +
        'Point MONGODB_URI at your own development database, or set ALLOW_SHARED_DB=true if you really mean it.',
    );
  }
}

/**
 * Email delivery mode:
 * - production: defaults to "live" (normal transactional SMTP)
 * - staging: defaults to "capture" (allowlist/capture SMTP; set EMAIL_MODE=live for real delivery)
 * - local: defaults to "live" (stubbed when SMTP credentials are unset)
 *
 * EMAIL_MODE=live always uses live SMTP, including on staging (no per-recipient allowlist edits).
 */
export function emailDeliveryMode() {
  if (env.EMAIL_MODE) return env.EMAIL_MODE;
  return appEnv() === 'staging' ? 'capture' : 'live';
}

/** Comma-separated allowed test emails or @domains for staging real-delivery override. */
export function emailTestAllowlist() {
  return String(env.EMAIL_TEST_ALLOWLIST || '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

function extractEmailAddress(raw) {
  const value = String(raw || '').trim();
  const angle = value.match(/<([^>]+)>/);
  return (angle ? angle[1] : value).trim().toLowerCase();
}

/**
 * Staging opt-in for real signup verification OTP delivery through live SMTP when
 * EMAIL_MODE is still capture. Production and local ignore this flag.
 * Prefer EMAIL_MODE=live when all staging mail should use real SMTP.
 */
export function stagingSignupOtpRealEmailEnabled() {
  return appEnv() === 'staging' && env.STAGING_SIGNUP_OTP_REAL_EMAIL === 'true';
}

/** Returns true when recipient matches an exact address or @domain entry in EMAIL_TEST_ALLOWLIST. */
export function isEmailAllowlisted(recipient) {
  const address = extractEmailAddress(recipient);
  if (!address || !address.includes('@')) return false;
  const allowlist = emailTestAllowlist();
  if (!allowlist.length) return false;
  return allowlist.some((rule) => {
    if (!rule || rule.includes('*')) return false;
    if (rule.startsWith('@')) {
      const domain = rule.slice(1);
      if (!domain || !domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) {
        return false;
      }
      return address.endsWith(rule);
    }
    return address === rule;
  });
}

/** Environment-scoped BullMQ Redis prefix so staging and production queues can never overlap. */
export function bullmqPrefix() {
  const configured = String(env.QUEUE_PREFIX || '').trim();
  if (configured) return configured;
  return `shelfmerch:${appEnv()}`;
}

/** Optional legacy BullMQ prefix to drain existing waiting/delayed/active jobs during cutover. */
export function legacyDrainQueuePrefix() {
  const legacy = String(env.QUEUE_LEGACY_DRAIN_PREFIX || '').trim();
  if (!legacy || legacy === bullmqPrefix()) return '';
  return legacy;
}

/** Environment-scoped Redis key for the webhook worker heartbeat. */
export function webhookWorkerHeartbeatKey() {
  return `heartbeat:${appEnv()}:webhook-worker`;
}

/** Explicit MCP workflow feature flags (replace environment-name gates). */
export function mcpGuidedSwagEnabled() {
  return env.MCP_GUIDED_SWAG_ENABLED !== 'false';
}

export function mcpConversationalPointsEnabled() {
  return env.MCP_CONVERSATIONAL_POINTS_ENABLED !== 'false';
}

export function mcpWalletTopupEnabled() {
  return env.MCP_WALLET_TOPUP_ENABLED !== 'false';
}
