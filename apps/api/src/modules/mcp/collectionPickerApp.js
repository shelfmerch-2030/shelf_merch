import { CATALOG_PRODUCT_CARD_MIME, officialCatalogImageUrl, rupeeLabel } from './catalogProductCard.js';
import { CHAT_UPLOADS } from './chatFileUpload.js';
import { startUpload, uploadWidgetConfig, uploadWidgetControls, uploadWidgetHeader, uploadCardStyles, uploadResourceDomains } from './chatFileUploadApp.js';
import { mcpCardStyles, mcpCardTypographyScript } from './mcpCardStyles.js';

export const COLLECTION_PICKER_APP_URI = 'ui://shelfmerch/collection-product-picker-v10.html';
export const SWAG_PICKER_URI = 'ui://shelfmerch/swag-products-v8.html';
export const SWAG_PICKER_LEGACY_URIS = [
  'ui://shelfmerch/swag-products-v7.html',
  'ui://shelfmerch/swag-products-v6.html',
  'ui://shelfmerch/swag-products-v5.html',
  'ui://shelfmerch/swag-products-v4.html',
  'ui://shelfmerch/swag-products-v3.html',
  'ui://shelfmerch/swag-products-v2.html',
];
export const COLLECTION_PICKER_LEGACY_URIS = [
  'ui://shelfmerch/collection-product-picker-v1.html',
  'ui://shelfmerch/collection-product-picker-v2.html',
  'ui://shelfmerch/collection-product-picker-v3.html',
  'ui://shelfmerch/collection-product-picker-v4.html',
  'ui://shelfmerch/collection-product-picker-v5.html',
  'ui://shelfmerch/collection-product-picker-v6.html',
  'ui://shelfmerch/collection-product-picker-v7.html',
  'ui://shelfmerch/collection-product-picker-v8.html',
  'ui://shelfmerch/collection-product-picker-v9.html',
];

export const COLLECTION_PICKER_APP_MIME = CATALOG_PRODUCT_CARD_MIME;
const PICKER_HEIGHT = 500;

/** Model-visible prepare tool. ChatGPT renders this resource instead of sending the user to the browser page. */
export function collectionPickerToolMeta() {
  return {
    ui: {
      resourceUri: COLLECTION_PICKER_APP_URI,
      visibility: ['model', 'app'],
    },
    'openai/outputTemplate': COLLECTION_PICKER_APP_URI,
  };
}

/** Hidden from the model. The widget calls these through tools/call, with ChatGPT's callTool alias. */
export function collectionPickerAppToolMeta() {
  return {
    ui: { visibility: ['app'] },
    'openai/widgetAccessible': true,
    'openai/visibility': 'private',
  };
}

export function collectionPickerAppResourceMeta() {
  return {
    'openai/ui': { availableDisplayModes: ['inline'], preferredDisplayMode: 'inline' },
    ui: {
      prefersBorder: false,
      csp: {
        resourceDomains: uploadResourceDomains(),
      },
    },
  };
}

