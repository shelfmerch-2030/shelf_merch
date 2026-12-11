import mongoose from 'mongoose';
import { CatalogProduct } from '../catalog/catalogProduct.model.js';
import { getRateCardWithMeta } from '../decorationPricing/decorationPricing.service.js';
import {
  DECORATION_METHODS,
  DECORATION_METHOD_LABELS,
  allowedMethods,
  quoteLocation,
} from '../decorationPricing/decorationPricing.js';
import { priceFor } from '../../services/pricing.service.js';
import { PublicApiError } from './publicApi.errors.js';
import { publicPrintAreas } from './printAreas.js';

/**
 * Design pricing for API clients — what ShelfMerch charges per unit for a catalog product decorated
 * with a given design, without placing an order. Uses the same rate card and engine as order lines
 * (decoration.js), so a quote matches the order placed with the same print_areas.
 *
 *   unit price = variant price (else product price) + Σ decoration per print area
 *   decoration = method × printed size (rate card), GST-inclusive, whole rupees
 */

const FIT_TOLERANCE_IN = 0.05;
const round2 = (n) => Math.round(n * 100) / 100;
const iso = (d) => (d ? new Date(d).toISOString() : null);

/** GET /decoration-pricing — the live rate card, for clients that build their own calculator. */
export async function getPublicRateCard() {
  const { rateCard, updatedAt } = await getRateCardWithMeta();
  return {
    object: 'decoration_rate_card',
    enabled: rateCard.enabled,
    currency: 'INR',
    tax_inclusive: true,
    pricing_basis: rateCard.pricingBasis,
    default_method: rateCard.defaultMethod,
    size_tiers: rateCard.sizeTiers.map((t) => ({ label: t.label, max_sq_in: t.maxSqIn })),
    methods: DECORATION_METHODS.map((m) => {
      const row = rateCard.methods[m];
      return {
        method: m,
        label: DECORATION_METHOD_LABELS[m] || m,
        enabled: row.enabled,
        rate_per_sq_in: row.ratePerSqIn,
        min_price: row.minInr,
        tier_prices: row.prices,
      };
    }),
    updated_at: iso(updatedAt),
  };
}

async function loadProduct(id) {
  // An id, the product SKU, or one of its variant SKUs (what clients often store as 'the vendor SKU').
  const filter = mongoose.isValidObjectId(id) ? { _id: id } : { $or: [{ sku: String(id) }, { 'variants.sku': String(id) }] };
  const product = await CatalogProduct.findOne({ ...filter, status: 'active' })
    .select('sku name basePriceInr printAreas physicalDimensions dpi customizationMethods variants status')
    .lean();
  if (!product) throw new PublicApiError(404, 'product_not_found', `No active catalog product "${id}"`, { param: 'product_id' });
  return product;
}

function invalid(details) {
  return new PublicApiError(422, 'validation_failed', details.length === 1 ? details[0].message : `${details.length} problems with this quote`, {
    param: details[0].param,
    details,
  });
}

/**
 * POST /pricing/quote
 * body: { product_id, variant_id?, quantity?, print_areas?: [{ area, method?, width_in, height_in }] }
 */
export async function quoteDesignPrice({ body }) {
  const [product, { rateCard, updatedAt }] = await Promise.all([loadProduct(body.product_id), getRateCardWithMeta()]);
  const quantity = body.quantity ?? 1;

  let variants = (product.variants ?? []).filter((v) => v.enabled !== false);
  if (body.variant_id) {
    const v = (product.variants ?? []).find((x) => String(x._id) === String(body.variant_id));
    if (!v || v.enabled === false) {
      throw invalid([{ param: 'variant_id', code: 'variant_not_found', message: `${product.name} has no available variant ${body.variant_id}` }]);
    }
    variants = [v];
  }

  const areas = publicPrintAreas(product);
  const details = [];
  const used = new Set();
  const lines = [];
  (body.print_areas ?? []).forEach((req, j) => {
    const param = `print_areas[${j}]`;
    const wanted = String(req.area).trim().toLowerCase();
    const area = areas.find((a) => a.key.toLowerCase() === wanted);
    if (!area) {
      details.push({
        param: `${param}.area`,
        code: 'print_area_not_found',
        message: areas.length
          ? `${product.name} has no print area "${req.area}" (available: ${areas.map((a) => a.key).join(', ')})`
          : `${product.name} has no print areas — it is sold blank`,
      });
      return;
    }
    if (used.has(area.key)) {
      details.push({ param: `${param}.area`, code: 'duplicate_print_area', message: `Print area "${area.key}" is listed twice` });
      return;
    }
    used.add(area.key);
    const widthIn = Number(req.width_in);
    const heightIn = Number(req.height_in);
    // Same rule orders apply: artwork that doesn't fit the area is rejected, not silently resized.
    if (widthIn > area.widthIn + FIT_TOLERANCE_IN || heightIn > area.heightIn + FIT_TOLERANCE_IN) {
      details.push({
        param,
        code: 'artwork_out_of_bounds',
        message: `A ${widthIn}×${heightIn} in print does not fit the ${area.label} area (${area.widthIn}×${area.heightIn} in)`,
      });
      return;
    }
    const allowed = allowedMethods(rateCard, product, area);
    if (req.method && rateCard.enabled && !allowed.includes(req.method)) {
      details.push({
        param: `${param}.method`,
        code: 'decoration_method_unavailable',
        message: `${DECORATION_METHOD_LABELS[req.method] || req.method} is not offered for ${product.name} (${area.label}) — use ${allowed.map((m) => DECORATION_METHOD_LABELS[m] || m).join(', ')}`,
      });
      return;
    }
    const q = quoteLocation(rateCard, product, area, { method: req.method, artWidthIn: widthIn, artHeightIn: heightIn });
    lines.push({
      area: q.key,
      label: q.label,
      method: q.method,
      method_label: q.methodLabel,
      width_in: q.widthIn,
      height_in: q.heightIn,
      sq_in: q.sqIn,
      size_tier: rateCard.pricingBasis === 'tiers' ? q.tierLabel : null,
      price: q.priceInr,
      available_methods: allowed,
    });
  });
  if (details.length) throw invalid(details);

  const decorationPrice = lines.reduce((sum, l) => sum + l.price, 0);
  const priced = variants.map((v) => {
    const base = priceFor({ product, variant: v });
    return {
      id: String(v._id),
      sku: v.sku || product.sku,
      size: v.size || null,
      color: v.color || null,
      base_price: base,
      decoration_price: decorationPrice,
      unit_price: base + decorationPrice,
    };
  });
  const basePrice = body.variant_id ? priced[0].base_price : product.basePriceInr;
  const unitPrice = basePrice + decorationPrice;

  return {
    object: 'price_quote',
    product_id: String(product._id),
    sku: product.sku,
    name: product.name,
    currency: 'INR',
    tax_inclusive: true,
    quantity,
    base_price: basePrice,
    decoration_price: decorationPrice,
    unit_price: unitPrice,
    line_total: round2(unitPrice * quantity),
    decoration: lines,
    variants: priced,
    decoration_enabled: rateCard.enabled,
    rate_card_updated_at: iso(updatedAt),
    // Every print area, so a client can offer the ones not in the design yet.
    print_areas: areas.map((a) => ({ key: a.key, label: a.label, width_in: a.widthIn, height_in: a.heightIn, available_methods: allowedMethods(rateCard, product, a) })),
  };
}
