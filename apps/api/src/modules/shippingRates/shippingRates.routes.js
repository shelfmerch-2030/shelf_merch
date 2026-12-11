import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { resolveTenant, blockDuringImpersonation } from '../../middleware/tenant.middleware.js';
import { platformArea } from '../../middleware/platformAccess.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { writeAudit } from '../../services/audit.service.js';
import { MAX_MARKUP_PCT, MAX_SHIPPING_PRICE_INR, MAX_WEIGHT_GRAMS, SHIPPING_SOURCES, SHIPPING_ZONES, normalizeShippingRateCard, quoteShipping, withMarkup } from './shippingRates.js';
import { fetchDelhiveryShippingCost } from '../../services/delhivery.service.js';
import { getShippingRateCard, presentShippingRateCard, saveShippingRateCard } from './shippingRates.service.js';

const price = z.number().finite().min(0).max(MAX_SHIPPING_PRICE_INR);
const rate = z.object({ firstInr: price, additionalInr: price });
const weight = (min) => z.number().int().min(min).max(MAX_WEIGHT_GRAMS);

const rateCardFields = z.object({
  enabled: z.boolean(),
  source: z.enum(SHIPPING_SOURCES).default('rate_card'),
  markupPct: z.number().finite().min(0).max(MAX_MARKUP_PCT).default(0),
  markupInr: price.default(0),
  originPincode: z.union([z.string().trim().regex(/^[1-9]\d{5}$/, 'Must be a 6-digit Indian PIN code'), z.literal('')]),
  firstSlabGrams: weight(1),
  additionalSlabGrams: weight(1),
  defaultWeightGrams: weight(1),
  packagingGrams: weight(0),
  freeAboveInr: price.nullable(),
  expressEnabled: z.boolean(),
  zones: z.object(Object.fromEntries(SHIPPING_ZONES.map((zn) => [zn, z.object({ standard: rate, express: rate })]))),
});
const rateCardSchema = rateCardFields.refine((c) => !c.enabled || c.originPincode, { message: 'Set the dispatch PIN code before switching shipping charges on', path: ['originPincode'] });

// ---- /api/v1/platform/shipping-rates — shipping rate card for API orders ----
export const platformShippingRatesRouter = Router();
platformShippingRatesRouter.use(authenticate, resolveTenant);

platformShippingRatesRouter.get(
  '/',
  platformArea('settings', 'read'),
  asyncHandler(async (_req, res) => {
    res.json(presentShippingRateCard(await getShippingRateCard()));
  }),
);

platformShippingRatesRouter.put(
  '/',
  platformArea('settings', 'write'),
  blockDuringImpersonation,
  validate({ body: rateCardSchema }),
  asyncHandler(async (req, res) => {
    const before = await getShippingRateCard();
    const after = await saveShippingRateCard(req.body, req.user.userId);
    writeAudit({ req, action: 'shipping_rates.update', entityType: 'PlatformSetting', before, after });
    res.json(presentShippingRateCard(after));
  }),
);

// Try the card being edited (unsaved) on a pincode and weight.
platformShippingRatesRouter.post(
  '/preview',
  platformArea('settings', 'read'),
  validate({
    body: z.object({
      card: rateCardFields.extend({ enabled: z.boolean().optional() }),
      pincode: z.string().trim().max(12),
      weightGrams: weight(0),
      method: z.enum(['standard', 'express']).default('standard'),
      subtotalInr: price.default(0),
    }),
  }),
  asyncHandler(async (req, res) => {
    const { card, pincode, weightGrams, method, subtotalInr } = req.body;
    const rateCard = normalizeShippingRateCard({ ...card, enabled: true });
    const table = quoteShipping(rateCard, { pincode, method, weightGrams, subtotalInr });
    if (rateCard.source !== 'delhivery' || table.free) return res.json({ ...table, source: 'rate_card' });
    const cost = await fetchDelhiveryShippingCost({ originPin: rateCard.originPincode, destPin: pincode, grams: table.weightGrams, express: method === 'express' });
    if (cost == null) return res.json({ ...table, source: 'rate_card', delhiveryUnavailable: true });
    res.json({ ...table, amountInr: withMarkup(rateCard, cost), source: 'delhivery', delhiveryCostInr: cost });
  }),
);