const PICKER_APP_SOURCE = String.raw`
const ROW_HEIGHT = 114;
const SWAG_BATCH_SIZE = 6;
const PICKER_HEIGHT = ${PICKER_HEIGHT};
const LOAD_CAP = 500;
const ARTWORK_CLAIM_WAIT_MS = 10_000;
const pending = new Map();
let nextId = 1;
let ticketId = '';
let products = [];
let visibleCount = SWAG_BATCH_SIZE;
let pagination = { page: 0, limit: 24, total: 0, totalPages: 0 };
let shops = [];
let shopLocked = false;
let shopDeferred = false;
let shopId = '';
let shopName = '';
let productLimit = 50;
let browserUrl = '';
let selected = new Map();
let loading = false;
let stalled = false;
let mode = 'grid';
let paintedKey = '';
let swag;
let startingSwag = false;
let query = '';
let needsRestage = false;

const RESTAGE_ERROR_CODES = new Set([
  'CONFIRMATION_EXPIRED',
  'CONFIRMATION_STALE',
  'CONFIRMATION_INVALID',
  'CONFIRMATION_MISMATCH',
  'CONFIRMATION_REQUIRED',
]);

function post(message) {
  window.parent.postMessage(message, '*');
}

function request(method, params, timeoutMs) {
  const id = nextId;
  nextId += 1;
  return new Promise((resolve, reject) => {
    const timer = timeoutMs
      ? setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error('The picker timed out.'));
      }, timeoutMs)
      : null;
    pending.set(id, {
      resolve(value) {
        if (timer) clearTimeout(timer);
        resolve(value);
      },
      reject(error) {
        if (timer) clearTimeout(timer);
        reject(error instanceof Error ? error : new Error('The picker could not reach ChatGPT.'));
      },
    });
    post({ jsonrpc: '2.0', id, method, params: params || {} });
  });
}

function unwrap(result) {
  if (!result || typeof result !== 'object') return {};
  if (result._meta || result.structuredContent || result.isError || Array.isArray(result.content)) return result;
  const envelope = result.mcp_tool_result ?? result.call_tool_result ?? result.result;
  if (envelope && typeof envelope === 'object') return unwrap(envelope);
  return result;
}

function errorText(result) {
  const metaMessage = typeof result?._meta?.swagError?.message === 'string'
    ? result._meta.swagError.message.trim()
    : '';
  if (metaMessage) return metaMessage;
  const structuredMessage = result?.structuredContent?.success === false
    && typeof result.structuredContent.message === 'string'
    ? result.structuredContent.message.trim()
    : '';
  if (structuredMessage) return structuredMessage;
  const block = Array.isArray(result?.content)
    ? result.content.find((item) => item && item.type === 'text' && item.text)
    : null;
  return block && block.text ? block.text : 'The product picker could not update.';
}

function swagErrorFrom(result) {
  const error = new Error(errorText(result));
  const code = result?._meta?.swagError?.code
    || (result?.structuredContent?.success === false ? result.structuredContent.code : '');
  if (code) error.code = code;
  return error;
}

async function callServerToolResult(name, args, timeout = 30_000) {
  let bridged;
  try {
    bridged = await request('tools/call', { name, arguments: args }, timeout);
  } catch (error) {
    bridged = null;
    if (!(window.openai && typeof window.openai.callTool === 'function')) throw error;
  }
  if (!bridged && window.openai && typeof window.openai.callTool === 'function') {
    bridged = await window.openai.callTool(name, args);
  }
  const result = unwrap(bridged);
  if (result.isError) throw new Error(errorText(result));
  return result;
}

async function callServerTool(name, args) {
  const result = await callServerToolResult(name, args);
  return result.structuredContent && typeof result.structuredContent === 'object'
    ? result.structuredContent
    : result;
}

async function swagAction(action, input) {
  const args = { reference: swag.reference, cardId: swag.card.id, revision: swag.card.revision, action, input };
  const name = 'collections_swag_card_action';
  const bridge = window.openai;
  let timeout;
  const result = unwrap(await (typeof bridge?.callTool === 'function'
    ? Promise.race([bridge.callTool(name, args), new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('The picker timed out. Check the saved step.')), 45_000);
    })]).finally(() => clearTimeout(timeout)) : request('tools/call', { name, arguments: args }, 45_000)));
  if (result.isError || result._meta?.swagError || result.structuredContent?.success === false || !result._meta?.swagResult) {
    throw swagErrorFrom(result);
  }
  const body = result._meta.swagResult;
  if (body.card) swag = body;
  return body;
}

function applyTheme(result) {
  const theme = result?.hostContext?.theme || window.openai?.theme;
  if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme;
  const variables = result && result.hostContext && result.hostContext.styles
    ? result.hostContext.styles.variables
    : null;
  if (!variables || typeof variables !== 'object') return;
  for (const [key, value] of Object.entries(variables)) {
    if (typeof key === 'string' && key.startsWith('--') && typeof value === 'string') {
      document.documentElement.style.setProperty(key, value);
    }
  }
}

function reportSize() {
  const width = document.documentElement.clientWidth || 360;
  const collapsed = SWAG_MODE && document.body.classList.contains('is-step-complete') && !document.getElementById('status')?.textContent;
  const height = collapsed ? 1 : SWAG_MODE
    ? Math.ceil(document.getElementById('picker').getBoundingClientRect().height) || PICKER_HEIGHT
    : PICKER_HEIGHT;
  post({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { width, height } });
  if (window.openai && typeof window.openai.notifyIntrinsicHeight === 'function') {
    window.openai.notifyIntrinsicHeight(height);
  }
}

function pickerPayload(params) {
  const result = params && typeof params === 'object' ? params : {};
  const meta = result._meta && typeof result._meta === 'object' ? result._meta : {};
  if (meta.picker && typeof meta.picker === 'object') return meta.picker;
  const openai = window.openai && window.openai.toolResponseMetadata;
  if (openai && typeof openai === 'object') {
    const envelope = openai.mcp_tool_result || openai.call_tool_result || openai;
    const hidden = envelope._meta && envelope._meta.picker;
    if (hidden && typeof hidden === 'object') return hidden;
    if (openai.picker && typeof openai.picker === 'object') return openai.picker;
  }
  return null;
}

function ticketFrom(params) {
  const result = params && typeof params === 'object' ? params : {};
  const body = result.structuredContent && typeof result.structuredContent === 'object'
    ? result.structuredContent
    : result;
  if (window.openai && window.openai.toolOutput && typeof window.openai.toolOutput === 'object' && window.openai.toolOutput.ticketId) {
    return window.openai.toolOutput;
  }
  return body && body.ticketId ? body : null;
}

function httpsImage(value) {
  return officialCatalogImageUrl(value);
}

function priceLabel(amount) {
  return rupeeLabel(amount);
}

function setStatus(message) {
  document.getElementById('status').textContent = message;
}

function progressText() {
  const total = Number(pagination.total) || products.length;
  if (SWAG_MODE) {
    const shown = Math.min(visibleCount, products.length);
    document.getElementById('progress').textContent = total > 0
      ? shown + ' of ' + total + (total === 1 ? ' product shown' : ' products shown')
      : '0 products';
    return;
  }
  const visibleTotal = products.length < total ? products.length + ' of ' + total : total;
  document.getElementById('progress').textContent = visibleTotal + (total === 1 ? ' product' : ' products');
}

function persist() {
  if (!(window.openai && typeof window.openai.setWidgetState === 'function')) return;
  const name = document.getElementById('name');
  window.openai.setWidgetState({
    ticketId,
    selected: [...selected.values()],
    name: name ? name.value : '',
    shopId,
    mode,
    ...(SWAG_MODE && { swagCardId: swag.card.id }),
  });
}

function restore() {
  const state = window.openai && window.openai.widgetState;
  if (!state || typeof state !== 'object' || (SWAG_MODE ? state.swagCardId !== swag.card.id : state.ticketId !== ticketId)) return;
  if (Array.isArray(state.selected)) {
    selected = new Map(state.selected.filter((item) => item && item.id).map((item) => [item.id, item]));
  }
  if (!SWAG_MODE && typeof state.name === 'string') document.getElementById('name').value = state.name;
  if (!SWAG_MODE && typeof state.shopId === 'string') shopId = state.shopId;
  if (state.mode === 'review' || !SWAG_MODE && state.mode === 'done') mode = state.mode;
}

function showBrowserFallback(message) {
  setStatus(message);
  const fallback = document.getElementById('fallback');
  fallback.hidden = !browserUrl;
  if (!browserUrl) return;
  fallback.textContent = 'Open in browser';
  fallback.onclick = () => {
    if (window.openai && typeof window.openai.openExternal === 'function') {
      window.openai.openExternal({ href: browserUrl });
      return;
    }
    request('ui/open-link', { url: browserUrl }).catch(() => {
      setStatus('The browser picker could not be opened from this chat.');
    });
  };
}

function appendProducts(items) {
  const seen = new Set(products.map((item) => item.id));
  let added = 0;
  for (const item of items || []) {
    if (!item || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    products.push({
      id: String(item.id),
      name: typeof item.name === 'string' ? item.name : '',
      category: typeof item.category === 'string' ? item.category : '',
      subcategory: typeof item.subcategory === 'string' ? item.subcategory : '',
      description: typeof item.description === 'string' ? item.description.trim() : '',
      sellingPriceInr: Math.round(Number(item.sellingPriceInr) || 0),
      primaryImageUrl: httpsImage(item.primaryImageUrl),
    });
    added += 1;
  }
  return added;
}

function applyPage(body) {
  if (!body || typeof body !== 'object') return 0;
  if (body.pagination && typeof body.pagination === 'object') {
    pagination = {
      page: Number(body.pagination.page) || pagination.page,
      limit: Number(body.pagination.limit) || pagination.limit || 24,
      total: Number(body.pagination.total) || pagination.total,
      totalPages: Number(body.pagination.totalPages) || pagination.totalPages,
    };
  }
  if (Array.isArray(body.shops) && body.shops.length) shops = body.shops;
  if (typeof body.shopLocked === 'boolean') shopLocked = body.shopLocked;
  if (typeof body.shopDeferred === 'boolean') shopDeferred = body.shopDeferred;
  if (typeof body.productLimit === 'number') productLimit = body.productLimit;
  if (typeof body.collectionName === 'string' && body.collectionName && !document.getElementById('name').value) {
    document.getElementById('name').value = body.collectionName;
  }
  if (typeof body.shopId === 'string' && body.shopId) shopId = body.shopId;
  if (typeof body.shopName === 'string' && body.shopName) shopName = body.shopName;
  if (typeof body.pickerPageUrl === 'string') browserUrl = body.pickerPageUrl;
  return appendProducts(body.products || body.items);
}

function fillShopControl() {
  const slot = document.getElementById('shop-slot');
  slot.replaceChildren();
  if (shopDeferred) return;
  if (shopLocked) {
    const label = document.createElement('p');
    label.className = 'shop';
    label.textContent = shopName || 'Selected store';
    slot.append(label);
    return;
  }
  const select = document.createElement('select');
  select.id = 'shop';
  const empty = document.createElement('option');
  empty.value = '';
  empty.textContent = 'Choose a store';
  select.append(empty);
  for (const shop of shops) {
    if (!shop || !shop.id) continue;
    const option = document.createElement('option');
    option.value = String(shop.id);
    option.textContent = shop.name || 'Store';
    if (String(shop.id) === shopId) option.selected = true;
    select.append(option);
  }
  select.addEventListener('change', () => {
    shopId = select.value;
    paint(true);
    persist();
  });
  slot.append(select);
}

function visibleRange() {
  const list = document.getElementById('list');
  const height = list ? list.clientHeight : 0;
  if (!height) return { start: 0, end: products.length };
  const start = Math.max(0, Math.floor(list.scrollTop / ROW_HEIGHT) - 2);
  const count = Math.ceil(height / ROW_HEIGHT) + 6;
  return { start, end: Math.min(products.length, start + count) };
}

function productCard(product) {
  const article = document.createElement('article');
  article.className = 'card product-row';
  if (!SWAG_MODE) article.style.height = ROW_HEIGHT + 'px';
  const media = document.createElement('div');
  media.className = 'media';
  if (product.primaryImageUrl) {
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.src = product.primaryImageUrl;
    media.append(image);
  } else {
    const empty = document.createElement('p');
    empty.className = 'image-fallback';
    empty.textContent = SWAG_MODE ? 'No image' : 'No catalog image';
    media.append(empty);
  }
  const body = document.createElement('div');
  body.className = 'body';
  const name = document.createElement('h2');
  name.className = 'name';
  name.textContent = product.name;
  const categoryText = [product.category, product.subcategory].filter((entry, index, entries) =>
    entry && (index === 0 || entry.toLowerCase() !== entries[0].toLowerCase())).join(' · ');
  const priceText = priceLabel(product.sellingPriceInr);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = SWAG_MODE ? 'select swag-toggle' : 'select';
  const chosen = selected.has(product.id);
  if (SWAG_MODE) {
    button.textContent = chosen ? '−' : '+';
    button.setAttribute('aria-label', (chosen ? 'Remove ' : 'Select ') + product.name);
    button.setAttribute('aria-pressed', String(chosen));
    button.addEventListener('click', () => toggle(product, button));
    const meta = document.createElement('div');
    meta.className = 'row-meta';
    if (priceText) {
      const price = document.createElement('span');
      price.className = 'price';
      price.textContent = priceText;
      meta.append(price);
    }
    if (priceText && categoryText) {
      const dot = document.createElement('span');
      dot.className = 'meta-sep';
      dot.setAttribute('aria-hidden', 'true');
      dot.textContent = '•';
      meta.append(dot);
    }
    if (categoryText) {
      const category = document.createElement('span');
      category.className = 'category';
      category.textContent = categoryText;
      meta.append(category);
    }
    body.append(name, meta);
  } else {
    const category = document.createElement('p');
    category.className = 'category';
    category.textContent = categoryText;
    const price = document.createElement('p');
    price.className = 'price';
    price.textContent = priceText;
    button.textContent = chosen ? 'Selected' : 'Select';
    button.setAttribute('aria-label', (chosen ? 'Selected: ' : 'Select ') + product.name);
    button.setAttribute('aria-pressed', String(chosen));
    button.addEventListener('click', () => toggle(product, button));
    body.append(name, price, category);
    if (product.description) {
      const description = document.createElement('p');
      description.className = 'product-description';
      description.textContent = product.description;
      body.append(description);
    }
  }
  article.append(media, body, button);
  return article;
}

function toggle(product, control) {
  if (SWAG_MODE && (swag?.card.completed || startingSwag || mode === 'done' || mode === 'review' && loading)) return;
  if (selected.has(product.id)) selected.delete(product.id);
  else if (selected.size >= productLimit) {
    setStatus('A draft can include ' + productLimit + ' products. Remove one to choose another. Every match stays in the list.');
    return;
  } else selected.set(product.id, product);
  const list = document.getElementById('list');
  const index = control === document.activeElement ? [...list.querySelectorAll('.product-row .select')].indexOf(control) : -1;
  paint(true);
  if (index >= 0) list.querySelectorAll('.product-row .select')[index]?.focus({ preventScroll: true });
  persist();
}

function reviewCard(product) {
  const row = document.createElement('article');
  row.className = 'card review-row';
  const name = document.createElement('h2');
  name.className = 'name';
  name.textContent = product.name;
  const meta = document.createElement('p');
  meta.className = 'category';
  meta.textContent = (product.category || '') + (priceLabel(product.sellingPriceInr) ? ' · ' + priceLabel(product.sellingPriceInr) : '');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'select';
  button.textContent = 'Remove';
  button.addEventListener('click', () => toggle(product));
  row.append(name, meta, button);
  return row;
}

function canConfirm() {
  if (SWAG_MODE) {
    if (!swag?.card.opened || swag.card.completed || !ticketId || startingSwag) return false;
    if (swag.processing) {
      if (new Date(swag.processing.retryAfter) > new Date()) return false;
      if (swag.processing.action === 'confirmDraft') return true;
      if (swag.processing.action !== 'stageSelection') return false;
    }
  }
  const name = document.getElementById('name').value.trim();
  return Boolean(name) && (shopDeferred || Boolean(shopId)) && selected.size > 0 && selected.size <= productLimit;
}

function paint(force) {
  progressText();
  document.getElementById('count').textContent = selected.size + ' selected';
  const review = document.getElementById('review');
  const list = document.getElementById('list');
  const reviewButton = document.getElementById('review-button');
  const viewMoreButton = document.getElementById('view-more');
  const back = document.getElementById('back');
  const confirm = document.getElementById('confirm');
  reviewButton.hidden = SWAG_MODE || mode !== 'grid';
  back.hidden = SWAG_MODE || mode !== 'review';
  if (SWAG_MODE) back.disabled = loading;
  confirm.hidden = SWAG_MODE ? mode === 'done' : mode !== 'review';
  if (SWAG_MODE) confirm.textContent = 'Confirm';
  confirm.disabled = !canConfirm() || loading;
  reviewButton.disabled = selected.size === 0 || SWAG_MODE && startingSwag;
  if (SWAG_MODE && viewMoreButton) {
    const total = Number(pagination.total) || products.length;
    const hasMore = mode === 'grid' && (
      visibleCount < products.length
      || (products.length < total && products.length < LOAD_CAP && !stalled)
    );
    viewMoreButton.hidden = !hasMore;
    viewMoreButton.disabled = loading || startingSwag;
    viewMoreButton.textContent = loading ? 'Loading…' : 'View more';
  }
  if (mode === 'done') {
    if (SWAG_MODE) {
      back.disabled = confirm.disabled = reviewButton.disabled = true;
      if (viewMoreButton) viewMoreButton.hidden = true;
    }
    list.hidden = true;
    review.hidden = true;
    const done = document.getElementById('done');
    done.hidden = false;
    if (!done.textContent) done.textContent = 'Draft saved. It is not published.';
    return;
  }
  if (mode === 'review') {
    list.hidden = true;
    review.hidden = false;
    review.replaceChildren();
    const heading = document.createElement('h2');
    heading.textContent = 'Review ' + selected.size + (selected.size === 1 ? ' product' : ' products');
    const note = document.createElement('p');
    note.textContent = 'Confirming saves a draft collection. It is not published.';
    review.append(heading, note);
    for (const product of selected.values()) review.append(reviewCard(product));
    if (SWAG_MODE) reportSize();
    return;
  }
  review.hidden = true;
  list.hidden = false;
  if (SWAG_MODE) {
    const shown = Math.min(visibleCount, products.length);
    const key = 'swag:' + shown + ':' + selected.size + ':' + products.length + ':' + (loading ? 1 : 0);
    if (!force && key === paintedKey) return;
    paintedKey = key;
    const frag = document.createDocumentFragment();
    for (const product of products.slice(0, shown)) frag.append(productCard(product));
    list.replaceChildren(frag);
    reportSize();
    return;
  }
  const range = visibleRange();
  const key = range.start + ':' + range.end + ':' + selected.size + ':' + products.length + ':' + (loading ? 1 : 0);
  if (!force && key === paintedKey) return;
  paintedKey = key;
  const top = document.createElement('div');
  top.style.height = (range.start * ROW_HEIGHT) + 'px';
  const bottom = document.createElement('div');
  bottom.style.height = ((products.length - range.end) * ROW_HEIGHT) + 'px';
  list.replaceChildren(top);
  for (const product of products.slice(range.start, range.end)) list.append(productCard(product));
  list.append(bottom);
  if (products.length < pagination.total && products.length < LOAD_CAP) {
    const more = document.createElement('button');
    more.id = 'more';
    more.type = 'button';
    more.className = 'more';
    more.textContent = loading ? 'Loading products…' : 'Show more products';
    more.disabled = loading;
    more.addEventListener('click', () => loadNext());
    list.append(more);
  }
}

async function viewMoreSwagProducts() {
  if (!SWAG_MODE || loading || startingSwag || mode !== 'grid') return;
  visibleCount += SWAG_BATCH_SIZE;
  if (visibleCount <= products.length || stalled || (pagination.total > 0 && products.length >= pagination.total)) {
    paint(true);
    return;
  }
  await loadNext();
}

async function loadNext() {
  if (loading || stalled || !ticketId) return;
  if (pagination.total > 0 && products.length >= pagination.total) return;
  if (products.length >= LOAD_CAP) return;
  const limit = pagination.limit || 24;
  const nextPage = products.length ? Math.floor(products.length / limit) + 1 : Math.max(pagination.page, 1);
  if (products.length > 0 && nextPage <= pagination.page) return;
  loading = true;
  paint(true);
  try {
    const body = SWAG_MODE ? await swagAction('listProducts', { ticketId, page: nextPage, query })
      : await callServerTool('collections_list_picker_products', { ticketId, page: nextPage });
    const added = applyPage(body);
    if (!added) stalled = true;
    if (SWAG_MODE && !products.length) setStatus('No products match your selected categories and search.');
    fillShopControl();
    document.getElementById('fallback').hidden = true;
  } catch (error) {
    stalled = true;
    if (SWAG_MODE) showSwagRetry(error.message);
    else showBrowserFallback(error.message || 'More products could not be loaded in this chat.');
  } finally {
    loading = false;
    paint(true);
    if (!stalled && !SWAG_MODE) maybeLoadMore();
  }
}

function maybeLoadMore() {
  if (SWAG_MODE) return;
  if (loading || stalled) return;
  if ((pagination.total > 0 && products.length >= pagination.total) || products.length >= LOAD_CAP) return;
  const list = document.getElementById('list');
  const height = list.clientHeight;
  const near = height > 0 && list.scrollTop + height >= list.scrollHeight - ROW_HEIGHT * 2;
  const short = height === 0 || list.scrollHeight <= height + 4;
  if (near || short) loadNext();
}

async function confirmDraft() {
  if (!canConfirm() || loading) return;
  if (SWAG_MODE) return confirmSwagDraft();
  loading = true;
  paint(true);
  setStatus('Saving draft…');
  const name = document.getElementById('name').value.trim();
  try {
    await callServerTool('collections_stage_picker_selection', {
      ticketId,
      catalogProductIds: [...selected.keys()],
      name,
      ...(shopId ? { shopId } : {}),
    });
    const saved = await callServerTool('collections_confirm_picker_draft', { ticketId });
    if (!saved.id || saved.status !== 'draft' || saved.published !== false) {
      throw new Error('ShelfMerch could not verify that the collection draft was saved.');
    }
    mode = 'done';
    document.getElementById('done').hidden = false;
    document.getElementById('done').textContent = 'Draft saved. ' + (saved.name || name) + ' is not published.';
    setStatus('Draft saved. It is not published.');
    paint(true);
    persist();
    if (shopDeferred) {
      request('ui/update-model-context', {
        structuredContent: { collectionId: saved.id, status: 'draft', next: 'artwork' },
      }, 8000).catch(() => {});
      void openArtwork();
    }
  } catch (error) {
    setStatus(error.message || 'The draft was not saved.');
  } finally {
    loading = false;
    paint(true);
  }
}

function showSwagRetry(message) {
  setStatus(message || 'ShelfMerch could not load this step.');
  document.getElementById('recover-swag').hidden = false;
}

let artworkRecovery;
let artworkClaimCheck;
let artworkRecoveryBusy = false;

function showArtworkRecovery(action, message = '') {
  artworkRecovery = action;
  const button = document.getElementById('recover-swag');
  if (action) {
    document.body.classList.remove('is-step-complete');
    document.getElementById('picker').hidden = false;
  }
  button.hidden = !action;
  button.textContent = action === 'retry' ? 'Open artwork step' : 'Check next step';
  button.closest('.actions').hidden = !action;
  setStatus(message);
  reportSize();
}

function finishSwagPicker() {
  mode = 'done';
  const picker = document.getElementById('picker');
  document.documentElement.classList.add('swag-summary');
  picker.classList.add('swag-completed');
  paint(true);
  showArtworkRecovery();
}

function collapseSwagPicker() {
  document.body.classList.add('is-step-complete');
  document.getElementById('picker').hidden = true;
  document.getElementById('message').hidden = true;
  reportSize();
  try { void window.openai?.requestClose?.(); } catch { /* Host may keep the collapsed iframe. */ }
}

async function checkArtworkHandoff() {
  try {
    const saved = await swagAction('status');
    const unclaimed = saved.nextCard?.step === 'artwork';
    showArtworkRecovery(unclaimed ? 'retry' : undefined, unclaimed ? 'The artwork card hasn’t opened yet.' : '');
    return unclaimed;
  } catch {
    showArtworkRecovery('check', 'ShelfMerch couldn’t check whether the artwork card opened.');
    return false;
  }
}

function scheduleArtworkClaimCheck() {
  clearTimeout(artworkClaimCheck);
  if (swag.nextCard?.step === 'artwork') {
    artworkClaimCheck = setTimeout(() => void checkArtworkHandoff(), ARTWORK_CLAIM_WAIT_MS);
  }
}

async function requestArtworkHandoff() {
  const next = swag.nextCard;
  if (next?.step !== 'artwork') return;
  if (!next.reference) {
    showArtworkRecovery('retry', 'Artwork handoff expired.');
    return;
  }
  await request('ui/update-model-context', { structuredContent: { swagCollection: {
    reference: swag.reference, cardReference: next.reference, step: next.step,
    collectionName: swag.state?.name,
  } } }, 5000).catch(() => {});
  let timer;
  try {
    const prompt = 'Continue to artwork upload.';
    const bridge = window.openai;
    const result = typeof bridge?.sendFollowUpMessage === 'function'
      ? await Promise.race([bridge.sendFollowUpMessage({ prompt, scrollToBottom: true }), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('ChatGPT could not open the next step.')), 15_000);
      })])
      : await request('ui/message', { role: 'user', content: [{ type: 'text', text: prompt }] }, 15_000);
    if (result?.isError) showArtworkRecovery('retry', 'ChatGPT couldn’t open the artwork card.');
    else {
      showArtworkRecovery();
      scheduleArtworkClaimCheck();
      collapseSwagPicker();
    }
  } catch {
    showArtworkRecovery('check', 'ChatGPT didn’t confirm whether it received the artwork request.');
  } finally { clearTimeout(timer); }
}

async function recoverArtworkHandoff() {
  if (loading || startingSwag || artworkRecoveryBusy || !artworkRecovery) return;
  const retry = artworkRecovery === 'retry';
  const button = document.getElementById('recover-swag');
  artworkRecoveryBusy = button.disabled = true;
  clearTimeout(artworkClaimCheck);
  try {
    if (!await checkArtworkHandoff() || !retry) return;
    if (!swag.nextCard.reference) await swagAction('renewHandoff');
    if (swag.nextCard?.step !== 'artwork') showArtworkRecovery();
    else await requestArtworkHandoff();
  } catch {
    showArtworkRecovery('check', 'ShelfMerch couldn’t check whether the artwork card opened.');
  } finally { artworkRecoveryBusy = button.disabled = false; }
}

async function confirmSwagDraft() {
  if (swag.card.completed || !swag.card.opened) return;
  loading = true;
  paint(true);
  setStatus('Saving draft…');
  try {
    const ids = [...selected.keys()];
    const confirming = swag.processing?.action === 'confirmDraft';
    const staged = swag.state.picker?.status === 'ready' &&
      JSON.stringify(swag.state.picker.selectedProductIds) === JSON.stringify(ids);
    if (!confirming && (needsRestage || !staged || swag.processing?.action === 'stageSelection')) {
      await swagAction('stageSelection', { ticketId, catalogProductIds: ids });
      needsRestage = false;
    }
    const saved = await swagAction('confirmDraft', { ticketId });
    if (!saved.card.completed || saved.result?.published !== false) throw new Error('ShelfMerch could not verify that the draft was saved.');
    needsRestage = false;
    finishSwagPicker();
    await requestArtworkHandoff();
  } catch (error) {
    if (RESTAGE_ERROR_CODES.has(error?.code)) needsRestage = true;
    try { await swagAction('status'); } catch { /* The next explicit status check can recover. */ }
    if (swag.card.completed) {
      finishSwagPicker();
      if (swag.nextCard?.step === 'artwork') showArtworkRecovery('check', 'Check whether the artwork card opened.');
    }
    else showSwagRetry(error.message);
  } finally {
    loading = false;
    paint(true);
  }
}

async function refreshSwagPicker() {
  if (!swag || startingSwag || loading) return;
  startingSwag = true;
  document.getElementById('recover-swag').hidden = true;
  document.getElementById('recover-swag').textContent = 'Check status';
  try {
    await swagAction('status');
    document.getElementById('message').hidden = true;
    document.getElementById('picker').hidden = false;
    if (swag.card.completed) {
      finishSwagPicker();
      scheduleArtworkClaimCheck();
      return;
    }
    if (!swag.processing && (!swag.state.pickerTicketId || swag.state.picker?.status === 'expired')) await swagAction('preparePicker');
    if (ticketId !== swag.state.pickerTicketId) needsRestage = false;
    ticketId = swag.state.pickerTicketId;
    shopDeferred = true;
    const name = document.getElementById('name');
    name.value = swag.state.name;
    name.readOnly = true;
    const titleEl = document.getElementById('picker').querySelector('h1');
    if (titleEl) {
      titleEl.textContent = swag.state.name
        ? 'Select products for ' + swag.state.name
        : 'Select products';
    }
    products = [];
    visibleCount = SWAG_BATCH_SIZE;
    pagination = { page: 0, limit: 24, total: 0, totalPages: 0 };
    stalled = false;
    restore();
    if (swag.processing?.action === 'confirmDraft') {
      mode = 'review';
      const savedIds = swag.state.picker?.selectedProductIds || [];
      const savedSelections = new Map(savedIds.map(id => [id, selected.get(id) || { id, name: 'Selected product' }]));
      selected = savedSelections;
      showSwagRetry('A draft confirmation is in progress. Check its status before retrying.');
    } else if (swag.processing) {
      showSwagRetry('ShelfMerch is still checking your product selection.');
    } else {
      const body = await swagAction('listProducts', { ticketId, page: 1, query });
      applyPage(body);
      for (const item of body.selectedProducts || []) if (!selected.has(item.id)) selected.set(item.id, item);
      setStatus(products.length ? '' : 'No products match your selected categories.');
    }
    paint(true);
    reportSize();
  } catch (error) {
    if (!document.getElementById('message').hidden) {
      document.getElementById('message').hidden = true;
      document.getElementById('picker').hidden = false;
    }
    if (swag.card.completed) {
      finishSwagPicker();
      showArtworkRecovery('check', 'ShelfMerch couldn’t check whether the artwork card opened.');
    } else showSwagRetry(error.message);
    paint(true);
  } finally {
    startingSwag = false;
    paint(true);
  }
}

let openingArtwork = false;
let artworkOpen = false;

async function openArtwork() {
  if (SWAG_MODE || mode !== 'done' || !shopDeferred || openingArtwork || artworkOpen) return;
  const button = document.getElementById('continue-artwork');
  button.hidden = true;
  openingArtwork = true;
  setStatus('Opening artwork upload…');
  try {
    const result = await callServerToolResult('products_prepare_picker_artwork_upload', { ticketId }, 20_000);
    const upload = result._meta?.upload;
    if (result.structuredContent?.status !== 'pending' || result.structuredContent.ticketId !== upload?.ticketId) {
      throw new Error('Artwork ticket missing.');
    }
    const root = document.getElementById('artwork');
    startUpload(ARTWORK_UPLOAD, {
      root,
      result,
      request: (method, params, timeoutMs = 45_000) => request(method, params, timeoutMs),
    });
    root.hidden = false;
    document.getElementById('picker').classList.add('showing-upload');
    artworkOpen = true;
    setStatus('');
  } catch {
    setStatus('The draft is saved. Select Continue to artwork to try opening the uploader again.');
    button.hidden = false;
  } finally {
    openingArtwork = false;
  }
}

function boot(params) {
  if (SWAG_MODE) {
    const value = unwrap(params);
    const data = value._meta?.swag || value.swag;
    if (!swag && data?.card.step === 'products') {
      swag = data;
      void refreshSwagPicker();
    }
    return;
  }
  const ticket = ticketFrom(params);
  const picker = pickerPayload(params) || {};
  if (!ticket?.ticketId || !Array.isArray(ticket.categories)) {
    if (!ticketId) setStatus('Waiting for ShelfMerch products…');
    return;
  }
  ticketId = String(ticket.ticketId);
  if (typeof picker.pickerPageUrl === 'string') browserUrl = picker.pickerPageUrl;
  applyPage({
    products: picker.products || [],
    pagination: picker.pagination,
    shops: picker.shops || [],
    shopLocked: picker.shopLocked,
    shopDeferred: picker.shopDeferred,
    productLimit: picker.productLimit,
    collectionName: picker.collectionName || ticket.collectionName || '',
    shopId: picker.shopId || ticket.shopId || '',
    shopName: picker.shopName || ticket.shopName || '',
  });
  if (!products.length && Array.isArray(ticket.selectedProducts)) appendProducts(ticket.selectedProducts);
  restore();
  if (ticket.status === 'consumed') mode = 'done';
  if (mode === 'done' && shopDeferred && !artworkOpen && !openingArtwork) {
    document.getElementById('continue-artwork').hidden = false;
  }
  fillShopControl();
  document.getElementById('picker').hidden = false;
  document.getElementById('message').hidden = true;
  paint(true);
  reportSize();
  if (!products.length) loadNext();
  else maybeLoadMore();
}

function startCollectionProductPicker() {
  if (SWAG_MODE) {
    document.documentElement.classList.add('swag-mode');
    document.getElementById('recover-swag').addEventListener('click', () => void (
      mode === 'done' ? recoverArtworkHandoff() : refreshSwagPicker()));
    document.getElementById('view-more')?.addEventListener('click', () => void viewMoreSwagProducts());
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => {
      reportSize();
    }).observe(document.getElementById('picker'), { box: 'border-box' });
    window.addEventListener('openai:set_globals', event => boot(event.detail?.globals?.toolResponseMetadata));
    boot(window.openai?.toolResponseMetadata);
  }
  document.getElementById('review-button').addEventListener('click', () => {
    if (SWAG_MODE && mode === 'done') return;
    mode = 'review';
    paint(true);
    persist();
  });
  document.getElementById('back').addEventListener('click', () => {
    if (SWAG_MODE && mode === 'done') return;
    mode = 'grid';
    paint(true);
    persist();
  });
  document.getElementById('confirm').addEventListener('click', () => confirmDraft());
  if (!SWAG_MODE) document.getElementById('continue-artwork').addEventListener('click', () => void openArtwork());
  document.getElementById('name').addEventListener('input', () => {
    paint(true);
    persist();
  });
  document.getElementById('list').addEventListener('scroll', () => {
    paint(false);
    maybeLoadMore();
  });
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent) return;
    const data = event.data;
    if (!data || data.jsonrpc !== '2.0') return;
    if (data.id != null && pending.has(data.id)) {
      const waiter = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) waiter.reject(data.error);
      else waiter.resolve(data.result);
      return;
    }
    if (data.method === 'ui/notifications/tool-result') boot(data.params);
    if (data.method === 'ui/notifications/host-context-changed') applyTheme({ hostContext: data.params });
  });
  request('ui/initialize', {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'shelfmerch-collection-product-picker', version: '1.0.0' },
    appCapabilities: { availableDisplayModes: ['inline'] },
  }).then((result) => {
    applyTheme(result);
    post({ jsonrpc: '2.0', method: 'ui/notifications/initialized' });
    const output = window.openai && (window.openai.toolResponseMetadata || window.openai.toolOutput);
    if (output) boot(output);
    reportSize();
  }).catch(() => {
    const output = window.openai && (window.openai.toolResponseMetadata || window.openai.toolOutput);
    if (output) boot(output);
  });
}
`;

