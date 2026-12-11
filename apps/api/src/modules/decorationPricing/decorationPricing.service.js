import { PlatformSetting } from '../platform/platformSetting.model.js';
import { CatalogProduct } from '../catalog/catalogProduct.model.js';
import {
  DECORATION_METHOD_LABELS,
  DEFAULT_RATE_CARD,
  normalizeRateCard,
  quoteDesign,
} from './decorationPricing.js';

export const RATE_CARD_SETTING_KEY = 'decoration.rateCard';

/** Current decoration rate card (defaults until a super admin saves one). */
export async function getRateCard() {
  const doc = await PlatformSetting.findOne({ key: RATE_CARD_SETTING_KEY }).lean();
  return normalizeRateCard(doc?.value ?? DEFAULT_RATE_CARD);
}

export async function saveRateCard(value, userId = null) {
  const rateCard = normalizeRateCard(value);
  await PlatformSetting.findOneAndUpdate(
    { key: RATE_CARD_SETTING_KEY },
    { value: rateCard, updatedByUserId: userId },
    { upsert: true },
  );
  return rateCard;
}

/** Rate card plus display labels — what the editor and admin UI read. */
export function presentRateCard(rateCard) {
  return { ...rateCard, methodLabels: DECORATION_METHOD_LABELS };
}

/**
 * Decoration charge for a branded listing (collection × catalog product).
 * Returns 0 when the rate card is off or the design has no artwork.
 */
export function designDecorationQuote(rateCard, product, collection, ref) {
  if (!rateCard || !product || !ref) return { enabled: false, totalInr: 0, lines: [] };
  return quoteDesign(rateCard, product, ref, collection?.artworkUrl || '');
}

/**
 * Collections as plain objects with each product ref's per-unit decoration charge
 * (`decorationPriceInr`, `decoration` lines) — what the dashboard shows as the
 * saved design's price. Accepts one collection or an array; returns the same shape.
 */
export async function withDecorationPrices(input) {
  const list = (Array.isArray(input) ? input : [input]).filter(Boolean);
  const plain = list.map((c) => (typeof c.toObject === 'function' ? c.toObject() : c));
  const ids = [
    ...new Set(plain.flatMap((c) => (c.productRefs || []).map((r) => String(r.catalogProductId || '')).filter(Boolean))),
  ];
  if (ids.length) {
    const [rateCard, products] = await Promise.all([
      getRateCard(),
      CatalogProduct.find({ _id: { $in: ids } })
        .select('basePriceInr printAreas physicalDimensions customizationMethods')
        .lean(),
    ]);
    const byId = new Map(products.map((p) => [String(p._id), p]));
    for (const col of plain) {
      col.productRefs = (col.productRefs || []).map((ref) => {
        const product = byId.get(String(ref.catalogProductId));
        const quote = designDecorationQuote(rateCard, product, col, ref);
        return quote.totalInr
          ? {
              ...ref,
              decorationPriceInr: quote.totalInr,
              decoration: quote.lines.map(({ key, label, methodLabel, widthIn, heightIn, priceInr }) => ({
                key, label, methodLabel, widthIn, heightIn, priceInr,
              })),
            }
          : ref;
      });
    }
  }
  return Array.isArray(input) ? plain : plain[0];
}

/** Rate card plus when a super admin last changed it (null until first saved). */
export async function getRateCardWithMeta() {
  const doc = await PlatformSetting.findOne({ key: RATE_CARD_SETTING_KEY }).lean();
  return { rateCard: normalizeRateCard(doc?.value ?? DEFAULT_RATE_CARD), updatedAt: doc?.updatedAt ?? null };
}
