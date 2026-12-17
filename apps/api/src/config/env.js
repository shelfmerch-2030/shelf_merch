import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });

const processEnv = { ...process.env };
if (processEnv.MONGO_URL && !processEnv.MONGODB_URI) {
  processEnv.MONGODB_URI = processEnv.MONGO_URL;
}

const isProd = process.env.NODE_ENV === 'production';
const isTest = process.env.NODE_ENV === 'test';

const requiredSecret = (devDefault) =>
  isProd ? z.string().min(16) : z.string().min(1).default(devDefault);

const mongoUriSchema = isTest
  ? z.string().optional().default('')
  : z.string().min(1, 'Set MONGO_URL or MONGODB_URI to your MongoDB Atlas connection string');

const ZOHO_CALLBACK_PATH = '/api/integrations/zoho/callback';
const SLACK_CALLBACK_PATH = '/api/integrations/slack/callback';

/**
 * Validate ZOHO_REDIRECT_URI shape. Must be an absolute URL whose pathname is
 * exactly /api/integrations/zoho/callback (no trailing slash).
 */
export function validateZohoRedirectUri(raw) {
  if (!raw || typeof raw !== 'string') {
    return { ok: false, message: 'ZOHO_REDIRECT_URI is required when Zoho is enabled' };
  }
  if (raw.endsWith('/')) {
    return {
      ok: false,
      message:
        'ZOHO_REDIRECT_URI must not end with a trailing slash ' +
        '(expected ...' + ZOHO_CALLBACK_PATH + ')',
    };
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(raw);
  } catch {
    return { ok: false, message: 'ZOHO_REDIRECT_URI must be a valid absolute URL' };
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { ok: false, message: 'ZOHO_REDIRECT_URI must use http or https' };
  }
  if (parsedUrl.pathname !== ZOHO_CALLBACK_PATH) {
    return {
      ok: false,
      message: 'ZOHO_REDIRECT_URI pathname must be exactly ' + ZOHO_CALLBACK_PATH,
    };
  }
  if (parsedUrl.search || parsedUrl.hash) {
    return { ok: false, message: 'ZOHO_REDIRECT_URI must not include query or hash' };
  }
  return { ok: true, value: raw };
}

/**
 * Validate SLACK_REDIRECT_URI shape when explicitly set.
 * Pathname must be exactly /api/integrations/slack/callback.
 */
