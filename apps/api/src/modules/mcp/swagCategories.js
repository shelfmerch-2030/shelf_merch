import { categoryFilter, categoryFilterNames } from '../catalog/catalogFilters.js';

const normalize = value => String(value).trim().toLowerCase().replace(/\s+/g, ' ');
const pathLabel = path => path.join(' > ');
const categoryIdPattern = /^[a-f\d]{24}$/i;
const isBareCategoryName = value => !value.includes('>') && !categoryIdPattern.test(normalize(value));

/**
 * Turn stored category paths (e.g. "Apparel > Apparel > Polo") into clean,
 * user-facing category names without duplicate parent segments.
 * Preserves selection order and disambiguates only when two distinct paths share a leaf name.
 */
export function formatSelectedCategoryNames(categories) {
  const parsed = (Array.isArray(categories) ? categories : [])
    .map(raw => {
      const parts = String(raw || '')
        .split('>')
        .map(part => part.trim())
        .filter(Boolean);
      const deduped = [];
      for (const part of parts) {
        if (!deduped.length || normalize(deduped.at(-1)) !== normalize(part)) {
          deduped.push(part);
        }
      }
      return deduped;
    })
    .filter(parts => parts.length > 0);

  const leafPaths = new Map();
  for (const parts of parsed) {
    const leafKey = normalize(parts.at(-1));
    const pathKey = parts.map(normalize).join('>');
    if (!leafPaths.has(leafKey)) leafPaths.set(leafKey, new Set());
    leafPaths.get(leafKey).add(pathKey);
  }

  const seen = new Set();
  const names = [];
  for (const parts of parsed) {
    const leaf = parts.at(-1);
    const ambiguousLeaf = leafPaths.get(normalize(leaf)).size > 1;
    const display = ambiguousLeaf ? parts.join(' › ') : leaf;
    const key = normalize(display);
    if (!seen.has(key)) {
      seen.add(key);
      names.push(display);
    }
  }
  return names;
}

/** Format display category names as a natural English list with an Oxford comma. */
export function formatNaturalCategoryList(names) {
  const list = (Array.isArray(names) ? names : []).map(item => String(item || '').trim()).filter(Boolean);
  if (!list.length) return '';
  if (list.length === 1) return list[0];
  if (list.length === 2) return `${list[0]} and ${list[1]}`;
  return `${list.slice(0, -1).join(', ')}, and ${list.at(-1)}`;
}

export function indexSwagCategories(nodes, ancestors = [], entries = []) {
  for (const node of nodes) {
    const path = [...ancestors, node.name];
    entries.push({ ...node, path, label: pathLabel(path) });
    indexSwagCategories(node.children, path, entries);
  }
  return entries;
}

export function resolveSwagCategories(index, values, { allowLegacyNames = false, preserveLegacyAccessories = false } = {}) {
  const selected = new Map();
  const unknown = [];
  const ambiguous = [];
  const legacy = [];
  // Apply the override only to requests composed entirely of bare names.
  const legacyAccessories = preserveLegacyAccessories && allowLegacyNames && values.every(isBareCategoryName);
  for (const value of values) {
    const key = normalize(value);
    const matches = categoryIdPattern.test(key) ? index.filter(item => item.id === key)
      : value.includes('>') ? index.filter(item => pathLabel(item.path.map(normalize)) === pathLabel(value.split('>').map(normalize)))
        : index.filter(item => normalize(item.name) === key);
    if (matches.length > 1) ambiguous.push(value);
    else if (legacyAccessories && key === 'accessories') legacy.push('Accessories');
    else if (matches.length === 1) selected.set(matches[0].id, matches[0]);
    else if (allowLegacyNames && isBareCategoryName(value)) legacy.push(value);
    else unknown.push(value);
  }
  return { selected: [...selected.values()], unknown, ambiguous, legacy };
}

function subtreeIds(node) {
  return [node.id, ...node.children.flatMap(subtreeIds)];
}

function legacyPath(path) {
  const [category, subcategory] = path;
  if (path.length === 1) return { category: { $in: categoryFilterNames(category) } };
  return { category, subcategory: { $in: categoryFilterNames(subcategory) },
    ...(path.length > 2 && { childCategory: { $in: categoryFilterNames(path.at(-1)) } }),
  };
}

export function swagCategoryMatch(index, selected, legacy) {
  const ids = new Set(selected.flatMap(subtreeIds));
  const paths = selected.filter(item => item.path.length <= 2).map(item => legacyPath(item.path));
  // Legacy product rows store only the root, first child, and leaf. If that
  // projection matches another branch, only an explicit category ID is safe.
  for (const item of index.filter(entry => ids.has(entry.id) && entry.path.length >= 3)) {
    const filter = legacyPath(item.path);
    const ambiguous = index.some(other => !ids.has(other.id) && other.path.length >= 3 &&
      other.path[0] === filter.category && filter.subcategory.$in.includes(other.path[1]) &&
      filter.childCategory.$in.includes(other.path.at(-1)));
    if (!ambiguous) paths.push(filter);
  }
  const clauses = legacy.map(categoryFilter);
  if (ids.size) clauses.push({ categoryIds: { $in: [...ids] } });
  if (paths.length) clauses.push({ 'categoryIds.0': { $exists: false }, $or: paths });
  return { $or: clauses };
}
