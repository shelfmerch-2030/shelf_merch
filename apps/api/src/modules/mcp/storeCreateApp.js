import { CATALOG_PRODUCT_CARD_MIME } from './catalogProductCard.js';
import { CHAT_UPLOADS } from './chatFileUpload.js';
import {
  startUpload, uploadWidgetConfig, uploadWidgetControls, uploadWidgetHeader, uploadCardStyles,
} from './chatFileUploadApp.js';
import { mcpCardStyles, mcpCardTypographyScript } from './mcpCardStyles.js';

export const STORE_CREATE_URI = 'ui://shelfmerch/store-create-v5.html';
export const STORE_CREATE_LEGACY_URIS = [
  'ui://shelfmerch/store-create-v4.html',
  'ui://shelfmerch/store-create-v3.html',
  'ui://shelfmerch/store-create-v2.html',
  'ui://shelfmerch/store-create-v1.html',
];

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
  let logoState = 'choosing';
  let logoVerified = false;
  let logoTicketId = '';
  let logoName = '';
  let uploadMounted = false;
  let uploadListenersBound = false;
  let logoPrepareFailed = false;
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

  function resetLogoUpload() {
    logoState = 'choosing';
    logoVerified = false;
    logoTicketId = '';
    logoName = '';
    const host = by('logo-upload-host');
    if (host) {
      host.hidden = true;
      host.classList.remove('has-upload');
      const summary = host.querySelector('[data-upload="summary"]');
      if (summary) summary.hidden = true;
    }
  }

  function detailsComplete() {
    return Boolean(storeName.trim() && currencyMode);
  }

  function reportWidgetHeight() {
    const card = document.querySelector('main.sm-card');
    const height = Math.ceil(Math.max(
      card?.getBoundingClientRect().height || 0,
      card?.scrollHeight || 0,
    ));
    window.openai?.notifyIntrinsicHeight?.(height);
    notify('ui/notifications/size-changed', {
      height,
      width: document.documentElement.clientWidth,
    });
  }

  function renderStep() {
    const setup = step === 'details';
    by('step-details').hidden = !setup;
    by('step-logo').hidden = !setup || !detailsComplete();
    by('step-review').hidden = step !== 'review';
    by('step-done').hidden = step !== 'done';
    const done = step === 'done';
    const onReview = step === 'review';
    by('heading')?.classList.toggle('is-success', done);
    by('main')?.classList.toggle('published-card', done);
    by('main')?.classList.toggle('review-card', onReview);
    const icon = by('heading-icon');
    if (icon) {
      icon.hidden = false;
      icon.innerHTML = done
        ? '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 10.5l3.5 3.5 7.5-8"/></svg>'
        : onReview
        ? '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 7h8M8 12h8M8 17h5"/><rect x="4" y="3" width="16" height="18" rx="2"/></svg>'
        : '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z"/></svg>';
    }
    by('title').textContent = setup ? 'Create a company store'
      : step === 'review' ? 'Review & publish store'
      : 'Store published';
    by('subtitle').textContent = setup
      ? (detailsComplete()
        ? 'Upload a PNG logo now, or skip and add one later. Nothing is published until you confirm.'
        : 'Enter your store name and choose its currency. Currency cannot be changed after creation.')
      : step === 'review'
      ? 'Default categories and banner are included automatically. Confirm to publish your store live.'
      : 'Published successfully';
    by('subtitle').classList.toggle('positive', done);
    by('subtitle').classList.toggle('sm-muted', !done);

    const stepLogo = by('step-logo');
    stepLogo.dataset.logoState = logoState;
    const uploadActive = logoState !== 'choosing' && logoState !== 'preparing';
    by('logo-upload-host').hidden = !setup || !detailsComplete() || !uploadActive;
    by('logo-upload-btn').hidden = !(setup && detailsComplete() && logoPrepareFailed && logoState === 'choosing' && !uploadMounted);
    by('logo-skip-btn').textContent = uploadActive ? 'Skip logo instead' : 'Skip logo';
    by('details-next').hidden = true;

    by('details-next').disabled = busy || !detailsComplete();
    by('logo-upload-btn').disabled = busy || logoState === 'preparing';
    by('logo-skip-btn').disabled = logoState === 'uploading' || logoState === 'verifying' || (busy && logoState !== 'preparing');
    by('logo-back-btn').hidden = true;
    by('logo-back-btn').disabled = true;
    by('review-confirm').disabled = busy || !review?.confirmationId || (logoDecision === 'upload' && !logoVerified);
    by('review-back').disabled = busy;
    reportWidgetHeight();
    if (setup) void ensureLogoUpload();
  }

  function renderReviewRows(container, rows) {
    container.replaceChildren();
    for (const [label, value, kind] of rows) {
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = label;
      if (kind === 'badge') {
        const badge = document.createElement('span');
        badge.className = 'sm-status';
        badge.dataset.tone = 'approved';
        badge.textContent = value;
        dd.append(badge);
      } else if (kind === 'link') {
        const link = document.createElement('a');
        link.href = value;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = value;
        dd.append(link);
      } else {
        dd.textContent = value;
      }
      container.append(dt, dd);
    }
  }

  async function openReview() {
    if (logoDecision === 'upload' && (!logoVerified || !logoTicketId)) {
      setStatus('Upload and verify your PNG logo first, or choose Skip logo.', 'error');
      renderStep();
      return;
    }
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
  });

  async function prepareLogoUpload() {
    if (busy || uploadMounted || logoState === 'preparing' || logoVerified) return;
    busy = true;
    logoPrepareFailed = false;
    logoDecision = 'upload';
    logoVerified = false;
    logoTicketId = '';
    logoName = '';
    logoState = 'preparing';
    setStatus('Preparing logo upload…');
    renderStep();
    try {
      const prepared = await cardAction({ action: 'prepareLogo' });
      if (logoDecision === 'skip') return;
      logoTicketId = prepared.ticketId;
      logoState = 'awaiting_file';
      const root = by('logo-upload-host');
      root.classList.remove('has-upload');
      const summary = root.querySelector('[data-upload="summary"]');
      if (summary) summary.hidden = true;
      root.hidden = false;
      bindUploadStageListeners(root);
      uploadMounted = true;
      mountUpload(uploadConfig, {
        root,
        onVerified: () => void verifyUploadedLogo(),
        result: {
          structuredContent: {
            ticketId: prepared.ticketId,
            expiresAt: prepared.expiresAt,
            status: prepared.status || 'pending',
          },
          _meta: {
            upload: {
              ticketId: prepared.ticketId,
              expiresAt: prepared.expiresAt,
              fallbackUrl: prepared.fallbackUrl,
              kind: uploadConfig.tool,
            },
          },
        },
        request: (method, params, timeoutMs = 45_000) => rpc(method, params, timeoutMs),
      });
      setStatus('');
    } catch (error) {
      if (logoDecision === 'skip') return;
      resetLogoUpload();
      uploadMounted = false;
      logoPrepareFailed = true;
      setStatus(error.message, 'error');
    } finally {
      if (logoDecision !== 'skip') busy = false;
      renderStep();
    }
  }

  async function ensureLogoUpload() {
    if (step !== 'details' || !detailsComplete() || uploadMounted || busy || logoPrepareFailed) return;
    if (logoState !== 'choosing') return;
    await prepareLogoUpload();
  }

  by('logo-back-btn').addEventListener('click', () => {
    if (busy) return;
    step = 'details';
    setStatus('');
    renderStep();
  });

  by('logo-skip-btn').addEventListener('click', () => {
    if (step !== 'details' || logoState === 'uploading' || logoState === 'verifying') return;
    if (busy && logoState !== 'preparing') return;
    logoDecision = 'skip';
    logoPrepareFailed = false;
    resetLogoUpload();
    uploadMounted = false;
    void openReview();
  });

  function bindUploadStageListeners(root) {
    if (uploadListenersBound) return;
    uploadListenersBound = true;
    const fileInput = root.querySelector('[data-upload="file"]');
    const submitBtn = root.querySelector('[data-upload="submit"]');
    fileInput?.addEventListener('change', () => {
      if (logoVerified) return;
      const picked = fileInput.files?.[0];
      logoState = picked ? 'file_selected' : 'awaiting_file';
      if (picked?.name) logoName = picked.name;
      setStatus('');
      renderStep();
    });
    submitBtn?.addEventListener('click', () => {
      if (logoVerified || submitBtn.disabled) return;
      logoState = 'uploading';
      setStatus('Uploading logo…');
      renderStep();
    });
  }

  async function verifyUploadedLogo() {
    if (!logoTicketId) return;
    logoState = 'verifying';
    setStatus('Verifying uploaded logo…');
    renderStep();
    try {
      const checked = await cardAction({ action: 'verifyLogo', ticketId: logoTicketId });
      if (!checked?.verified || checked.status !== 'ready') {
        logoVerified = false;
        logoState = 'awaiting_file';
        const host = by('logo-upload-host');
        host?.classList.remove('has-upload');
        const summary = host?.querySelector('[data-upload="summary"]');
        if (summary) summary.hidden = true;
        setStatus('Logo upload has not been verified yet. Upload a valid PNG or choose Skip logo.', 'error');
        renderStep();
        return;
      }
      logoVerified = true;
      logoDecision = 'upload';
      logoState = 'verified';
      logoName = checked.originalName || by('logo-upload-host')?.querySelector('[data-upload="selected"]')?.textContent || logoName || 'Uploaded PNG';
      setStatus('');
      renderStep();
      void openReview();
    } catch (error) {
      logoVerified = false;
      logoState = 'awaiting_file';
      setStatus(error.message, 'error');
      renderStep();
    }
  }

  by('logo-upload-btn').addEventListener('click', async () => {
    if (busy || logoState !== 'choosing') return;
    uploadMounted = false;
    await prepareLogoUpload();
  });

  by('review-back').addEventListener('click', () => {
    if (busy) return;
    step = 'details';
    review = null;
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
        ['Status', created.status === 'live' ? 'Live' : created.status, 'badge'],
        ['Currency', created.currencyMode === 'points' ? 'Points (₹1 = 2 Points)' : 'INR (₹1 = 1 Credit)'],
        ['Logo', created.hasLogo ? (logoName || 'Uploaded') : 'None (can add later)'],
      ];
      if (created.storefrontUrl) rows.push(['Storefront', created.storefrontUrl, 'link']);
      renderReviewRows(by('done-rows'), rows);
      step = 'done';
      setStatus('');
      void acknowledgePublished();
    } catch (error) {
      setStatus(error.message, 'error');
    } finally {
      busy = false;
      renderStep();
    }
  });

  async function acknowledgePublished() {
    const prompt = 'The store is published and live.';
    try {
      await withTimeout(rpc('ui/update-model-context', {
        structuredContent: {
          storeCreate: {
            published: true,
            name: created?.name || storeName,
            currencyMode: created?.currencyMode || currencyMode,
            hasLogo: Boolean(created?.hasLogo),
            status: created?.status || 'live',
          },
        },
      }), 2500).catch(() => {});
      const bridge = window.openai;
      const response = typeof bridge?.sendFollowUpMessage === 'function'
        ? await withTimeout(bridge.sendFollowUpMessage({ prompt, scrollToBottom: true }), 8000)
        : await rpc('ui/message', { role: 'user', content: [{ type: 'text', text: prompt }] }, 8000);
      if (response?.isError) throw new Error('Host rejected follow-up.');
    } catch {
      // The receipt stays visible even if chat follow-up is unavailable.
    }
  }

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
    appInfo: { name: 'shelfmerch-store-create', version: '5.0.0' },
    appCapabilities: {},
  }).then(res => { applyTheme(res?.hostContext); notify('ui/notifications/initialized'); }).catch(() => {});
  applyTheme();
  renderStep();
  boot(window.openai?.toolResponseMetadata);
  if (typeof ResizeObserver === 'function') {
    const card = document.querySelector('main.sm-card');
    if (card) new ResizeObserver(() => reportWidgetHeight()).observe(card);
  }
}