export function validateSlackRedirectUri(raw) {
  if (!raw || typeof raw !== 'string') {
    return { ok: false, message: 'SLACK_REDIRECT_URI is required when Slack is enabled' };
  }
  if (raw.endsWith('/')) {
    return {
      ok: false,
      message:
        'SLACK_REDIRECT_URI must not end with a trailing slash ' +
        '(expected ...' +
        SLACK_CALLBACK_PATH +
        ')',
    };
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(raw);
  } catch {
    return { ok: false, message: 'SLACK_REDIRECT_URI must be a valid absolute URL' };
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { ok: false, message: 'SLACK_REDIRECT_URI must use http or https' };
  }
  if (parsedUrl.pathname !== SLACK_CALLBACK_PATH) {
    return {
      ok: false,
      message: 'SLACK_REDIRECT_URI pathname must be exactly ' + SLACK_CALLBACK_PATH,
    };
  }
  if (parsedUrl.search || parsedUrl.hash) {
    return { ok: false, message: 'SLACK_REDIRECT_URI must not include query or hash' };
  }
  return { ok: true, value: raw };
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(isProd ? 8080 : 3001),
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),

  MONGODB_URI: mongoUriSchema,
  REDIS_URL: z.string().default('redis://localhost:6379'),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  SENTRY_DSN: z.string().optional().default(''),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional().default(''),

  JWT_ACCESS_SECRET: requiredSecret('dev-access-secret-change-me'),
  JWT_REFRESH_SECRET: requiredSecret('dev-refresh-secret-change-me'),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL: z.string().default('24h'),

  R2_ENDPOINT: z.string().optional().default(''),
  R2_ACCESS_KEY: z.string().optional().default(''),
  R2_SECRET_KEY: z.string().optional().default(''),
  R2_BUCKET: z.string().optional().default('shelfmerch-assets'),

  AWS_ACCESS_KEY_ID: z.string().optional().default(''),
  AWS_SECRET_ACCESS_KEY: z.string().optional().default(''),
  AWS_REGION: z.string().optional().default(''),
  S3_BUCKET_NAME: z.string().optional().default(''),
  S3_PUBLIC_BASE_URL: z.string().optional().default(''),
  MCP_PRIVATE_S3_BUCKET: z.string().trim().default(''),
  MCP_PRIVATE_S3_REGION: z.string().trim().default('ap-south-1'),
  /**
   * Direct S3 PDF uploads for MCP wallet documents.
   * When true (default), Direct S3 is used whenever private S3 is configured.
   * Set false to disable Direct S3 tools and keep ChatGPT/browser transfer only.
   */
  MCP_S3_PDF_UPLOAD_ENABLED: z.enum(['true', 'false']).default('true'),
  MCP_S3_POINTS_IMPORT_ENABLED: z.enum(['true', 'false']).default('false'),
  /** Explicit MCP workflow feature flags (default enabled; set "false" to kill-switch in any environment). */
  MCP_GUIDED_SWAG_ENABLED: z.enum(['true', 'false']).optional().default('true'),
  MCP_CONVERSATIONAL_POINTS_ENABLED: z.enum(['true', 'false']).optional().default('true'),
  MCP_WALLET_TOPUP_ENABLED: z.enum(['true', 'false']).optional().default('true'),
  STORAGE_DRIVER: z.enum(['auto', 'local', 's3', 'r2']).default('auto'),

  RAZORPAY_KEY_ID: z.string().optional().default(''),
  RAZORPAY_KEY_SECRET: z.string().optional().default(''),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional().default(''),

  MSG91_AUTH_KEY: z.string().optional().default(''),
  MSG91_SENDER_ID: z.string().optional().default('SLFMRH'),
  MSG91_OTP_TEMPLATE_ID: z.string().optional().default(''),

  EMAIL_PROVIDER_API_KEY: z.string().optional().default(''),
  EMAIL_SERVICE: z.string().optional().default('gmail'),
  EMAIL_USER: z.string().optional().default(''),
  EMAIL_PASSWORD: z.string().optional().default(''),
  EMAIL_FROM: z.string().optional().default(''),
  /**
   * live | capture | stub.
   * Unset defaults to "capture" in staging, "live" in production/local.
   * On staging, set EMAIL_MODE=live to send real SMTP mail without EMAIL_TEST_ALLOWLIST.
   */
  EMAIL_MODE: z.enum(['live', 'capture', 'stub']).optional(),
  /** Optional custom/capture SMTP host & port (e.g. Mailpit/Mailhog/Mailtrap for staging capture). */
  EMAIL_HOST: z.string().optional().default(''),
  EMAIL_PORT: z.coerce.number().int().positive().optional().default(1025),
  EMAIL_SECURE: z.enum(['true', 'false']).optional().default('false'),
  EMAIL_CAPTURE_HOST: z.string().optional().default(''),
  EMAIL_CAPTURE_PORT: z.coerce.number().int().positive().optional().default(1025),
  /** Comma-separated test recipients or @domains allowed to receive real emails from staging. */
  EMAIL_TEST_ALLOWLIST: z.string().optional().default(''),
  /**
   * Staging-only: when true, signup verification OTP emails are sent via configured live SMTP
   * to any signup recipient while EMAIL_MODE remains capture. Prefer EMAIL_MODE=live to enable
   * all mail (invites, resets, etc.). Ignored outside APP_ENV=staging.
   */
  STAGING_SIGNUP_OTP_REAL_EMAIL: z.enum(['true', 'false']).optional().default('false'),
  /**
   * Public base URL for transactional email brand images (no trailing slash).
   * Production: set https://shelfmerch.io/email-assets (or leave empty — same default).
   * Local/dev: leave empty → CID inline images for SMTP testing (no data URIs).
   * Set a public HTTPS URL locally to exercise the production image path.
   */
  EMAIL_ASSET_BASE_URL: z.string().optional().default(''),
  APP_URL: z.string().optional().default('http://localhost:8080'),
  CORS_ORIGINS: z.string().optional().default(''),
  CSP_MODE: z.enum(['enforce', 'report-only', 'off']).default('report-only'),
  GOOGLE_CLIENT_ID: z.string().optional().default(''),
  GOOGLE_CLIENT_SECRET: z.string().optional().default(''),
  GOOGLE_CALLBACK_URL: z.string().optional().default(''),
  BASE_URL: z.string().optional().default(''),
  CLIENT_URL: z.string().optional().default(''),

  ZOHO_CLIENT_ID: z.string().optional().default(''),
  ZOHO_CLIENT_SECRET: z.string().optional().default(''),
  ZOHO_REDIRECT_URI: z.string().optional().default(''),
  ZOHO_ACCOUNTS_URL: z.string().optional().default('https://accounts.zoho.in'),
  TOKEN_ENCRYPTION_KEY: isProd
    ? z.string().optional().default('')
    : z.string().optional().default('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),

  /** Merge.dev test/production API key — server-only; never expose to the frontend. */
  MERGE_API_KEY: z.string().optional().default(''),
  /** Merge webhook signing key. HMAC-SHA256 of the raw body. Server-only. */
  MERGE_WEBHOOK_SECRET: z.string().optional().default(''),

  /** Slack OAuth (server-only) — Client Secret never exposed to the frontend. */
  SLACK_CLIENT_ID: z.string().optional().default(''),
  SLACK_CLIENT_SECRET: z.string().optional().default(''),
  /**
   * Absolute OAuth redirect URI. Local default via APP_URL when empty:
   * http://localhost:8080/api/integrations/slack/callback
   * Production: https://shelfmerch.io/api/integrations/slack/callback
   */
  SLACK_REDIRECT_URI: z.string().optional().default(''),

  /**
   * Public origin of this API, with no path. OAuth issuer and the MCP resource
   * URL are derived from it. Required HTTPS in production. Empty in local/test
   * means http://127.0.0.1:$PORT.
   */
  MCP_OAUTH_ISSUER: z.string().optional().default(''),
  /** Additional Azure storage accounts verified from ChatGPT file transfers. */
  MCP_OPENAI_AZURE_FILE_ACCOUNTS: z.string().default('')
    .transform(value => value.trim() ? value.split(',').map(account => account.trim()) : [])
    .pipe(z.array(z.string().regex(/^[a-z0-9]{3,24}$/, 'Use exact Azure storage account names, separated by commas'))),
  /**
   * Private JWKS JSON shared by every API replica. Required in production.
   * Never log this value.
   */
  MCP_OIDC_JWKS: z.string().optional().default(''),
  /** Signs oidc-provider cookies. Required, unique, and at least 32 characters in production. */
  MCP_OIDC_COOKIE_SECRET: z.string().optional().default(''),
  /**
   * Development and test only. When "true", /mcp still accepts a ShelfMerch
   * access JWT so local MCP Inspector keeps working. Ignored in production.
   */
  MCP_ALLOW_LEGACY_JWT: z.enum(['true', 'false']).optional().default('false'),

  /** Delhivery One (courier) — server-only API token. */
  DELHIVERY_API_TOKEN: z.string().optional().default(''),
  /** https://track.delhivery.com (production) or https://staging-express.dlv.one (staging). */
  DELHIVERY_BASE_URL: z.string().optional().default('https://track.delhivery.com'),
  /** Pickup location name exactly as registered in Delhivery One → Settings → Pickup addresses. */
  DELHIVERY_PICKUP_LOCATION: z.string().optional().default(''),
  /**
   * Allow a LOCAL process to book on Delhivery's production system. Off by default so local testing
   * can never create real (billable) shipments. Not needed with a staging DELHIVERY_BASE_URL.
   */
  DELHIVERY_ALLOW_LIVE: z.enum(['true', 'false']).optional().default('false'),

  /**
   * Deployment environment. Defaults to "production" when NODE_ENV=production, else "local".
   * Drives safety guards (real courier bookings, shared databases).
   */
  APP_ENV: z.enum(['local', 'staging', 'production']).optional(),
  /** Comma-separated database names a LOCAL process must not connect to (e.g. staging/production DBs). */
  PROTECTED_DB_NAMES: z.string().optional().default(''),
  /** Escape hatch: let a local process connect to a database listed in PROTECTED_DB_NAMES. */
  ALLOW_SHARED_DB: z.enum(['true', 'false']).optional().default('false'),
  /** Run the webhook delivery worker inside the API process too (so deliveries never stall without `npm run worker`). */
  API_RUNS_WEBHOOK_WORKER: z.enum(['true', 'false']).optional().default('true'),
  /** Email webhook alerts (stalled deliveries, endpoint disabled). Unset = only when APP_ENV is production. */
  WEBHOOK_ALERT_EMAILS: z.enum(['true', 'false']).optional(),
  /** Explicit BullMQ Redis key prefix. Unset defaults to "shelfmerch:<APP_ENV>" so staging/prod never overlap. */
  QUEUE_PREFIX: z.string().trim().optional().default(''),
  /** Optional legacy BullMQ prefix (e.g. "bull") to drain in-flight/delayed jobs during prefix cutover. */
  QUEUE_LEGACY_DRAIN_PREFIX: z.string().trim().optional().default(''),

  /** SEO growth engine + Copilot Claude — server-only; never expose via VITE_ or client bundles. */
  ANTHROPIC_API_KEY: z.string().optional().default(''),
  ANTHROPIC_MODEL: z.string().optional().default(''),
  ANTHROPIC_API_VERSION: z.string().optional().default('2023-06-01'),
  WINDSOR_API_KEY: z.string().optional().default(''),
  SEMRUSH_API_KEY: z.string().optional().default(''),

  /** Embedded dashboard AI Copilot. Provider credentials stay server-only. */
  EMBEDDED_COPILOT_ENABLED: z.enum(['true', 'false']).optional().default('false'),
  COPILOT_AI_PROVIDER: z.enum(['openai', 'anthropic']).optional().default('openai'),
  /** Per-domain write gates. Each domain must be enabled explicitly. */
  EMBEDDED_COPILOT_WRITE_STORE_CREATE: z.enum(['true', 'false']).optional().default('false'),
  EMBEDDED_COPILOT_WRITE_STORE_UPDATE: z.enum(['true', 'false']).optional().default('false'),
  EMBEDDED_COPILOT_WRITE_STORE_PUBLISH: z.enum(['true', 'false']).optional().default('false'),
  EMBEDDED_COPILOT_WRITE_COLLECTIONS: z.enum(['true', 'false']).optional().default('false'),
  EMBEDDED_COPILOT_WRITE_SHOP_CATALOG: z.enum(['true', 'false']).optional().default('false'),
  EMBEDDED_COPILOT_WRITE_SHOP_CATEGORIES: z.enum(['true', 'false']).optional().default('false'),
  EMBEDDED_COPILOT_WRITE_BUDGETS: z.enum(['true', 'false']).optional().default('false'),
  EMBEDDED_COPILOT_WRITE_WALLET_TOPUP: z.enum(['true', 'false']).optional().default('false'),
  EMBEDDED_COPILOT_WRITE_WALLET_SETUP: z.enum(['true', 'false']).optional().default('false'),
  EMBEDDED_COPILOT_WRITE_PAYMENTS: z.enum(['true', 'false']).optional().default('false'),
  EMBEDDED_COPILOT_WRITE_SEND_POINTS: z.enum(['true', 'false']).optional().default('false'),
  EMBEDDED_COPILOT_WRITE_SEND_KITS: z.enum(['true', 'false']).optional().default('false'),
  EMBEDDED_COPILOT_WRITE_EMPLOYEES: z.enum(['true', 'false']).optional().default('false'),
  EMBEDDED_COPILOT_WRITE_ENTITIES: z.enum(['true', 'false']).optional().default('false'),
  OPENAI_API_KEY: z.string().optional().default(''),
  /** Google Shopping via SerpAPI. Empty disables live product cards (photo, price, link). */
  SERPAPI_API_KEY: z.string().optional().default(''),
  /** Discover product search. Off until a deployment turns it on. The kill switch is read on every call. */
  EMBEDDED_COPILOT_SERPAPI_ENABLED: z.enum(['true', 'false']).default('false'),
  EMBEDDED_COPILOT_SERPAPI_KILL_SWITCH: z.enum(['true', 'false']).default('false'),
  EMBEDDED_COPILOT_SERPAPI_DAILY_USER_LIMIT: z.coerce.number().int().min(1).max(10_000).default(20),
  EMBEDDED_COPILOT_SERPAPI_DAILY_TENANT_LIMIT: z.coerce.number().int().min(1).max(100_000).default(100),
  EMBEDDED_COPILOT_SERPAPI_MAX_CALLS_PER_TURN: z.coerce.number().int().min(1).max(20).default(8),
  OPENAI_MODEL: z.string().optional().default('gpt-4.1-mini'),
  EMBEDDED_COPILOT_MAX_TOOL_LOOPS: z.coerce.number().int().min(1).max(8).optional().default(4),
  EMBEDDED_COPILOT_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(256).max(16_384).optional().default(4_096),
  EMBEDDED_COPILOT_MAX_INPUT_CHARS: z.coerce.number().int().min(200).max(20_000).optional().default(4_000),
  EMBEDDED_COPILOT_DAILY_USER_TOKENS: z.coerce.number().int().min(1_000).max(10_000_000).optional().default(200_000),
  EMBEDDED_COPILOT_DAILY_TENANT_TOKENS: z.coerce.number().int().min(1_000).max(50_000_000).optional().default(1_000_000),
  EMBEDDED_COPILOT_WEB_SEARCH_ENABLED: z.enum(['true', 'false']).default('false'),
  EMBEDDED_COPILOT_WEB_SEARCH_KILL_SWITCH: z.enum(['true', 'false']).default('false'),
  EMBEDDED_COPILOT_WEB_SEARCH_MAX_USES: z.coerce.number().int().min(1).max(10).default(3),
  EMBEDDED_COPILOT_WEB_SEARCH_MAX_CONTINUATIONS: z.coerce.number().int().min(0).max(3).default(1),
  EMBEDDED_COPILOT_WEB_SEARCH_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(20_000),
  /** Tool-free synthesis phase only (separate from web-search timeout). Bounded; citation fallback still applies on timeout. */
  EMBEDDED_COPILOT_RESEARCH_SYNTHESIS_TIMEOUT_MS: z.coerce.number().int().min(4_000).max(30_000).default(12_000),
  EMBEDDED_COPILOT_WEB_SEARCH_DAILY_USER_LIMIT: z.coerce.number().int().min(1).max(10_000).default(30),
  EMBEDDED_COPILOT_WEB_SEARCH_DAILY_TENANT_LIMIT: z.coerce.number().int().min(1).max(100_000).default(300),
  /** Milestone 2: structured external product / gift kit cards (default off). */
  EMBEDDED_COPILOT_EXTERNAL_PRODUCT_CARDS_ENABLED: z.enum(['true', 'false']).default('false'),
  /** Milestone 2: OG/meta image enrichment for verified listing URLs only (default off). */
  EMBEDDED_COPILOT_EXTERNAL_IMAGE_ENRICHMENT_ENABLED: z.enum(['true', 'false']).default('false'),
  EMBEDDED_COPILOT_EXTERNAL_IMAGE_ENRICHMENT_TIMEOUT_MS: z.coerce.number().int().min(500).max(10_000).default(3_000),
  EMBEDDED_COPILOT_EXTERNAL_IMAGE_ENRICHMENT_MAX: z.coerce.number().int().min(0).max(12).default(6),
  /** Optional OpenAI Responses illustrative image search (not merchant listing photos). Default off. */
  EMBEDDED_COPILOT_OPENAI_IMAGE_SEARCH_ENABLED: z.enum(['true', 'false']).default('false'),
  EMBEDDED_COPILOT_OPENAI_IMAGE_SEARCH_MAX: z.coerce.number().int().min(1).max(8).default(4),
  EMBEDDED_COPILOT_OPENAI_IMAGE_SEARCH_MODEL: z.string().optional().default(''),
  /** Optional USD per million tokens for usage estimates, not billing. */
  EMBEDDED_COPILOT_OPENAI_INPUT_USD_PER_MTOK: z.coerce.number().min(0).optional().default(0.4),
  EMBEDDED_COPILOT_OPENAI_OUTPUT_USD_PER_MTOK: z.coerce.number().min(0).optional().default(1.6),
  EMBEDDED_COPILOT_ANTHROPIC_INPUT_USD_PER_MTOK: z.coerce.number().min(0).optional().default(2),
  EMBEDDED_COPILOT_ANTHROPIC_OUTPUT_USD_PER_MTOK: z.coerce.number().min(0).optional().default(10),
});

