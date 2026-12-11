/**
 * Shipping rate card: the price ShelfMerch charges a client to ship an order, known before the order is
 * placed (POST /orders/quote) and charged on the order itself. Pure functions; storage lives in
 * shippingRates.service.js.
 *
 * Price = zone × shipping method × chargeable weight:
 *   - Zone comes from the destination PIN code relative to the dispatch PIN code (see zoneFor).
 *   - Weight = Σ product weight × quantity + packaging, rounded up to the slab size.
 *   - First slab price + each additional slab's price. Orders at or above `freeAboveInr` ship free
 *     (standard only).
 * All prices are GST-inclusive (18%).
 */

export const SHIPPING_ZONES = ['local', 'regional', 'metro', 'rest_of_india', 'special'];
export const SHIPPING_ZONE_LABELS = {
  local: 'Same city',
  regional: 'Same state / region',
  metro: 'Metro cities',
  rest_of_india: 'Rest of India',
  special: 'North-East, J&K, islands',
};
export const SHIPPING_METHODS = ['standard', 'express'];
/** Where the price comes from: our own zone × weight table, or Delhivery's live cost plus a markup. */
export const SHIPPING_SOURCES = ['rate_card', 'delhivery'];
export const MAX_MARKUP_PCT = 500;
export const SHIPPING_GST_RATE = 18;
export const MAX_SHIPPING_PRICE_INR = 100_000;
export const MAX_WEIGHT_GRAMS = 100_000;

/** Starting card. Off until a ShelfMerch admin reviews it, so clients' totals never change silently. */
export const DEFAULT_SHIPPING_RATE_CARD = Object.freeze({
  enabled: false,
  source: 'rate_card',
  /** Delhivery source: cost × (1 + markupPct/100) + markupInr. The rate card is the fallback. */
  markupPct: 0,
  markupInr: 0,
  originPincode: '',
  firstSlabGrams: 500,
  additionalSlabGrams: 500,
  defaultWeightGrams: 300,
  packagingGrams: 100,
  freeAboveInr: null,
  expressEnabled: true,
  zones: {
    local: { standard: { firstInr: 40, additionalInr: 30 }, express: { firstInr: 60, additionalInr: 45 } },
    regional: { standard: { firstInr: 50, additionalInr: 40 }, express: { firstInr: 75, additionalInr: 60 } },
    metro: { standard: { firstInr: 65, additionalInr: 55 }, express: { firstInr: 95, additionalInr: 80 } },
    rest_of_india: { standard: { firstInr: 80, additionalInr: 70 }, express: { firstInr: 120, additionalInr: 100 } },
    special: { standard: { firstInr: 110, additionalInr: 100 }, express: { firstInr: 160, additionalInr: 140 } },
  },
});

/**
 * Indian PIN codes: the first two digits identify the postal circle (roughly a state), the first three
 * the sorting district (roughly a city). Grouped here into regions for zoning.
 */
const REGION_BY_PREFIX2 = {
  11: 'DL', 12: 'HR', 13: 'HR', 14: 'PB', 15: 'PB', 16: 'PB', 17: 'HP', 18: 'JK', 19: 'JK',
  20: 'UP', 21: 'UP', 22: 'UP', 23: 'UP', 24: 'UP', 25: 'UP', 26: 'UP', 27: 'UP', 28: 'UP',
  30: 'RJ', 31: 'RJ', 32: 'RJ', 33: 'RJ', 34: 'RJ', 36: 'GJ', 37: 'GJ', 38: 'GJ', 39: 'GJ',
  40: 'MH', 41: 'MH', 42: 'MH', 43: 'MH', 44: 'MH', 45: 'MP', 46: 'MP', 47: 'MP', 48: 'MP', 49: 'CG',
  50: 'TS', 51: 'AP', 52: 'AP', 53: 'AP', 56: 'KA', 57: 'KA', 58: 'KA', 59: 'KA',
  60: 'TN', 61: 'TN', 62: 'TN', 63: 'TN', 64: 'TN', 67: 'KL', 68: 'KL', 69: 'KL',
  70: 'WB', 71: 'WB', 72: 'WB', 73: 'WB', 74: 'WB', 75: 'OR', 76: 'OR', 77: 'OR', 78: 'AS', 79: 'NE',
  80: 'BR', 81: 'BR', 82: 'BR', 83: 'BR', 84: 'BR', 85: 'BR',
};
/** Major metros by sorting district. */
const METRO_PREFIX3 = new Set(['110', '400', '560', '600', '700', '500', '411', '380']);
/** Harder-to-reach areas: J&K/Ladakh, Assam, North-East, Andaman & Nicobar, Lakshadweep, army post. */
const SPECIAL_PREFIX2 = new Set(['18', '19', '78', '79', '90', '91', '92', '93', '94', '95', '96', '97', '98', '99']);
const SPECIAL_PREFIX3 = new Set(['744']);
const SPECIAL_PREFIX4 = new Set(['6825']);

