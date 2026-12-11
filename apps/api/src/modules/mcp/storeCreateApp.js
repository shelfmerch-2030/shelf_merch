import { CATALOG_PRODUCT_CARD_MIME } from './catalogProductCard.js';
import { CHAT_UPLOADS } from './chatFileUpload.js';
import {
  startUpload, uploadWidgetConfig, uploadWidgetControls, uploadWidgetHeader, uploadCardStyles,
} from './chatFileUploadApp.js';
import { mcpCardStyles, mcpCardTypographyScript } from './mcpCardStyles.js';

export const STORE_CREATE_URI = 'ui://shelfmerch/store-create-v1.html';

function startStoreCreateCard(uploadConfig, mountUpload) {
  const by = id => document.getElementById(id);
  const status = by('status');
  const pending = new Map();
  let ordinal = 0;
  let busy = false;
  let step = 'details';
  let storeName = '';
  let currencyMode = '';
  let logoDecision = '';
  let logoTicketId = '';
  let logoName = '';
  let uploadMounted = false;
  let review = null;
  let idempotencyKey = '';
  let created = null;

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
      pending.set(id, data => data.error ? reject(new Error(data.error.message || 'ChatGPT could not complete the request.')) : resolve(data.result));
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

  async function cardAction(payload) {
    const bridge = window.openai;
    const result = unwrap(await (typeof bridge?.callTool === 'function'
      ? withTimeout(bridge.callTool('shops_create_card_action', payload), 45_000)
      : rpc('tools/call', { name: 'shops_create_card_action', arguments: payload }, 45_000)));
    if (result?.isError || !result?._meta?.storeCreateResult) {
      throw new Error(result?.content?.[0]?.text || 'ShelfMerch could not complete this step.');
    }
    return result._meta.storeCreateResult;
  }

  function generateKey() {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return 'store-create:' + [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  }

  function setStatus(message, tone = '') {
    status.textContent = message || '';
    status.dataset.tone = tone;
  }

  function renderStep() {
    for (const id of ['step-details', 'step-logo', 'step-review', 'step-done']) {
      by(id).hidden = id !== 'step-' + step;
    }
    by('title').textContent = step === 'details' ? 'Create a company store'
      : step === 'logo' ? 'Add a store logo?'
      : step === 'review' ? 'Review & publish store'
      : 'Store is live';
    by('subtitle').textContent = step === 'details'
      ? 'Enter your store name and choose its currency. Currency cannot be changed after creation.'
      : step === 'logo'
      ? 'Upload a PNG logo now, or skip and add one later in ShelfMerch.'
      : step === 'review'
      ? 'Default categories and banner are included automatically. Confirm to publish your store live.'
      : 'Your store has been created and published.';

    by('details-next').disabled = busy || !storeName.trim() || !currencyMode;
    by('logo-upload-btn').disabled = busy;
    by('logo-skip-btn').disabled = busy;
    by('logo-back-btn').disabled = busy;
    by('review-confirm').disabled = busy || !review?.confirmationId;
    by('review-back').disabled = busy;
    notify('ui/notifications/size-changed', {
      height: Math.ceil(document.body.getBoundingClientRect().height),
      width: document.documentElement.clientWidth,
    });
  }

  function renderReviewRows(container, rows) {
    container.replaceChildren();
    for (const [label, value] of rows) {
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = label;
      dd.textContent = value;
      container.append(dt, dd);
    }
  }

  async function openReview() {
    busy = true;
    review = null;
    setStatus('Preparing store review…');
    renderStep();
    try {
      const payload = {
        action: 'prepareReview',
        name: storeName.trim(),
        currencyMode,
        logoDecision,
        ...(logoDecision === 'upload' && logoTicketId ? { logoTicketId } : {}),
      };
      review = await cardAction(payload);
      if (!idempotencyKey) idempotencyKey = generateKey();
      const preview = review.preview;
      renderReviewRows(by('review-rows'), [
        ['Store name', preview.name],
        ['Currency', preview.currencyMode === 'points' ? 'Points (₹1 = 2 Points · locked)' : 'INR (₹1 = 1 Credit · locked)'],
        ['Logo', preview.hasLogo ? (logoName || 'Uploaded PNG') : 'Skipped (can add later)'],
        ['Default setup', 'Default categories & dark pattern banner'],
        ['Status after confirm', 'Live immediately'],
      ]);
      step = 'review';
      setStatus('');
    } catch (error) {
      setStatus(error.message, 'error');
    } finally {
      busy = false;
      renderStep();
    }
  }

  by('store-name').addEventListener('input', event => {
    storeName = event.target.value;
    renderStep();
  });

  for (const radio of document.querySelectorAll('input[name="currencyMode"]')) {
    radio.addEventListener('change', event => {
      if (event.target.checked) currencyMode = event.target.value;
      renderStep();
    });
  }

  by('step-details').addEventListener('submit', event => {
    event.preventDefault();
    if (busy || !storeName.trim() || !currencyMode) return;
    step = 'logo';
    setStatus('');
    renderStep();
  });

  by('logo-back-btn').addEventListener('click', () => {
    if (busy) return;
    step = 'details';
    setStatus('');
    renderStep();
  });

  by('logo-skip-btn').addEventListener('click', () => {
    if (busy) return;
    logoDecision = 'skip';
    logoTicketId = '';
    logoName = '';
    void openReview();
  });

  by('logo-upload-btn').addEventListener('click', async () => {
    if (busy) return;
    if (logoTicketId && uploadMounted) {
      logoDecision = 'upload';
      void openReview();
      return;
    }
    busy = true;
    setStatus('Preparing logo upload…');
    renderStep();
    try {
      const prepared = await cardAction({ action: 'prepareLogo' });
      logoDecision = 'upload';
      logoTicketId = prepared.ticketId;
      const root = by('logo-upload-host');
      root.hidden = false;
      uploadMounted = true;
      mountUpload(uploadConfig, {
        root,
        onVerified: () => {
          logoName = root.querySelector('[data-upload="selected"]')?.textContent || 'Uploaded PNG';
          void openReview();
        },
        result: {
          structuredContent: { ticketId: prepared.ticketId, expiresAt: prepared.expiresAt, status: prepared.status || 'pending' },
          _meta: { upload: {
            ticketId: prepared.ticketId,
            expiresAt: prepared.expiresAt,
            fallbackUrl: prepared.fallbackUrl,
            kind: uploadConfig.tool,
          } },
        },
        request: (method, params, timeoutMs = 45_000) => rpc(method, params, timeoutMs),
      });
      setStatus('');
    } catch (error) {
      setStatus(error.message, 'error');
    } finally {
      busy = false;
      renderStep();
    }
  });

  by('review-back').addEventListener('click', () => {
    if (busy) return;
    step = 'logo';
    setStatus('');
    renderStep();
  });

  by('review-confirm').addEventListener('click', async () => {
    if (busy || !review?.confirmationId) return;
    busy = true;
    setStatus('Publishing store…');
    renderStep();
    try {
      created = await cardAction({
        action: 'confirmCreate',
        name: storeName.trim(),
        currencyMode,
        logoDecision,
        ...(logoDecision === 'upload' && logoTicketId ? { logoTicketId } : {}),
        confirmationId: review.confirmationId,
        idempotencyKey: idempotencyKey || generateKey(),
      });
      const rows = [
        ['Store name', created.name],
        ['Status', created.status],
        ['Currency', created.currencyMode === 'points' ? 'Points (₹1 = 2 Points)' : 'INR (₹1 = 1 Credit)'],
        ['Logo', created.hasLogo ? (logoName || 'Uploaded') : 'None (can add later)'],
      ];
      if (created.storefrontUrl) rows.push(['Storefront', created.storefrontUrl]);
      renderReviewRows(by('done-rows'), rows);
      step = 'done';
      setStatus('Store published live. You can now create a swag collection or send points.', 'success');
    } catch (error) {
      setStatus(error.message, 'error');
    } finally {
      busy = false;
      renderStep();
    }
  });

  function applyTheme(context) {
    const value = context?.theme || window.openai?.theme;
    if (value === 'light' || value === 'dark') document.documentElement.dataset.theme = value;
  }

  function boot(payload) {
    const data = unwrap(payload);
    const initial = data?._meta?.storeCreate || data?.storeCreate;
    if (!initial || step !== 'details' || storeName || currencyMode) return;
    if (initial.prefill?.name) {
      storeName = initial.prefill.name;
      by('store-name').value = storeName;
    }
    if (initial.prefill?.currencyMode) {
      currencyMode = initial.prefill.currencyMode;
      const radio = document.querySelector(`input[name="currencyMode"][value="${currencyMode}"]`);
      if (radio) radio.checked = true;
    }
    renderStep();
  }

  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.data?.jsonrpc !== '2.0') return;
    const { id, method, params } = event.data;
    if (pending.has(id)) pending.get(id)(event.data);
    else if (method === 'ui/notifications/tool-result') boot(params);
    else if (method === 'ui/notifications/host-context-changed') applyTheme(params);
  });
  window.addEventListener('openai:set_globals', event => boot(event.detail?.globals?.toolResponseMetadata));
  rpc('ui/initialize', {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'shelfmerch-store-create', version: '1.0.0' },
    appCapabilities: {},
  }).then(res => { applyTheme(res?.hostContext); notify('ui/notifications/initialized'); }).catch(() => {});
  applyTheme();
  renderStep();
  boot(window.openai?.toolResponseMetadata);
}