const parsed = envSchema.safeParse(processEnv);
if (!parsed.success) {
  const issues = parsed.error.issues
    .map((i) => '  - ' + i.path.join('.') + ': ' + i.message)
    .join('\n');
  console.error('Invalid environment configuration:\n' + issues);
  process.exit(1);
}

export const env = parsed.data;

const DURATION_MS = { s: 1000, m: 60 * 1000, h: 60 * 60 * 1000, d: 24 * 60 * 60 * 1000 };

/** Parse JWT-style durations such as 15m, 24h, or 30d. */
export function parseDurationMs(value) {
  const match = /^(\d+)(s|m|h|d)$/.exec(String(value).trim());
  if (!match) {
    throw new Error(`Invalid duration "${value}". Use a number plus s, m, h, or d.`);
  }
  return Number(match[1]) * DURATION_MS[match[2]];
}

/** Refresh-token lifetime. Cookie maxAge, Mongo expiresAt, and Redis TTL all use this. */
export const REFRESH_TTL_MS = parseDurationMs(env.JWT_REFRESH_TTL);
export const REFRESH_TTL_SEC = Math.floor(REFRESH_TTL_MS / 1000);

const zohoPartial =
  Boolean(env.ZOHO_CLIENT_ID) ||
  Boolean(env.ZOHO_CLIENT_SECRET) ||
  Boolean(env.ZOHO_REDIRECT_URI);
