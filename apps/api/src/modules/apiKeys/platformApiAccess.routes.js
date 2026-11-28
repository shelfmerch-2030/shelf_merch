import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { NotFoundError } from '../../utils/errors.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { resolveTenant } from '../../middleware/tenant.middleware.js';
import { platformArea } from '../../middleware/platformAccess.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { writeAudit } from '../../services/audit.service.js';
import { objectId } from '../users/users.validation.js';
import { Order } from '../orders/order.model.js';
import { Tenant } from '../tenants/tenant.model.js';
import { API_KEY_MODES, API_KEY_SCOPES, ApiKey } from './apiKey.model.js';
import { createApiKey, listApiKeys, revokeApiKey } from './apiKeys.service.js';
import { requestStatsByKey } from './apiRequestLog.service.js';
import { WebhookEndpoint } from '../webhooks/webhook.models.js';
import { listEndpoints } from '../webhooks/webhooks.service.js';
import { ImportedProduct } from '../catalogSync/catalogSync.models.js';

/**
 * /api/v1/platform/api-access — ShelfMerch staff view of a tenant's public-API
 * access. Reading is open to platform roles; revoking/disabling is a
 * tenant-level security action, so it needs the tenants write area.
 */
export const platformApiAccessRouter = Router();
platformApiAccessRouter.use(authenticate, resolveTenant);

platformApiAccessRouter.get(
  '/',
  platformArea('tenants', 'read'),
  validate({ query: z.object({ tenantId: objectId }) }),
  asyncHandler(async (req, res) => {
    const tenantId = req.query.tenantId;
    const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
    const [keys, endpoints, orders30d, importedProducts, stats] = await Promise.all([
      listApiKeys({ tenantId, includeRevoked: true }),
      listEndpoints({ tenantId }),
      Order.countDocuments({ tenantId, source: 'api', testMode: false, createdAt: { $gte: since } }),
      ImportedProduct.countDocuments({ tenantId, removedAt: null }),
      requestStatsByKey({ tenantId }),
    ]);
    // requestStats: per key over the last 24 hours (requests, 4xx, 5xx, error rate %, p95 ms).
    res.json({ keys, endpoints, liveApiOrdersLast30Days: orders30d, importedProducts, requestStats: stats.byKey });
  }),
);

// Ops-issued key (e.g. onboarding a client without a dashboard login). The token is shown once and audited.
platformApiAccessRouter.post(
  '/keys',
  platformArea('tenants', 'write'),
  validate({
    body: z.object({
      tenantId: objectId,
      name: z.string().trim().min(1).max(80),
      mode: z.enum(API_KEY_MODES),
      scopes: z.array(z.enum(API_KEY_SCOPES)).min(1).optional(),
      expiresAt: z.coerce.date().refine((d) => d > new Date(), 'Expiry must be in the future').optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const tenant = await Tenant.findOne({ _id: req.body.tenantId }).select('status').lean();
    if (!tenant) throw new NotFoundError('Tenant not found');
    const { tenantId, ...rest } = req.body;
    const result = await createApiKey({ tenantId, userId: req.user.userId, ...rest });
    writeAudit({ req, tenantId, action: 'api_key.create_by_platform', entityType: 'ApiKey', entityId: result.apiKey.id, after: { name: result.apiKey.name, mode: result.apiKey.mode, scopes: result.apiKey.scopes } });
    res.set('Cache-Control', 'no-store');
    res.status(201).json(result);
  }),
);

platformApiAccessRouter.post(
  '/keys/:id/revoke',
  platformArea('tenants', 'write'),
  validate({ params: z.object({ id: objectId }) }),
  asyncHandler(async (req, res) => {
    const key = await ApiKey.findOne({ _id: req.params.id }).setOptions({ skipTenantGuard: true }).select('tenantId').lean();
    if (!key) throw new NotFoundError('API key not found');
    const result = await revokeApiKey({ tenantId: key.tenantId, apiKeyId: req.params.id, userId: req.user.userId });
    writeAudit({ req, tenantId: key.tenantId, action: 'api_key.revoke_by_platform', entityType: 'ApiKey', entityId: result.id });
    res.json(result);
  }),
);

platformApiAccessRouter.post(
  '/webhooks/:id/disable',
  platformArea('tenants', 'write'),
  validate({ params: z.object({ id: objectId }) }),
  asyncHandler(async (req, res) => {
    const ep = await WebhookEndpoint.findOne({ _id: req.params.id }).setOptions({ skipTenantGuard: true });
    if (!ep) throw new NotFoundError('Webhook endpoint not found');
    await WebhookEndpoint.updateOne(
      { _id: ep._id, tenantId: ep.tenantId },
      { $set: { enabled: false, disabledAt: new Date(), disabledReason: 'Disabled by ShelfMerch support' } },
    );
    writeAudit({ req, tenantId: ep.tenantId, action: 'webhook_endpoint.disable_by_platform', entityType: 'WebhookEndpoint', entityId: String(ep._id) });
    res.json({ disabled: true });
  }),
);
