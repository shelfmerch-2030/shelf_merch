import { CATALOG_PRODUCT_CARD_MIME } from './catalogProductCard.js';
import { uploadResourceDomains } from './chatFileUploadApp.js';
import { mcpCardStyles, mcpCardTypographyScript } from './mcpCardStyles.js';

export const SWAG_STORE_URI = 'ui://shelfmerch/swag-store-v3.html';
export const PREVIOUS_SWAG_STORE_URI = 'ui://shelfmerch/swag-store-v2.html';
export const SWAG_PUBLISH_REVIEW_URI = 'ui://shelfmerch/swag-publish-review-v4.html';
export const PREVIOUS_SWAG_PUBLISH_REVIEW_URI = 'ui://shelfmerch/swag-publish-review-v3.html';
export const SWAG_PUBLISH_CONFIRM_URI = 'ui://shelfmerch/swag-publish-confirm-v3.html';
export const PREVIOUS_SWAG_PUBLISH_CONFIRM_URI = 'ui://shelfmerch/swag-publish-confirm-v2.html';
export const SWAG_PUBLISHED_URI = 'ui://shelfmerch/swag-published-v4.html';
export const PREVIOUS_SWAG_PUBLISHED_URI = 'ui://shelfmerch/swag-published-v3.html';
export const SWAG_PUBLISHED_LEGACY_URIS = ['ui://shelfmerch/swag-published-v2.html'];
const PUBLISHED_URIS = new Set([SWAG_PUBLISHED_URI, PREVIOUS_SWAG_PUBLISHED_URI, ...SWAG_PUBLISHED_LEGACY_URIS]);

