import { CATALOG_PRODUCT_CARD_MIME } from './catalogProductCard.js';
import { CHAT_UPLOADS } from './chatFileUpload.js';
import {
  startUpload, uploadWidgetConfig, uploadWidgetControls, uploadWidgetHeader, uploadCardStyles,
} from './chatFileUploadApp.js';
import { mcpCardStyles, mcpCardTypographyScript } from './mcpCardStyles.js';

export const WALLET_SETUP_URI = 'ui://shelfmerch/wallet-setup-v2.html';
export const WALLET_SETUP_LEGACY_URIS = ['ui://shelfmerch/wallet-setup-v1.html'];

function startWalletSetupCard(uploadConfig, mountUpload) {
  const by = id => document.getElementById(id);
  const status = by('status');
  const pending = new Map();
  let ordinal = 0;
  let busy = false;
  let step = 'details';
  let availability = 'not_configured';
  let form = {
    name: '',
    amount: '',
    validFrom: '',
    validTo: '',
    address: '',
    pinCode: '',
    mobileNumber: '',
    gstin: '',
    fundingMethod: 'online',
    docType: 'Agreement',
    docNumber: '',
  };
  let documentTicketId = '';
  let documentVerified = false;
  let documentState = 'choosing';
  let uploadMounted = false;
  let uploadListenersBound = false;
  let preview = null;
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
      ? withTimeout(bridge.callTool('wallets_setup_card_action', payload), 45_000)
      : rpc('tools/call', { name: 'wallets_setup_card_action', arguments: payload }, 45_000)));
    if (result?.isError || !result?._meta?.walletSetupResult) {
      throw new Error(result?.content?.[0]?.text || 'ShelfMerch could not complete this step.');
    }
    return result._meta.walletSetupResult;
  }

  function generateKey() {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return 'wallet-setup:' + [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  }

  function setStatus(message, tone = '') {
    status.textContent = message || '';
    status.dataset.tone = tone;
  }

  function needsDocument() {
    return form.fundingMethod === 'po_upload' && Number(form.amount || 0) > 0;
  }

  function detailsComplete() {
    return Boolean(
      form.name.trim()
      && form.address.trim()
      && /^\d{6}$/.test(form.pinCode.trim())
      && /^\d{10}$/.test(form.mobileNumber.trim())
      && form.gstin.trim().length === 15
      && form.fundingMethod
      && (form.fundingMethod !== 'online' || Number(form.amount || 0) >= 1),
    );
  }

  function documentReadyForReview() {
    return documentVerified && documentTicketId && form.docNumber.trim();
  }

  async function maybeOpenReview() {
    if (busy || step !== 'details' || !needsDocument() || !detailsComplete() || !documentReadyForReview()) return;
    await openReview();
  }

  async function prepareDocumentUpload() {
    if (busy || uploadMounted || documentState === 'preparing' || documentVerified) return;
    busy = true;
    documentVerified = false;
    documentTicketId = '';
    documentState = 'preparing';
    setStatus('Preparing PDF upload…');
    renderStep();
    try {
      const prepared = await cardAction({
        action: 'prepareDocument',
        docType: form.docType.trim() || 'Agreement',
      });
      documentTicketId = prepared.ticketId;
      documentState = 'awaiting_file';
      const root = by('document-upload-host');
      root.classList.remove('has-upload');
      const summary = root.querySelector('[data-upload="summary"]');
      if (summary) summary.hidden = true;
      root.hidden = false;
      bindUploadStageListeners(root);
      uploadMounted = true;
      mountUpload(uploadConfig, {
        root,
        onVerified: () => void verifyUploadedDocument(),
        result: {
          structuredContent: {
            ticketId: prepared.ticketId,
            expiresAt: prepared.expiresAt,
            status: prepared.status || 'pending',
            ...(prepared.docType ? { docType: prepared.docType } : {}),
          },
          _meta: {
            upload: {
              ticketId: prepared.ticketId,
              expiresAt: prepared.expiresAt,
              fallbackUrl: prepared.fallbackUrl || prepared.browserUploadUrl,
              kind: uploadConfig.tool,
              ...(prepared.docType ? { docType: prepared.docType } : {}),
            },
          },
        },
        request: (method, params, timeoutMs = 45_000) => rpc(method, params, timeoutMs),
      });
      setStatus('');
    } catch (error) {
      documentState = 'choosing';
      uploadMounted = false;
      setStatus(error.message, 'error');
    } finally {
      busy = false;
      renderStep();
    }
  }

  async function ensureDocumentUpload() {
    if (step !== 'details' || !needsDocument() || !detailsComplete() || uploadMounted || busy) return;
    if (documentState !== 'choosing') return;
    await prepareDocumentUpload();
  }

  function reportWidgetHeight() {
    const height = Math.ceil(Math.max(
      document.body.getBoundingClientRect().height,
      document.body.scrollHeight || 0,
      document.documentElement.scrollHeight || 0,
    ));
    window.openai?.notifyIntrinsicHeight?.(height);
    notify('ui/notifications/size-changed', {
      height,
      width: document.documentElement.clientWidth,
    });
  }

  function renderStep() {
    for (const id of ['step-details', 'step-review', 'step-done', 'step-configured']) {
      by(id).hidden = id !== 'step-' + step;
    }
    const poFields = by('po-fields');
    if (poFields) poFields.hidden = step !== 'details' || !needsDocument();
    by('details-next').hidden = needsDocument();
    by('title').textContent = availability !== 'not_configured' ? 'Organisation budget already set up'
      : step === 'details' ? 'Set up organisation budget'
      : step === 'review' ? 'Review organisation budget'
      : 'Organisation budget submitted';
    by('subtitle').textContent = availability !== 'not_configured'
      ? 'Use top-up or department allocation instead of restarting first-time setup.'
      : step === 'details'
      ? (needsDocument()
        ? 'Enter budget details, then upload the agreement or PO. Review opens after the PDF is verified.'
        : 'Enter budget details and billing information. Nothing is saved until you confirm the preview.')
      : step === 'review'
      ? 'Confirm the preview to create the organisation wallet. Card details are never collected here.'
      : (created?.nextStep === 'payment_required'
        ? 'Wallet created. Continue with hosted Razorpay checkout from the assistant.'
        : 'Wallet created and waiting for finance approval.');

    by('details-next').disabled = busy || !detailsComplete();
    const uploadBtn = by('document-upload-btn');
    if (uploadBtn) {
      uploadBtn.hidden = documentState !== 'choosing' || uploadMounted;
      uploadBtn.disabled = busy;
    }
    by('review-confirm').disabled = busy || !preview?.confirmationId;
    by('review-back').disabled = busy;
    reportWidgetHeight();
    if (step === 'details') void ensureDocumentUpload();
  }

  function renderRows(container, rows) {
    container.replaceChildren();
    for (const [label, value] of rows) {
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = label;
      dd.textContent = value;
      container.append(dt, dd);
    }
  }

  function setupPayload() {
    return {
      name: form.name.trim(),
      amount: Number(form.amount || 0),
      fundingMethod: form.fundingMethod,
      address: form.address.trim(),
      pinCode: form.pinCode.trim(),
      mobileNumber: form.mobileNumber.trim(),
      gstin: form.gstin.trim().toUpperCase(),
      ...(form.validFrom ? { validFrom: form.validFrom } : {}),
      ...(form.validTo ? { validTo: form.validTo } : {}),
      ...(form.fundingMethod === 'po_upload' ? {
        docType: form.docType.trim() || 'Agreement',
        docNumber: form.docNumber.trim(),
        ...(documentTicketId ? { documentTicketId } : {}),
      } : {}),
    };
  }

  async function openReview() {
    if (needsDocument() && (!documentVerified || !documentTicketId || !form.docNumber.trim())) {
      setStatus('Upload and verify the PDF, then enter the document reference number.', 'error');
      renderStep();
      return;
    }
    busy = true;
    preview = null;
    setStatus('Preparing organisation budget preview…');
    renderStep();
    try {
      preview = await cardAction({ action: 'preparePreview', ...setupPayload() });
      if (!idempotencyKey) idempotencyKey = generateKey();
      const p = preview.preview || {};
      renderRows(by('review-rows'), [
        ['Budget name', p.name || form.name],
        ['Amount', `${p.amount ?? form.amount} ${p.currency || 'INR'}`],
        ['Funding', p.fundingMethod === 'online' ? 'Pay Online (Razorpay)' : 'Upload Agreement / PO'],
        ['Period', `${p.validFrom || form.validFrom || '—'} → ${p.validTo || form.validTo || '—'}`],
        ['Billing address', p.address || form.address],
        ['PIN', p.pinCode || form.pinCode],
        ['Mobile', p.mobileNumber || form.mobileNumber],
        ['GSTIN', p.gstin || form.gstin],
        ...(p.fundingMethod === 'po_upload' ? [
          ['Document type', p.docType || form.docType],
          ['Document number', p.docNumber || form.docNumber],
          ['Document', p.documentReady ? 'Verified PDF ready' : 'Missing'],
        ] : []),
        ['Finance approval', p.financeApprovalRequired ? 'Required after setup' : 'Not required at create'],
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

  function bindField(id, key, transform) {
    by(id).addEventListener('input', event => {
      form[key] = transform ? transform(event.target.value) : event.target.value;
      renderStep();
      if (key === 'docNumber') void maybeOpenReview();
    });
  }

  bindField('budget-name', 'name');
  bindField('budget-amount', 'amount');
  bindField('valid-from', 'validFrom');
  bindField('valid-to', 'validTo');
  bindField('address', 'address');
  bindField('pin-code', 'pinCode');
  bindField('mobile-number', 'mobileNumber');
  bindField('gstin', 'gstin', value => String(value || '').toUpperCase());
  bindField('doc-number', 'docNumber');

  for (const radio of document.querySelectorAll('input[name="fundingMethod"]')) {
    radio.addEventListener('change', event => {
      if (!event.target.checked) return;
      form.fundingMethod = event.target.value;
      documentTicketId = '';
      documentVerified = false;
      documentState = 'choosing';
      uploadMounted = false;
      renderStep();
    });
  }

  by('doc-type').addEventListener('change', event => {
    form.docType = event.target.value;
  });

  by('step-details').addEventListener('submit', event => {
    event.preventDefault();
    if (busy || !detailsComplete()) return;
    if (needsDocument()) {
      void maybeOpenReview();
      return;
    }
    void openReview();
  });

  function bindUploadStageListeners(root) {
    if (uploadListenersBound) return;
    uploadListenersBound = true;
    const fileInput = root.querySelector('[data-upload="file"]');
    const submitBtn = root.querySelector('[data-upload="submit"]');
    fileInput?.addEventListener('change', () => {
      if (documentVerified) return;
      documentState = fileInput.files?.[0] ? 'file_selected' : 'awaiting_file';
      setStatus('');
      renderStep();
    });
    submitBtn?.addEventListener('click', () => {
      if (documentVerified || submitBtn.disabled) return;
      documentState = 'uploading';
      setStatus('Uploading PDF…');
      renderStep();
    });
  }

  async function verifyUploadedDocument() {
    if (!documentTicketId) return;
    documentState = 'verifying';
    setStatus('Verifying uploaded PDF…');
    renderStep();
    try {
      const checked = await cardAction({ action: 'verifyDocument', ticketId: documentTicketId });
      if (!checked?.verified || checked.status !== 'ready') {
        documentVerified = false;
        documentState = 'awaiting_file';
        setStatus('PDF upload has not been verified yet.', 'error');
        renderStep();
        return;
      }
      documentVerified = true;
      documentState = 'verified';
      if (checked.docType) {
        form.docType = checked.docType;
        by('doc-type').value = checked.docType;
      }
      setStatus(form.docNumber.trim() ? '' : 'Enter the document reference number to review.');
      renderStep();
      void maybeOpenReview();
    } catch (error) {
      documentVerified = false;
      documentState = 'awaiting_file';
      setStatus(error.message, 'error');
      renderStep();
    }
  }

  by('document-upload-btn')?.addEventListener('click', async () => {
    if (busy || documentState !== 'choosing') return;
    uploadMounted = false;
    await prepareDocumentUpload();
  });

  by('review-back').addEventListener('click', () => {
    if (busy) return;
    step = 'details';
    preview = null;
    setStatus('');
    renderStep();
  });

  by('review-confirm').addEventListener('click', async () => {
    if (busy || !preview?.confirmationId) return;
    busy = true;
    setStatus('Creating organisation wallet…');
    renderStep();
    try {
      if (!idempotencyKey) idempotencyKey = generateKey();
      created = await cardAction({
        action: 'confirmSetup',
        ...setupPayload(),
        confirmationId: preview.confirmationId,
        idempotencyKey,
      });
      renderRows(by('done-rows'), [
        ['Budget name', created.name || form.name],
        ['Status', created.status || 'created'],
        ['Funding', created.fundingMethod === 'online' ? 'Pay Online' : 'Agreement / PO'],
        ['Next step', created.nextStep || (created.fundingPending ? 'finance_approval' : 'done')],
      ]);
      step = 'done';
      setStatus(created.nextStep === 'payment_required'
        ? 'Wallet created. Continue hosted checkout from the assistant.'
        : 'Wallet created. Finance approval is still required before funds are available.', 'success');
      void acknowledgeCreated();
    } catch (error) {
      setStatus(error.message, 'error');
    } finally {
      busy = false;
      renderStep();
    }
  });

  async function acknowledgeCreated() {
    const prompt = created?.nextStep === 'payment_required'
      ? 'The organisation budget is created. Hosted checkout is next.'
      : 'The organisation budget is created and waiting for finance approval.';
    try {
      await withTimeout(rpc('ui/update-model-context', {
        structuredContent: {
          walletSetup: {
            created: true,
            name: created?.name || form.name,
            amount: Number(form.amount || 0),
            fundingMethod: created?.fundingMethod || form.fundingMethod,
            nextStep: created?.nextStep || '',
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

  function applyTheme(hostContext) {
    const theme = hostContext?.theme || window.openai?.theme || 'light';
    document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
  }

  function boot(meta) {
    const initial = meta?.walletSetup || meta?._meta?.walletSetup || window.openai?.toolOutput || {};
    if (initial.availability && initial.availability !== 'not_configured') {
      availability = initial.availability;
      step = 'configured';
      renderStep();
      return;
    }
    const prefill = initial.prefill || {};
    for (const key of Object.keys(form)) {
      if (prefill[key] == null || prefill[key] === '') continue;
      form[key] = String(prefill[key]);
      const el = by({
        name: 'budget-name',
        amount: 'budget-amount',
        validFrom: 'valid-from',
        validTo: 'valid-to',
        address: 'address',
        pinCode: 'pin-code',
        mobileNumber: 'mobile-number',
        gstin: 'gstin',
        docType: 'doc-type',
        docNumber: 'doc-number',
      }[key]);
      if (el && key !== 'fundingMethod') el.value = form[key];
    }
    if (prefill.fundingMethod) {
      form.fundingMethod = prefill.fundingMethod;
      const radio = document.querySelector(`input[name="fundingMethod"][value="${form.fundingMethod}"]`);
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
    appInfo: { name: 'shelfmerch-wallet-setup', version: '2.0.0' },
    appCapabilities: {},
  }).then(res => { applyTheme(res?.hostContext); notify('ui/notifications/initialized'); }).catch(() => {});
  applyTheme();
  renderStep();
  boot(window.openai?.toolResponseMetadata);
}

const STYLES = `${mcpCardStyles}
${uploadCardStyles}
[hidden] { display: none !important; }
.sm-wallet-card { display: grid; gap: 14px; }
.sm-wallet-field { display: grid; gap: 6px; }
.sm-wallet-field label { font-weight: 600; font-size: 13px; }
.sm-wallet-input { box-sizing: border-box; width: 100%; min-height: 40px; padding: 8px 12px; border-radius: 10px; border: 1px solid var(--sm-border); background: var(--sm-field); color: var(--sm-text); font-size: 14px; }
.sm-wallet-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; }
.sm-funding-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; }
.sm-funding-option { display: flex; gap: 8px; align-items: flex-start; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--sm-border); background: var(--sm-field); cursor: pointer; }
.sm-funding-option strong { display: block; font-size: 14px; }
.sm-funding-option span { display: block; font-size: 12px; color: var(--sm-muted); }
.sm-actions-row { display: flex; flex-wrap: wrap; gap: 10px; }
.sm-actions-row > button { flex: 1 1 140px; }
.sm-secondary-btn { box-sizing: border-box; min-height: 38px; border-radius: 999px; border: 1px solid var(--sm-border); background: transparent; color: var(--sm-text); padding: 7px 14px; font-weight: 600; cursor: pointer; }
.sm-status-line { margin: 0; font-size: 13px; color: var(--sm-muted); min-height: 18px; }
.sm-status-line[data-tone="error"] { color: #d93025; }
.sm-status-line[data-tone="success"] { color: var(--sm-success); font-weight: 600; }
`;

export function readWalletSetupApp(uri = WALLET_SETUP_URI) {
  const documentConfig = uploadWidgetConfig(CHAT_UPLOADS.document);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>${STYLES}</style></head><body class="sm-widget">
<main class="sm-card sm-wallet-card">
  <header>
    <h1 id="title" class="sm-title">Set up organisation budget</h1>
    <p id="subtitle" class="sm-muted">Enter budget details and billing information. Nothing is saved until you confirm the preview.</p>
  </header>

  <form id="step-details" class="sm-wallet-card">
    <div class="sm-wallet-field">
      <label for="budget-name">Budget name</label>
      <input id="budget-name" class="sm-wallet-input" type="text" maxlength="120" placeholder="e.g. Org Budget 2026" autocomplete="off" required>
    </div>
    <div class="sm-wallet-field">
      <label for="budget-amount">Budget amount (INR)</label>
      <input id="budget-amount" class="sm-wallet-input" type="number" min="0" step="1" inputmode="numeric" placeholder="50000">
    </div>
    <div class="sm-wallet-grid">
      <div class="sm-wallet-field">
        <label for="valid-from">Period start</label>
        <input id="valid-from" class="sm-wallet-input" type="date">
      </div>
      <div class="sm-wallet-field">
        <label for="valid-to">Period end</label>
        <input id="valid-to" class="sm-wallet-input" type="date">
      </div>
    </div>
    <div class="sm-wallet-field">
      <label for="address">Billing address</label>
      <input id="address" class="sm-wallet-input" type="text" maxlength="200" required>
    </div>
    <div class="sm-wallet-grid">
      <div class="sm-wallet-field">
        <label for="pin-code">PIN</label>
        <input id="pin-code" class="sm-wallet-input" type="text" inputmode="numeric" maxlength="6" pattern="\\d{6}" required>
      </div>
      <div class="sm-wallet-field">
        <label for="mobile-number">Mobile</label>
        <input id="mobile-number" class="sm-wallet-input" type="text" inputmode="numeric" maxlength="10" pattern="\\d{10}" required>
      </div>
    </div>
    <div class="sm-wallet-field">
      <label for="gstin">GSTIN</label>
      <input id="gstin" class="sm-wallet-input" type="text" maxlength="15" required>
    </div>
    <div class="sm-wallet-field">
      <label>Funding method</label>
      <div class="sm-funding-grid">
        <label class="sm-funding-option">
          <input type="radio" name="fundingMethod" value="online" checked>
          <div><strong>Pay Online</strong><span>Razorpay hosted checkout</span></div>
        </label>
        <label class="sm-funding-option">
          <input type="radio" name="fundingMethod" value="po_upload">
          <div><strong>Upload Agreement / PO</strong><span>Finance approval required</span></div>
        </label>
      </div>
    </div>
    <button id="details-next" class="sm-primary" type="submit" disabled>Continue</button>
  </form>

  <section id="po-fields" class="sm-wallet-card" hidden>
    <div class="sm-wallet-grid">
      <div class="sm-wallet-field">
        <label for="doc-type">Document type</label>
        <select id="doc-type" class="sm-wallet-input">
          <option value="Agreement">Agreement</option>
          <option value="Purchase Order">Purchase Order</option>
          <option value="Work Order">Work Order</option>
        </select>
      </div>
      <div class="sm-wallet-field">
        <label for="doc-number">Document reference number</label>
        <input id="doc-number" class="sm-wallet-input" type="text" maxlength="120">
      </div>
    </div>
    <section id="document-upload-host" class="upload-card" hidden aria-labelledby="document-upload-title">${uploadWidgetHeader(CHAT_UPLOADS.document, 'h2', 'document-upload-title')}${uploadWidgetControls({ ...CHAT_UPLOADS.document, successTitle: 'PO / Agreement uploaded' }, 'data-upload')}</section>
    <button id="document-upload-btn" class="sm-primary" type="button" hidden>Upload PDF</button>
  </section>

  <section id="step-review" class="sm-wallet-card" hidden>
    <dl id="review-rows" class="sm-rows"></dl>
    <div class="sm-actions-row">
      <button id="review-confirm" class="sm-primary" type="button">Confirm &amp; create wallet</button>
      <button id="review-back" class="sm-secondary-btn" type="button">Back</button>
    </div>
  </section>

  <section id="step-done" class="sm-wallet-card" hidden>
    <dl id="done-rows" class="sm-rows"></dl>
  </section>

  <section id="step-configured" class="sm-wallet-card" hidden>
    <p class="sm-muted">An organisation budget already exists for this workspace.</p>
  </section>

  <p id="status" class="sm-status-line" role="status" aria-live="polite"></p>
</main>
<script>${mcpCardTypographyScript}(${startWalletSetupCard})(${JSON.stringify(documentConfig)}, ${startUpload});</script>
</body></html>`;
  return { contents: [{ uri, mimeType: CATALOG_PRODUCT_CARD_MIME, text: html }] };
}
