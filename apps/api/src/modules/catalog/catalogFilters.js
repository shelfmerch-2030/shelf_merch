/** Legacy rows without `enabled` are treated as enabled. */
export function isVariantEnabled(variant) {
  return variant?.enabled !== false;
}

/** Variants visible to tenants / storefront / redemption clients. */
export function filterEnabledVariants(variants) {
  return (variants || []).filter(isVariantEnabled);
}

/** Shallow-copy a product (lean or document) with only enabled variants. */
export function withEnabledVariants(product) {
  if (!product) return product;
  const obj = product.toObject ? product.toObject() : { ...product };
  return { ...obj, variants: filterEnabledVariants(obj.variants) };
}

/** Mongo filter for platform catalog/inventory source tabs. */
export function sourceProviderFilter(source) {
  if (source === 'shopify') return { 'source.provider': 'shopify' };
  if (source === 'native') return { 'source.provider': { $nin: ['shopify', 'seed'] } };
  return {};
}

/** Hide demo seed catalog rows from the platform control plane. */
export function excludeSeedProductsFilter() {
  return { 'source.provider': { $ne: 'seed' } };
}

/** Tenant catalog: active platform products tenants can brand (incl. legacy rows without source). */
export function tenantCatalogFilter() {
  return {
    $or: [
      { 'source.provider': { $in: ['manual', 'shopify', 'seed'] } },
      { source: { $exists: false } },
      { 'source.provider': { $exists: false } },
    ],
  };
}

/**
 * Nested subcategory aliases that used to be top-level categories.
 * Parent browse queries should still return legacy rows under the old name.
 */
const CATEGORY_INCLUDES = {
  Accessories: [
    'Accessories',
    'Key Chains',
    'Bags',
    'Drinkware',
    'Office Supplies',
    'Technology',
    'Card Holders',
  ],
  // Direct filters and older links still match products stored under these names.
  'Office Supplies': ['Office Supplies', 'Card Holders'],
  // Live apparel uses these child labels instead of the canonical T-Shirts / Polo Shirts names.
  'T-Shirts': ['T-Shirts', 'Crew Neck', 'Oversized'],
  'Polo Shirts': ['Polo Shirts', 'Polo'],
};

/**
 * Mongo category filter.
 * Matches primary path fields, multi-category `categoryLabels`, and legacy
 * Parent expansions via CATEGORY_INCLUDES.
 */
export function categoryFilter(category) {
  if (!category) return {};
  const values = categoryFilterNames(category);
  const categoryMatch =
    values.length === 1 ? { category: values[0] } : { category: { $in: values } };
  return {
    $or: [
      { childCategory: { $in: values } },
      { subcategory: { $in: values } },
      categoryMatch,
      { categoryLabels: { $in: values } },
    ],
  };
}

export function categoryFilterNames(category) {
  return Object.hasOwn(CATEGORY_INCLUDES, category) ? CATEGORY_INCLUDES[category] : [category];
}

export function productSourceLabel(source) {
  return source?.provider === 'shopify' ? 'shopify' : 'native';
}

/** Case-insensitive match on name, SKU, or brand. */
export function productSearchFilter(search) {
  const q = String(search ?? '').trim();
  if (!q) return {};
  const regex = { $regex: q, $options: 'i' };
  return { $or: [{ name: regex }, { sku: regex }, { brand: regex }] };
}
