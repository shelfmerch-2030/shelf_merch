import { CATALOG_PRODUCT_CARD_MIME } from './catalogProductCard.js';
import { CHAT_UPLOADS } from './chatFileUpload.js';
import {
  startUpload, uploadWidgetConfig, uploadWidgetControls, uploadWidgetHeader, uploadCardStyles, uploadResourceDomains,
} from './chatFileUploadApp.js';
import { mcpCardStyles, mcpCardTypographyScript } from './mcpCardStyles.js';

export const SWAG_ARTWORK_URI = 'ui://shelfmerch/swag-artwork-v2.html';
export const PREVIOUS_SWAG_ARTWORK_URI = 'ui://shelfmerch/swag-artwork-v1.html';
export const SWAG_CUSTOMIZE_URI = 'ui://shelfmerch/swag-customize-v2.html';
export const PREVIOUS_SWAG_CUSTOMIZE_URI = 'ui://shelfmerch/swag-customize-v1.html';
export const SWAG_REVIEW_URI = 'ui://shelfmerch/swag-review-v2.html';
export const PREVIOUS_SWAG_REVIEW_URI = 'ui://shelfmerch/swag-review-v1.html';

const STORE_TOOL = 'collections_swag_store_artwork';

function startSwagPhase3Card(step, uploadConfig, mountUpload) {
  const by = id => document.getElementById(id);
  const status = by('status');
  const retry = by('retry');
  const pending = new Map();
  let current;
  let ordinal = 0;
  let busy = false;
  let uncertain = false;
  let sentReference;
  let uploadStarted = false;

  function notify(method, params) {
    window.parent.postMessage({ jsonrpc: '2.0', method, params }, '*');
  }

  function withTimeout(promise, timeout) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('ShelfMerch did not respond.')), timeout);
    })]).finally(() => clearTimeout(timer));
  }

  function rpc(method, params, timeout = 15_000) {
    const id = ++ordinal;
    const response = new Promise((resolve, reject) => {
      pending.set(id, data => data.error ? reject(new Error('ChatGPT could not complete the request.')) : resolve(data.result));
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
    const args = { reference: current.reference, cardId: current.card.id, revision: current.card.revision, action: name, input };
    const bridge = window.openai;
    const result = unwrap(await (typeof bridge?.callTool === 'function'
      ? withTimeout(bridge.callTool('collections_swag_card_action', args), 60_000)
      : rpc('tools/call', { name: 'collections_swag_card_action', arguments: args }, 60_000)));
    if (result?.isError || !result?._meta?.swagResult) {
      throw new Error(result?.content?.[0]?.text || 'ShelfMerch could not verify this step.');
    }
    return result._meta.swagResult;
  }

  function productCount() {
    return (current?.state?.products || []).length;
  }

  function designedCount() {
    return (current?.state?.products || []).filter(item => item.designed).length;
  }

  function renderSummary(complete) {
    if (!complete) {
      by('summary').hidden = true;
      by('summary').replaceChildren();
      return;
    }
    const rows = Object.entries(current.card.summary || {}).flatMap(([label, value]) => {
      const term = document.createElement('dt');
      const detail = document.createElement('dd');
      term.textContent = label;
      detail.textContent = value;
      return [term, detail];
    });
    by('summary').replaceChildren(...rows);
    by('summary').hidden = !rows.length;
  }

  function renderProducts() {
    const host = by('products');
    if (!host) return;
    host.replaceChildren();
    for (const item of current.state.products || []) {
      const card = document.createElement('article');
      card.className = 'product';
      const heading = document.createElement('h3');
      heading.textContent = item.name || 'Product';
      const badge = document.createElement('p');
      badge.className = 'badge';
      badge.dataset.state = item.mockupStatus || (item.designed ? 'completed' : 'missing');
      badge.textContent = badge.dataset.state === 'completed' ? 'Mockup ready'
        : badge.dataset.state === 'failed' ? 'Needs retry' : 'Mockup missing';
      card.append(heading, badge);
      host.append(card);
      if (badge.dataset.state === 'completed') renderPreview(card, badge, item);
    }
  }

  function renderPreview(card, badge, item) {
    let url;
    try { url = new URL(item.mockupUrl); } catch { /* Older drafts may have invalid URLs. */ }
    if (!url || url.username || url.password || !(url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) {
      badge.dataset.state = 'preview-error';
      badge.textContent = 'Preview couldn’t load';
      return;
    }
    const preview = document.createElement('div');
    const retryPreview = document.createElement('button');
    retryPreview.type = 'button';
    retryPreview.className = 'retry-preview';
    retryPreview.textContent = 'Retry preview';
    card.append(preview, retryPreview);

    function loadPreview() {
      badge.dataset.state = 'loading';
      badge.textContent = 'Loading preview…';
      retryPreview.hidden = true;
      const image = document.createElement('img');
      image.alt = 'Mockup for ' + (item.name || 'product');
      image.hidden = true;
      image.addEventListener('load', () => {
        if (!image.isConnected) return;
        image.hidden = false;
        badge.dataset.state = 'completed';
        badge.textContent = 'Mockup ready';
        renderControls();
      }, { once: true });
      image.addEventListener('error', () => {
        if (!image.isConnected) return;
        image.remove();
        badge.dataset.state = 'preview-error';
        badge.textContent = 'Preview couldn’t load';
        retryPreview.hidden = false;
        renderControls();
      }, { once: true });
      preview.replaceChildren(image);
      image.src = url.href;
    }

    retryPreview.addEventListener('click', loadPreview);
    loadPreview();
  }

  function renderControls() {
    const complete = Boolean(current?.card.completed);
    by('panel').hidden = !current || complete;
    renderSummary(complete);
    const next = current?.nextCard;
    retry.hidden = !uncertain && (!complete || (step === 'review' ? false : !next));
    if (step === 'review' && complete) {
      retry.hidden = true;
    } else {
      retry.textContent = uncertain ? 'Check status' : sentReference && next?.reference === sentReference ? 'Check next step' : 'Open next step';
    }
    retry.disabled = busy;
    const primary = by('primary');
    if (!primary) return;
    if (step === 'artwork') {
      primary.hidden = true;
    } else if (step === 'customize') {
      primary.hidden = complete;
      primary.disabled = busy || uncertain || !current?.card.allowedActions?.includes('applyArtwork');
      primary.textContent = designedCount() ? 'Retry missing mockups' : 'Apply artwork';
    } else {
      primary.hidden = complete;
      const ready = productCount() > 0 && designedCount() === productCount() &&
        by('products').querySelectorAll('.badge[data-state="completed"]').length === productCount();
      primary.disabled = busy || uncertain || !ready || !current?.card.allowedActions?.includes('reviewMockups');
      primary.textContent = 'Confirm mockups';
    }
  }

  async function followUp() {
    const next = current.nextCard;
    const allowed = step === 'artwork' ? ['customize']
      : step === 'customize' ? ['review', 'artwork']
      : ['store'];
    if (!next || !allowed.includes(next.step) || (next.reference === sentReference && sentReference)) return;
    if (!next.reference) throw new Error('The next step needs a fresh link. Select Open next step.');
    const prompt = next.step === 'customize' ? 'Continue to artwork customization.'
      : next.step === 'review' ? 'Review my saved product mockups.'
      : next.step === 'store' ? 'Continue to store selection.'
      : next.step === 'artwork' ? 'Continue to artwork upload.'
      : 'Continue my swag collection.';
    const context = await rpc('ui/update-model-context', { structuredContent: { swagCollection: {
      reference: current.reference, cardReference: next.reference, step: next.step,
    } } }, 5000);
    if (context?.isError) throw new Error('ChatGPT could not receive the saved step.');
    const bridge = window.openai;
    const result = typeof bridge?.sendFollowUpMessage === 'function'
      ? await withTimeout(bridge.sendFollowUpMessage({ prompt, scrollToBottom: true }), 8000)
      : await rpc('ui/message', { role: 'user', content: [{ type: 'text', text: prompt }] }, 8000);
    if (result?.isError) throw new Error('ChatGPT could not open the next step.');
    sentReference = next.reference;
    try { bridge?.setWidgetState?.({ ...bridge.widgetState, swagHandoff: { cardId: current.card.id, reference: sentReference } }); } catch { /* Server claims each next card once. */ }
    status.textContent = 'Next step requested.';
  }

  async function handoff() {
    try { await followUp(); }
    catch { status.textContent = 'This step is saved. Select Open next step to try again.'; }
  }

  function show(state, initialize = false) {
    current = state;
    by('title').textContent = state.card.completed
      ? (step === 'artwork' ? 'Artwork uploaded' : step === 'customize' ? 'Mockups saved' : 'Mockups reviewed')
      : (step === 'artwork' ? 'Upload artwork' : step === 'customize' ? 'Customize products' : 'Review mockups');
    if (by('collection')) by('collection').textContent = state.state.name || '';
    if (by('products')) renderProducts();
    if (step === 'customize' || step === 'review') {
      const missing = productCount() - designedCount();
      if (!state.card.completed && state.state.lastError) status.textContent = state.state.lastError;
      else if (!state.card.completed && missing > 0) {
        status.textContent = missing + (missing === 1 ? ' product still needs a mockup.' : ' products still need mockups.');
      } else if (!initialize) status.textContent = status.textContent || '';
    }
    renderControls();
  }

  async function ensureArtworkUpload() {
    if (step !== 'artwork' || !current || current.card.completed || uploadStarted) return;
    uploadStarted = true;
    status.textContent = 'Preparing artwork upload…';
    try {
      const prepared = await action('prepareArtwork', { collectionId: current.state.collectionId });
      show(prepared);
      const upload = prepared.result;
      if (!upload?.ticketId) throw new Error('Artwork ticket missing.');
      if (upload.status === 'ready') {
        const verified = await action('verifyArtwork', {
          collectionId: current.state.collectionId, artworkTicketId: upload.ticketId || current.state.artworkTicketId,
        });
        show(verified);
        status.textContent = '';
        if (verified.card.completed) await handoff();
        return;
      }
      const root = by('upload');
      root.hidden = false;
      mountUpload(uploadConfig, {
        root,
        onVerified: () => void finishArtworkUpload(),
        result: {
          structuredContent: { ticketId: upload.ticketId, expiresAt: upload.expiresAt, status: upload.status || 'pending' },
          _meta: { upload: {
            ticketId: upload.ticketId,
            expiresAt: upload.expiresAt,
            kind: uploadConfig.tool,
          } },
        },
        request: (method, params, timeoutMs = 45_000) => rpc(method, params, timeoutMs),
      });
      status.textContent = root.querySelector('[data-upload="choose"]').hidden
        ? 'File uploads are unavailable in this ChatGPT session. Reopen this card in a session that supports file uploads.' : '';
    } catch (error) {
      uploadStarted = false;
      status.textContent = error.message;
      uncertain = true;
      renderControls();
    }
  }

  async function finishArtworkUpload() {
    if (busy || current.card.completed) return;
    busy = true;
    renderControls();
    try {
      const verified = await action('verifyArtwork', {
        collectionId: current.state.collectionId, artworkTicketId: current.state.artworkTicketId,
      });
      show(verified);
      status.textContent = '';
      if (verified.card.completed) await handoff();
    } catch (error) {
      uncertain = true;
      status.textContent = error.message;
    } finally {
      busy = false;
      renderControls();
    }
  }

  by('primary')?.addEventListener('click', async () => {
    if (busy || uncertain || !current || current.card.completed || by('primary').disabled) return;
    busy = true;
    renderControls();
    status.textContent = step === 'customize' ? 'Creating mockups…' : 'Saving…';
    try {
      const collectionId = current.state.collectionId;
      const artworkTicketId = current.state.artworkTicketId;
      const saved = step === 'customize'
        ? await action(current.state.artwork?.status === 'expired' ? 'recoverArtwork' : 'applyArtwork',
          { collectionId, artworkTicketId })
        : await action('reviewMockups', { collectionId });
      show(saved);
      status.textContent = saved.state.lastError || '';
      if (saved.card.completed) await handoff();
      else if (step === 'customize' && saved.nextCard?.step === 'artwork') {
        status.textContent = 'Artwork expired. Open the next upload card to continue.';
        await handoff();
      }
    } catch (error) {
      try {
        show(await action('status'));
        status.textContent = current.card.completed ? '' : error.message;
        if (current.card.completed) await handoff();
      } catch {
        uncertain = true;
        status.textContent = 'ShelfMerch could not check whether this step was saved.';
      }
    } finally {
      busy = false;
      renderControls();
    }
  });

  retry.addEventListener('click', async () => {
    if (busy || !current) return;
    busy = true;
    renderControls();
    try {
      const checkingSent = !uncertain && sentReference && current.nextCard?.reference === sentReference;
      const saved = await action(uncertain || checkingSent ? 'status' : 'renewHandoff');
      uncertain = false;
      show(saved, true);
      status.textContent = '';
      if (checkingSent && saved.nextCard) {
        sentReference = undefined;
        status.textContent = 'ChatGPT has not opened the next card yet. You can request it again.';
      } else if (saved.card.completed && saved.nextCard && step !== 'review') await handoff();
      else if (saved.card.completed) status.textContent = step === 'review'
        ? 'Mockups confirmed. You can stop here with this unpublished draft.'
        : 'Use the next card in this conversation.';
      else if (step === 'artwork') {
        uploadStarted = false;
        await ensureArtworkUpload();
      }
    } catch { status.textContent = 'ShelfMerch could not check the saved step. Try again.'; }
    finally { busy = false; renderControls(); }
  });

  async function boot(result) {
    const data = unwrap(result);
    const swag = data?._meta?.swag || data?.swag;
    if (!swag || swag.card.step !== step || current) return;
    current = swag;
    busy = true;
    const cached = window.openai?.widgetState?.swagHandoff;
    if (cached?.cardId === current.card.id) sentReference = cached.reference;
    try {
      show(await action('status'), true);
      if (!current.card.completed && step === 'artwork') await ensureArtworkUpload();
    } catch {
      uncertain = true;
      status.textContent = 'Check the saved step before continuing.';
    } finally {
      busy = false;
      renderControls();
    }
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
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => notify('ui/notifications/size-changed', {
    height: Math.ceil(document.body.getBoundingClientRect().height), width: document.documentElement.clientWidth,
  })).observe(document.body);
  theme();
  void boot(window.openai?.toolResponseMetadata);
}

export function swagPhase3AppHtml(step) {
  const titles = {
    artwork: 'Upload artwork',
    customize: 'Customize products',
    review: 'Review mockups',
  };
  const upload = step === 'artwork'
    ? `<section id="upload" class="upload-card" hidden aria-labelledby="upload-title">
  ${uploadWidgetHeader(CHAT_UPLOADS.artwork, 'h2', 'upload-title')}
  ${uploadWidgetControls({ ...CHAT_UPLOADS.artwork, successTitle: 'Artwork uploaded' }, 'data-upload')}
</section>`
    : '';
  const uploadArgs = step === 'artwork' ? `, ${JSON.stringify(uploadWidgetConfig({
    ...CHAT_UPLOADS.artwork, tool: STORE_TOOL, statusTool: 'products_get_artwork_upload',
  }))}, (${startUpload.toString()})` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>${mcpCardStyles}
${uploadCardStyles}
.sm-card{display:grid;gap:14px} [hidden]{display:none!important} p{margin:0}
#panel{display:grid;gap:12px} #products{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(140px,1fr))}
.product{display:grid;gap:8px;padding:10px;border:1px solid var(--sm-border);border-radius:12px;background:var(--sm-field)}
.product h3{margin:0;font-size:14px;font-weight:650} .product img{width:100%;height:140px;object-fit:contain;border-radius:8px;background:light-dark(#fff,#0b0b0b)}
.badge{margin:0;font-size:12px;font-weight:650} .badge[data-state=completed]{color:var(--sm-success)} .badge[data-state=missing],.badge[data-state=failed],.badge[data-state=preview-error]{color:light-dark(#a12626,#ffada7)}
.retry-preview{justify-self:start;border:1px solid var(--sm-border);background:var(--sm-field);color:var(--sm-text);border-radius:999px;padding:5px 12px}
#status:empty{display:none} #retry{justify-self:start;border:1px solid var(--sm-border);background:var(--sm-field);color:var(--sm-text);border-radius:999px;padding:5px 12px}
</style></head><body class="sm-widget"><main class="sm-card">
<h1 id="title" class="sm-title">${titles[step]}</h1>
<p id="collection" class="sm-muted"></p>
<div id="panel" hidden>${upload}<div id="products"></div>
${step === 'artwork' ? '' : '<button id="primary" class="sm-primary" type="button" disabled>Continue</button>'}
</div>
<dl id="summary" class="sm-rows sm-section" hidden></dl>
<p id="status" class="sm-muted" role="status"></p>
<button id="retry" type="button" hidden>Open next step</button>
</main><script>${mcpCardTypographyScript}(${startSwagPhase3Card.toString()})(${JSON.stringify(step)}${uploadArgs});</script></body></html>`;
}

export function readSwagPhase3App(uri = SWAG_ARTWORK_URI) {
  const step = [SWAG_CUSTOMIZE_URI, PREVIOUS_SWAG_CUSTOMIZE_URI].includes(uri) ? 'customize'
    : [SWAG_REVIEW_URI, PREVIOUS_SWAG_REVIEW_URI].includes(uri) ? 'review' : 'artwork';
  return {
    contents: [{
      uri,
      mimeType: CATALOG_PRODUCT_CARD_MIME,
      text: swagPhase3AppHtml(step),
      _meta: {
        ui: { prefersBorder: false, csp: { resourceDomains: uploadResourceDomains() } },
        'openai/ui': { availableDisplayModes: ['inline'], preferredDisplayMode: 'inline' },
        ...(step === 'artwork' && { 'openai/widgetDescription':
          'The artwork upload card is already shown above. Reply with one short sentence matching the tool result reply. Do not invent upload progress or mockups.' }),
      },
    }],
  };
}