const STYLES = `${mcpCardStyles}
${uploadCardStyles}
.sm-store-card { display: grid; gap: 14px; }
.sm-store-field { display: grid; gap: 6px; }
.sm-store-field label { font-weight: 600; font-size: 13px; }
.sm-store-input { box-sizing: border-box; width: 100%; min-height: 40px; padding: 8px 12px; border-radius: 10px; border: 1px solid var(--sm-border); background: var(--sm-field); color: var(--sm-text); font-size: 14px; }
.sm-currency-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; }
.sm-currency-option { display: flex; gap: 8px; align-items: flex-start; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--sm-border); background: var(--sm-field); cursor: pointer; }
.sm-currency-option strong { display: block; font-size: 14px; }
.sm-currency-option span { display: block; font-size: 12px; color: var(--sm-muted); }
.sm-actions-row { display: flex; flex-wrap: wrap; gap: 10px; }
.sm-actions-row > button { flex: 1 1 140px; }
.sm-secondary-btn { box-sizing: border-box; min-height: 38px; border-radius: 999px; border: 1px solid var(--sm-border); background: transparent; color: var(--sm-text); padding: 7px 14px; font-weight: 600; cursor: pointer; }
.sm-status-line { margin: 0; font-size: 13px; color: var(--sm-muted); min-height: 18px; }
.sm-status-line[data-tone="error"] { color: #d93025; }
.sm-status-line[data-tone="success"] { color: var(--sm-success); font-weight: 600; }
`;