function startSwagPhase4Card(step) {
  const by = id => document.getElementById(id);
  const status = by('status');
  const retry = by('retry');
  const pending = new Map();
  let current;
  let ordinal = 0;
  let busy = false;
  let uncertain = false;
  let sentReference = '';
  let handoffFailed = false;
  let selectedShopId = '';

  function notify(method, params) {
    window.parent.postMessage({ jsonrpc: '2.0', method, params }, '*');
  }

  function withTimeout(promise, timeout) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('ShelfMerch did not respond in time.')), timeout);
    })]).finally(() => clearTimeout(timer));
  }

  function rpc(method, params, timeout = 30_000) {
    const id = ++ordinal;
    const response = new Promise((resolve, reject) => {
      pending.set(id, message => {
        if (message.error) reject(new Error(message.error.message || 'Action failed.'));
        else resolve(message.result);
      });
      window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
    });
    return withTimeout(response, timeout).finally(() => pending.delete(id));
  }

  function unwrap(result) {
    while (result && !result.content && !result._meta && !result.isError && (result.mcp_tool_result || result.call_tool_result || result.result)) {
      result = result.mcp_tool_result ?? result.call_tool_result ?? result.result;
    }
    return result;
  }

  async function action(name, input) {
    const args = { reference: current.reference, cardId: current.card.id, action: name,
      ...(name !== 'status' && name !== 'renewHandoff' && { revision: current.card.revision, input }),
    };
    const bridge = window.openai;
    const result = unwrap(await (typeof bridge?.callTool === 'function'
      ? withTimeout(bridge.callTool('collections_swag_card_action', args), 45_000)
      : rpc('tools/call', { name: 'collections_swag_card_action', arguments: args }, 45_000)));
    if (result?.isError || result?._meta?.swagError || result?.structuredContent?.success === false || !result?._meta?.swagResult) {
      const error = new Error(result?._meta?.swagError?.message || result?.structuredContent?.message || result?.content?.[0]?.text || 'Action failed.');
      error.code = result?._meta?.swagError?.code || result?.structuredContent?.code;
      throw error;
    }
    return result._meta.swagResult;
  }

  function renderSummary(summary) {
    const box = by('summary');
    if (!box) return;
    box.replaceChildren();
    const rows = Object.entries(summary || {});
    box.hidden = !rows.length;
    for (const [label, value] of rows) {
      const term = document.createElement('dt');
      const desc = document.createElement('dd');
      term.textContent = label;
      desc.textContent = value;
      box.append(term, desc);
    }
  }

  function renderStores() {
    const list = by('stores');
    if (!list) return;
    list.replaceChildren();
    const stores = current?.state?.stores || [];
    if (!selectedShopId && current?.state?.shopId) selectedShopId = current.state.shopId;
    if (!stores.length) {
      const note = document.createElement('p');
      note.className = 'sm-muted';
      note.textContent = 'No eligible swag stores are available yet. Create a store in ShelfMerch, then return to this saved draft.';
      list.append(note);
      return;
    }
    for (const store of stores) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'store-option';
      btn.dataset.shopId = store.id;
      btn.setAttribute('aria-pressed', String(selectedShopId === store.id));
      const title = document.createElement('strong');
      title.textContent = store.name || 'Unnamed store';
      const meta = document.createElement('span');
      meta.className = 'sm-muted';
      meta.textContent = store.status || 'active';
      btn.append(title, meta);
      btn.addEventListener('click', () => {
        if (busy || current?.card.completed) return;
        selectedShopId = store.id;
        renderStores();
        renderControls();
        if (step === 'publish') void chooseStore();
      });
      list.append(btn);
    }
  }

  function safeMockupUrl(raw) {
    if (!raw) return '';
    try {
      const parsed = new URL(raw);
      if (parsed.username || parsed.password) return '';
      if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) {
        return parsed.href;
      }
    } catch { /* Invalid URL is treated as preview-error, not missing customization. */ }
    return '';
  }

  function renderPreview(card, badge, item) {
    const frame = document.createElement('div');
    frame.className = 'preview-frame';
    const placeholder = document.createElement('p');
    placeholder.className = 'preview-placeholder sm-muted';
    placeholder.textContent = 'Loading preview…';
    const retryPreview = document.createElement('button');
    retryPreview.type = 'button';
    retryPreview.className = 'retry-preview';
    retryPreview.textContent = 'Retry preview';
    retryPreview.hidden = true;
    card.append(frame, retryPreview);

    let currentUrl = item.mockupUrl || '';

    function loadImage(rawUrl) {
      const href = safeMockupUrl(rawUrl);
      if (!href) {
        placeholder.hidden = true;
        frame.replaceChildren();
        badge.dataset.state = 'preview-error';
        badge.textContent = 'Preview couldn’t load';
        retryPreview.hidden = false;
        return;
      }
      badge.dataset.state = 'loading';
      badge.textContent = 'Loading preview…';
      placeholder.hidden = false;
      retryPreview.hidden = true;
      const img = document.createElement('img');
      img.alt = 'Customized mockup for ' + (item.name || 'product');
      img.hidden = true;
      img.addEventListener('load', () => {
        if (!img.isConnected) return;
        placeholder.hidden = true;
        img.hidden = false;
        badge.dataset.state = 'completed';
        badge.textContent = 'Mockup ready';
      }, { once: true });
      img.addEventListener('error', () => {
        if (!img.isConnected) return;
        img.remove();
        placeholder.hidden = true;
        badge.dataset.state = 'preview-error';
        badge.textContent = 'Preview couldn’t load';
        retryPreview.hidden = false;
      }, { once: true });
      frame.replaceChildren(placeholder, img);
      img.src = href;
    }

    retryPreview.addEventListener('click', async () => {
      retryPreview.disabled = true;
      badge.dataset.state = 'loading';
      badge.textContent = 'Loading preview…';
      try {
        const refreshed = await action('status');
        const updated = (refreshed?.state?.products || []).find(p => p.catalogProductId === item.catalogProductId);
        if (updated?.mockupUrl) currentUrl = updated.mockupUrl;
      } catch { /* Fall back to retrying the current mockup URL. */ }
      retryPreview.disabled = false;
      loadImage(currentUrl);
    });

    loadImage(currentUrl);
  }

  function renderProducts() {
    const grid = by('products');
    if (!grid) return;
    grid.replaceChildren();
    for (const item of current?.state?.products || []) {
      const card = document.createElement('article');
      card.className = 'product';
      card.dataset.productId = item.catalogProductId || '';
      const name = document.createElement('h3');
      name.textContent = item.name || 'Product';
      const metaParts = [];
      if (item.variant) {
        const v = [item.variant.color, item.variant.size].filter(Boolean).join(' · ') || item.variant.sku;
        if (v) metaParts.push(v);
      }
      if (item.placement?.area) metaParts.push('Area: ' + item.placement.area);
      const badge = document.createElement('p');
      badge.className = 'badge';
      if (!item.designed) {
        const missingState = item.mockupStatus === 'failed' ? 'failed' : 'missing';
        badge.dataset.state = missingState;
        badge.textContent = missingState === 'failed' ? 'Customization failed' : 'Customization missing';
      } else {
        badge.dataset.state = 'loading';
        badge.textContent = 'Loading preview…';
      }
      card.append(name);
      if (metaParts.length) {
        const meta = document.createElement('p');
        meta.className = 'product-meta sm-muted';
        meta.textContent = metaParts.join(' · ');
        card.append(meta);
      }
      card.append(badge);
      grid.append(card);
      if (item.designed) renderPreview(card, badge, item);
    }
  }

  function safeStoreUrl(raw) {
    if (!raw) return '';
    try {
      const parsed = new URL(raw);
      if (parsed.username || parsed.password) return '';
      if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) {
        return parsed.href;
      }
    } catch { /* Ignore an unusable store link. */ }
    return '';
  }

  function renderDetails() {
    const details = by('details');
    if (!details) return;
    details.replaceChildren();
    const review = current?.state?.publishReview;
    const receipt = current?.state?.publishReceipt;
    const rows = [];
    if (step === 'publish' && review) {
      rows.push(['Collection', review.collectionName], ['Destination store', review.storeName],
        ['Products', String(review.totalProducts)], ['Status', review.collectionStatus]);
      if (review.warnings?.length) rows.push(['Warnings', review.warnings.join(' ')]);
    } else if (step === 'published' && receipt) {
      rows.push(['Collection', receipt.collectionName || current?.state?.name || ''],
        ['Destination store', receipt.shopName || ''],
        ['Published products', String(receipt.publishedProductCount ?? 0)],
        ['Status', receipt.verified ? 'Published' : 'Verification needed']);
      const storeUrl = receipt.verified ? safeStoreUrl(receipt.storeUrl) : '';
      if (storeUrl) rows.push(['Store link', storeUrl, 'link']);
    }
    details.hidden = !rows.length;
    for (const [label, value, kind] of rows) {
      const term = document.createElement('dt');
      const desc = document.createElement('dd');
      term.textContent = label;
      if (kind === 'link') {
        const link = document.createElement('a');
        link.href = value;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = value;
        desc.append(link);
      } else if (step === 'published' && label === 'Status') {
        const badge = document.createElement('span');
        badge.className = 'sm-status';
        badge.dataset.tone = value === 'Published' ? 'approved' : 'pending';
        badge.textContent = value;
        desc.append(badge);
      } else {
        desc.textContent = value;
      }
      details.append(term, desc);
    }
  }

  function reportWidgetHeight() {
    const collapsed = document.body.classList.contains('is-step-complete') && !status.textContent;
    const card = document.querySelector('main.sm-card');
    const measured = Math.ceil(collapsed
      ? Math.min(document.body.getBoundingClientRect().height || 0, 1)
      : Math.max(card?.getBoundingClientRect().height || 0, card?.scrollHeight || 0));
    const height = collapsed ? Math.min(measured || 0, 1) : measured;
    window.openai?.notifyIntrinsicHeight?.(height);
    notify('ui/notifications/size-changed', { height, width: document.documentElement.clientWidth });
  }

  function showFlowCompletion() {
    const panel = by('panel');
    if (panel) panel.hidden = true;
    const summary = by('summary');
    if (summary) summary.hidden = true;
    document.body.classList.add('is-step-complete');
    reportWidgetHeight();
  }

  function closeCompletedWidget() {
    if (!document.body.classList.contains('is-step-complete') || status.textContent) return;
    reportWidgetHeight();
    try { void window.openai?.requestClose?.(); } catch { /* Host may keep the collapsed iframe. */ }
  }

  function showRecovery(message) {
    document.body.classList.remove('is-step-complete');
    const panel = by('panel');
    if (panel) panel.hidden = true;
    const summary = by('summary');
    if (summary) summary.hidden = true;
    status.textContent = message;
    retry.hidden = false;
    reportWidgetHeight();
  }

  function renderControls() {
    const primary = by('primary');
    const secondary = by('secondary');
    const complete = Boolean(current?.card.completed);
    const panel = by('panel');
    if (panel) panel.hidden = (complete && step !== 'published') || handoffFailed || document.body.classList.contains('is-step-complete');
    retry.hidden = !(complete && current?.nextCard && (!sentReference || current.nextCard.reference !== sentReference));
    retry.disabled = busy;
    if (complete && step !== 'published' && !uncertain && !handoffFailed) retry.hidden = true;
    if (handoffFailed) retry.hidden = false;
    if (primary) {
      if (step === 'publish') {
        const ready = Boolean(current?.state?.publishReview?.readyToPublish);
        const stale = Boolean(current?.state?.publishReview?.confirmationStale);
        primary.hidden = complete;
        primary.disabled = busy || uncertain || !ready || stale || !selectedShopId
          || !current?.card.allowedActions?.includes('confirmPublish');
        primary.textContent = 'Confirm & Publish';
      } else if (step === 'published') {
        const verified = Boolean(current?.state?.publishReceipt?.verified);
        primary.hidden = verified;
        primary.disabled = busy || !current?.card.allowedActions?.includes('verifyPublish');
        primary.textContent = 'Verify publication';
      }
    }
    if (secondary) secondary.hidden = true;
    reportWidgetHeight();
  }

  async function followUp() {
    const next = current.nextCard;
    if (!next || next.step !== 'published' || (next.reference === sentReference && sentReference)) return;
    if (!next.reference) throw new Error('The next step needs a fresh link. Select Open next step.');
    const prompt = 'Show my published collection.';
    await rpc('ui/update-model-context', {
      structuredContent: { swagCollection: {
        reference: current.reference, cardReference: next.reference, step: next.step,
        collectionName: current.state?.name,
      } },
    }, 5000).catch(() => {});
    const bridge = window.openai;
    const sent = bridge && typeof bridge.sendFollowUpMessage === 'function'
      ? await withTimeout(bridge.sendFollowUpMessage({ prompt, scrollToBottom: true }), 15_000)
      : await rpc('ui/message', { role: 'user', content: [{ type: 'text', text: prompt }] }, 15_000);
    if (sent?.isError) throw new Error('Could not open the next step.');
    sentReference = next.reference;
    bridge?.setWidgetState?.({ swagHandoff: next.reference });
    status.textContent = '';
  }

  async function handoff() {
    showFlowCompletion();
    try {
      await followUp();
      closeCompletedWidget();
    } catch {
      handoffFailed = true;
      showRecovery('This step is saved. Select Open next step to try again.');
    }
  }

  async function chooseStore() {
    if (busy || !current || current.card.completed || !selectedShopId) return;
    busy = true;
    renderControls();
    status.textContent = 'Saving store…';
    try {
      const saved = await action('selectStore', { collectionId: current.state.collectionId, shopId: selectedShopId });
      show(saved);
      status.textContent = saved.state.lastError || '';
    } catch (error) {
      status.textContent = error.message;
      try { show(await action('status')); }
      catch { uncertain = true; }
    } finally {
      busy = false;
      renderControls();
    }
  }

  function show(state, initialize = false) {
    current = state;
    const review = state.state?.publishReview;
    const receipt = state.state?.publishReceipt;
    if (state.card.completed && step !== 'published') {
      showFlowCompletion();
      renderControls();
      return;
    }
    if (step === 'publish' && review) {
      by('title').textContent = `Publish ${review.collectionName} to ${review.storeName}?`;
    } else if (step === 'publish') {
      by('title').textContent = 'Publish collection';
    } else if (step === 'published') {
      const verified = Boolean(receipt?.verified);
      by('title').textContent = verified ? 'Collection published' : 'Publication verification needed';
      by('heading')?.classList.toggle('is-success', verified);
      const icon = by('heading-icon');
      if (icon) {
        icon.innerHTML = verified
          ? '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 10.5l3.5 3.5 7.5-8"/></svg>'
          : '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5m0 3h.01"/></svg>';
      }
      const subtitle = by('subtitle');
      if (subtitle) {
        subtitle.textContent = verified ? 'Published successfully' : 'Verify this publication before treating the collection as live.';
        subtitle.classList.toggle('positive', verified);
      }
    }
    const collection = by('collection');
    if (collection) collection.textContent = state.state?.name ? `Collection: ${state.state.name}` : '';
    renderStores();
    renderProducts();
    renderDetails();
    renderSummary({});
    if (initialize && state.card.completed && state.nextCard && step !== 'published') {
      status.textContent = 'This step is saved. Select Open next step if the next card did not open.';
    }
    renderControls();
  }

  by('primary')?.addEventListener('click', async () => {
    if (busy || !current) return;
    busy = true;
    uncertain = false;
    renderControls();
    status.textContent = step === 'publish' ? 'Publishing…' : 'Saving…';
    try {
      const collectionId = current.state.collectionId;
      let saved;
      if (step === 'publish') {
        if (!current.state.shopId && selectedShopId) {
          current = await action('selectStore', { collectionId, shopId: selectedShopId });
        }
        const prepared = await action('reviewPublish', { collectionId, shopId: current.state.shopId || selectedShopId });
        current = prepared;
        saved = await action('confirmPublish', {
          collectionId,
          shopId: prepared.state.shopId,
          ...(prepared.state.publishReview?.manifestHash && { manifestHash: prepared.state.publishReview.manifestHash }),
        });
      } else {
        saved = await action('verifyPublish', { collectionId });
      }
      show(saved);
      status.textContent = saved.state.lastError || '';
      if (saved.card.completed) await handoff();
    } catch (error) {
      status.textContent = error.message;
      try { show(await action('status')); }
      catch { uncertain = true; }
    } finally {
      busy = false;
      renderControls();
    }
  });

  by('secondary')?.addEventListener('click', async () => {
    if (busy || !current || step !== 'publish') return;
    busy = true;
    renderControls();
    status.textContent = 'Returning to review…';
    try {
      const saved = await action('cancelPublish', { collectionId: current.state.collectionId });
      show(saved);
      if (saved.card.completed) await handoff();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      busy = false;
      renderControls();
    }
  });

  retry.addEventListener('click', async () => {
    if (busy || !current) return;
    busy = true;
    renderControls();
    status.textContent = 'Opening the next step…';
    try {
      handoffFailed = false;
      show(await action('renewHandoff'));
      await followUp();
      closeCompletedWidget();
    } catch (error) {
      handoffFailed = true;
      showRecovery(error.message);
    } finally {
      busy = false;
      renderControls();
    }
  });

  async function boot(payload) {
    const data = unwrap(payload);
    const initial = data?._meta?.swag || data?.swag;
    if (!initial || current) return;
    const cached = window.openai?.widgetState?.swagHandoff;
    if (typeof cached === 'string') sentReference = cached;
    show(initial, true);
    busy = true;
    renderControls();
    try { show(await action('status'), true); }
    catch { uncertain = true; status.textContent = 'Check the saved step before continuing.'; }
    finally { busy = false; renderControls(); }
  }

  function theme(context) {
    const value = context?.theme || window.openai?.theme;
    if (value === 'light' || value === 'dark') document.documentElement.dataset.theme = value;
  }

  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.data?.jsonrpc !== '2.0') return;
    const { id, method, params } = event.data;
    if (pending.has(id)) pending.get(id)(event.data);
    else if (method === 'ui/notifications/tool-result') void boot(params);
    else if (method === 'ui/notifications/host-context-changed') theme(params);
  });
  window.addEventListener('openai:set_globals', event => void boot(event.detail?.globals?.toolResponseMetadata));
  rpc('ui/initialize', { protocolVersion: '2026-01-26', appInfo: { name: 'shelfmerch-swag-' + step, version: '1.0.0' }, appCapabilities: {} })
    .then(result => { theme(result?.hostContext); notify('ui/notifications/initialized'); }).catch(() => {});
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => reportWidgetHeight()).observe(document.body);
  theme();
  void boot(window.openai?.toolResponseMetadata);
}

