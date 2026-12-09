import { categoryFilter, categoryFilterNames } from '../catalog/catalogFilters.js';

const normalize = value => String(value).trim().toLowerCase().replace(/\s+/g, ' ');
const pathLabel = path => path.join(' > ');

export function indexSwagCategories(nodes, ancestors = [], entries = []) {
  for (const node of nodes) {
    const path = [...ancestors, node.name];
    entries.push({ ...node, path, label: pathLabel(path) });
    indexSwagCategories(node.children, path, entries);
  }
  return entries;
}

export function resolveSwagCategories(index, values, { allowLegacyNames = false } = {}) {
  const selected = new Map();
  const unknown = [];
  const ambiguous = [];
  const legacy = [];
  for (const value of values) {
    const key = normalize(value);
    const matches = /^[a-f\d]{24}$/i.test(key) ? index.filter(item => item.id === key)
      : value.includes('>') ? index.filter(item => pathLabel(item.path.map(normalize)) === pathLabel(value.split('>').map(normalize)))
        : index.filter(item => normalize(item.name) === key);
    if (matches.length === 1) selected.set(matches[0].id, matches[0]);
    else if (matches.length > 1) ambiguous.push(value);
    else if (allowLegacyNames && !value.includes('>') && !/^[a-f\d]{24}$/i.test(key)) legacy.push(value);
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