if (zohoPartial) {
  const missing = [];
  if (!env.ZOHO_CLIENT_ID) missing.push('ZOHO_CLIENT_ID');
  if (!env.ZOHO_CLIENT_SECRET) missing.push('ZOHO_CLIENT_SECRET');
  if (!env.ZOHO_REDIRECT_URI) missing.push('ZOHO_REDIRECT_URI');
  if (!env.TOKEN_ENCRYPTION_KEY) missing.push('TOKEN_ENCRYPTION_KEY');
  if (!env.ZOHO_ACCOUNTS_URL) missing.push('ZOHO_ACCOUNTS_URL');
  if (missing.length) {
    console.error(
      'Invalid Zoho People configuration — set all of: ' + missing.join(', ') +
        ' (or leave all Zoho vars empty to disable the integration).',
    );
    process.exit(1);
  }
  const redirectCheck = validateZohoRedirectUri(env.ZOHO_REDIRECT_URI);
  if (!redirectCheck.ok) {
    console.error('Invalid Zoho People configuration:\n  - ZOHO_REDIRECT_URI: ' + redirectCheck.message);
    process.exit(1);
  }
}

const slackPartial =
  Boolean(env.SLACK_CLIENT_ID) ||
  Boolean(env.SLACK_CLIENT_SECRET) ||
  Boolean(env.SLACK_REDIRECT_URI);
