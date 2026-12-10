import { mcpCardStyles, mcpCardTypographyScript, mcpCatalogLayout } from './mcpCardStyles.js';
import { env } from '../../config/env.js';

export const CATALOG_PRODUCT_CARD_URI = 'ui://shelfmerch/catalog-product-card-v10.html';
export const CATALOG_PRODUCT_CARD_LEGACY_URIS = [
  'ui://shelfmerch/catalog-product-card-v7.html',
  'ui://shelfmerch/catalog-product-card-v8.html',
  'ui://shelfmerch/catalog-product-card-v9.html',
];

export const CATALOG_PRODUCT_CARD_MIME = 'text/html;profile=mcp-app';

export const CATALOG_GRID_PAGE = 6;

const SHOPIFY_IMAGE_ORIGIN = 'https://cdn.shopify.com';

function httpsOrigin(value) {
  try {
    const url = new URL(String(value ?? '').trim());
    if (url.protocol !== 'https:' || url.username || url.password) return '';
    return url.origin;
  } catch {
    return '';
  }
}

/** Origins the host may allow for the official catalog image. No credentials. */
export function catalogProductCardResourceDomains() {
  const domains = [SHOPIFY_IMAGE_ORIGIN];
  const configured = httpsOrigin(env.S3_PUBLIC_BASE_URL);
  if (configured && !domains.includes(configured)) domains.push(configured);
  return domains;
}

export function catalogProductCardToolMeta() {
  return {
    ui: { resourceUri: CATALOG_PRODUCT_CARD_URI },
    'openai/outputTemplate': CATALOG_PRODUCT_CARD_URI,
  };
}

export function catalogProductCardResourceMeta() {
  return {
    ui: {
      prefersBorder: false,
      csp: {
        resourceDomains: catalogProductCardResourceDomains(),
      },
    },
  };
}

/** Accept only an https catalog URL, unchanged, with no embedded credentials. */
const SITE_ORIGIN = 'https://shelfmerch.io';

/** Prefer the configured public site origin; localhost falls back to production. */
export function catalogSiteOrigin(bases = [env.CLIENT_URL, env.APP_URL, env.BASE_URL]) {
  for (const base of bases) {
    const candidate = httpsOrigin(base);
    if (candidate && !candidate.includes('localhost') && !candidate.includes('127.0.0.1')) return candidate;
  }
  return SITE_ORIGIN;
}

/** Public marketing product page. Localhost falls back to the production catalog origin. */
export function publicCatalogProductUrl(productId, bases = [env.CLIENT_URL, env.APP_URL, env.BASE_URL]) {
  const id = typeof productId === 'string' ? productId.trim() : '';
  if (!/^[a-f\d]{24}$/i.test(id)) return '';
  return `${catalogSiteOrigin(bases)}/apps/catalog/${id}`;
}

export function officialCatalogImageUrl(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2000) return '';
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return '';
  }
  if (url.protocol !== 'https:' || url.username || url.password) return '';
  return url.href;
}

