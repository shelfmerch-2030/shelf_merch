import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { resolveTenant, blockDuringImpersonation } from '../../middleware/tenant.middleware.js';
import { platformArea } from '../../middleware/platformAccess.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { writeAudit } from '../../services/audit.service.js';
import {
  DECORATION_METHODS,
  MAX_PRICE_INR,
  MAX_RATE_PER_SQ_IN,
  MAX_SIZE_TIERS,
  PRICING_BASES,
} from './decorationPricing.js';
import { getRateCard, presentRateCard, saveRateCard } from './decorationPricing.service.js';

const price = z.number().finite().min(0).max(MAX_PRICE_INR);

const rateCardSchema = z.object({
  enabled: z.boolean(),
  pricingBasis: z.enum(PRICING_BASES),
  defaultMethod: z.enum(DECORATION_METHODS),
  sizeTiers: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(40),
        maxSqIn: z.number().positive().max(10_000).nullable(),
      }),
    )
    .min(1)
    .max(MAX_SIZE_TIERS),
  methods: z.partialRecord(
    z.enum(DECORATION_METHODS),
    z.object({
      enabled: z.boolean(),
      ratePerSqIn: z.number().finite().min(0).max(MAX_RATE_PER_SQ_IN).optional(),
      minInr: price.optional(),
      prices: z.array(price).max(MAX_SIZE_TIERS),
    }),
  ),
});

// ---- /api/v1/platform/decoration-pricing — super admin rate card ----
export const platformDecorationPricingRouter = Router();
platformDecorationPricingRouter.use(authenticate, resolveTenant);

platformDecorationPricingRouter.get(
  '/',
  platformArea('settings', 'read'),
  asyncHandler(async (_req, res) => {
    res.json(presentRateCard(await getRateCard()));
  }),
);

platformDecorationPricingRouter.put(
  '/',
  platformArea('settings', 'write'),
  blockDuringImpersonation,
  validate({ body: rateCardSchema }),
  asyncHandler(async (req, res) => {
    const before = await getRateCard();
    const after = await saveRateCard(req.body, req.user.userId);
    writeAudit({
      req,
      action: 'decoration_pricing.update',
      entityType: 'PlatformSetting',
      before,
      after,
    });
    res.json(presentRateCard(after));
  }),
);

/** GET /api/v1/catalog/decoration-pricing — read-only, for live estimates in the editor. */
export async function publicRateCardHandler(_req, res) {
  res.set('Cache-Control', 'private, max-age=60');
  res.json(presentRateCard(await getRateCard()));
}