if (slackPartial) {
  const missing = [];
  if (!env.SLACK_CLIENT_ID) missing.push('SLACK_CLIENT_ID');
  if (!env.SLACK_CLIENT_SECRET) missing.push('SLACK_CLIENT_SECRET');
  if (!env.TOKEN_ENCRYPTION_KEY) missing.push('TOKEN_ENCRYPTION_KEY');
  if (missing.length) {
    console.error(
      'Invalid Slack configuration — set all of: ' +
        missing.join(', ') +
        ' (or leave all Slack vars empty to disable the integration).',
    );
    process.exit(1);
  }
  if (env.SLACK_REDIRECT_URI) {
    const redirectCheck = validateSlackRedirectUri(env.SLACK_REDIRECT_URI);
    if (!redirectCheck.ok) {
      console.error('Invalid Slack configuration:\n  - SLACK_REDIRECT_URI: ' + redirectCheck.message);
      process.exit(1);
    }
  }
}

export const corsOrigins = () =>
  env.CORS_ORIGINS.split(',')
    .map((o) => o.trim())
    .filter(Boolean);

export const razorpayConfigured = () =>
  Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);

export const razorpayWebhookConfigured = () => Boolean(env.RAZORPAY_WEBHOOK_SECRET);

export const msg91Configured = () =>
  Boolean(env.MSG91_AUTH_KEY && env.MSG91_OTP_TEMPLATE_ID);