const PIN_RE = /^[1-9]\d{5}$/;
export const isPincode = (p) => PIN_RE.test(String(p ?? '').trim());

/** Zone of `destination` when shipping from `origin`. Unknown/invalid pins fall back to rest_of_india. */
export function zoneFor(origin, destination) {
  const dest = String(destination ?? '').trim();
  const from = String(origin ?? '').trim();
  if (!isPincode(dest)) return 'rest_of_india';
  if (isPincode(from) && from.slice(0, 3) === dest.slice(0, 3)) return 'local';
  const destRegion = REGION_BY_PREFIX2[dest.slice(0, 2)];
  if (isPincode(from) && destRegion && REGION_BY_PREFIX2[from.slice(0, 2)] === destRegion) return 'regional';
  if (SPECIAL_PREFIX2.has(dest.slice(0, 2)) || SPECIAL_PREFIX3.has(dest.slice(0, 3)) || SPECIAL_PREFIX4.has(dest.slice(0, 4))) return 'special';
  if (METRO_PREFIX3.has(dest.slice(0, 3))) return 'metro';
  return 'rest_of_india';
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const price = (v) => Math.min(MAX_SHIPPING_PRICE_INR, Math.max(0, Math.round(num(v))));
const grams = (v, min = 0) => Math.min(MAX_WEIGHT_GRAMS, Math.max(min, Math.round(num(v))));

/** Coerce any stored/submitted value into a valid card. */
export function normalizeShippingRateCard(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const d = DEFAULT_SHIPPING_RATE_CARD;
  const zones = {};
  for (const z of SHIPPING_ZONES) {
    zones[z] = {};
    for (const m of SHIPPING_METHODS) {
      const row = src.zones?.[z]?.[m] ?? d.zones[z][m];
      zones[z][m] = { firstInr: price(row?.firstInr), additionalInr: price(row?.additionalInr) };
    }
  }
  const free = src.freeAboveInr;
  return {
    enabled: src.enabled === true,
    source: SHIPPING_SOURCES.includes(src.source) ? src.source : 'rate_card',
    markupPct: Math.min(MAX_MARKUP_PCT, Math.max(0, Math.round(num(src.markupPct) * 100) / 100)),
    markupInr: price(src.markupInr),
    originPincode: isPincode(src.originPincode) ? String(src.originPincode).trim() : '',
    firstSlabGrams: grams(src.firstSlabGrams ?? d.firstSlabGrams, 1),
    additionalSlabGrams: grams(src.additionalSlabGrams ?? d.additionalSlabGrams, 1),
    defaultWeightGrams: grams(src.defaultWeightGrams ?? d.defaultWeightGrams, 1),
    packagingGrams: grams(src.packagingGrams ?? d.packagingGrams),
    freeAboveInr: free === null || free === undefined || free === '' ? null : price(free),
    expressEnabled: src.expressEnabled !== false,
    zones,
  };
}

/** Grams rounded up to the card's slabs: first slab, then whole additional slabs. */
export function chargeableWeight(card, weightGrams) {
  const w = Math.max(0, Math.ceil(num(weightGrams)));
  if (w <= card.firstSlabGrams) return card.firstSlabGrams;
  return card.firstSlabGrams + Math.ceil((w - card.firstSlabGrams) / card.additionalSlabGrams) * card.additionalSlabGrams;
}

/** Shipping weight of order lines: product weight (or the card default) × qty, plus packaging once. */
export function orderWeightGrams(card, lines) {
  const items = lines.reduce((sum, l) => sum + (num(l.weightGrams) > 0 ? num(l.weightGrams) : card.defaultWeightGrams) * Math.max(0, num(l.qty)), 0);
  return Math.round(items + card.packagingGrams);
}

/** Delhivery cost → what the client pays. */
export function withMarkup(card, costInr) {
  return price(num(costInr) * (1 + card.markupPct / 100) + card.markupInr);
}

/**
 * Price one shipment.
 * → { amountInr, zone, method, weightGrams, chargeableWeightGrams, free }
 * Disabled card → amountInr 0 (the historical behaviour).
 */
export function quoteShipping(card, { pincode, method = 'standard', weightGrams, subtotalInr = 0 }) {
  const zone = zoneFor(card.originPincode, pincode);
  const chargeableWeightGrams = chargeableWeight(card, weightGrams);
  const base = { zone, method, weightGrams: Math.round(num(weightGrams)), chargeableWeightGrams };
  if (!card.enabled) return { ...base, amountInr: 0, free: false };
  if (method === 'standard' && card.freeAboveInr != null && num(subtotalInr) >= card.freeAboveInr) return { ...base, amountInr: 0, free: true };
  const rate = card.zones[zone][method === 'express' ? 'express' : 'standard'];
  const extraSlabs = (chargeableWeightGrams - card.firstSlabGrams) / card.additionalSlabGrams;
  return { ...base, amountInr: price(rate.firstInr + extraSlabs * rate.additionalInr), free: false };
}