export function rupeeLabel(amount) {
  const value = Number(amount);
  if (!Number.isFinite(value)) return '';
  return `₹${Math.round(value)}`;
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * View model for any catalog_get_product result. The price is the catalog
 * selling price. Variant overrides are not displayed.
 */
export function catalogProductCardView(product) {
  const source = product && typeof product === 'object' ? product : {};
  const variants = Array.isArray(source.variants)
    ? source.variants.map((variant) => {
        const row = variant && typeof variant === 'object' ? variant : {};
        const stock = Number(row.stock);
        const available = Number.isFinite(stock) && stock > 0;
        return {
          sku: text(row.sku),
          color: text(row.color),
          size: text(row.size),
          stockLabel: available ? `In stock (${Math.round(stock)})` : 'Out of stock',
          available,
        };
      })
    : [];
  const colors = [];
  for (const variant of variants) {
    if (variant.color && !colors.includes(variant.color)) colors.push(variant.color);
  }
  const description = text(source.description);
  const knownStock = variants.filter((variant) => variant.stockLabel);
  const anyAvailable = variants.some((variant) => variant.available);
  const moq = Number(source.moq);
  return {
    name: text(source.name) || 'Catalog product',
    productId: text(source.id),
    priceLabel: rupeeLabel(source.sellingPriceInr),
    hasInformation: Boolean(description),
    information: description || 'No product information available.',
    imageUrl: officialCatalogImageUrl(source.primaryImageUrl),
    category: text(source.category),
    subcategory: text(source.subcategory),
    childCategory: text(source.childCategory),
    availabilityLabel: knownStock.length ? (anyAvailable ? 'In stock' : 'Out of stock') : '',
    moqLabel: Number.isFinite(moq) && moq > 0 ? `Minimum order ${Math.round(moq)}` : '',
    colors,
    variants,
    pageUrl: publicCatalogProductUrl(source.id),
  };
}

/** One card per product. Search results and a single product use the same view. */
export function catalogProductCards(result) {
  const source = result && typeof result === 'object' ? result : {};
  const body =
    source.structuredContent && typeof source.structuredContent === 'object'
      ? source.structuredContent
      : source;
  if (Array.isArray(body.items)) return body.items.map((item) => catalogProductCardView(item));
  if (body.name || body.primaryImageUrl || body.id || body.sellingPriceInr != null) {
    return [catalogProductCardView(body)];
  }
  return [];
}

/** A search payload stays a grid. A single product opens on its detail view. */
export function catalogCardSession(result) {
  const source = result && typeof result === 'object' ? result : {};
  const body =
    source.structuredContent && typeof source.structuredContent === 'object'
      ? source.structuredContent
      : source;
  const pagination = body.pagination && typeof body.pagination === 'object' ? body.pagination : null;
  const filters = body.appliedFilters && typeof body.appliedFilters === 'object' ? body.appliedFilters : null;
  const categories = Array.isArray(body.availableCategories)
    ? body.availableCategories
        .filter((entry) => entry && typeof entry.name === 'string' && entry.name.trim())
        .map((entry) => ({ name: entry.name.trim(), count: Number(entry.count) || 0 }))
    : null;
  return {
    mode: Array.isArray(body.items) ? 'grid' : 'detail',
    views: catalogProductCards(result),
    pagination: pagination
      ? {
          page: Number(pagination.page),
          limit: Number(pagination.limit),
          total: Number(pagination.total),
          totalPages: Number(pagination.totalPages),
        }
      : null,
    appliedFilters: {
      query: filters && typeof filters.query === 'string' ? filters.query.trim() : '',
      category: filters && typeof filters.category === 'string' ? filters.category.trim() : '',
      minSellingPriceInr: filters && Number.isFinite(Number(filters.minSellingPriceInr)) && filters.minSellingPriceInr != null
        ? Number(filters.minSellingPriceInr)
        : null,
      maxSellingPriceInr: filters && Number.isFinite(Number(filters.maxSellingPriceInr)) && filters.maxSellingPriceInr != null
        ? Number(filters.maxSellingPriceInr)
        : null,
    },
    availableCategories: categories,
  };
}

/** Accurate loaded vs total product count label. */
export function catalogCountLabel(loadedCount, totalCount) {
  const loaded = Math.max(0, Math.round(Number(loadedCount) || 0));
  const total = Math.max(0, Math.round(Number(totalCount) || 0));
  if (total > 0) {
    return `Showing ${Math.min(loaded, total)} of ${total} ${total === 1 ? 'product' : 'products'}`;
  }
  if (loaded > 0) {
    return `Showing ${loaded} ${loaded === 1 ? 'product' : 'products'}`;
  }
  return 'No matching products.';
}

/** Deduplicated page merge so retries or overlapping pages never duplicate products. */
export function mergeCatalogPage(existingViews, existingIds, incomingViews) {
  const base = Array.isArray(existingViews) ? existingViews : [];
  const seen = existingIds instanceof Set ? existingIds : new Set();
  const added = [];
  for (const view of Array.isArray(incomingViews) ? incomingViews : []) {
    if (!view || typeof view !== 'object') continue;
    const key = view.productId || `${view.name}|${view.priceLabel}`;
    if (seen.has(key)) continue;
    seen.add(key);
    added.push(view);
  }
  return { views: base.concat(added), added };
}

/** Groups come from the loaded page. They are not a second catalog search. */
export function catalogBrowseFilters(views) {
  const rows = Array.isArray(views) ? views : [];
  const options = [{ id: 'all', label: 'All', count: rows.length }];
  let field = null;
  for (const key of ['childCategory', 'subcategory', 'category']) {
    const labels = new Set(rows.map((view) => (view && view[key] ? view[key] : '')).filter(Boolean));
    if (labels.size > 1) {
      field = key;
      break;
    }
  }
  if (!field) return { field: null, options };
  const counts = new Map();
  for (const view of rows) {
    const label = view && view[field] ? view[field] : 'Other';
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  for (const label of [...counts.keys()].sort((a, b) => a.localeCompare(b))) {
    options.push({ id: label, label, count: counts.get(label) });
  }
  return { field, options };
}

export function catalogColorPreview(colors) {
  const list = Array.isArray(colors) ? colors.filter(Boolean) : [];
  return { shown: list.slice(0, 3), more: Math.max(0, list.length - 3) };
}

export function catalogPageNote(loadedCount, pagination) {
  if (!pagination || !Number.isFinite(pagination.total) || pagination.total <= loadedCount) return '';
  return `Filters apply to the ${loadedCount} products loaded on this page, not all ${pagination.total} matches.`;
}

function startCatalogProductCard() {
  const message = document.getElementById('message');
  const cards = document.getElementById('cards');
  const SEARCH_PAGE_LIMIT = 25;
  let session = {
    mode: 'grid',
    views: [],
    pagination: null,
    appliedFilters: { query: '', category: '', minSellingPriceInr: null, maxSellingPriceInr: null },
    availableCategories: null,
  };
  let loadedIds = new Set();
  let activeQuery = '';
  let activeCategory = '';
  let minPrice = null;
  let maxPrice = null;
  let nextPage = 2;
  let pageLimit = 10;
  let totalCount = 0;
  let totalPages = 1;
  let loadingInitial = false;
  let loadingMore = false;
  let loadError = '';
  let requestGeneration = 0;
  let detailId = '';
  let savedScrollTop = 0;
  let searchTimer = null;
  let observer = null;

  // Persistent grid DOM references so appending pages is O(pageSize) without full re-renders.
  let listEl = null;
  let itemsEl = null;
  let footerEl = null;
  let sentinelEl = null;
  let countEl = null;
  let filtersEl = null;
  let searchInputEl = null;
  let clearSearchBtn = null;

  function disconnectObserver() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
  }

  function showMessage(value) {
    disconnectObserver();
    listEl = null;
    itemsEl = null;
    footerEl = null;
    sentinelEl = null;
    countEl = null;
    filtersEl = null;
    message.hidden = false;
    message.textContent = value;
    cards.hidden = true;
    cards.replaceChildren();
  }

  function layoutMode() {
    return 'list';
  }

  function hasMorePages() {
    if (totalPages > 0 && nextPage <= totalPages) return true;
    if (totalCount > 0 && session.views.length < totalCount) return true;
    return false;
  }

  function paintImage(media, view) {
    function unavailable() {
      media.replaceChildren();
      const fallback = document.createElement('p');
      fallback.className = 'image-fallback';
      fallback.textContent = 'Image unavailable';
      media.append(fallback);
    }
    if (!view.imageUrl) {
      unavailable();
      return;
    }
    const image = document.createElement('img');
    image.alt = view.name;
    image.loading = 'lazy';
    image.decoding = 'async';
    image.addEventListener('error', unavailable, { once: true });
    image.src = view.imageUrl;
    media.append(image);
  }

  function openExternal(url) {
    if (!url) return;
    try {
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch {
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.click();
    }
  }

  function appendMeta(body, view) {
    if (view.availabilityLabel) {
      const stock = document.createElement('p');
      stock.className = 'stock';
      stock.textContent = view.availabilityLabel;
      body.append(stock);
    }
    const preview = catalogColorPreview(view.colors);
    if (preview.shown.length) {
      const colors = document.createElement('p');
      colors.className = 'swatches';
      colors.textContent = preview.more
        ? preview.shown.join(', ') + ' +' + preview.more + ' more'
        : preview.shown.join(', ');
      body.append(colors);
    }
  }

  function appendActions(body, view, { detailsClass = 'details' } = {}) {
    const actions = document.createElement('div');
    actions.className = 'actions';
    const action = document.createElement('button');
    action.type = 'button';
    action.className = detailsClass === 'details' ? 'details linkish' : detailsClass;
    action.textContent = 'View details';
    action.addEventListener('click', () => {
      if (listEl) savedScrollTop = listEl.scrollTop;
      detailId = view.productId;
      paintDetail();
    });
    actions.append(action);
    if (view.pageUrl) {
      const external = document.createElement('button');
      external.type = 'button';
      external.className = 'external linkish';
      external.textContent = 'View on ShelfMerch';
      external.addEventListener('click', () => openExternal(view.pageUrl));
      actions.append(external);
    }
    body.append(actions);
  }

  function paintSummary(view) {
    const article = document.createElement('article');
    article.className = 'row';
    article.setAttribute('role', 'listitem');
    const media = document.createElement('div');
    media.className = 'media row-media';
    paintImage(media, view);
    const body = document.createElement('div');
    body.className = 'body';
    const name = document.createElement('h2');
    name.textContent = view.name;
    const price = document.createElement('p');
    price.className = 'price';
    price.textContent = view.priceLabel;
    body.append(name, price);
    appendMeta(body, view);
    appendActions(body, view);
    article.append(media, body);
    return article;
  }

  function buildCategoryOptions() {
    if (Array.isArray(session.availableCategories) && session.availableCategories.length > 1) {
      const allCount = session.availableCategories.reduce((sum, item) => sum + (Number(item.count) || 0), 0);
      return [
        { id: '', label: 'All', count: allCount || totalCount || session.views.length },
        ...session.availableCategories.map((item) => ({
          id: item.name,
          label: item.name,
          count: item.count,
        })),
      ];
    }
    const fallback = catalogBrowseFilters(session.views);
    if (fallback.options.length <= 1) return [];
    return fallback.options.map((opt) => ({
      id: opt.id === 'all' ? '' : opt.id,
      label: opt.label,
      count: opt.count,
    }));
  }

  function updateCountBar() {
    if (!countEl) return;
    if (loadingInitial) {
      countEl.textContent = 'Searching catalog…';
      return;
    }
    countEl.textContent = catalogCountLabel(session.views.length, totalCount || session.views.length);
  }

  function renderCategoryChips() {
    if (!filtersEl) return;
    filtersEl.replaceChildren();
    const options = buildCategoryOptions();
    if (options.length <= 1) {
      filtersEl.hidden = true;
      return;
    }
    filtersEl.hidden = false;
    for (const option of options) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chip';
      button.textContent = option.label + ' (' + option.count + ')';
      button.setAttribute('aria-pressed', option.id === activeCategory ? 'true' : 'false');
      button.addEventListener('click', () => {
        if (option.id === activeCategory && !loadError) return;
        runFreshSearch(activeQuery, option.id);
      });
      filtersEl.append(button);
    }
  }

  function updateFooter() {
    if (!footerEl) return;
    footerEl.replaceChildren();
    if (loadingInitial) {
      const status = document.createElement('p');
      status.className = 'status-line';
      status.textContent = 'Searching catalog…';
      footerEl.append(status);
      return;
    }
    if (loadingMore) {
      const status = document.createElement('p');
      status.className = 'status-line';
      status.textContent = 'Loading more products…';
      footerEl.append(status);
      return;
    }
    if (loadError) {
      const errBox = document.createElement('div');
      errBox.className = 'error-row';
      const errText = document.createElement('p');
      errText.className = 'error-text';
      errText.textContent = loadError;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'retry';
      retry.textContent = 'Retry';
      retry.addEventListener('click', () => {
        if (!session.views.length) runFreshSearch(activeQuery, activeCategory);
        else loadNextPage();
      });
      errBox.append(errText, retry);
      footerEl.append(errBox);
      return;
    }
    if (!session.views.length) {
      const empty = document.createElement('p');
      empty.className = 'note';
      empty.textContent = 'No matching products.';
      footerEl.append(empty);
      return;
    }
    if (!hasMorePages() && totalCount > 0) {
      const done = document.createElement('p');
      done.className = 'note end-note';
      done.textContent = catalogCountLabel(session.views.length, totalCount);
      footerEl.append(done);
    }
  }

  function setupInfiniteScroll() {
    disconnectObserver();
    if (!listEl || !sentinelEl) return;
    if (typeof IntersectionObserver === 'function') {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            loadNextPage();
          }
        },
        { root: listEl, rootMargin: '200px 0px' },
      );
      observer.observe(sentinelEl);
    }
    listEl.addEventListener('scroll', () => {
      if (!listEl || loadingMore || loadingInitial || loadError || !hasMorePages()) return;
      const remaining = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
      if (remaining < 220) loadNextPage();
    }, { passive: true });
  }

  function maybeAutoFill() {
    if (!listEl || loadingMore || loadingInitial || loadError || !hasMorePages()) return;
    if (listEl.clientHeight > 0 && listEl.scrollHeight <= listEl.clientHeight + 80) {
      loadNextPage();
    }
  }

  function buildSearchArgs(page, limit) {
    const args = { page, limit };
    if (activeQuery) args.query = activeQuery;
    if (activeCategory) args.category = activeCategory;
    if (minPrice != null) args.minSellingPriceInr = minPrice;
    if (maxPrice != null) args.maxSellingPriceInr = maxPrice;
    return args;
  }

  async function callCatalogSearch(args) {
    let raw = null;
    let bridgeError = null;
    try {
      raw = await request('tools/call', { name: 'catalog_search', arguments: args }, 15000);
    } catch (err) {
      bridgeError = err;
    }
    if (!raw && window.openai && typeof window.openai.callTool === 'function') {
      raw = await Promise.race([
        window.openai.callTool('catalog_search', args),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Request timed out')), 15000)),
      ]);
    }
    if (!raw) throw bridgeError || new Error('Unable to load catalog products.');
    if (raw.isError) {
      const block = Array.isArray(raw.content)
        ? raw.content.find((item) => item && item.type === 'text' && item.text)
        : null;
      throw new Error(block ? block.text : 'Catalog search failed.');
    }
    return raw;
  }

  async function loadNextPage() {
    if (loadingMore || loadingInitial || loadError || !hasMorePages()) return;
    const gen = requestGeneration;
    const pageToFetch = nextPage;
    loadingMore = true;
    loadError = '';
    updateFooter();
    try {
      const raw = await callCatalogSearch(buildSearchArgs(pageToFetch, pageLimit));
      if (gen !== requestGeneration) return;
      const nextSession = catalogCardSession(raw);
      const merged = mergeCatalogPage(session.views, loadedIds, nextSession.views);
      session.views = merged.views;
      if (nextSession.pagination) {
        session.pagination = nextSession.pagination;
        totalCount = Number.isFinite(nextSession.pagination.total) ? nextSession.pagination.total : session.views.length;
        totalPages = Number.isFinite(nextSession.pagination.totalPages) ? nextSession.pagination.totalPages : pageToFetch;
        nextPage = nextSession.pagination.page + 1;
      } else {
        nextPage = pageToFetch + 1;
        totalCount = session.views.length;
        totalPages = pageToFetch;
      }
      if (!nextSession.views.length) {
        totalPages = pageToFetch;
      }
      if (itemsEl && merged.added.length) {
        const frag = document.createDocumentFragment();
        for (const view of merged.added) frag.append(paintSummary(view));
        itemsEl.append(frag);
      }
      loadingMore = false;
      updateCountBar();
      updateFooter();
      if (merged.added.length) requestAnimationFrame(maybeAutoFill);
    } catch {
      if (gen !== requestGeneration) return;
      loadingMore = false;
      loadError = 'Could not load more products.';
      updateFooter();
    }
  }

  async function runFreshSearch(query, category) {
    requestGeneration += 1;
    const gen = requestGeneration;
    activeQuery = typeof query === 'string' ? query.trim() : '';
    activeCategory = typeof category === 'string' ? category.trim() : '';
    if (clearSearchBtn) clearSearchBtn.hidden = !activeQuery;
    loadingInitial = true;
    loadingMore = false;
    loadError = '';
    session.views = [];
    loadedIds = new Set();
    nextPage = 1;
    pageLimit = SEARCH_PAGE_LIMIT;
    totalCount = 0;
    totalPages = 1;
    savedScrollTop = 0;
    if (itemsEl) itemsEl.replaceChildren();
    if (listEl) listEl.scrollTop = 0;
    renderCategoryChips();
    updateCountBar();
    updateFooter();
    try {
      const raw = await callCatalogSearch(buildSearchArgs(1, SEARCH_PAGE_LIMIT));
      if (gen !== requestGeneration) return;
      const nextSession = catalogCardSession(raw);
      const merged = mergeCatalogPage([], loadedIds, nextSession.views);
      session.views = merged.views;
      session.pagination = nextSession.pagination;
      if (Array.isArray(nextSession.availableCategories)) {
        session.availableCategories = nextSession.availableCategories;
      }
      totalCount = nextSession.pagination && Number.isFinite(nextSession.pagination.total)
        ? nextSession.pagination.total
        : session.views.length;
      totalPages = nextSession.pagination && Number.isFinite(nextSession.pagination.totalPages)
        ? nextSession.pagination.totalPages
        : 1;
      pageLimit = nextSession.pagination && Number.isFinite(nextSession.pagination.limit) && nextSession.pagination.limit > 0
        ? nextSession.pagination.limit
        : SEARCH_PAGE_LIMIT;
      nextPage = (nextSession.pagination && Number.isFinite(nextSession.pagination.page) ? nextSession.pagination.page : 1) + 1;
      loadingInitial = false;
      if (itemsEl && merged.added.length) {
        const frag = document.createDocumentFragment();
        for (const view of merged.added) frag.append(paintSummary(view));
        itemsEl.append(frag);
      }
      renderCategoryChips();
      updateCountBar();
      updateFooter();
      requestAnimationFrame(maybeAutoFill);
    } catch {
      if (gen !== requestGeneration) return;
      loadingInitial = false;
      loadError = 'Could not load catalog products.';
      updateCountBar();
      updateFooter();
    }
  }

  function paintGrid({ restoreScroll = false } = {}) {
    message.hidden = true;
    cards.hidden = false;
    cards.className = 'stage list-stage';
    cards.replaceChildren();

    const bar = document.createElement('div');
    bar.className = 'toolbar';

    const searchWrap = document.createElement('div');
    searchWrap.className = 'search';
    searchInputEl = document.createElement('input');
    searchInputEl.type = 'search';
    searchInputEl.placeholder = 'Search catalog by name, SKU, or brand…';
    searchInputEl.setAttribute('aria-label', 'Search catalog');
    searchInputEl.value = activeQuery;
    searchInputEl.addEventListener('input', () => {
      const value = searchInputEl.value;
      if (clearSearchBtn) clearSearchBtn.hidden = !value.trim();
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        if (value.trim() !== activeQuery) runFreshSearch(value, activeCategory);
      }, 300);
    });
    searchInputEl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (searchTimer) clearTimeout(searchTimer);
        runFreshSearch(searchInputEl.value, activeCategory);
      }
    });
    clearSearchBtn = document.createElement('button');
    clearSearchBtn.type = 'button';
    clearSearchBtn.className = 'chip clear-btn';
    clearSearchBtn.textContent = 'Clear';
    clearSearchBtn.hidden = !activeQuery;
    clearSearchBtn.addEventListener('click', () => {
      if (searchTimer) clearTimeout(searchTimer);
      searchInputEl.value = '';
      clearSearchBtn.hidden = true;
      runFreshSearch('', activeCategory);
    });
    searchWrap.append(searchInputEl, clearSearchBtn);
    bar.append(searchWrap);

    filtersEl = document.createElement('div');
    filtersEl.className = 'filters';
    filtersEl.setAttribute('role', 'group');
    filtersEl.setAttribute('aria-label', 'Filter catalog by category');
    bar.append(filtersEl);

    countEl = document.createElement('p');
    countEl.className = 'note count-bar';
    countEl.setAttribute('aria-live', 'polite');
    bar.append(countEl);

    cards.append(bar);

    listEl = document.createElement('div');
    listEl.className = 'catalog-list';
    itemsEl = document.createElement('div');
    itemsEl.className = 'catalog-items';
    itemsEl.setAttribute('role', 'list');
    if (session.views.length) {
      const frag = document.createDocumentFragment();
      for (const view of session.views) frag.append(paintSummary(view));
      itemsEl.append(frag);
    }
    footerEl = document.createElement('div');
    footerEl.className = 'list-footer';
    sentinelEl = document.createElement('div');
    sentinelEl.className = 'scroll-sentinel';
    sentinelEl.setAttribute('aria-hidden', 'true');
    listEl.append(itemsEl, footerEl, sentinelEl);
    cards.append(listEl);

    renderCategoryChips();
    updateCountBar();
    updateFooter();
    setupInfiniteScroll();

    if (restoreScroll && savedScrollTop > 0) {
      listEl.scrollTop = savedScrollTop;
    } else {
      requestAnimationFrame(maybeAutoFill);
    }
  }

  function paintDetail() {
    disconnectObserver();
    const view = session.views.find((item) => item.productId === detailId) || session.views[0];
    if (!view) {
      showMessage('Product not found.');
      return;
    }
    message.hidden = true;
    cards.hidden = false;
    cards.className = 'detail';
    cards.replaceChildren();
    if (session.mode === 'grid') {
      const back = document.createElement('button');
      back.type = 'button';
      back.className = 'back';
      back.textContent = 'Back';
      back.addEventListener('click', () => paintGrid({ restoreScroll: true }));
      cards.append(back);
    }
    const article = document.createElement('article');
    article.className = 'product';
    const media = document.createElement('div');
    media.className = 'media large';
    paintImage(media, view);
    const name = document.createElement('h1');
    name.textContent = view.name;
    const price = document.createElement('p');
    price.className = 'price';
    price.textContent = view.priceLabel;
    article.append(media, name, price);
    if (view.availabilityLabel) {
      const stock = document.createElement('p');
      stock.className = 'stock';
      stock.textContent = view.availabilityLabel;
      article.append(stock);
    }
    const heading = document.createElement('h2');
    heading.textContent = 'Product Information';
    const info = document.createElement('p');
    info.className = 'information';
    info.textContent = view.information;
    article.append(heading, info);
    const variantBox = document.createElement('div');
    variantBox.className = 'variants';
    function renderVariants(color) {
      variantBox.replaceChildren();
      const matches = view.variants.filter((variant) => !color || variant.color === color);
      if (!matches.length) {
        const empty = document.createElement('p');
        empty.textContent = 'No variants';
        variantBox.append(empty);
        return;
      }
      for (const variant of matches) {
        const line = document.createElement('p');
        const parts = [variant.color, variant.size].filter(Boolean);
        line.textContent = parts.length ? parts.join(' / ') + ' — ' + variant.stockLabel : variant.stockLabel;
        variantBox.append(line);
      }
    }
    if (view.colors.length) {
      const colors = document.createElement('div');
      colors.className = 'colors';
      view.colors.forEach((color, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = color;
        button.setAttribute('aria-pressed', index === 0 ? 'true' : 'false');
        button.addEventListener('click', () => {
          for (const child of colors.children) child.setAttribute('aria-pressed', 'false');
          button.setAttribute('aria-pressed', 'true');
          renderVariants(color);
        });
        colors.append(button);
      });
      article.append(colors);
    }
    renderVariants(view.colors[0] || '');
    article.append(variantBox);
    const details = document.createElement('div');
    details.className = 'meta';
    const metaHeading = document.createElement('h2');
    metaHeading.textContent = 'Details';
    details.append(metaHeading);
    if (view.moqLabel) {
      const moq = document.createElement('p');
      moq.textContent = view.moqLabel;
      details.append(moq);
    }
    if (view.pageUrl) {
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'external';
      link.textContent = 'View on ShelfMerch';
      link.addEventListener('click', () => openExternal(view.pageUrl));
      details.append(link);
    }
    article.append(details);
    cards.append(article);
  }

  function renderResult(params) {
    const result = params && typeof params === 'object' ? params : {};
    if (result.isError) {
      const block = Array.isArray(result.content)
        ? result.content.find((item) => item && item.type === 'text' && item.text)
        : null;
      showMessage(block ? block.text : 'Product not found.');
      return;
    }
    requestGeneration += 1;
    loadingInitial = false;
    loadingMore = false;
    loadError = '';
    savedScrollTop = 0;
    const parsed = catalogCardSession(result);
    loadedIds = new Set();
    const merged = mergeCatalogPage([], loadedIds, parsed.views);
    session = { ...parsed, views: merged.views };
    activeQuery = parsed.appliedFilters.query || '';
    activeCategory = parsed.appliedFilters.category || '';
    minPrice = parsed.appliedFilters.minSellingPriceInr;
    maxPrice = parsed.appliedFilters.maxSellingPriceInr;
    totalCount = parsed.pagination && Number.isFinite(parsed.pagination.total)
      ? parsed.pagination.total
      : session.views.length;
    totalPages = parsed.pagination && Number.isFinite(parsed.pagination.totalPages)
      ? parsed.pagination.totalPages
      : 1;
    pageLimit = parsed.pagination && Number.isFinite(parsed.pagination.limit) && parsed.pagination.limit > 0
      ? parsed.pagination.limit
      : 10;
    nextPage = (parsed.pagination && Number.isFinite(parsed.pagination.page) ? parsed.pagination.page : 1) + 1;
    detailId = session.mode === 'detail' && session.views[0] ? session.views[0].productId : '';
    if (session.mode === 'detail') {
      if (!session.views.length) {
        showMessage('Product not found.');
        return;
      }
      paintDetail();
    } else {
      paintGrid();
    }
  }

  const pending = new Map();
  let nextId = 1;
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.jsonrpc !== '2.0') return;
    if (data.id != null && pending.has(data.id)) {
      const waiter = pending.get(data.id);
      pending.delete(data.id);
      if (waiter.timer) clearTimeout(waiter.timer);
      if (data.error) waiter.reject(data.error);
      else waiter.resolve(data.result);
      return;
    }
    if (data.method === 'ui/notifications/tool-result') renderResult(data.params);
  });

  function request(method, params, timeoutMs = 15000) {
    const id = nextId;
    nextId += 1;
    window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            if (!pending.has(id)) return;
            pending.delete(id);
            reject(new Error('Request timed out'));
          }, timeoutMs)
        : null;
      pending.set(id, { resolve, reject, timer });
    });
  }

  function renderHostOutput() {
    const output = window.openai && window.openai.toolOutput;
    if (output && typeof output === 'object') renderResult(output);
  }

  request('ui/initialize', {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'shelfmerch-catalog-product-card', version: '0.9.0' },
    appCapabilities: { availableDisplayModes: ['inline'] },
  }).then((result) => {
    const variables = result?.hostContext?.styles?.variables;
    if (variables && typeof variables === 'object') {
      for (const [key, value] of Object.entries(variables)) {
        if (typeof key === 'string' && key.startsWith('--') && typeof value === 'string') {
          document.documentElement.style.setProperty(key, value);
        }
      }
    }
    window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized' }, '*');
    renderHostOutput();
  }).catch(() => {
    renderHostOutput();
  });
}