/** Never open real SMTP in the Vitest suite (root .env often has credentials). */
export const emailConfigured = () => {
  if (env.NODE_ENV === 'test') return false;
  return Boolean(
    (env.EMAIL_USER && env.EMAIL_PASSWORD) ||
      env.EMAIL_CAPTURE_HOST ||
      env.EMAIL_HOST,
  );
};

export const googleAuthConfigured = () =>
  Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

export const googleCallbackUrl = () => {
  if (env.GOOGLE_CALLBACK_URL) return env.GOOGLE_CALLBACK_URL.replace(/\/$/, '');
  const base = (env.BASE_URL || env.APP_URL).replace(/\/$/, '');
  return base + '/api/v1/auth/google/callback';
};

export const googleClientUrl = () => {
  if (env.CLIENT_URL) return env.CLIENT_URL.replace(/\/$/, '');
  const base = (env.BASE_URL || env.APP_URL).replace(/\/$/, '');
  return base + '/auth/google';
};

export const zohoPeopleConfigured = () =>
  Boolean(env.ZOHO_CLIENT_ID && env.ZOHO_CLIENT_SECRET && env.ZOHO_REDIRECT_URI && env.TOKEN_ENCRYPTION_KEY);

export const mergeConfigured = () => Boolean(env.MERGE_API_KEY);

