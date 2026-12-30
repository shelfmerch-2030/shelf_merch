import { CatalogProduct } from '../catalog/catalogProduct.model.js';
import { Collection } from '../collections/collection.model.js';
import { SkuMapping } from '../orderSources/skuMapping.model.js';
import { listingKey } from '../shops/listingKeys.js';
import { resolveBrandedListingSnapshot } from '../storefront/brandedShopProducts.js';
import { getRateCard } from '../decorationPricing/decorationPricing.service.js';
import { cursorOf, decodeOpaque, encodeOpaque, invalidCursor, limitOf, listResponse } from './pagination.js';

function variantsOf(product) {
  return (product.variants ?? [])
    .filter((v) => v.enabled !== false)
    .map((v) => ({
      // Same id as variants[].id on GET /catalog/products — usable as variant_id when ordering.
      id: v._id ? String(v._id) : null,
      sku: v.sku || null,
      size: v.size || null,
      color: v.color || null,
      unit_price: v.priceOverrideInr ?? product.basePriceInr,
    }));
}

/** Branded listing prices include the per-unit decoration charge (see decorationPricing). */
function withDecoration(row, decorationInr) {
  if (!decorationInr) return row;
  return {
    ...row,
    unit_price: row.unit_price + decorationInr,
    decoration_price: decorationInr,
    variants: row.variants.map((v) => ({ ...v, unit_price: v.unit_price + decorationInr })),
  };
}

function base(product) {
  return {
    object: 'product',
    // Same id as GET /catalog/products — usable as product_id when ordering.
    product_id: String(product._id),
    catalog_sku: product.sku,
    unit_price: product.basePriceInr,
    currency: 'INR',
    variants: variantsOf(product),
  };
}

/**
 * GET /products — what this tenant can put in `items[].sku`:
 *   type=listing — its branded designs (collection × product), with artwork baked in
 *   type=mapped  — its own SKUs mapped to ShelfMerch products (tenant-wide mappings)
 *   type=catalog — DEPRECATED: the active ShelfMerch catalog. Use GET /catalog/products instead.
 * Default (no type): listings + mapped.
 */
export async function listApiProducts({ apiKey, query }) {
  const tenantId = apiKey.tenantId;
  if (query.type === 'catalog') {
    const limit = limitOf(query, { fallback: 50, max: 100 });
    // Position: an opaque cursor ("o:<offset>"), or the deprecated ?page.
    let offset = (Math.max(1, Number(query.page) || 1) - 1) * limit;
    const cur = cursorOf(query);
    if (cur.value) {
      const m = /^o:(\d+)$/.exec(decodeOpaque(cur.value));
      if (!m) throw invalidCursor(cur.param);
      offset = Number(m[1]);
    }
    const filter = { status: 'active' };
    const [rows, total] = await Promise.all([
      CatalogProduct.find(filter).sort({ name: 1, _id: 1 }).skip(offset).limit(limit)
        .select('sku name basePriceInr variants primaryImageUrl imageUrls').lean(),
      CatalogProduct.countDocuments(filter),
    ]);
    const hasMore = offset + rows.length < total;
    return listResponse(
      rows.map((p) => ({ ...base(p), sku: p.sku, type: 'catalog', name: p.name, image_url: p.primaryImageUrl || p.imageUrls?.[0] || null })),
      { hasMore, nextCursor: encodeOpaque(`o:${offset + rows.length}`), page: Math.floor(offset / limit) + 1, total },
    );
  }

  const data = [];
  if (!query.type || query.type === 'listing') {
    const collections = await Collection.find({ tenantId, status: { $ne: 'archived' } })
      .select('name productRefs artworkUrl')
      .lean();
    const ids = [...new Set(collections.flatMap((c) => (c.productRefs ?? []).map((r) => String(r.catalogProductId)).filter(Boolean)))];
    const products = ids.length
      ? await CatalogProduct.find({ _id: { $in: ids }, status: 'active' })
          .select('sku name basePriceInr variants primaryImageUrl printAreas physicalDimensions customizationMethods')
          .lean()
      : [];
    const byId = new Map(products.map((p) => [String(p._id), p]));
    const rateCard = products.length ? await getRateCard() : null;
    for (const col of collections) {
      for (const ref of col.productRefs ?? []) {
        const product = byId.get(String(ref.catalogProductId));
        if (!product) continue;
        const snap = resolveBrandedListingSnapshot(
          [col],
          { collectionId: col._id, catalogProductId: ref.catalogProductId },
          { product, rateCard },
        );
        data.push({
          ...withDecoration(base(product), snap.decorationInr),
          sku: listingKey(col._id, ref.catalogProductId),
          type: 'listing',
          name: snap.name || product.name,
          collection: col.name,
          image_url: snap.mockupUrl || product.primaryImageUrl || null,
          has_artwork: Boolean(snap.artworkUrl || snap.placements.some((p) => p.artworkUrl)),
        });
      }
    }
  }

  if (!query.type || query.type === 'mapped') {
    const mappings = await SkuMapping.find({ tenantId, connectionId: null }).lean();
    const ids = [...new Set(mappings.map((m) => String(m.catalogProductId)))];
    const products = ids.length
      ? await CatalogProduct.find({ _id: { $in: ids } }).select('sku name basePriceInr variants primaryImageUrl').lean()
      : [];
    const byId = new Map(products.map((p) => [String(p._id), p]));
    for (const m of mappings) {
      const product = byId.get(String(m.catalogProductId));
      if (!product) continue;
      const pinned = m.variant?.size || m.variant?.color;
      data.push({
        ...base(product),
        sku: m.externalSku,
        type: 'mapped',
        name: product.name,
        image_url: m.mockupUrl || product.primaryImageUrl || null,
        mockup_url: m.mockupUrl || null,
        mockup_back_url: m.mockupBackUrl || null,
        unit_price: m.unitPriceInr ?? product.basePriceInr,
        // A pinned variant ignores size/color on the order line.
        ...(pinned ? { variants: [], fixed_variant: { size: m.variant.size || null, color: m.variant.color || null } } : {}),
      });
    }
  }
  return listResponse(data);
}
