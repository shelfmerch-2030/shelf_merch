import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { validate } from '../../middleware/validate.middleware.js';
import { idempotency } from '../../middleware/idempotency.middleware.js';
import { rateLimit } from '../../middleware/rateLimit.middleware.js';
import { apiKeyAuth, requireApiScope } from '../apiKeys/apiKeyAuth.middleware.js';
import { publicApiErrorHandler, publicNotFound } from './publicApi.errors.js';
import { PUBLIC_ORDER_STATUSES } from './publicOrder.serializer.js';
import * as orders from './publicOrders.service.js';
import { listApiProducts } from './publicProducts.service.js';
import * as skuMappings from './publicSkuMappings.service.js';
import * as catalog from './publicCatalog.service.js';
import * as pricing from './publicPricing.service.js';
import * as apiFiles from './apiFiles.service.js';
import { uploader } from '../../middleware/upload.middleware.js';
import * as catalogImports from '../catalogSync/catalogImport.service.js';
import { writeAudit } from '../../services/audit.service.js';
import { buildOpenApi } from './openapi.js';
import * as events from './publicEvents.service.js';
import { redactCustomer } from './customerRedaction.service.js';
import { logApiRequests } from '../apiKeys/apiRequestLog.service.js';
import { CURRENT_API_VERSION } from '../apiKeys/apiKey.model.js';
import { DECORATION_METHODS } from '../decorationPricing/decorationPricing.js';
import { webhookHealth } from '../../services/opsWatch.service.js';

/**
 * ShelfMerch public API v1 — /api/public/v1
 * Clients authenticate with `Authorization: Bearer smk_live_…` / `smk_test_…`.
 * Breaking changes go to /v2; v1 only gets additive changes.
 */
export const publicApiRouter = Router();

publicApiRouter.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('ShelfMerch-Api-Version', '1');
  next();
});