export function catalogProductCardHtml() {
  const script = [
    officialCatalogImageUrl.toString(),
    rupeeLabel.toString(),
    text.toString(),
    `const SITE_ORIGIN = ${JSON.stringify(catalogSiteOrigin())};`,
    `function publicCatalogProductUrl(productId) {
  const id = typeof productId === 'string' ? productId.trim() : '';
  if (!/^[a-f\\d]{24}$/i.test(id) || !SITE_ORIGIN) return '';
  return SITE_ORIGIN + '/apps/catalog/' + id;
}`,
    catalogProductCardView.toString(),
    catalogProductCards.toString(),
    catalogCardSession.toString(),
    catalogCountLabel.toString(),
    mergeCatalogPage.toString(),
    catalogBrowseFilters.toString(),
    catalogColorPreview.toString(),
    catalogPageNote.toString(),
    `const CATALOG_GRID_PAGE = ${CATALOG_GRID_PAGE};`,
    startCatalogProductCard.toString(),
    'startCatalogProductCard();',
  ].join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Catalog product</title>
<style>
  body { margin: 0; color: var(--color-text-primary, #1c1d24); background: var(--color-background-primary, #fff); overflow-x: hidden; }
  #message { padding: 12px; }
  button, input, a { font: inherit; }
  button { cursor: pointer; }
  button:focus-visible, input:focus-visible, a:focus-visible { outline: 2px solid #3D5FD9; outline-offset: 2px; }
  .stage { display: grid; gap: 0; padding: 4px 2px 8px; container-type: inline-size; }
  .toolbar, .note, .catalog-list { grid-column: 1 / -1; }
  .toolbar { display: grid; gap: 8px; padding: 4px 4px 10px; border-bottom: 1px solid var(--color-border-primary, #e7ebf3); }
  .filters, .search { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .search input { flex: 1 1 140px; min-width: 0; border: 1px solid var(--color-border-primary, #d5dbe8); background: var(--color-background-primary, #fff); color: inherit; border-radius: 999px; padding: 7px 12px; font-size: 13px; }
  .chip, .back, .retry { border: 1px solid var(--color-border-primary, #d5dbe8); background: var(--color-background-primary, #fff); color: inherit; border-radius: 999px; padding: 5px 10px; font-size: 12px; transition: background-color .15s ease, border-color .15s ease, color .15s ease; }
  .chip:hover, .back:hover, .retry:hover { background: var(--color-background-secondary, #eef2fb); }
  .chip[aria-pressed="true"] { background: #3D5FD9; color: #fff; border-color: #3D5FD9; }
  .count-bar { margin-top: 0; font-weight: 500; }
  .catalog-list { max-height: 520px; overflow-y: auto; overscroll-behavior: contain; padding: 0 2px; }
  .list-footer { padding: 10px 4px 4px; text-align: center; }
  .scroll-sentinel { width: 100%; height: 1px; }
  .status-line { margin: 0; font-size: 12px; color: var(--color-text-secondary, #5c6370); }
  .error-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px; }
  .error-text { margin: 0; font-size: 12px; color: #b42318; }
  .row, .card, .kit, .product, .kit-product { min-width: 0; }
  .row, .kit-product { display: flex; align-items: flex-start; gap: 12px; padding: 10px 4px; border-bottom: 1px solid var(--color-border-primary, #e7ebf3); background: transparent; }
  .row:last-of-type, .kit-product:last-of-type { border-bottom: 0; }
  .media { position: relative; overflow: hidden; background: #fff; border-radius: 10px; border: 1px solid var(--color-border-primary, #e7ebf3); flex: 0 0 auto; }
  .row-media, .kit-product-media { width: 100px; min-width: 100px; height: 110px; }
  .media.large { width: 100%; max-width: 220px; height: 160px; margin: 0 0 10px; }
  .media img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; display: block; }
  .image-fallback { margin: 0; padding: 10px; text-align: center; font-size: 12px; color: var(--color-text-secondary, #5c6370); }
  .body { min-width: 0; flex: 1 1 auto; padding: 0; }
  .kit, .product { padding: 10px 4px 14px; }
  .kit-products { margin-top: 12px; display: grid; gap: 0; }
  h1, h2, p { margin: 0; overflow-wrap: anywhere; }
  h1 { font-size: 1.15rem; }
  .row h2, .kit-product h2 { color: inherit; font-size: 0.95rem; font-weight: 700; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .section-title { margin: 14px 0 6px; font-size: 0.8rem; letter-spacing: .04em; text-transform: uppercase; color: var(--color-text-secondary, #5c6370); }
  .badge { display: inline-flex; align-items: center; margin-top: 6px; padding: 2px 8px; border-radius: 999px; font-size: 11px; line-height: 1.3; background: var(--color-background-secondary, #eef2fb); color: var(--color-text-secondary, #3d4658); }
  .badge.curated { background: #e8f6ed; color: #146c2e; }
  .badge.customized { background: #eef2fb; color: #2f3f74; }
  .meta-line, .stock, .swatches, .hint, .note, .information, .variants p, .meta p { margin-top: 4px; color: var(--color-text-secondary, #5c6370); font-size: 12px; }
  .price { margin-top: 5px; font-weight: 700; font-size: 0.92rem; }
  .actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 7px; }
  .details, .external, .linkish { border: 0; background: transparent; padding: 2px 4px; min-height: 0; border-radius: 6px; color: #3D5FD9; text-decoration: underline; text-underline-offset: 2px; transition: color .15s ease, background-color .15s ease; }
  .details:hover, .external:hover, .linkish:hover { color: #243ea8; background: rgba(61, 95, 217, 0.1); }
  .details:active, .external:active, .linkish:active { color: #1c3186; background: rgba(61, 95, 217, 0.16); }
  .external::after { content: " ↗"; }
  .back { margin-top: 8px; min-height: 34px; }
  .list-stage { grid-template-columns: 1fr; }
  .colors { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0; }
  .colors button { border: 1px solid var(--color-border-primary, #d5dbe8); background: var(--color-background-primary, #fff); color: inherit; border-radius: 999px; padding: 4px 9px; transition: background-color .15s ease, border-color .15s ease, color .15s ease; }
  .colors button:hover { background: var(--color-background-secondary, #eef2fb); }
  .colors button[aria-pressed="true"] { background: #3D5FD9; color: #fff; border-color: #3D5FD9; }
  .meta { margin-top: 12px; }
  @container (max-width: 360px) {
    .row, .kit-product { gap: 8px; }
    .row-media, .kit-product-media { width: 88px; min-width: 88px; height: 98px; }
  }
  @media (prefers-color-scheme: dark) {
    body { color: var(--color-text-primary, #f4f4f5); background: var(--color-background-primary, #111114); }
    .toolbar { border-bottom-color: var(--color-border-primary, #2f2f35); }
    .chip, .back, .retry, .search input, .colors button { background: var(--color-background-primary, #1c1c1f); border-color: var(--color-border-primary, #3a3a40); }
    .chip:hover, .back:hover, .retry:hover, .colors button:hover { background: #2a2a30; }
    .chip[aria-pressed="true"], .colors button[aria-pressed="true"] { background: #3D5FD9; color: #fff; }
    .row, .kit-product { border-bottom-color: var(--color-border-primary, #2f2f35); }
    .media { background: #111114; border-color: #2f2f35; }
    .badge { background: #22232a; color: #c9cdd8; }
    .badge.curated { background: #16361f; color: #b6f0c6; }
    .badge.customized { background: #222846; color: #c9d4ff; }
    .meta-line, .stock, .swatches, .hint, .note, .status-line, .information, .variants p, .meta p, .image-fallback, .section-title { color: var(--color-text-secondary, #c4c4cc); }
    .error-text { color: #fda29b; }
    .details, .external, .linkish { color: #8fa4ff; }
    .details:hover, .external:hover, .linkish:hover { color: #b6c4ff; background: rgba(143, 164, 255, 0.12); }
  }
${mcpCardStyles}
${mcpCatalogLayout}
</style>
</head>
<body class="sm-widget sm-catalog">
<p id="message" aria-live="polite">Waiting for catalog product</p>
<div id="cards" hidden></div>
<script>${mcpCardTypographyScript}${script}</script>
</body>
</html>`;
}

export function readCatalogProductCard(uri = CATALOG_PRODUCT_CARD_URI) {
  return {
    contents: [
      {
        uri,
        mimeType: CATALOG_PRODUCT_CARD_MIME,
        text: catalogProductCardHtml(),
        _meta: catalogProductCardResourceMeta(),
      },
    ],
  };
}
