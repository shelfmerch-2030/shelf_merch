/**
 * Decoration (imprint) pricing — pure functions, no DB.
 *
 * Industry-style rate card: each decorated print location is charged per unit by
 * decoration method × imprint size tier, and location charges add up. Prices are
 * GST-inclusive INR (same convention as CatalogProduct.basePriceInr) and are added
 * on top of the product/variant price.
 *
 * Mirrored in apps/web/src/lib/decorationPricing.ts for live estimates — keep in sync.
 * The server result is authoritative for every charge.
 */
import { CUSTOMIZATION_METHODS } from '../catalog/catalogProduct.model.js';
import { normalizePlaceholder, physicalFrameForView } from '../../lib/printCoords.js';

export const DECORATION_METHODS = CUSTOMIZATION_METHODS;

export const DECORATION_METHOD_LABELS = {
  screen_print: 'Screen print',
  dtf: 'DTF print',
  embroidery: 'Embroidery',
  engraving: 'Laser engraving',
  sublimation: 'Sublimation',
  uv_print: 'UV print',
};

export const MAX_SIZE_TIERS = 8;
export const MAX_PRICE_INR = 100_000;
export const MAX_RATE_PER_SQ_IN = 10_000;

/**
 * How a location is priced:
 * - per_sq_in: rate × printed artwork area, never below the minimum charge. Price
 *   follows the logo size continuously (common for DTF / sublimation / UV).
 * - tiers: one flat price per size band (common for embroidery / screen print quotes).
 */
export const PRICING_BASES = ['per_sq_in', 'tiers'];

/**
 * Starting rate card. Disabled until a super admin reviews and switches it on, so
 * existing prices never change silently. Tier bounds follow common imprint sizes:
 * ≤4×4 in (left-chest logo), ≤8×8 in, ≤12×12 in (full front), larger (oversized).
 */
export const DEFAULT_RATE_CARD = Object.freeze({
  enabled: false,
  pricingBasis: 'per_sq_in',
  defaultMethod: 'dtf',
  sizeTiers: [
    { label: 'Small', maxSqIn: 16 },
    { label: 'Medium', maxSqIn: 64 },
    { label: 'Large', maxSqIn: 144 },
    { label: 'Oversized', maxSqIn: null },
  ],
  methods: {
    dtf: { enabled: true, ratePerSqIn: 2, minInr: 40, prices: [60, 110, 170, 240] },
    screen_print: { enabled: false, ratePerSqIn: 1.5, minInr: 40, prices: [50, 90, 140, 200] },
    embroidery: { enabled: true, ratePerSqIn: 6, minInr: 100, prices: [120, 220, 380, 550] },
    engraving: { enabled: true, ratePerSqIn: 3, minInr: 60, prices: [80, 140, 220, 300] },
    sublimation: { enabled: true, ratePerSqIn: 1.5, minInr: 30, prices: [50, 90, 140, 200] },
    uv_print: { enabled: false, ratePerSqIn: 2.5, minInr: 50, prices: [70, 120, 190, 260] },
  },
});

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const round1 = (n) => Math.round(n * 10) / 10;

function cleanPrice(v) {
  const n = Math.round(num(v));
  return Math.min(MAX_PRICE_INR, Math.max(0, n));
}

function cleanRate(v) {
  return Math.min(MAX_RATE_PER_SQ_IN, Math.max(0, Math.round(num(v) * 100) / 100));
}

/**
 * Coerce any stored/submitted value into a valid rate card: tiers sorted by size,
 * exactly one open-ended last tier, one price per tier for every known method.
 */