/**
 * Merge is optional. When MERGE_API_KEY is set, webhook verification and token
 * encryption must also be configured. Production and test refuse to start if
 * they are missing. Development keeps the API up so login still works, and
 * webhooks stay disabled until the keys are set. The error names keys only.
 */
export function validateMergeEnvironment(source = env) {
  const apiKey = String(source?.MERGE_API_KEY || '');
  if (!apiKey) return { enabled: false };
  const missing = [];
  if (!source?.MERGE_WEBHOOK_SECRET) missing.push('MERGE_WEBHOOK_SECRET');
  if (!source?.TOKEN_ENCRYPTION_KEY) missing.push('TOKEN_ENCRYPTION_KEY');
  if (missing.length) {
    const nodeEnv = source?.NODE_ENV || process.env.NODE_ENV;
    if (nodeEnv === 'development') {
      return { enabled: true, environment: 'development', missing };
    }
    throw new Error(`Merge is enabled but missing configuration: ${missing.join(', ')}`);
  }
  return { enabled: true, environment: 'deployment' };
}

export const slackConfigured = () =>
  Boolean(env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET && env.TOKEN_ENCRYPTION_KEY);

/** Prefer explicit SLACK_REDIRECT_URI; otherwise derive from BASE_URL / APP_URL. */
export const slackRedirectUri = () => {
  if (env.SLACK_REDIRECT_URI) {
    const result = validateSlackRedirectUri(env.SLACK_REDIRECT_URI);
    if (!result.ok) throw new Error(result.message);
    return result.value;
  }
  const base = (env.BASE_URL || env.APP_URL || 'http://localhost:8080').replace(/\/$/, '');
  return `${base}${SLACK_CALLBACK_PATH}`;
};

export const zohoAccountsUrl = () =>
  (env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.in').replace(/\/$/, '');

export const zohoRedirectUri = () => {
  const result = validateZohoRedirectUri(env.ZOHO_REDIRECT_URI);
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result.value;
};

export const zohoIntegrationsClientPath = () => '/dashboard/integrations';

export const s3Configured = () =>
  Boolean(env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY && env.AWS_REGION && env.S3_BUCKET_NAME);