// The contract itself is public (no key needed) so clients can generate SDKs / import into Postman.
publicApiRouter.get('/openapi.json', (req, res) => {
  const origin = String(env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  res.set('Cache-Control', 'public, max-age=300');
  res.json(buildOpenApi(`${origin}/api/public/v1`));
});

// Public status for status pages and client health checks (no key needed, no internals exposed).
publicApiRouter.get(
  '/status',
  asyncHandler(async (_req, res) => {
    let webhooks = 'operational';
    try {
      const h = await webhookHealth();
      if (h.overdueDeliveries > 0 || h.worker === 'down') webhooks = 'degraded';
    } catch {
      webhooks = 'unknown';
    }
    res.set('Cache-Control', 'public, max-age=30');
    res.json({
      object: 'status',
      status: webhooks === 'operational' ? 'operational' : 'degraded',
      components: { api: 'operational', webhooks },
      checked_at: new Date().toISOString(),
    });
  }),
);

publicApiRouter.use(logApiRequests);
publicApiRouter.use(apiKeyAuth);
publicApiRouter.use((req, res, next) => {
  res.set('ShelfMerch-Version', req.apiKey.apiVersion || CURRENT_API_VERSION);
  next();
});
publicApiRouter.use(
  rateLimit([
    // Per key: generous for normal checkout traffic, protects production from runaway loops.
    { prefix: 'public-api:key', limit: 120, windowSec: 60, key: (req) => String(req.apiKey._id), critical: true },
  ]),
);

const str = (max) => z.string().trim().min(1).max(max);
/** Pagination: `cursor` = next_cursor of the previous page. `starting_after` is a deprecated alias. */
const cursorParam = z.string().trim().min(1).max(300).optional();
const objectIdStr = z.string().regex(/^[a-f\d]{24}$/i, 'must be a catalog product id');
const optStr = (max) => z.string().trim().max(max).optional();
const orderId = z.object({ id: z.string().trim().min(1).max(40) });
const metadata = z
  .record(z.string().max(40), z.union([z.string().max(500), z.number(), z.boolean(), z.null()]))
  .refine((m) => Object.keys(m).length <= 20, 'metadata can have at most 20 keys');

const address = {
  name: str(120),
  phone: str(20),
  line1: str(200),
  line2: optStr(200),
  city: str(80),
  state: str(80),
  pincode: str(12),
  country: optStr(56),
};

const orderLine = z
      .object({
        // Exactly one of: sku (yours, a listing id or a ShelfMerch SKU), product_id (+ size/color), variant_id.
        sku: str(120).optional(),
        // Your own line reference, echoed back on the order (e.g. your cart line id).
        reference: optStr(100),
        product_id: z.string().regex(/^[a-f\d]{24}$/i, 'product_id must be a catalog product id').optional(),
        variant_id: z.string().regex(/^[a-f\d]{24}$/i, 'variant_id must be a catalog variant id').optional(),
        quantity: z.number().int().min(1).max(10000),
        size: optStr(40),
        color: optStr(40),
        mockup_url: skuMappings.mockupUrlInput.optional(),
        mockup_back_url: skuMappings.mockupUrlInput.optional(),
        artwork_url: z.string().trim().url().max(2000).refine((u) => u.startsWith('https://'), 'artwork_url must be https').optional(),
        // Decoration method (dtf, embroidery, …); per print area it can be set in print_areas[].method.
        method: z.enum(DECORATION_METHODS).optional(),
        // Exact artwork size/position per print area, in inches relative to the area's top-left corner.
        print_areas: z
          .array(
            z
              .object({
                area: str(60),
                // The artwork: a direct https URL, or a file registered with POST /files.
                artwork_url: z.string().trim().url().max(2000).refine((u) => u.startsWith('https://'), 'artwork_url must be https').optional(),
                file_id: z.string().regex(/^[a-f\d]{24}$/i, 'file_id must be a file id').optional(),
                rotation_deg: z.number().min(-180).max(180).optional(),
                method: z.enum(DECORATION_METHODS).optional(),
                width_in: z.number().positive().max(100),
                height_in: z.number().positive().max(100).optional(),
                left_in: z.number().min(-100).max(100).optional(),
                top_in: z.number().min(-100).max(100).optional(),
              })
              .strict()
              .refine((a) => Boolean(a.rotation_deg) || (a.left_in ?? 0) >= 0, { message: 'Negative left_in requires rotation', path: ['left_in'] })
              .refine((a) => Boolean(a.rotation_deg) || (a.top_in ?? 0) >= 0, { message: 'Negative top_in requires rotation', path: ['top_in'] })
              .refine((a) => Boolean(a.artwork_url) !== Boolean(a.file_id), { message: 'Send exactly one of artwork_url or file_id', path: ['artwork_url'] }),
          )
          .min(1)
          .max(10)
          .optional(),
      })
      .refine((i) => [i.sku, i.product_id, i.variant_id].filter(Boolean).length === 1, {
        message: 'Send exactly one of sku, product_id or variant_id',
        path: ['sku'],
      })
      .refine((i) => !(i.artwork_url && i.print_areas), {
        message: 'Send artwork per print area in print_areas[].artwork_url, not artwork_url as well',
        path: ['artwork_url'],
      });
const orderLines = z.array(orderLine).min(1).max(100);

const createOrderBody = z.object({
  external_id: z.string().trim().min(1).max(100).regex(/^[\w.:#/-]+$/, 'Use letters, digits and . _ : # / -'),
  customer: z.object({ name: optStr(120), email: z.string().trim().email().max(200).optional(), phone: optStr(20) }).optional(),
  shipping_address: z.object(address),
  items: orderLines,
  // standard (surface) or express (air) courier service.
  shipping_method: z.enum(['standard', 'express']).optional(),
  notes: optStr(1000),
  metadata: metadata.optional(),
});

/** Same as create, without external_id: nothing is stored. */
const quoteOrderBody = createOrderBody.omit({ external_id: true, notes: true, metadata: true }).extend({
  external_id: optStr(100),
  notes: optStr(1000),
  metadata: metadata.optional(),
});

const updateOrderBody = z
  .object({
    customer: z.object({ name: optStr(120), email: z.string().trim().email().max(200).optional(), phone: optStr(20) }).optional(),
    shipping_address: z.object(Object.fromEntries(Object.entries(address).map(([k, v]) => [k, v.optional()]))).optional(),
    notes: optStr(1000).nullable(),
    metadata: metadata.nullable().optional(),
    // Replaces all lines (only while received); validated like a new order.
    items: orderLines.optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'Send at least one field to update');

// ---- products ----
publicApiRouter.get(
  '/products',
  requireApiScope('products:read'),
  validate({
    query: z.object({
      type: z.enum(['listing', 'mapped', 'catalog']).optional(),
      cursor: cursorParam,
      page: z.coerce.number().int().min(1).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
    }),
  }),
  asyncHandler(async (req, res) => {
    if (req.query.type === 'catalog') {
      // Superseded by GET /catalog/products (same products, stable ids, sync support).
      res.set('Deprecation', 'true');
      res.set('Link', '</api/public/v1/catalog/products>; rel="successor-version"');
    }
    res.json(await listApiProducts({ apiKey: req.apiKey, query: req.query }));
  }),
);

// ---- catalog (import ShelfMerch's catalog into the client's platform and keep it in sync) ----
publicApiRouter.get(
  '/catalog/products',
  requireApiScope('catalog:read'),
  validate({
    query: z.object({
      limit: z.coerce.number().int().min(1).max(250).default(100),
      cursor: cursorParam,
      starting_after: cursorParam,
      updated_since: z.coerce.date().optional(),
      status: z.enum(['active', 'discontinued', 'all']).optional(),
      category: optStr(120),
      ids: optStr(2600),
      imported: z.enum(['true', 'false']).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const importedIds = req.query.imported === 'true' ? await catalogImports.importedIdsFor(req.tenantId) : null;
    res.json(await catalog.listCatalogProducts({ query: req.query, importedIds }));
  }),
);


publicApiRouter.post(
  '/catalog/imports',
  requireApiScope('catalog:import'),
  idempotency({ recover: true, matchRequest: true }),
  validate({
    body: z
      .object({
        all: z.literal(true).optional(),
        product_ids: z.array(z.string().trim().min(1).max(40)).min(1).max(catalogImports.MAX_IMPORT_IDS).optional(),
        category: optStr(120),
      })
      .strict()
      .refine((b) => Boolean(b.all) !== Boolean(b.product_ids), 'Send either "all": true or "product_ids"')
      .refine((b) => !b.category || b.all, { message: 'category can only be combined with "all": true', path: ['category'] }),
  }),
  asyncHandler(async (req, res) => {
    const result = await catalogImports.runImport({ apiKey: req.apiKey, body: req.body });
    writeAudit({ req, action: 'catalog.import', entityType: 'CatalogImport', entityId: result.id, after: { via: 'public_api', apiKeyId: req.user.apiKeyId, ...result.summary } });
    res.status(201).json(result);
  }),
);

publicApiRouter.get(
  '/catalog/imports',
  requireApiScope('catalog:read'),
  validate({ query: z.object({ limit: z.coerce.number().int().min(1).max(100).default(20), cursor: cursorParam, starting_after: cursorParam }) }),
  asyncHandler(async (req, res) => res.json(await catalogImports.listImports({ tenantId: req.tenantId, query: req.query }))),
);

publicApiRouter.get(
  '/catalog/imports/:id',
  requireApiScope('catalog:read'),
  validate({ params: z.object({ id: str(40) }) }),
  asyncHandler(async (req, res) => res.json(await catalogImports.getImport({ tenantId: req.tenantId, id: req.params.id }))),
);

publicApiRouter.get(
  '/catalog/imports/:id/items',
  requireApiScope('catalog:read'),
  validate({
    params: z.object({ id: str(40) }),
    query: z.object({
      result: z.string().regex(/^(imported|updated|skipped|failed)(,(imported|updated|skipped|failed))*$/).optional(),
      limit: z.coerce.number().int().min(1).max(1000).default(100),
      cursor: cursorParam,
      starting_after: cursorParam,
    }),
  }),
  asyncHandler(async (req, res) => res.json(await catalogImports.listImportItems({ tenantId: req.tenantId, id: req.params.id, query: req.query }))),
);

publicApiRouter.get(
  '/catalog/imported',
  requireApiScope('catalog:read'),
  validate({ query: z.object({ limit: z.coerce.number().int().min(1).max(1000).default(100), cursor: cursorParam, starting_after: cursorParam }) }),
  asyncHandler(async (req, res) => res.json(await catalogImports.listImported({ tenantId: req.tenantId, query: req.query }))),
);

publicApiRouter.delete(
  '/catalog/imported/:product_id',
  requireApiScope('catalog:import'),
  validate({ params: z.object({ product_id: objectIdStr }) }),
  asyncHandler(async (req, res) => res.json(await catalogImports.removeImported({ tenantId: req.tenantId, productId: req.params.product_id }))),
);

publicApiRouter.get(
  '/catalog/products/:id',
  requireApiScope('catalog:read'),
  validate({ params: z.object({ id: str(120) }) }),
  asyncHandler(async (req, res) => res.json(await catalog.getCatalogProduct({ id: req.params.id }))),
);

publicApiRouter.get(
  '/catalog/categories',
  requireApiScope('catalog:read'),
  asyncHandler(async (req, res) => res.json(await catalog.listCatalogCategories())),
);

// ---- SKU mappings (the client's SKUs → ShelfMerch products; shared by test and live keys) ----
const skuParams = z.object({ sku: skuMappings.skuParam });

publicApiRouter.get(
  '/sku-mappings',
  requireApiScope('sku_mappings:read'),
  validate({
    query: z.object({
      cursor: cursorParam,
      starting_after: cursorParam,
      limit: z.coerce.number().int().min(1).max(100).default(50),
    }),
  }),
  asyncHandler(async (req, res) => res.json(await skuMappings.listSkuMappings({ tenantId: req.tenantId, query: req.query }))),
);

// Declared before /:sku so "bulk" is never read as a SKU.
publicApiRouter.post(
  '/sku-mappings/bulk',
  requireApiScope('sku_mappings:write'),
  idempotency({ recover: true, matchRequest: true }),
  validate({
    body: z.object({
      mappings: z.array(z.record(z.string(), z.unknown())).min(1).max(skuMappings.BULK_MAX),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await skuMappings.bulkSkuMappings({ tenantId: req.tenantId, rows: req.body.mappings });
    writeAudit({ req, action: 'sku_mapping.bulk_upsert', entityType: 'SkuMapping', after: { via: 'public_api', apiKeyId: req.user.apiKeyId, ...result.summary } });
    res.json(result);
  }),
);

publicApiRouter.get(
  '/sku-mappings/:sku',
  requireApiScope('sku_mappings:read'),
  validate({ params: skuParams }),
  asyncHandler(async (req, res) => res.json(await skuMappings.getSkuMapping({ tenantId: req.tenantId, sku: req.params.sku }))),
);

publicApiRouter.put(
  '/sku-mappings/:sku',
  requireApiScope('sku_mappings:write'),
  validate({ params: skuParams, body: skuMappings.mappingInput }),
  asyncHandler(async (req, res) => {
    const { result, mapping } = await skuMappings.putSkuMapping({ tenantId: req.tenantId, sku: req.params.sku, body: req.body });
    if (result !== 'unchanged') {
      writeAudit({ req, action: 'sku_mapping.upsert', entityType: 'SkuMapping', entityId: mapping.sku, after: { via: 'public_api', apiKeyId: req.user.apiKeyId, result, catalog_sku: mapping.catalog_sku } });
    }
    res.status(result === 'created' ? 201 : 200).json(mapping);
  }),
);

publicApiRouter.delete(
  '/sku-mappings/:sku',
  requireApiScope('sku_mappings:write'),
  validate({ params: skuParams }),
  asyncHandler(async (req, res) => {
    const out = await skuMappings.deleteSkuMapping({ tenantId: req.tenantId, sku: req.params.sku });
    writeAudit({ req, action: 'sku_mapping.delete', entityType: 'SkuMapping', entityId: out.sku, after: { via: 'public_api', apiKeyId: req.user.apiKeyId } });
    res.json(out);
  }),
);

// ---- files (register print files once; reference them as print_areas[].file_id) ----
const fileUpload = uploader({
  allow: { mimes: new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'application/pdf', 'application/octet-stream']), exts: new Set(['.png', '.jpg', '.jpeg', '.webp', '.pdf']) },
  maxSizeMb: 25,
});

publicApiRouter.post(
  '/files',
  requireApiScope('orders:write'),
  fileUpload.single('file'),
  asyncHandler(async (req, res) => {
    if (req.file) return res.status(201).json(await apiFiles.createUploadedFile({ apiKey: req.apiKey, file: req.file }));
    const body = z
      .object({ url: z.string().trim().url().max(2000).refine((u) => u.startsWith('https://'), 'url must be https'), filename: optStr(200) })
      .safeParse(req.body ?? {});
    if (!body.success) {
      throw new PublicApiError(400, 'validation_failed', 'Upload a file (multipart field "file") or send {"url": "https://…"}', { param: 'file' });
    }
    res.status(201).json(await apiFiles.createFileFromUrl({ apiKey: req.apiKey, url: body.data.url, filename: body.data.filename }));
  }),
);

publicApiRouter.get(
  '/files/:id',
  requireApiScope('orders:read'),
  validate({ params: z.object({ id: str(40) }) }),
  asyncHandler(async (req, res) => res.json(await apiFiles.getFile({ apiKey: req.apiKey, id: req.params.id }))),
);

publicApiRouter.post(
  '/artwork/preview',
  requireApiScope('orders:write'),
  validate({ body: z.object({ items: orderLines.refine((items) => items.every((item) => item.print_areas?.length), {
    message: 'Send at least one print area on each line',
  }) }).strict() }),
  asyncHandler(async (req, res) => res.json(await orders.previewArtwork({ apiKey: req.apiKey, body: req.body }))),
);

// ---- pricing (what ShelfMerch charges for a decorated product, before ordering) ----
publicApiRouter.get(
  '/decoration-pricing',
  requireApiScope('catalog:read'),
  asyncHandler(async (req, res) => res.json(await pricing.getPublicRateCard())),
);

const pricingQuoteBody = z
  .object({
    // Catalog product id (or its SKU) from GET /catalog/products.
    product_id: str(120),
    // Price one variant; omit to price every available variant.
    variant_id: z.string().regex(/^[a-f\d]{24}$/i, 'variant_id must be a catalog variant id').optional(),
    quantity: z.number().int().min(1).max(10000).optional(),
    // The design: printed artwork size and method per print area. Omit for a blank product.
    print_areas: z
      .array(
        z
          .object({
            area: str(60),
            method: z.enum(DECORATION_METHODS).optional(),
            width_in: z.number().positive().max(100),
            height_in: z.number().positive().max(100),
            rotation_deg: z.number().min(-180).max(180).optional(),
          })
          .strict(),
      )
      .max(10)
      .optional(),
  })
  .strict();

publicApiRouter.post(
  '/pricing/quote',
  requireApiScope('catalog:read'),
  validate({ body: pricingQuoteBody }),
  asyncHandler(async (req, res) => res.json(await pricing.quoteDesignPrice({ body: req.body }))),
);

// ---- shipping ----
publicApiRouter.post(
  '/shipping/validate-address',
  requireApiScope('orders:read'),
  validate({ body: z.object({ pincode: str(12), city: optStr(80), state: optStr(80), country: optStr(56) }) }),
  asyncHandler(async (req, res) => res.json(await orders.validateAddress(req.body))),
);

// ---- orders ----
publicApiRouter.post(
  '/orders',
  requireApiScope('orders:write'),
  idempotency({ required: true, recover: true, matchRequest: true }),
  validate({ body: createOrderBody }),
  asyncHandler(async (req, res) => res.status(201).json(await orders.createApiOrder({ apiKey: req.apiKey, body: req.body }))),
);

publicApiRouter.post(
  '/orders/quote',
  requireApiScope('orders:write'),
  validate({ body: quoteOrderBody }),
  asyncHandler(async (req, res) => res.json(await orders.quoteApiOrder({ apiKey: req.apiKey, body: req.body }))),
);

publicApiRouter.post(
  '/orders/bulk',
  requireApiScope('orders:write'),
  idempotency({ recover: true, matchRequest: true }),
  validate({ body: z.object({ orders: z.array(createOrderBody).min(1).max(orders.BULK_ORDERS_MAX) }) }),
  asyncHandler(async (req, res) => res.json(await orders.bulkCreateApiOrders({ apiKey: req.apiKey, orders: req.body.orders }))),
);

publicApiRouter.get(
  '/orders',
  requireApiScope('orders:read'),
  validate({
    query: z.object({
      status: z.enum(PUBLIC_ORDER_STATUSES).optional(),
      external_id: optStr(100),
      number: optStr(40),
      customer_email: optStr(200),
      sku: optStr(120),
      created_from: z.coerce.date().optional(),
      created_to: z.coerce.date().optional(),
      updated_since: z.coerce.date().optional(),
      cursor: cursorParam,
      starting_after: cursorParam,
      limit: z.coerce.number().int().min(1).max(100).default(20),
    }),
  }),
  asyncHandler(async (req, res) => res.json(await orders.listApiOrders({ apiKey: req.apiKey, query: req.query }))),
);

publicApiRouter.get(
  '/orders/:id',
  requireApiScope('orders:read'),
  validate({ params: orderId }),
  asyncHandler(async (req, res) => res.json(await orders.getApiOrder({ apiKey: req.apiKey, id: req.params.id }))),
);

publicApiRouter.patch(
  '/orders/:id',
  requireApiScope('orders:write'),
  idempotency({ recover: true, matchRequest: true }),
  validate({ params: orderId, body: updateOrderBody }),
  asyncHandler(async (req, res) => res.json(await orders.updateApiOrder({ apiKey: req.apiKey, id: req.params.id, body: req.body }))),
);

publicApiRouter.post(
  '/orders/:id/cancel',
  requireApiScope('orders:write'),
  idempotency({ recover: true, matchRequest: true }),
  validate({ params: orderId, body: z.object({ reason: optStr(500) }).optional().default({}) }),
  asyncHandler(async (req, res) =>
    res.json(await orders.cancelApiOrder({ apiKey: req.apiKey, id: req.params.id, reason: req.body?.reason })),
  ),
);

publicApiRouter.post(
  '/orders/:id/items/:item_id/cancel',
  requireApiScope('orders:write'),
  idempotency({ recover: true, matchRequest: true }),
  validate({
    params: orderId.extend({ item_id: z.string().regex(/^[a-f\d]{24}$/i, 'item_id must be an order line id') }),
    body: z.object({ reason: optStr(500) }).optional().default({}),
  }),
  asyncHandler(async (req, res) =>
    res.json(await orders.cancelApiOrderItem({ apiKey: req.apiKey, id: req.params.id, itemId: req.params.item_id, reason: req.body?.reason })),
  ),
);

publicApiRouter.post(
  '/orders/:id/issues',
  requireApiScope('orders:write'),
  idempotency({ recover: true, matchRequest: true }),
  validate({
    params: orderId,
    body: z.object({
      type: z.enum(['damaged', 'wrong_item', 'print_quality', 'missing_item', 'not_delivered', 'other']),
      description: str(2000),
      photo_urls: z.array(z.string().trim().url().max(2000).refine((u) => u.startsWith('https://'), 'photo_urls must be https')).max(5).optional(),
    }),
  }),
  asyncHandler(async (req, res) => res.status(201).json(await orders.reportApiOrderIssue({ apiKey: req.apiKey, id: req.params.id, body: req.body }))),
);

publicApiRouter.post(
  '/orders/:id/simulate',
  requireApiScope('orders:write'),
  validate({ params: orderId, body: z.object({ status: z.enum(['in_production', 'shipped', 'delivered']) }) }),
  asyncHandler(async (req, res) =>
    res.json(await orders.simulateApiOrder({ apiKey: req.apiKey, id: req.params.id, status: req.body.status })),
  ),
);

// ---- events (catch up on webhooks) ----
publicApiRouter.get(
  '/events',
  validate({
    query: z.object({
      limit: z.coerce.number().int().min(1).max(100).optional(),
      cursor: cursorParam,
      type: z.string().trim().max(60).optional(),
      created_from: z.coerce.date().optional(),
      created_to: z.coerce.date().optional(),
    }),
  }),
  asyncHandler(async (req, res) => res.json(await events.listEvents({ apiKey: req.apiKey, query: req.query }))),
);

publicApiRouter.get(
  '/events/:id',
  validate({ params: z.object({ id: str(60) }) }),
  asyncHandler(async (req, res) => res.json(await events.getEvent({ apiKey: req.apiKey, id: req.params.id }))),
);

// ---- data protection ----
publicApiRouter.post(
  '/customers/redact',
  requireApiScope('orders:write'),
  validate({ body: z.object({ email: z.string().trim().email().max(200) }) }),
  asyncHandler(async (req, res) => res.json(await redactCustomer({ apiKey: req.apiKey, email: req.body.email, req }))),
);

publicApiRouter.use(publicNotFound);
publicApiRouter.use(publicApiErrorHandler);