export function normalizeRateCard(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawTiers = Array.isArray(src.sizeTiers) && src.sizeTiers.length ? src.sizeTiers : DEFAULT_RATE_CARD.sizeTiers;

  const bounded = [];
  let open = null;
  rawTiers.slice(0, MAX_SIZE_TIERS).forEach((t, index) => {
    const label = String(t?.label ?? '').trim().slice(0, 40);
    const max = t?.maxSqIn == null || t.maxSqIn === '' ? null : num(t.maxSqIn);
    const row = { label, maxSqIn: max != null && max > 0 ? round1(max) : null, index };
    if (row.maxSqIn == null) open = open ?? row;
    else bounded.push(row);
  });
  bounded.sort((a, b) => a.maxSqIn - b.maxSqIn);
  // Drop duplicate bounds — a tier that can never be hit is just confusing.
  const unique = bounded.filter((t, i) => i === 0 || t.maxSqIn !== bounded[i - 1].maxSqIn);
  const ordered = [...unique, open ?? { label: 'Oversized', maxSqIn: null, index: -1 }];
  const sizeTiers = ordered.map((t, i) => ({
    label: t.label || `Tier ${i + 1}`,
    maxSqIn: i === ordered.length - 1 ? null : t.maxSqIn,
  }));

  const srcMethods = src.methods && typeof src.methods === 'object' ? src.methods : DEFAULT_RATE_CARD.methods;
  const methods = {};
  for (const m of DECORATION_METHODS) {
    const row = srcMethods[m] ?? {};
    const prices = Array.isArray(row.prices) ? row.prices : [];
    methods[m] = {
      enabled: row.enabled === true,
      ratePerSqIn: cleanRate(row.ratePerSqIn),
      minInr: cleanPrice(row.minInr),
      // Prices follow their tier through the sort; missing prices become 0.
      prices: ordered.map((t) => cleanPrice(t.index >= 0 ? prices[t.index] : prices[prices.length - 1])),
    };
  }

  const enabledMethods = DECORATION_METHODS.filter((m) => methods[m].enabled);
  const defaultMethod = enabledMethods.includes(src.defaultMethod)
    ? src.defaultMethod
    : enabledMethods[0] || 'dtf';

  // Cards saved before per-sq-in existed keep their tier pricing.
  const pricingBasis = PRICING_BASES.includes(src.pricingBasis) ? src.pricingBasis : 'tiers';

  return { enabled: src.enabled === true, pricingBasis, defaultMethod, sizeTiers, methods };
}

/** Index of the size tier an imprint of `sqIn` square inches falls into. */
export function tierIndexForArea(rateCard, sqIn) {
  const tiers = rateCard.sizeTiers;
  const i = tiers.findIndex((t) => t.maxSqIn != null && sqIn <= t.maxSqIn + 1e-9);
  return i === -1 ? tiers.length - 1 : i;
}