export function collectionPickerAppHtml(swag = false) {
  const script = [
    officialCatalogImageUrl.toString(),
    rupeeLabel.toString(),
    ...(!swag ? [startUpload.toString(), 'const ARTWORK_UPLOAD = ' + JSON.stringify({
      ...uploadWidgetConfig(CHAT_UPLOADS.artwork),
      next: 'Resume the saved swag collection. Check collections_get_swag_workflow, use this verified artwork ticket, then continue to apply it to all selected products and show their saved mockups for review. Do not publish.',
    }) + ';'] : []),
    'const SWAG_MODE = ' + JSON.stringify(swag) + ';',
    PICKER_APP_SOURCE,
    'startCollectionProductPicker();',
  ].join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ShelfMerch product picker</title>
<style>
  html, body { height: 100%; }
  body { margin: 0; color: var(--color-text-primary, #1c1d24); background: var(--color-background-primary, #fff); }
  button, input, select { font: inherit; }
  button { cursor: pointer; }
  button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid #3D5FD9; outline-offset: 2px; }
  #message, .app { padding: 12px; }
  .app { display: flex; flex-direction: column; height: ${PICKER_HEIGHT}px; max-height: 100%; box-sizing: border-box; gap: 8px; }
  .app[hidden] { display: none; }
  header, .fields, .actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  h1 { margin: 0; font-size: 1.05rem; }
  #count, #progress, #status, .shop { margin: 0; color: var(--color-text-secondary, #5c6370); }
  input, select, .more, #review-button, #back, #confirm, #fallback, #continue-artwork { border: 1px solid var(--color-border-primary, #d5dbe8); background: var(--color-background-primary, #fff); color: inherit; border-radius: 999px; padding: 7px 12px; }
  input { flex: 1 1 160px; min-width: 0; }
  #confirm:disabled, .select:disabled, .more:disabled { opacity: 0.55; }
  #list { flex: 1 1 auto; min-height: 0; overflow: auto; }
  #review { overflow: auto; }
  .card { display: flex; gap: 10px; align-items: center; box-sizing: border-box; padding: 8px 0; border-bottom: 1px solid var(--color-border-primary, #e7ebf3); }
  .review-row { height: auto; }
  .media { position: relative; width: 72px; height: 72px; flex: 0 0 auto; overflow: hidden; border-radius: 8px; background: var(--color-background-secondary, #f4f6fb); }
  .media img { width: 100%; height: 100%; object-fit: contain; display: block; }
  .image-fallback { margin: 0; padding: 8px; font-size: 11px; text-align: center; color: var(--color-text-secondary, #5c6370); }
  .body { min-width: 0; flex: 1 1 auto; }
  h2, p { margin: 0; overflow-wrap: anywhere; }
  .name { font-size: 0.95rem; }
  .category { color: var(--color-text-secondary, #5c6370); font-size: 12px; }
  .price { font-weight: 700; }
  .select { flex: none; min-height: 32px; padding: 4px 10px; border: 1px solid var(--color-border-primary, #d5dbe8); border-radius: 999px; background: var(--color-background-primary, #fff); color: inherit; }
  .select:hover, .select[aria-pressed="true"] { background: var(--color-background-secondary, #f4f6fb); }
  @media (max-width: 360px) {
    .media { width: 56px; height: 56px; }
    .card { gap: 8px; }
  }
  #done { font-weight: 700; }
  .showing-upload > :is(header, .fields, #done) { display: none; }
  #artwork { overflow: auto; }
  ${uploadCardStyles}
  ${mcpCardStyles}
  :root:not([data-theme]) { color-scheme: dark; }
  .app.sm-card { padding: var(--sm-padding); gap: 10px; }
  .app.sm-card:not(.showing-upload) { background: transparent; border: 0; border-radius: 0; padding-inline: 0; }
  .picker-header { display: grid; gap: 7px; padding-bottom: 10px; border-bottom: 1px solid var(--sm-border); }
  .picker-meta { display: flex; align-items: baseline; gap: 7px; font-size: 13px; }
  .picker-meta #count { font-weight: 600; }
  .picker-header #name { flex: 0 1 auto; max-width: 100%; padding: 4px 0; border: 1px solid transparent; background: transparent; }
  .picker-header #name:is(:hover, :focus) { border-bottom-color: var(--sm-border); }
  #shop-slot, #shop-slot select { max-width: 100%; }
  #list { scrollbar-width: thin; scrollbar-gutter: stable; }
  .app .card { border-color: var(--sm-border); }
  .app :is(select,.more,#back) { background: var(--sm-field); border-color: var(--sm-border); }
  .app :is(#count,#progress,#status,.category,.shop) { color: var(--sm-muted); }
  .product-row { display: grid; grid-template-columns: 84px minmax(0, 1fr) auto; align-items: center; gap: 13px; padding: 9px 10px 9px 7px; }
  .product-row .media { width: 84px; height: 84px; border-radius: 11px; background: var(--sm-field); }
  .product-row .body { display: grid; gap: 2px; }
  .product-row .name { font-size: 15px; line-height: 1.2; font-weight: 650; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
  .product-row .price { color: var(--sm-success); font-size: 14px; font-weight: 650; }
  .product-row :is(.category, .product-description) { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .product-row .product-description { color: var(--sm-muted); }
  .product-row :is(.price, .category):empty { display: none; }
  .product-row .select { border-color: var(--sm-border); background: transparent; padding-inline: 12px; font-size: 12px; font-weight: 600; }
  .product-row .select:hover { background: var(--sm-field); }
  .product-row .select[aria-pressed="true"] { color: var(--sm-success); border-color: currentColor; }
  .product-row .select[aria-pressed="true"]::before { content: '✓'; margin-inline-end: 4px; }
  #review-button { min-height: 40px; }
  #review-button:disabled { background: var(--sm-field); color: var(--sm-muted); border-color: var(--sm-border); opacity: 1; }
  #status:empty { display: none; }
  @media (max-width: 380px) {
    .product-row { grid-template-columns: 58px minmax(0, 1fr); grid-template-rows: 1fr auto; gap: 3px 9px; padding: 7px 7px 7px 4px; }
    .product-row .media { grid-row: 1 / 3; width: 58px; height: 70px; }
    .product-row .select { grid-column: 2; justify-self: start; min-height: 25px; padding-block: 2px; }
    .product-row .product-description { display: none; }
  }
  #artwork.upload-card { padding: 0; }
  #artwork[hidden] { display: none; }
  html.swag-mode, html.swag-mode body, html.swag-summary, html.swag-summary body { height: auto; }
  body.sm-widget.is-step-complete { padding: 0; margin: 0; min-height: 0; height: auto; }
  .app.swag-picker { height: auto; max-height: none; gap: 10px; padding: 6px 0 2px; }
  .swag-picker .picker-header { gap: 4px; padding-bottom: 8px; border-bottom: 1px solid var(--sm-border); }
  .swag-picker .fields { display: none; }
  .swag-picker .sm-title { font-size: 15px; font-weight: 600; line-height: 1.3; }
  .swag-picker .picker-meta { font-size: 12px; gap: 6px; color: var(--sm-muted); }
  .swag-picker #list { flex: none; overflow: visible; scrollbar-gutter: auto; }
  .swag-picker #review { overflow: visible; }
  .swag-picker .product-row { grid-template-columns: 48px minmax(0, 1fr) auto; gap: 10px; padding: 8px 2px; border-bottom: 1px solid var(--sm-border); }
  .swag-picker .product-row:last-child { border-bottom: 0; }
  .swag-picker .product-row .media { width: 48px; height: 48px; border-radius: 8px; background: var(--sm-field); }
  .swag-picker .product-row .body { gap: 2px; }
  .swag-picker .product-row .name { font-size: 13.5px; font-weight: 550; line-height: 1.3; -webkit-line-clamp: 1; }
  .swag-picker .row-meta { display: flex; align-items: center; gap: 6px; font-size: 12px; min-width: 0; }
  .swag-picker .row-meta .price { font-size: 12.5px; font-weight: 600; color: var(--sm-text); flex: none; }
  .swag-picker .row-meta .meta-sep { color: var(--sm-muted); flex: none; }
  .swag-picker .row-meta .category { color: var(--sm-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .swag-picker .swag-toggle { width: 30px; height: 30px; min-height: 30px; padding: 0; border-radius: 999px; display: inline-flex; align-items: center; justify-content: center; font-size: 16px; line-height: 1; font-weight: 500; border: 1px solid var(--sm-border); background: transparent; color: var(--sm-text); transition: background-color .15s ease, border-color .15s ease, color .15s ease; }
  .swag-picker .swag-toggle:hover { background: var(--sm-field); }
  .swag-picker .swag-toggle[aria-pressed="true"] { background: var(--sm-field); border-color: var(--sm-text); color: var(--sm-text); }
  .swag-picker .swag-toggle[aria-pressed="true"]::before { content: none; }
  .swag-picker .actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding-top: 6px; }
  .swag-picker #view-more { border: 1px solid var(--sm-border); background: transparent; color: var(--sm-text); border-radius: 999px; padding: 7px 14px; font-size: 13px; font-weight: 500; }
  .swag-picker #view-more:hover { background: var(--sm-field); }
  .swag-picker #view-more:disabled { opacity: 0.55; }
  .swag-picker #review-button { min-height: 36px; padding: 7px 16px; font-size: 13px; margin-inline-start: auto; }
  @media (max-width: 380px) {
    .swag-picker .product-row { grid-template-columns: 44px minmax(0, 1fr) auto; grid-template-rows: auto; gap: 8px; padding: 7px 2px; }
    .swag-picker .product-row .media { grid-row: auto; width: 44px; height: 44px; }
    .swag-picker .product-row .swag-toggle { grid-column: auto; justify-self: auto; min-height: 30px; padding: 0; }
  }
  .app.swag-completed { height: auto; max-height: none; min-width: 0; }
  .swag-completed .actions[hidden] { display: none; }
  .swag-completed #recover-swag { max-width: 100%; white-space: normal; padding: 5px 12px; border: 1px solid var(--sm-border); border-radius: 999px; background: var(--sm-field); color: var(--sm-text); }
  .swag-completed .fields, .swag-completed .picker-meta { display: none; }
</style>
</head>
<body class="sm-widget">
<p id="message">Loading ShelfMerch products…</p>
<div id="picker" class="app sm-card${swag ? ' swag-picker' : ''}" hidden>
  <header class="picker-header">
    <h1 class="sm-title">Select products</h1>
    <div class="fields">
      <input id="name" type="text" maxlength="160" placeholder="Collection name" aria-label="Collection name">
      <div id="shop-slot"></div>
    </div>
    <div class="picker-meta" aria-live="polite"><span id="progress"></span><span aria-hidden="true">${swag ? '•' : '·'}</span><span id="count">0 selected</span></div>
  </header>
  <div id="list" role="region" aria-label="Products" tabindex="0"></div>
  <div id="review" hidden></div>
  <p id="done" hidden></p>
  ${swag ? '' : `<section id="artwork" class="upload-card" aria-labelledby="artwork-title" hidden>
    ${uploadWidgetHeader(CHAT_UPLOADS.artwork, 'h2', 'artwork-title')}
    ${uploadWidgetControls(CHAT_UPLOADS.artwork, 'data-upload')}
  </section>`}
  <p id="status" aria-live="polite"></p>
  <div class="actions">
    ${swag ? '<button id="view-more" type="button" hidden>View more</button>' : ''}
    <button id="review-button" class="sm-primary" type="button" disabled>Review selection</button>
    <button id="back" type="button" hidden>Back</button>
    <button id="confirm" class="sm-primary" type="button" hidden>${swag ? 'Confirm' : 'Confirm and save draft'}</button>
    ${swag ? '' : '<button id="continue-artwork" type="button" hidden>Continue to artwork</button>'}
    <button id="fallback" type="button" hidden>Open in browser</button>
    ${swag ? '<button id="recover-swag" type="button" hidden>Check status</button>' : ''}
  </div>
</div>
<script>${mcpCardTypographyScript}${script}</script>
</body>
</html>`;
}

export function readCollectionPickerApp(uri = COLLECTION_PICKER_APP_URI) {
  return {
    contents: [
      {
        uri,
        mimeType: COLLECTION_PICKER_APP_MIME,
        text: collectionPickerAppHtml(uri === SWAG_PICKER_URI || SWAG_PICKER_LEGACY_URIS.includes(uri)),
        _meta: collectionPickerAppResourceMeta(),
      },
    ],
  };
}
