import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { NotFoundError } from '../../utils/errors.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { blockDuringImpersonation, requireTenantContext, resolveTenant } from '../../middleware/tenant.middleware.js';
import { tenantArea } from '../../middleware/tenantAccess.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { writeAudit } from '../../services/audit.service.js';
import { objectId } from '../users/users.validation.js';
import { CatalogProduct } from '../catalog/catalogProduct.model.js';
import { SkuMapping } from '../orderSources/skuMapping.model.js';
import { API_KEY_MODES, API_KEY_SCOPES, MAX_ALLOWED_IPS } from './apiKey.model.js';
import { createApiKey, listApiKeys, parseIpRange, revokeApiKey, rollApiKey, updateApiKey } from './apiKeys.service.js';
import { listRequestLogs } from './apiRequestLog.service.js';
import { runPlaygroundRequest } from './apiPlayground.service.js';
import { buildOpenApi } from '../publicApi/openapi.js';
import { rateLimit } from '../../middleware/rateLimit.middleware.js';
import { uploader } from '../../middleware/upload.middleware.js';
import * as webhooks from '../webhooks/webhooks.service.js';
import { WEBHOOK_EVENT_TYPES } from '../webhooks/webhooks.constants.js';
import { listImports } from '../catalogSync/catalogImport.service.js';
import { ImportedProduct } from '../catalogSync/catalogSync.models.js';

/**
 * /api/v1/developers — a tenant's self-serve API access: keys, webhook
 * endpoints and the tenant-wide SKU mappings the public Orders API resolves
 * against. Company admins only (even listing keys is sensitive).
 */
export const developersRouter = Router();
developersRouter.use(authenticate, resolveTenant, requireTenantContext, tenantArea('settings', 'write'));

// Catalog imports made through the public API (read-only here; imports happen over the API).
developersRouter.get(
  '/catalog-imports',
  asyncHandler(async (req, res) => {
    const [imports, importedCount] = await Promise.all([
      listImports({ tenantId: req.tenantId, query: { limit: 10 } }),
      ImportedProduct.countDocuments({ tenantId: req.tenantId, removedAt: null }),
    ]);
    res.json({ importedCount, imports: imports.data });
  }),
);

developersRouter.get(
  '/overview',
  asyncHandler(async (_req, res) => {
    const base = String(env.APP_URL || '').replace(/\/+$/, '');
    res.json({ apiBaseUrl: `${base}/api/public/v1`, docsUrl: `${base}/docs/api`, scopes: API_KEY_SCOPES });
  }),
);

const allowedIps = z
  .array(z.string().trim().max(60).refine((v) => Boolean(parseIpRange(v)), 'Must be an IP address or CIDR range, e.g. 203.0.113.7 or 203.0.113.0/24'))
  .max(MAX_ALLOWED_IPS);

developersRouter.get(
  '/keys',
  validate({ query: z.object({ includeRevoked: z.enum(['true', 'false']).optional() }) }),
  asyncHandler(async (req, res) => {
    res.json({ items: await listApiKeys({ tenantId: req.tenantId, includeRevoked: req.query.includeRevoked === 'true' }) });
  }),
);