export function readStoreCreateApp(uri = STORE_CREATE_URI) {
  const logoConfig = uploadWidgetConfig(CHAT_UPLOADS.logo);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>${STYLES}</style></head><body class="sm-widget">
<main class="sm-card sm-store-card">
  <header>
    <h1 id="title" class="sm-title">Create a company store</h1>
    <p id="subtitle" class="sm-muted">Enter your store name and choose its currency. Currency cannot be changed after creation.</p>
  </header>

  <form id="step-details" class="sm-store-card">
    <div class="sm-store-field">
      <label for="store-name">Store name</label>
      <input id="store-name" class="sm-store-input" type="text" maxlength="80" placeholder="e.g. Acme Company Store" autocomplete="off" required>
    </div>
    <div class="sm-store-field">
      <label>Store currency</label>
      <div class="sm-currency-grid">
        <label class="sm-currency-option">
          <input type="radio" name="currencyMode" value="points">
          <div><strong>Points</strong><span>₹1 = 2 Points</span></div>
        </label>
        <label class="sm-currency-option">
          <input type="radio" name="currencyMode" value="inr">
          <div><strong>INR</strong><span>₹1 = 1 Credit</span></div>
        </label>
      </div>
    </div>
    <button id="details-next" class="sm-primary" type="submit" disabled>Continue</button>
  </form>

  <section id="step-logo" class="sm-store-card" hidden>
    <div class="sm-actions-row">
      <button id="logo-upload-btn" class="sm-primary" type="button">Upload logo</button>
      <button id="logo-skip-btn" class="sm-secondary-btn" type="button">Skip logo</button>
    </div>
    <div id="logo-upload-host" hidden>${uploadWidgetHeader(CHAT_UPLOADS.logo)}${uploadWidgetControls(CHAT_UPLOADS.logo)}</div>
    <button id="logo-back-btn" class="sm-secondary-btn" type="button">Back</button>
  </section>

  <section id="step-review" class="sm-store-card" hidden>
    <dl id="review-rows" class="sm-rows"></dl>
    <div class="sm-actions-row">
      <button id="review-confirm" class="sm-primary" type="button">Confirm &amp; publish store</button>
      <button id="review-back" class="sm-secondary-btn" type="button">Back</button>
    </div>
  </section>

  <section id="step-done" class="sm-store-card" hidden>
    <dl id="done-rows" class="sm-rows"></dl>
  </section>

  <p id="status" class="sm-status-line" role="status" aria-live="polite"></p>
</main>
<script>${mcpCardTypographyScript}(${startStoreCreateCard})(${JSON.stringify(logoConfig)}, ${startUpload});</script>
</body></html>`;
  return { contents: [{ uri, mimeType: CATALOG_PRODUCT_CARD_MIME, text: html }] };
}
