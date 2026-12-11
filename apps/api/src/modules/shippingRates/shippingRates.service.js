import { PlatformSetting } from '../platform/platformSetting.model.js';
import { CatalogProduct } from '../catalog/catalogProduct.model.js';
import { fetchDelhiveryShippingCost } from '../../services/delhivery.service.js';
import {
  DEFAULT_SHIPPING_RATE_CARD,
  SHIPPING_ZONE_LABELS,
  normalizeShippingRateCard,
  orderWeightGrams,
  quoteShipping,
  withMarkup,
} from './shippingRates.js';

export const SHIPPING_RATE_CARD_KEY = 'shipping.rateCard';

/** Current shipping rate card (defaults, switched off, until an admin saves one). */
export async function getShippingRateCard() {
  const doc = await PlatformSetting.findOne({ key: SHIPPING_RATE_CARD_KEY }).lean();
  return normalizeShippingRateCard(doc?.value ?? DEFAULT_SHIPPING_RATE_CARD);
}

export async function saveShippingRateCard(value, userId = null) {
  const card = normalizeShippingRateCard(value);
  await PlatformSetting.findOneAndUpdate({ key: SHIPPING_RATE_CARD_KEY }, { value: card, updatedByUserId: userId }, { upsert: true });
  return card;
}

export const presentShippingRateCard = (card) => ({ ...card, zoneLabels: SHIPPING_ZONE_LABELS });

/**
 * Shipping for order items (each { catalogProductId, qty, unitPriceInr }) to `pincode`.
 * → { amountInr, zone, method, weightGrams, chargeableWeightGrams, free, source, enabled }
 * With source 'delhivery' the price is Delhivery's live cost for the chargeable weight plus the markup;
 * if Delhivery can't answer, the rate card prices it (source 'rate_card').
 */
export async function quoteOrderShipping({ items, pincode, method = 'standard', card = null }) {
  const rateCard = card ?? (await getShippingRateCard());
  const ids = [...new Set(items.map((i) => String(i.catalogProductId ?? '')).filter(Boolean))];
  const products = ids.length ? await CatalogProduct.find({ _id: { $in: ids } }).select('shippingWeightGrams').lean() : [];
  const weightOf = new Map(products.map((p) => [String(p._id), p.shippingWeightGrams]));
  const weightGrams = orderWeightGrams(
    rateCard,
    items.map((i) => ({ weightGrams: weightOf.get(String(i.catalogProductId)), qty: i.qty })),
  );
  const subtotalInr = items.reduce((sum, i) => sum + (Number(i.unitPriceInr) || 0) * (Number(i.qty) || 0), 0);
  const table = quoteShipping(rateCard, { pincode, method, weightGrams, subtotalInr });
  const meta = { enabled: rateCard.enabled, expressEnabled: rateCard.expressEnabled };
  if (!rateCard.enabled || table.free || rateCard.source !== 'delhivery') return { ...table, source: 'rate_card', ...meta };
  const cost = await fetchDelhiveryShippingCost({
    originPin: rateCard.originPincode,
    destPin: pincode,
    grams: table.weightGrams, // Delhivery applies its own weight slabs
    express: method === 'express',
  });
  if (cost == null) return { ...table, source: 'rate_card', ...meta };
  return { ...table, amountInr: withMarkup(rateCard, cost), source: 'delhivery', ...meta };
}