const STYLES = `${mcpCardStyles}
${uploadCardStyles}
html, body { height: auto; min-height: 0; }
[hidden] { display: none !important; }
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
.sm-status-line:empty { display: none; }
.card-heading { display: grid; grid-template-columns: 44px minmax(0, 1fr); gap: 12px; align-items: center; margin: 0; }
.card-heading:not(.is-success) { padding-bottom: 14px; border-bottom: 1px solid var(--sm-border); }
.card-heading .heading-icon { display: grid; place-items: center; width: 44px; height: 44px; border-radius: 12px; background: var(--sm-field); border: 1px solid var(--sm-border); color: var(--sm-text); }
.card-heading.is-success .heading-icon { border-radius: 999px; border: 0; background: #16c656; color: #0b0b0b; }
.card-heading svg { display: block; width: 20px; height: 20px; }
.card-heading .heading-copy { min-width: 0; }
.card-heading .sm-title { font-size: 17px; font-weight: 700; letter-spacing: -.015em; }
.card-heading .heading-sub, .card-heading #subtitle { margin: 2px 0 0; font-size: 13.5px; line-height: 1.4; }
.heading-sub.positive, #subtitle.positive { color: var(--sm-success); font-weight: 650; }
.review-card #review-rows, .published-card #done-rows { gap: 8px 16px; }
.published-card #done-rows { border-block-start: 1px solid var(--sm-border); padding-block-start: 14px; }
.published-card #done-rows a { color: var(--sm-text); text-underline-offset: 3px; overflow-wrap: anywhere; }
`;

