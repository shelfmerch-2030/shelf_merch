import { env } from './env.js';

/**
 * Deployment-environment guards. Kept in one place so every safety check agrees on
 * "where am I running?".
 */

/** local | staging | production. Defaults from NODE_ENV when APP_ENV is not set. */
export function appEnv() {
  return env.APP_ENV || (env.NODE_ENV === 'production' ? 'production' : 'local');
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
