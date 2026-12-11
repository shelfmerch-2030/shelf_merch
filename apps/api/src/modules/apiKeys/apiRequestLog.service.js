import mongoose from 'mongoose';
import { logger } from '../../config/logger.js';
import { tenantScopePlugin } from '../../plugins/tenantScope.plugin.js';

/**
 * Public API request log: one row per authenticated request (method, path, status, duration, error code).
 * No bodies, query strings or headers are stored. Kept 30 days. Powers Settings → Developers → Request logs,
 * the per-key stats ShelfMerch staff see, and the 5xx spike alert.
 */

export const REQUEST_LOG_RETENTION_SEC = 30 * 24 * 60 * 60;

const apiRequestLogSchema = new mongoose.Schema(
  {
    apiKeyId: { type: mongoose.Schema.Types.ObjectId, ref: 'ApiKey', required: true },
    mode: { type: String, enum: ['live', 'test'], required: true },
    requestId: { type: String, default: null },
    method: { type: String, required: true },
    path: { type: String, required: true },
    status: { type: Number, required: true },
    durationMs: { type: Number, required: true },
    errorCode: { type: String, default: null },
    ip: { type: String, default: null },
    source: { type: String, enum: ['api', 'playground'], default: 'api' },
    createdAt: { type: Date, default: Date.now, expires: REQUEST_LOG_RETENTION_SEC },
  },
  { versionKey: false },
);
apiRequestLogSchema.plugin(tenantScopePlugin);
apiRequestLogSchema.index({ tenantId: 1, _id: -1 });
apiRequestLogSchema.index({ tenantId: 1, apiKeyId: 1, createdAt: -1 });
export const ApiRequestLog = mongoose.models.ApiRequestLog || mongoose.model('ApiRequestLog', apiRequestLogSchema);

/**
 * Router middleware (mount before apiKeyAuth so time spent authenticating counts). Writes after the
 * response is sent; requests that never authenticated have no tenant and are not logged here.
 */
export function logApiRequests(req, res, next) {
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const key = req.apiKey ?? req.apiKeyRejected;
    if (!key) return;
    const durationMs = Math.round(Number(process.hrtime.bigint() - started) / 1e5) / 10;
    ApiRequestLog.create({
      tenantId: key.tenantId,
      apiKeyId: key._id,
      mode: key.mode,
      requestId: req.requestId ?? null,
      method: req.method,
      path: `${req.baseUrl}${req.path}`.slice(0, 300),
      status: res.statusCode,
      durationMs,
      errorCode: res.locals.publicErrorCode ?? null,
      ip: req.ip ?? null,
      source: req.playground ? 'playground' : 'api',
    }).catch((err) => logger.warn({ err: err?.message }, 'API request log write failed'));
  });
  next();
}

const serialize = (r) => ({
  id: String(r._id),
  apiKeyId: String(r.apiKeyId),
  mode: r.mode,
  requestId: r.requestId,
  method: r.method,
  path: r.path,
  status: r.status,
  durationMs: r.durationMs,
  errorCode: r.errorCode,
  ip: r.ip,
  source: r.source ?? 'api',
  createdAt: r.createdAt,
});

/** Newest first, cursor = last id. `status`: all | errors (≥400). */
export async function listRequestLogs({ tenantId, apiKeyId, status = 'all', cursor, limit = 50 }) {
  const filter = { tenantId };
  if (apiKeyId) filter.apiKeyId = apiKeyId;
  if (status === 'errors') filter.status = { $gte: 400 };
  if (cursor && mongoose.isValidObjectId(cursor)) filter._id = { $lt: new mongoose.Types.ObjectId(String(cursor)) };
  const n = Math.min(100, Math.max(1, Number(limit) || 50));
  const rows = await ApiRequestLog.find(filter).sort({ _id: -1 }).limit(n + 1).lean();
  const page = rows.slice(0, n);
  return { items: page.map(serialize), nextCursor: rows.length > n ? String(page[page.length - 1]._id) : null };
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

/** Per-key request stats since `since`: requests, 4xx, 5xx, error rate and p95 latency. */
export async function requestStatsByKey({ tenantId, since = new Date(Date.now() - 24 * 3600 * 1000), cap = 50_000 }) {
  const rows = await ApiRequestLog.find({ tenantId, createdAt: { $gte: since } })
    .select('apiKeyId status durationMs')
    .sort({ _id: -1 })
    .limit(cap)
    .lean();
  const byKey = new Map();
  for (const r of rows) {
    const k = String(r.apiKeyId);
    if (!byKey.has(k)) byKey.set(k, { requests: 0, clientErrors: 0, serverErrors: 0, durations: [] });
    const s = byKey.get(k);
    s.requests += 1;
    if (r.status >= 500) s.serverErrors += 1;
    else if (r.status >= 400) s.clientErrors += 1;
    s.durations.push(r.durationMs);
  }
  const out = {};
  for (const [k, s] of byKey) {
    s.durations.sort((a, b) => a - b);
    out[k] = {
      requests: s.requests,
      clientErrors: s.clientErrors,
      serverErrors: s.serverErrors,
      errorRate: Math.round(((s.clientErrors + s.serverErrors) / s.requests) * 1000) / 10,
      p95Ms: percentile(s.durations, 95),
    };
  }
  return { since, byKey: out };
}

/** All tenants: 5xx responses in the window. → { total, serverErrors } */
export async function serverErrorRate({ since }) {
  const [total, serverErrors] = await Promise.all([
    ApiRequestLog.countDocuments({ createdAt: { $gte: since } }).setOptions({ skipTenantGuard: true }),
    ApiRequestLog.countDocuments({ createdAt: { $gte: since }, status: { $gte: 500 } }).setOptions({ skipTenantGuard: true }),
  ]);
  return { total, serverErrors };
}
