import http from 'node:http';
import { ApiError, NotFoundError } from '../../utils/errors.js';
import { logger } from '../../config/logger.js';
import { ApiKey } from './apiKey.model.js';
import { PLAYGROUND_HEADER, signPlaygroundAssertion } from './playgroundAssertion.js';

/**
 * API playground proxy (Settings → Developers → API playground).
 *
 * The dashboard never sees a key secret. It names one of the workspace's keys; this service calls the real
 * public API over a private loopback listener with a signed one-request assertion (playgroundAssertion.js),
 * so the call goes through the same auth, scopes, validation, idempotency, rate limits and request log as a
 * client integration. Test keys may call anything; live keys are read-only here.
 */

export const PUBLIC_BASE = '/api/public/v1';
const READ_METHODS = new Set(['GET', 'HEAD']);
const TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const PATH_RE = /^\/[A-Za-z0-9\-._~%/]*$/;
/** Response headers worth showing a developer. */
const SHOWN_HEADERS = [
  'content-type',
  'x-request-id',
  'shelfmerch-version',
  'idempotent-replay',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'retry-after',
  'deprecation',
  'link',
  'location',
  'www-authenticate',
];

let loopback = null;

/** Lazily starts a private listener for the app on 127.0.0.1 (random port). One per process. */
function loopbackPort(app) {
  if (!loopback) {
    loopback = new Promise((resolve, reject) => {
      const server = http.createServer(app);
      server.on('error', (err) => {
        loopback = null;
        reject(err);
      });
      server.listen(0, '127.0.0.1', () => {
        server.unref();
        resolve({ server, port: server.address().port });
      });
    });
  }
  return loopback.then((l) => l.port);
}

/** For tests and graceful shutdown. */
export async function closePlaygroundLoopback() {
  const current = loopback;
  loopback = null;
  if (!current) return;
  const { server } = await current.catch(() => ({}));
  if (server) await new Promise((r) => server.close(() => r()));
}

function buildPath(path, query) {
  if (typeof path !== 'string' || !PATH_RE.test(path) || path.includes('//') || /(^|\/)\.\.?(\/|$)/.test(path)) {
    throw new ApiError(422, 'Path must look like /orders/ord_123 — no query string, "..", or "//"', 'PLAYGROUND_BAD_PATH');
  }
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) {
    for (const item of Array.isArray(v) ? v : [v]) {
      if (item === undefined || item === null || item === '') continue;
      params.append(k, String(item));
    }
  }
  const qs = params.toString();
  return `${PUBLIC_BASE}${path}${qs ? `?${qs}` : ''}`;
}

async function readCapped(response) {
  const reader = response.body?.getReader();
  if (!reader) return { text: '', truncated: false };
  const chunks = [];
  let size = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
  }
  return { text: Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8'), truncated };
}

/**
 * Runs one public API request as `apiKeyId` on behalf of a signed-in admin.
 * Returns { status, durationMs, headers, body | text, truncated, request } — the proxied status is data,
 * not this endpoint's status.
 */
export async function runPlaygroundRequest({ app, tenantId, userId, apiKeyId, method, path, query, body, idempotencyKey, file }) {
  const key = await ApiKey.findOne({ _id: apiKeyId, tenantId }).select('mode revokedAt').lean();
  if (!key) throw new NotFoundError('API key not found');
  const verb = String(method).toUpperCase();
  if (key.mode === 'live' && !READ_METHODS.has(verb)) {
    throw new ApiError(403, 'Live keys are read-only in the playground — use a test key to create or change data', 'PLAYGROUND_LIVE_READ_ONLY');
  }

  const port = await loopbackPort(app);
  const target = new URL(buildPath(path, query), `http://127.0.0.1:${port}`);
  const signedUrl = `${target.pathname}${target.search}`;

  const headers = {
    accept: 'application/json',
    [PLAYGROUND_HEADER]: signPlaygroundAssertion({ apiKeyId: String(apiKeyId), userId: String(userId), method: verb, url: signedUrl }),
  };
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;

  let payload;
  if (file) {
    const form = new FormData();
    form.append('file', new Blob([file.buffer], { type: file.mimetype || 'application/octet-stream' }), file.originalname || 'upload');
    payload = form;
  } else if (body !== undefined && body !== null && !READ_METHODS.has(verb)) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  const started = process.hrtime.bigint();
  let response;
  try {
    response = await fetch(target, { method: verb, headers, body: payload, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    logger.warn({ err: err?.message }, 'API playground request failed');
    throw new ApiError(502, err?.name === 'TimeoutError' ? 'The API did not answer within 30 seconds' : 'Could not reach the API', 'PLAYGROUND_UPSTREAM_FAILED');
  }
  const { text, truncated } = verb === 'HEAD' ? { text: '', truncated: false } : await readCapped(response);
  const durationMs = Math.round(Number(process.hrtime.bigint() - started) / 1e5) / 10;

  const shown = {};
  for (const name of SHOWN_HEADERS) {
    const value = response.headers.get(name);
    if (value !== null) shown[name] = value;
  }

  let json;
  if (!truncated && /json/i.test(response.headers.get('content-type') ?? '') && text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }

  return {
    status: response.status,
    statusText: response.statusText,
    durationMs,
    headers: shown,
    ...(json !== undefined ? { body: json } : { text }),
    truncated,
    request: { method: verb, url: signedUrl, mode: key.mode, ...(idempotencyKey ? { idempotencyKey } : {}) },
  };
}