export function swagPhase4AppHtml(step) {
  const titles = {
    publish: 'Publish collection',
    published: 'Collection published',
  };
  const published = step === 'published';
  const body = published
    ? '<dl id="details" class="sm-rows" hidden></dl>'
    : '<div id="stores" class="stores"></div><dl id="details" class="sm-rows sm-section" hidden></dl><div id="products"></div>';
  const actions = published
    ? '<button id="primary" class="sm-primary" type="button" disabled>Verify publication</button>'
    : '<button id="primary" class="sm-primary" type="button" disabled>Confirm &amp; Publish</button>';
  const heading = published
    ? `<header id="heading" class="card-heading"><span id="heading-icon" class="heading-icon" aria-hidden="true"></span><div class="heading-copy"><h1 id="title" class="sm-title">${titles.published}</h1><p id="subtitle" class="heading-sub"></p></div></header>`
    : `<h1 id="title" class="sm-title">${titles.publish}</h1><p id="collection" class="sm-muted"></p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>${mcpCardStyles}
html,body{height:auto;min-height:0}
body.sm-widget.is-step-complete{padding:0;margin:0;min-height:0;height:auto}
body.sm-widget.is-step-complete .sm-card{display:none}
.sm-card{display:grid;gap:14px} [hidden]{display:none!important} p{margin:0}
#panel{display:grid;gap:12px} .stores{display:grid;gap:8px}
.store-option{display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border:1px solid var(--sm-border);border-radius:10px;background:var(--sm-field);color:var(--sm-text);text-align:left;cursor:pointer}
.store-option[aria-pressed=true]{border-color:var(--sm-accent);box-shadow:0 0 0 1px var(--sm-accent)}
#products{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}
.product{display:grid;gap:6px;padding:10px;border:1px solid var(--sm-border);border-radius:12px;background:var(--sm-field);align-content:start}
.product h3{margin:0;font-size:14px;font-weight:650} .product-meta{font-size:12px}
.preview-frame{display:grid;place-items:center;min-height:132px;border-radius:8px;background:light-dark(#fff,#0b0b0b);overflow:hidden}
.preview-frame img{width:100%;height:auto;max-height:160px;object-fit:contain;display:block}
.preview-placeholder{font-size:12px;padding:12px;text-align:center}
.badge{margin:0;font-size:12px;font-weight:650} .badge[data-state=completed]{color:var(--sm-success)} .badge[data-state=loading]{color:var(--sm-muted)} .badge[data-state=missing],.badge[data-state=failed],.badge[data-state=preview-error]{color:light-dark(#a12626,#ffada7)}
.retry-preview{justify-self:start;border:1px solid var(--sm-border);background:var(--sm-field);color:var(--sm-text);border-radius:999px;padding:4px 10px;font-size:12px;cursor:pointer}
.actions{display:flex;gap:8px;flex-wrap:wrap} #secondary,#retry{border:1px solid var(--sm-border);background:var(--sm-field);color:var(--sm-text);border-radius:999px;padding:6px 14px;cursor:pointer}
#status:empty{display:none}
.card-heading{display:grid;grid-template-columns:44px minmax(0,1fr);gap:12px;align-items:center;margin:0}
.card-heading .heading-icon{display:grid;place-items:center;width:44px;height:44px;border-radius:12px;background:var(--sm-field);border:1px solid var(--sm-border);color:var(--sm-text)}
.card-heading.is-success .heading-icon{border-radius:999px;border:0;background:#16c656;color:#0b0b0b}
.card-heading svg{display:block;width:20px;height:20px}
.card-heading .heading-copy{min-width:0}
.card-heading .sm-title{font-size:17px;font-weight:700;letter-spacing:-.015em}
.card-heading .heading-sub{margin:2px 0 0;font-size:13.5px;line-height:1.4;color:var(--sm-muted)}
.heading-sub.positive{color:var(--sm-success);font-weight:650}
.published-card #details{border-block-start:1px solid var(--sm-border);padding-block-start:14px}
.published-card #details a{color:var(--sm-text);text-underline-offset:3px;overflow-wrap:anywhere}
.published-card .sm-status[data-tone="pending"]{color:light-dark(#794500,#ffda8b);background:light-dark(#fff0cf,#493414)}
</style></head><body class="sm-widget"><main class="sm-card${published ? ' published-card' : ''}">
${heading}
<div id="panel" hidden>${body}${actions}</div>
${published ? '' : '<dl id="summary" class="sm-rows sm-section" hidden></dl>'}
<p id="status" class="sm-muted" role="status"></p>
<button id="retry" type="button" hidden>Open next step</button>
</main><script>${mcpCardTypographyScript}(${startSwagPhase4Card.toString()})(${JSON.stringify(step)});</script></body></html>`;
}

export function readSwagPhase4App(uri = SWAG_STORE_URI) {
  const step = PUBLISHED_URIS.has(uri) ? 'published' : 'publish';
  return {
    contents: [{
      uri,
      mimeType: CATALOG_PRODUCT_CARD_MIME,
      text: swagPhase4AppHtml(step),
      _meta: {
        ui: {
          prefersBorder: false,
          ...(step === 'publish' && { csp: { resourceDomains: uploadResourceDomains() } }),
        },
        'openai/ui': { availableDisplayModes: ['inline'], preferredDisplayMode: 'inline' },
      },
    }],
  };
}