/** Usable print areas with the stable keys the swag editor uses (front, front__1, …). */
export function decorationAreas(product) {
  // Same filter as the web editor's listPrintAreas so stable keys line up.
  const raws = (product?.printAreas || []).filter(
    (raw) => num(raw?.widthIn) > 0 || num(raw?.box?.widthPct) > 0,
  );
  const baseKey = (raw, index) => {
    const key = String(raw?.key || '').trim();
    if (key) return key;
    const slug = String(raw?.label || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    return slug || `area_${index + 1}`;
  };
  return raws.map((raw, index) => {
    const base = baseKey(raw, index);
    const firstDupe = raws.findIndex((r, i) => baseKey(r, i) === base);
    const key = firstDupe === index ? base : `${base}__${index}`;
    const ph = normalizePlaceholder(raw, physicalFrameForView(product.physicalDimensions, raw?.key));
    return {
      key,
      label: String(raw?.label || key),
      widthIn: ph.widthIn,
      heightIn: ph.heightIn,
      methods: Array.isArray(raw?.methods) ? raw.methods.filter(Boolean) : [],
    };
  });
}

/**
 * Methods a customer may choose: every method the super admin switched on in the
 * rate card. Ordered so the catalog's suggestion for the area (else the product)
 * comes first — that is the default when the customer has not picked one.
 */
export function allowedMethods(rateCard, product, area) {
  const enabled = DECORATION_METHODS.filter((m) => rateCard.methods[m]?.enabled);
  if (!enabled.length) return [rateCard.defaultMethod];
  const suggested = [
    ...(area?.methods || []),
    ...(Array.isArray(product?.customizationMethods) ? product.customizationMethods : []),
    rateCard.defaultMethod,
  ].find((m) => enabled.includes(m));
  return suggested ? [suggested, ...enabled.filter((m) => m !== suggested)] : enabled;
}

/** The method actually charged: the requested one when offered, else the suggested default. */
export function resolveMethod(rateCard, product, area, requested) {
  const allowed = allowedMethods(rateCard, product, area);
  return allowed.includes(requested) ? requested : allowed[0];
}

/**
 * Printed artwork size for a placement, clamped to its print area (artwork outside
 * the area is not printed). Width comes from the explicit artwork size, else from
 * the placement's share of the area; height falls back to a square imprint.
 */
export function placementPrintSize(area, placement = {}) {
  if (placement.validatedSize) {
    return { widthIn: round1(placement.artWidthIn), heightIn: round1(placement.artHeightIn) };
  }
  const maxW = num(area?.widthIn);
  const maxH = num(area?.heightIn);
  let w = num(placement.artWidthIn);
  if (!(w > 0)) w = num(placement.printWPct) > 0 ? (num(placement.printWPct) / 100) * maxW : maxW;
  let h = num(placement.artHeightIn);
  if (!(h > 0)) h = w;
  return {
    widthIn: round1(Math.min(Math.max(w, 0), maxW || w)),
    heightIn: round1(Math.min(Math.max(h, 0), maxH || h)),
  };
}

/** Per-unit price of one location for a method — 0 when the method is switched off. */
export function methodPrice(rateCard, method, sqIn, tierIndex = tierIndexForArea(rateCard, sqIn)) {
  const row = rateCard.methods[method];
  if (!row?.enabled) return 0;
  if (rateCard.pricingBasis === 'per_sq_in') {
    return cleanPrice(Math.max(row.minInr, row.ratePerSqIn * sqIn));
  }
  return cleanPrice(row.prices[tierIndex]);
}

/** Price one print location. */
export function quoteLocation(rateCard, product, area, placement = {}) {
  const method = resolveMethod(rateCard, product, area, placement.method);
  const { widthIn, heightIn } = placementPrintSize(area, placement);
  const sqIn = round1(widthIn * heightIn);
  const tierIndex = tierIndexForArea(rateCard, sqIn);
  return {
    key: area.key,
    label: area.label,
    method,
    methodLabel: DECORATION_METHOD_LABELS[method] || method,
    widthIn,
    heightIn,
    sqIn,
    tierIndex,
    tierLabel: rateCard.pricingBasis === 'per_sq_in' ? `${sqIn} sq in` : rateCard.sizeTiers[tierIndex]?.label || '',
    priceInr: rateCard.enabled ? methodPrice(rateCard, method, sqIn, tierIndex) : 0,
  };
}

/**
 * Which print areas of a saved design carry artwork. Per-area artwork wins; a
 * legacy design that only has the collection-wide logo is one location (its
 * primary placement) — mirrors resolveProductArtworkLayers in the web app.
 */
export function decoratedPlacements(ref, collectionArtworkUrl = '') {
  const placements = Array.isArray(ref?.placements) ? ref.placements.filter((p) => p && p.key) : [];
  const own = placements.filter((p) => p.artworkUrl);
  if (own.length) return own;
  if (ref?.inheritArtwork === false || !collectionArtworkUrl) return [];
  if (placements.length) return [placements[0]];
  return ref?.placement ? [{ ...ref.placement, key: '' }] : [{ key: '' }];
}

/**
 * Decoration quote for one branded product (collection × catalog product).
 * @returns {{ enabled: boolean, totalInr: number, lines: object[] }}
 */
export function quoteDesign(rateCard, product, ref, collectionArtworkUrl = '') {
  const areas = decorationAreas(product);
  if (!areas.length) return { enabled: rateCard.enabled, totalInr: 0, lines: [] };
  const byKey = new Map(areas.map((a) => [a.key, a]));
  const lines = [];
  const seen = new Set();
  const list = decoratedPlacements(ref, collectionArtworkUrl);
  for (const pl of list) {
    // Unknown keys only fall back to the first area for single-location legacy designs.
    const area = byKey.get(pl.key) ?? (list.length === 1 ? areas[0] : null);
    if (!area || seen.has(area.key)) continue;
    seen.add(area.key);
    lines.push(quoteLocation(rateCard, product, area, pl));
  }
  return {
    enabled: rateCard.enabled,
    totalInr: lines.reduce((sum, l) => sum + l.priceInr, 0),
    lines,
  };
}