export function readStoreCreateApp(uri = STORE_CREATE_URI) {
  const logoConfig = uploadWidgetConfig(CHAT_UPLOADS.logo);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>${STYLES}</style></head><body class="sm-widget">
<main id="main" class="sm-card sm-store-card">
  <header id="heading" class="card-heading">
    <span id="heading-icon" class="heading-icon" aria-hidden="true"></span>
    <div class="heading-copy">
      <h1 id="title" class="sm-title">Create a company store</h1>
      <p id="subtitle" class="sm-muted">Enter your store name and choose its currency. Currency cannot be changed after creation.</p>
    </div>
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
    <button id="details-next" class="sm-primary" type="submit" disabled hidden>Continue</button>
  </form>

  <section id="step-logo" class="sm-store-card" data-logo-state="choosing" hidden>
    <section id="logo-upload-host" class="upload-card" hidden aria-labelledby="logo-upload-title">${uploadWidgetHeader(CHAT_UPLOADS.logo, 'h2', 'logo-upload-title')}${uploadWidgetControls({ ...CHAT_UPLOADS.logo, successTitle: 'Store logo uploaded' }, 'data-upload')}</section>
    <div class="sm-actions-row">
      <button id="logo-upload-btn" class="sm-primary" type="button" hidden>Upload logo</button>
      <button id="logo-skip-btn" class="sm-secondary-btn" type="button">Skip logo</button>
    </div>
    <button id="logo-back-btn" class="sm-secondary-btn" type="button" hidden>Back</button>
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