developersRouter.post(
  '/keys',
  blockDuringImpersonation,
  validate({
    body: z.object({
      name: z.string().trim().min(1).max(80),
      mode: z.enum(API_KEY_MODES),
      scopes: z.array(z.enum(API_KEY_SCOPES)).min(1).optional(),
      expiresAt: z.coerce.date().refine((d) => d > new Date(), 'Expiry must be in the future').optional(),
      allowedIps: allowedIps.optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await createApiKey({ tenantId: req.tenantId, userId: req.user.userId, ...req.body });
    writeAudit({ req, action: 'api_key.create', entityType: 'ApiKey', entityId: result.apiKey.id, after: { name: result.apiKey.name, mode: result.apiKey.mode, scopes: result.apiKey.scopes, expiresAt: result.apiKey.expiresAt, allowedIps: result.apiKey.allowedIps } });
    // `token` is returned exactly once.
    res.status(201).json(result);
  }),
);

developersRouter.patch(
  '/keys/:id',
  validate({
    params: z.object({ id: objectId }),
    body: z.object({ name: z.string().trim().min(1).max(80).optional(), allowedIps: allowedIps.optional() }),
  }),
  asyncHandler(async (req, res) => {
    const apiKey = await updateApiKey({ tenantId: req.tenantId, apiKeyId: req.params.id, patch: req.body });
    writeAudit({ req, action: 'api_key.update', entityType: 'ApiKey', entityId: apiKey.id, after: req.body });
    res.json(apiKey);
  }),
);

// Roll: new secret, same settings; the old key keeps working for overlapHours so you can deploy without downtime.
developersRouter.post(
  '/keys/:id/roll',
  blockDuringImpersonation,
  validate({
    params: z.object({ id: objectId }),
    body: z.object({ overlapHours: z.coerce.number().int().min(0).max(168).default(24) }).optional().default({ overlapHours: 24 }),
  }),
  asyncHandler(async (req, res) => {
    const result = await rollApiKey({ tenantId: req.tenantId, apiKeyId: req.params.id, overlapHours: req.body.overlapHours, userId: req.user.userId });
    writeAudit({ req, action: 'api_key.roll', entityType: 'ApiKey', entityId: result.apiKey.id, after: { rolledFrom: result.previous.id, overlapHours: req.body.overlapHours } });
    // `token` is returned exactly once.
    res.status(201).json(result);
  }),
);

// Public API request log (30 days): method, path, status, duration, error code — never bodies.
developersRouter.get(
  '/request-logs',
  validate({
    query: z.object({
      status: z.enum(['all', 'errors']).optional(),
      apiKeyId: objectId.optional(),
      cursor: objectId.optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    res.json(await listRequestLogs({ tenantId: req.tenantId, apiKeyId: req.query.apiKeyId, status: req.query.status, cursor: req.query.cursor, limit: req.query.limit }));
  }),
);

developersRouter.delete(
  '/keys/:id',
  validate({ params: z.object({ id: objectId }) }),
  asyncHandler(async (req, res) => {
    const apiKey = await revokeApiKey({ tenantId: req.tenantId, apiKeyId: req.params.id, userId: req.user.userId });
    writeAudit({ req, action: 'api_key.revoke', entityType: 'ApiKey', entityId: apiKey.id, after: { name: apiKey.name } });
    res.json(apiKey);
  }),
);

// ---- API playground: run real public API calls with one of this workspace's keys (no secret leaves the server) ----

const playgroundUpload = uploader({
  allow: { mimes: new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'application/pdf', 'application/octet-stream']), exts: new Set(['.png', '.jpg', '.jpeg', '.webp', '.pdf']) },
  maxSizeMb: 25,
});
const jsonField = (schema) => z.preprocess((v) => {
  if (typeof v !== 'string') return v;
  if (v === '') return undefined;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}, schema);

// The public contract, served through the dashboard API so the playground needs no cross-origin call.
developersRouter.get(
  '/playground/spec',
  asyncHandler(async (_req, res) => {
    const base = String(env.APP_URL || '').replace(/\/+$/, '');
    res.json(buildOpenApi(`${base}/api/public/v1`));
  }),
);

developersRouter.post(
  '/playground/request',
  rateLimit([{ prefix: 'api-playground:user', limit: 60, windowSec: 60, key: (req) => String(req.user.userId) }]),
  (req, res, next) => (req.is('multipart/form-data') ? playgroundUpload.single('file')(req, res, next) : next()),
  validate({
    body: z.object({
      apiKeyId: objectId,
      method: z.enum(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']),
      path: z.string().trim().min(1).max(500),
      query: jsonField(z.record(z.string().max(60), z.union([z.string().max(500), z.number(), z.boolean(), z.array(z.string().max(500)).max(20)])).optional()),
      body: jsonField(z.unknown().optional()),
      idempotencyKey: z.string().trim().max(255).optional(),
    }),
  }),
  (req, res, next) => (req.body.method === 'GET' ? next() : blockDuringImpersonation(req, res, next)),
  asyncHandler(async (req, res) => {
    const result = await runPlaygroundRequest({ app: req.app, tenantId: req.tenantId, userId: req.user.userId, file: req.file, ...req.body });
    if (req.body.method !== 'GET') {
      writeAudit({ req, action: 'api_playground.request', entityType: 'ApiKey', entityId: req.body.apiKeyId, after: { method: req.body.method, path: req.body.path, status: result.status } });
    }
    res.set('Cache-Control', 'no-store');
    res.json(result);
  }),
);

// ---- webhook endpoints ----

const endpointId = z.object({ id: objectId });
const eventsField = z.array(z.enum(WEBHOOK_EVENT_TYPES)).max(WEBHOOK_EVENT_TYPES.length);
const webhookUrl = z.string().trim().url().max(2000);

developersRouter.get(
  '/webhooks',
  asyncHandler(async (req, res) => {
    res.json({ items: await webhooks.listEndpoints({ tenantId: req.tenantId }), eventTypes: WEBHOOK_EVENT_TYPES });
  }),
);

developersRouter.post(
  '/webhooks',
  blockDuringImpersonation,
  validate({
    body: z.object({
      url: webhookUrl,
      mode: z.enum(['live', 'test']),
      events: eventsField.optional(),
      description: z.string().trim().max(200).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await webhooks.createEndpoint({ tenantId: req.tenantId, userId: req.user.userId, ...req.body });
    writeAudit({ req, action: 'webhook_endpoint.create', entityType: 'WebhookEndpoint', entityId: result.endpoint.id, after: { url: req.body.url, mode: req.body.mode } });
    res.status(201).json(result);
  }),
);

developersRouter.patch(
  '/webhooks/:id',
  validate({
    params: endpointId,
    body: z.object({
      url: webhookUrl.optional(),
      events: eventsField.optional(),
      description: z.string().trim().max(200).optional(),
      enabled: z.boolean().optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const endpoint = await webhooks.updateEndpoint({ tenantId: req.tenantId, id: req.params.id, patch: req.body });
    writeAudit({ req, action: 'webhook_endpoint.update', entityType: 'WebhookEndpoint', entityId: endpoint.id, after: req.body });
    res.json(endpoint);
  }),
);

developersRouter.delete(
  '/webhooks/:id',
  validate({ params: endpointId }),
  asyncHandler(async (req, res) => {
    const result = await webhooks.deleteEndpoint({ tenantId: req.tenantId, id: req.params.id });
    writeAudit({ req, action: 'webhook_endpoint.delete', entityType: 'WebhookEndpoint', entityId: req.params.id });
    res.json(result);
  }),
);

developersRouter.post(
  '/webhooks/:id/reveal-secret',
  blockDuringImpersonation,
  validate({ params: endpointId }),
  asyncHandler(async (req, res) => {
    writeAudit({ req, action: 'webhook_endpoint.secret_revealed', entityType: 'WebhookEndpoint', entityId: req.params.id });
    res.set('Cache-Control', 'no-store');
    res.json(await webhooks.revealSecret({ tenantId: req.tenantId, id: req.params.id }));
  }),
);

developersRouter.post(
  '/webhooks/:id/rotate-secret',
  blockDuringImpersonation,
  validate({ params: endpointId }),
  asyncHandler(async (req, res) => {
    writeAudit({ req, action: 'webhook_endpoint.secret_rotated', entityType: 'WebhookEndpoint', entityId: req.params.id });
    res.set('Cache-Control', 'no-store');
    res.json(await webhooks.rotateSecret({ tenantId: req.tenantId, id: req.params.id }));
  }),
);

developersRouter.post(
  '/webhooks/:id/test',
  validate({ params: endpointId }),
  asyncHandler(async (req, res) => {
    res.json(await webhooks.sendTestEvent({ tenantId: req.tenantId, id: req.params.id }));
  }),
);

developersRouter.get(
  '/webhooks/:id/deliveries',
  validate({
    params: endpointId,
    query: z.object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(25),
    }),
  }),
  asyncHandler(async (req, res) => {
    res.json(await webhooks.listDeliveries({ tenantId: req.tenantId, endpointId: req.params.id, page: req.query.page, limit: req.query.limit }));
  }),
);

developersRouter.get(
  '/webhook-deliveries/:id',
  validate({ params: endpointId }),
  asyncHandler(async (req, res) => {
    res.json(await webhooks.getDeliveryPayload({ tenantId: req.tenantId, deliveryId: req.params.id }));
  }),
);

developersRouter.post(
  '/webhook-deliveries/:id/resend',
  validate({ params: endpointId }),
  asyncHandler(async (req, res) => {
    res.json(await webhooks.resendDelivery({ tenantId: req.tenantId, deliveryId: req.params.id }));
  }),
);

// ---- tenant-wide SKU mappings (client SKU → ShelfMerch product) ----

const optionalMockupUrl = z.union([
  z.string().trim().url().max(2000).refine((url) => url.startsWith('https://'), 'Mockup URL must use HTTPS'),
  z.literal(''),
]).optional();

developersRouter.get(
  '/sku-mappings',
  asyncHandler(async (req, res) => {
    const rows = await SkuMapping.find({ tenantId: req.tenantId, connectionId: null }).sort({ externalSku: 1 }).lean();
    const ids = [...new Set(rows.map((r) => String(r.catalogProductId)))];
    const products = ids.length ? await CatalogProduct.find({ _id: { $in: ids } }).select('name sku').lean() : [];
    const byId = Object.fromEntries(products.map((p) => [String(p._id), p]));
    res.json({
      items: rows.map((r) => ({
        ...r,
        product: byId[String(r.catalogProductId)] ? { name: byId[String(r.catalogProductId)].name, sku: byId[String(r.catalogProductId)].sku } : null,
      })),
    });
  }),
);

developersRouter.put(
  '/sku-mappings',
  validate({
    body: z.object({
      externalSku: z.string().trim().min(1).max(120),
      catalogProductId: objectId,
      variant: z.object({ size: z.string().max(60).optional(), color: z.string().max(60).optional() }).optional(),
      artworkUrl: z.union([z.string().url().max(2000), z.literal('')]).optional(),
      mockupUrl: optionalMockupUrl,
      mockupBackUrl: optionalMockupUrl,
    }),
  }),
  asyncHandler(async (req, res) => {
    const product = await CatalogProduct.findOne({ _id: req.body.catalogProductId, status: 'active' }).select('_id').lean();
    if (!product) throw new NotFoundError('Catalog product not found');
    // Tenants cannot set their own price; unitPriceInr stays platform-controlled.
    const row = await SkuMapping.findOneAndUpdate(
      { tenantId: req.tenantId, connectionId: null, externalSku: req.body.externalSku },
      {
        $set: {
          catalogProductId: req.body.catalogProductId,
          variant: { size: req.body.variant?.size ?? '', color: req.body.variant?.color ?? '' },
          artworkUrl: req.body.artworkUrl ?? '',
          ...(req.body.mockupUrl !== undefined ? { mockupUrl: req.body.mockupUrl } : {}),
          ...(req.body.mockupBackUrl !== undefined ? { mockupBackUrl: req.body.mockupBackUrl } : {}),
        },
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    ).lean();
    writeAudit({ req, action: 'sku_mapping.upsert', entityType: 'SkuMapping', entityId: String(row._id), after: { externalSku: row.externalSku } });
    res.json(row);
  }),
);

developersRouter.delete(
  '/sku-mappings/:id',
  validate({ params: z.object({ id: objectId }) }),
  asyncHandler(async (req, res) => {
    const r = await SkuMapping.deleteOne({ _id: req.params.id, tenantId: req.tenantId, connectionId: null });
    if (!r.deletedCount) throw new NotFoundError('SKU mapping not found');
    res.json({ deleted: true });
  }),
);
