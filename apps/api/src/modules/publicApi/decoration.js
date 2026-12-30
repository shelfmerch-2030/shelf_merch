import { CatalogProduct } from '../catalog/catalogProduct.model.js';
import { getRateCard } from '../decorationPricing/decorationPricing.service.js';
import { DECORATION_METHOD_LABELS, allowedMethods, quoteLocation } from '../decorationPricing/decorationPricing.js';
import { publicPrintAreas } from './printAreas.js';

/**
 * Decoration (printing / embroidery …) charge for public API lines, from the super admin's rate card
 * (method × printed size per print area, added on top of the product price, GST-inclusive):
 *
 * - print_areas lines: each area at the artwork's exact printed size;
 * - artwork-only lines (artwork_url, or artwork saved on the SKU mapping): the product's primary print
 *   area at its FULL size — the printed size is unknown, so we price the largest it can print.
 *
 * Not touched: branded listings (already priced from their saved design), SKU mappings with a fixed
 * price (all-in), and lines without artwork (blank products). While the rate card is switched off the
 * method is still recorded but nothing is charged.
 *
 * Runs after print_areas are validated. Returns error details; on success mutates each priced item:
 * unitPriceInr (+charge), decorationInr, decoration[] and, for print_areas, the matching placements.
 */
export async function applyDecoration(lines, items) {
  const todo = items
    .map((item, i) => ({ item, line: lines[i] ?? {}, i }))
    .filter(({ item }) => !item.collectionId && !item.decorationInr && !item.fixedPrice)
    .filter(({ item }) => item.placements?.some((p) => Number(p.widthIn) > 0) || item.artworkUrl);
  if (!todo.length) return [];

  const ids = [...new Set(todo.map(({ item }) => String(item.catalogProductId)))];
  const [rateCard, products] = await Promise.all([
    getRateCard(),
    CatalogProduct.find({ _id: { $in: ids } }).select('name printAreas physicalDimensions dpi customizationMethods').lean(),
  ]);
  const productById = new Map(products.map((p) => [String(p._id), p]));

  const details = [];
  for (const { item, line, i } of todo) {
    const product = productById.get(String(item.catalogProductId));
    if (!product) continue;
    const areas = publicPrintAreas(product).map((a) => ({ key: a.key, label: a.label, widthIn: a.widthIn, heightIn: a.heightIn, methods: a.methods }));
    // No print areas → no size to price by; the line is produced as sent (ops quotes it if needed).
    if (!areas.length) continue;

    const exact = (item.placements ?? []).filter((p) => Number(p.widthIn) > 0);
    const requests = exact.length
      ? exact.map((p, j) => ({
          area: areas.find((a) => a.key === p.key) ?? null,
          method: line.print_areas?.[j]?.method ?? line.method,
          param: line.print_areas?.[j]?.method ? `items[${i}].print_areas[${j}].method` : `items[${i}].method`,
          size: { artWidthIn: Number(p.widthIn), artHeightIn: Number(p.heightIn), validatedSize: Boolean(p.rot) },
          sizedBy: 'placement',
          placement: p,
        }))
      : [{
          area: areas[0],
          method: line.method,
          param: `items[${i}].method`,
          size: { artWidthIn: areas[0].widthIn, artHeightIn: areas[0].heightIn },
          sizedBy: 'full_area',
          placement: null,
        }];

    const quotes = [];
    for (const r of requests) {
      if (!r.area) continue;
      const allowed = allowedMethods(rateCard, product, r.area);
      if (r.method && rateCard.enabled && !allowed.includes(r.method)) {
        details.push({
          param: r.param,
          code: 'decoration_method_unavailable',
          message: `${DECORATION_METHOD_LABELS[r.method] || r.method} is not offered for ${product.name} (${r.area.label}) — use ${allowed.map((m) => DECORATION_METHOD_LABELS[m] || m).join(', ')}`,
        });
        continue;
      }
      const q = quoteLocation(rateCard, product, r.area, { method: r.method, ...r.size });
      quotes.push({ q, r });
    }
    if (details.length) continue;

    const charge = quotes.reduce((sum, { q }) => sum + q.priceInr, 0);
    item.decoration = quotes.map(({ q, r }) => ({
      key: q.key,
      label: q.label,
      method: q.method,
      widthIn: q.widthIn,
      heightIn: q.heightIn,
      sqIn: q.sqIn,
      priceInr: q.priceInr,
      sizedBy: r.sizedBy,
    }));
    for (const { q, r } of quotes) {
      if (r.placement) Object.assign(r.placement, { method: q.method, artWidthIn: q.widthIn, artHeightIn: q.heightIn, decorationInr: q.priceInr });
    }
    if (charge > 0) {
      item.decorationInr = charge;
      item.unitPriceInr = (Number(item.unitPriceInr) || 0) + charge;
    }
  }
  return details;
}
