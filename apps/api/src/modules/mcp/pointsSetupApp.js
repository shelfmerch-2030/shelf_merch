import { POINTS_SETUP_URI, POINTS_STEP_URI } from './pointsSetup.js';
import { directPointsUploadOrigin } from './pointsDirectUpload.js';
import { mcpCardStyles, mcpCardTypographyScript } from './mcpCardStyles.js';

const pointsSetupStyles = `
body.sm-widget{box-sizing:border-box;padding:8px}
html,body{height:auto;min-height:0}
body.sm-widget.is-step-complete{padding:0;margin:0;min-height:0;height:auto}
body.sm-widget.is-step-complete #status:empty{display:none}
[hidden]{display:none!important}
.card-heading{display:grid;grid-template-columns:44px minmax(0,1fr);gap:12px;align-items:center;margin:0 0 16px}
.card-heading:not(.is-success){padding-bottom:14px;border-bottom:1px solid var(--sm-border)}
.card-heading .heading-icon,#review-icon{display:grid;place-items:center;width:44px;height:44px;border-radius:12px;background:var(--sm-field);border:1px solid var(--sm-border);color:var(--sm-text)}
.card-heading.is-success .heading-icon,#review-icon.is-success{border-radius:999px;border:0;background:#16c656;color:#0b0b0b}
.card-heading svg,.option-icon svg,#review-icon svg{display:block;width:20px;height:20px;flex:none}
.card-heading .heading-copy{min-width:0}
.card-heading .sm-title{font-size:17px;font-weight:700;letter-spacing:-.015em}
.card-heading .heading-sub{margin:2px 0 0;font-size:13.5px;line-height:1.4;color:var(--sm-muted)}
p{margin:0 0 10px;overflow-wrap:anywhere}
small{display:block;color:var(--sm-muted);margin-top:2px}
button,input,select{font:inherit;color:inherit;box-sizing:border-box;max-width:100%}
button,input:not([type=checkbox]):not([type=radio]),select{min-height:38px;padding:8px 14px;border:1px solid var(--sm-border);border-radius:999px;background:var(--sm-field)}
button,summary{cursor:pointer}
button:disabled{cursor:default;opacity:.56}
.sm-card button.sm-primary{width:100%;min-height:38px;font-size:14px;font-weight:650}
#allocation-next::after,#configure-continue::after,#send-preview .sm-primary:not(:disabled)::after{content:' →'}
.sm-card button.sm-primary:disabled{background:light-dark(#e6e6e6,#272727);color:var(--sm-muted);opacity:1}
button:hover:not(:disabled),.store-row:hover,.file-picker:hover{border-color:var(--sm-muted)}
input[type=radio]{accent-color:var(--sm-action)}
input[type=checkbox]{accent-color:var(--sm-success)}
.group,form,.employee{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.employee{margin-bottom:8px}
.employee input{flex:1 1 125px;min-width:0}
.muted,.recipient-department{color:var(--sm-muted)}
a{color:var(--sm-text);text-underline-offset:3px}
.stack{display:grid;gap:14px;align-items:stretch}
.stack>:is(label,fieldset){min-width:0}
.field{display:grid;gap:6px}
.field > span,.field{font-weight:600}
.field :is(input,select){width:100%;font-weight:400}
.store-options{border:0;margin:0;padding:0}
.store-options legend{padding:0;margin:0 0 8px;font-weight:600;color:var(--sm-muted);font-size:13px}
#store,#options{display:grid;gap:8px}
.store-row,.option{display:flex;align-items:center;gap:10px;padding:12px 14px;border:1px solid var(--sm-border);border-radius:12px;background:var(--sm-field);overflow-wrap:anywhere}
.store-row{cursor:pointer}
.store-row:has(input:checked){border-color:var(--sm-text)}
.option{text-align:start;width:100%;justify-content:flex-start}
.option::after{content:'›';margin-inline-start:auto;font-size:18px;color:var(--sm-muted)}
.option small{line-height:1.4}
.inline-choice{display:flex;align-items:center;gap:8px;color:var(--sm-muted)}
.inline-choice input,.store-row input,.list input{margin:0;flex:none}
#method-selection-count:empty,#status:empty,.fallback-slot:has([hidden]),.send-feedback:empty,.sm-rows:empty,.review-store:empty{display:none}
.file-control{position:relative}
.file-control input[type=file]{position:absolute;width:1px;height:1px;opacity:0;inset:0;padding:0;min-height:0}
.file-picker,#spreadsheet-library{display:flex;align-items:center;gap:9px;min-height:44px;width:100%;box-sizing:border-box;padding:10px 14px;border:1px solid var(--sm-border);border-radius:12px;background:var(--sm-field);cursor:pointer;overflow-wrap:anywhere;text-align:start}
.file-picker::after,#spreadsheet-library::after{content:'›';margin-inline-start:auto;font-size:17px;color:var(--sm-muted)}
.file-picker svg,#spreadsheet-library svg,.import-file svg,.import-template svg{width:18px;height:18px;flex:none}
#spreadsheet-library:not([hidden]){margin-top:8px}
.file-control:has(.file-picker[hidden]) #spreadsheet-library{margin-top:0}
.file-control input:focus-visible+.file-picker{outline:2px solid var(--sm-text);outline-offset:2px}
.file-control input:disabled+.file-picker{cursor:default;opacity:.56}
.import-template{display:inline-flex;align-items:center;gap:7px;justify-self:start;color:var(--sm-muted)}
.import-template,#import button.text-action{text-decoration:none}
.import-template:hover,#import button.text-action:hover:not(:disabled){text-decoration:underline}
.import-file{display:flex;align-items:center;gap:8px;margin:0}
.import-file strong{flex:1;min-width:0;overflow-wrap:anywhere}
.import-file .sm-status{flex:none;font-size:12px}
#spreadsheet-review{display:grid;gap:12px}
#spreadsheet-review .sm-rows{gap:8px 16px}
#spreadsheet-review details{overflow-wrap:anywhere}
#spreadsheet-review details p{margin:6px 0 0}
#spreadsheet-review .secondary-actions{margin:0}
.sm-card #spreadsheet-review button.sm-primary{display:flex;justify-content:space-between;align-items:center;gap:8px;text-align:start}
#spreadsheet-review .sm-primary:not(:disabled)::after{content:'→'}
.hris-connected,.hris-handoff,.hris-available{display:grid;gap:9px}
.hris-connected+.hris-connected,.hris-handoff+.hris-connected{border-top:1px solid var(--sm-border);padding-top:12px}
#hris-content{display:grid;gap:12px}
.hris-row{display:flex;justify-content:space-between;align-items:center;gap:10px;overflow-wrap:anywhere}
.hris-row > :last-child{flex:none}
.hris-row .sm-status{font-size:12px}
.hris-available h3{font-size:13px;margin:0}
.hris-available ul{list-style:none;margin:0;padding:0}
.hris-available li{min-height:35px;padding:4px 0;border-bottom:1px solid var(--sm-border)}
.hris-available li:last-child{border-bottom:0}
.hris-available button{min-width:72px;min-height:26px;font-size:12px;padding-block:3px}
.hris-handoff p{margin:0}
.hris-handoff a.sm-primary{text-decoration:none}
#hrms button.text-action{text-decoration:none}
#hrms button.text-action:hover:not(:disabled){text-decoration:underline}
.hris-footer{border-top:1px solid var(--sm-border);margin-top:12px;padding-top:8px}
.hris-sync:not(:disabled)::after{content:' →'}
.secondary-actions{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;margin-block:9px}
button.text-action{min-height:28px;background:none;border-color:transparent;color:var(--sm-muted);padding:2px 0;text-decoration:underline;text-underline-offset:3px}
button.text-action:hover:not(:disabled){border-color:transparent;color:var(--sm-text)}
#search-form{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;gap:8px}
#search-form input{min-width:0;width:100%}
.list{margin:8px 0}
.list label{display:grid;grid-template-columns:auto minmax(0,1fr) minmax(0,auto);align-items:center;gap:8px;padding:10px 2px;border-bottom:1px solid var(--sm-border);overflow-wrap:anywhere}
.recipient-department{text-align:end}
.selection-tools{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
#count{white-space:nowrap;font-weight:600}
.review-store{margin:2px 0 0}
.campaign-name{font-size:15px;font-weight:650}
#send-preview,#card-complete-details,#setup-complete{display:grid;gap:14px}
#send-preview .sm-rows,#card-complete-details .sm-rows,#setup-complete .sm-rows{gap:8px 16px}
#send-preview .review-wallet{margin-bottom:-6px}
#send-preview .sm-value{color:var(--sm-success)}
#review-back{display:block;margin:8px auto 0}
.review-people summary{font-weight:600}
.review-people p{margin:7px 0 0}
.positive-balance{color:var(--sm-success);font-weight:650}
.send-feedback{margin:0}
.send-processing{display:flex;align-items:center;gap:8px}
.send-processing::before{content:'';width:13px;height:13px;flex:none;border:2px solid currentColor;border-inline-end-color:transparent;border-radius:50%;animation:send-spin .8s linear infinite}
@keyframes send-spin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.send-processing::before{animation:none}}
.receipt-reference p{font-weight:600;margin:3px 0 0}
#status{margin:8px var(--sm-padding) 0}
#name-recovery{display:grid;gap:8px;margin:10px var(--sm-padding) 0;padding:12px;border:1px solid var(--sm-border);border-radius:12px}
#name-recovery[hidden]{display:none!important}
#name-recovery input{width:100%}
@media(max-width:410px){#search-form{grid-template-columns:1fr auto}#search-form input:first-child{grid-column:1 / -1}}
`;

const icons = Object.fromEntries(Object.entries({
  store: '<path d="M3 9l2-5h14l2 5v2a3 3 0 0 1-5 2 3 3 0 0 1-4 0 3 3 0 0 1-4 0 3 3 0 0 1-5-2V9zm2 5v6h14v-6"/>',
  people: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2zm13-15a3 3 0 0 1 0 6m2 3a4 4 0 0 1 3 4v2"/>',
  file: '<path d="M6 3h8l4 4v14H6zm7 0v5h5M9 12h6m-6 4h6"/>',
  upload: '<path d="M12 16V4m-4 4 4-4 4 4M4 15v5h16v-5"/>',
  download: '<path d="M12 4v12m-4-4 4 4 4-4M4 16v4h16v-4"/>',
  sync: '<path d="M4 9a8 8 0 0 1 14-3l2 3m0-5v5h-5m5 6a8 8 0 0 1-14 3l-2-3m0 5v-5h5"/>',
  add: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8m-4-4v8"/>',
  select: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8 12 3 3 5-6"/>',
  gift: '<rect x="4" y="8" width="16" height="4" rx="1"/><path d="M6 12v8h12v-8m-6-4v12m0-12C4 8 7 0 12 8c5-8 8 0 0 0"/>',
  review: '<rect x="5" y="5" width="14" height="16" rx="2"/><path d="M9 3h6v4H9zm0 9h6m-6 4h6"/>',
  check: '<path d="M4.5 10.5l3.5 3.5 7.5-8"/>',
}).map(([name, shape]) => [name, `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${name === 'check' ? '2.5' : '1.6'}" stroke-linecap="round" stroke-linejoin="round">${shape}</svg>`]));

function startPointsSetup(directOrigin, icons) {
  const by = id => document.getElementById(id);
  const bridge = window.openai;
  let setup, page, selected = new Set(), busy = false, pendingSetup;
  const waiting = new Map();
  const replacedSetupIds = new Set();
  const submittedConfirmations = new Set();
  let ordinal = 0;
  class BridgeTimeout extends Error {}
  async function withTimeout(promise, duration) {
    let timeout;
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new BridgeTimeout('The request timed out. Try again.')), duration);
      })]);
    } finally { clearTimeout(timeout); }
  }
  function transferDiagnostic(stage, classification, error, file, type) {
    const safeNames = ['Error', 'TypeError', 'AbortError', 'NotAllowedError', 'NotReadableError',
      'NotSupportedError', 'SecurityError', 'TimeoutError', 'NetworkError', 'DataError'];
    const mime = typeof type === 'string' ? type.toLowerCase().split(';')[0].trim() : '';
    const mimeCategory = {
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
      'application/vnd.ms-excel': 'xls',
      'text/csv': 'csv',
      'application/csv': 'csv',
      'application/octet-stream': 'binary',
    };
    console.warn('[ShelfMerch] Spreadsheet transfer', {
      stage,
      classification: error instanceof BridgeTimeout ? 'timeout' : classification,
      errorName: error instanceof BridgeTimeout ? 'TimeoutError' : safeNames.find(name => name === error?.name) ?? null,
      mimeCategory: Object.hasOwn(mimeCategory, mime) ? mimeCategory[mime] : mime ? 'other' : 'unknown',
      sizeBytes: Number.isSafeInteger(file?.size) ? file.size : null,
      nativeFile: typeof File === 'function' && file instanceof File,
    });
  }
  function rpc(method, params) {
    const id = ++ordinal;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { waiting.delete(id); reject(new Error('ShelfMerch did not respond. Try again.')); }, 60000);
      waiting.set(id, message => {
        clearTimeout(timeout);
        if (message.error) {
          const error = new Error('ShelfMerch could not complete this step.');
          error.code = message.error.code;
          error.status = message.error.data?.status;
          reject(error);
        }
        else resolve(message.result);
      });
      parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
    });
  }
  function unwrap(result) {
    while (result && !result.structuredContent && !result.content && !result.isError &&
      (result.mcp_tool_result || result.call_tool_result || result.result)) {
      result = result.mcp_tool_result ?? result.call_tool_result ?? result.result;
    }
    return result;
  }
  async function callTool(name, args) {
    const response = typeof bridge?.callTool === 'function'
      ? await withTimeout(bridge.callTool(name, args), 60000)
      : await rpc('tools/call', { name, arguments: args });
    return unwrap(response);
  }
  function actionFailure(result) {
    const candidates = [result?.structuredContent, result?._meta?.setupResult];
    for (const details of candidates) {
      if (details && details.success === false) return details;
    }
    if (result?.isError) return result.structuredContent || {};
    return null;
  }
  async function tool(name, args) {
    const result = await callTool(name, args);
    const details = actionFailure(result);
    if (details) {
      const error = new Error(details.message || result.content?.[0]?.text || 'ShelfMerch could not complete this step.');
      error.code = details.code;
      error.campaignName = details.campaignName;
      error.campaignStatus = details.campaignStatus;
      error.canContinue = details.canContinue === true;
      error.recoveryActions = Array.isArray(details.recoveryActions) ? details.recoveryActions : [];
      error.recoverable = details.recoverable === true || result?.isError !== true;
      throw error;
    }
    const payload = result?._meta?.setupResult ?? (args.action === 'configure' || args.action === 'renameCampaign'
      ? result?.structuredContent : undefined);
    if (!payload || payload.success === false) {
      throw new Error('ChatGPT did not return the ShelfMerch response. Reopen the setup to check your progress.');
    }
    return payload;
  }
  async function action(action, args = {}) {
    try {
      return await tool('campaigns_points_setup_action', { ...setupBinding(), action, ...args });
    } catch (error) {
      if ((action === 'reviewSend' || action === 'send') &&
          ([error?.status, error?.statusCode, error?.code].some(value => [401, 403, 'FORBIDDEN', 'insufficient_scope'].includes(value)) ||
            /insufficient[_\s]scope|permission is required|\b(?:401|403)\b/i.test(error?.message || ''))) {
        throw new Error('Reconnect ShelfMerch and approve wallet allocation and campaign sending permissions, then try again.');
      }
      throw error;
    }
  }
  function setupBinding() {
    return { setupId: setup.setupId, ...(setup.flowCard && { cardId: setup.flowCard.id }) };
  }
  function clearNameRecovery() {
    by('name-recovery')?.replaceChildren();
    if (by('name-recovery')) by('name-recovery').hidden = true;
  }
  function showNameRecovery(error) {
    const host = by('name-recovery');
    if (!host || !error?.recoveryActions?.includes('choose_different_name')) return;
    host.hidden = false;
    host.replaceChildren();
    const hint = line('Enter a different campaign name, then retry the review.');
    const field = document.createElement('input');
    field.type = 'text';
    field.maxLength = 160;
    field.value = setup.name || '';
    field.setAttribute('aria-label', 'New campaign name');
    const save = button('Use this name', async () => {
      const name = field.value.trim();
      if (!name) throw new Error('Enter a campaign name.');
      const next = await action('renameCampaign', { name });
      Object.assign(setup, next);
      by('name').value = setup.name || name;
      clearNameRecovery();
      by('status').textContent = 'Campaign name updated. Review the campaign again when you are ready.';
    });
    save.className = 'sm-primary';
    host.append(hint, field, save);
  }
  function safe(fn) {
    return async () => {
      if (busy || setup?.flowCard?.summary) return;
      busy = true;
      by('status').textContent = '';
      clearNameRecovery();
      try { await fn(); }
      catch (error) {
        by('status').textContent = error.message;
        if (error.code === 'CAMPAIGN_ALREADY_EXISTS') showNameRecovery(error);
        if (setup?.flowCard && error.code === 'STALE_CARD') {
          try {
            const { flowCard } = await action('cardStatus');
            if (flowCard.summary) {
              showFlowCompletion(flowCard);
              closeCompletedWidget();
            }
          } catch { /* Keep the current status if the setup is unavailable. */ }
        }
      }
      finally {
        by('status').classList.remove('send-processing');
        busy = false;
        if (pendingSetup) {
          const result = pendingSetup;
          pendingSetup = undefined;
          boot(...result);
        }
      }
    };
  }
  function button(label, fn) {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = label;
    el.onclick = safe(fn);
    return el;
  }
  function line(text) {
    const el = document.createElement('p');
    el.textContent = text;
    return el;
  }
  function option(label, hint, icon, fn) {
    const el = button('', fn);
    el.className = 'option';
    const mark = document.createElement('span');
    mark.className = 'option-icon';
    mark.setAttribute('aria-hidden', 'true');
    mark.innerHTML = icons[icon];
    const copy = document.createElement('span');
    const title = document.createElement('strong');
    title.textContent = label;
    const detail = document.createElement('small');
    detail.textContent = hint;
    copy.append(title, detail);
    el.append(mark, copy);
    return el;
  }
  function screen(id) {
    const target = by(id);
    const change = target.hidden && document.querySelector('section:not([hidden])');
    for (const el of document.querySelectorAll('section')) el.hidden = el.id !== id;
    if (change) {
      const heading = target.querySelector('h2');
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }
  function onboarding() {
    screen('onboarding');
    by('onboarding-description').hidden = !!setup.page.pagination.total;
    by('method-selection-count').textContent = selected.size ? selected.size + ' selected' : '';
  }
  function showDirectory(next) {
    page = next;
    screen('recipients');
    const list = by('employees');
    list.replaceChildren();
    if (!page.items.length) list.append(line('No employees found.'));
    for (const item of page.items) {
      const label = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selected.has(item.id);
      checkbox.onchange = safe(async () => {
        const ids = new Set(selected);
        if (checkbox.checked) ids.add(item.id);
        else ids.delete(item.id);
        try { selected = new Set((await action('selection', { ids: [...ids] })).recipientIds); }
        finally { showDirectory(page); }
      });
      const name = document.createElement('strong');
      name.textContent = item.name;
      const department = document.createElement('span');
      department.className = 'recipient-department';
      department.textContent = item.department || '';
      label.append(checkbox, name, department);
      list.append(label);
    }
    by('count').textContent = selected.size + ' selected';
    by('previous').disabled = page.pagination.page <= 1;
    by('next').disabled = page.pagination.page >= page.pagination.totalPages;
    by('allocation-next').disabled = selected.size === 0;
  }
  async function search(number) {
    const updated = await action('directory', { page: number, query: by('search').value.trim(), department: by('department').value.trim() });
    selected = new Set(updated.recipientIds);
    if (!by('search').value && !by('department').value) setup.page = updated.page;
    showDirectory(updated.page);
  }
  function addRow() {
    const row = document.createElement('div');
    row.className = 'employee';
    for (const [field, label] of [['name', 'Full name'], ['email', 'Work email'], ['department', 'Department'], ['phone', 'Phone']]) {
      const input = document.createElement('input');
      input.name = field;
      input.placeholder = label;
      input.setAttribute('aria-label', label);
      input.required = field === 'name' || field === 'email';
      input.type = field === 'email' ? 'email' : field === 'phone' ? 'tel' : 'text';
      input.maxLength = field === 'email' ? 200 : field === 'phone' ? 40 : 120;
      row.append(input);
    }
    row.append(button('Remove', () => {
      if (by('entries').children.length > 1) {
        row.remove();
        by('manual-review').replaceChildren();
      }
    }));
    by('entries').append(row);
  }
  function displayEmployeeReview(review, output) {
    output.replaceChildren(line(review.newContacts + ' new · ' + review.invalid + ' invalid · ' + review.duplicates + ' duplicate'));
    for (const error of review.errors) output.append(line('Row ' + error.row + ' — ' + error.message));
    if (review.confirmationId) output.append(button('Confirm and add employees', () => saveEmployees(review.confirmationId)));
  }
  async function saveEmployees(confirmationId) {
    const result = await action('saveEmployees', { confirmationId });
    setup.page = result.page;
    selected = new Set(result.recipientIds);
    showDirectory(result.page);
    by('status').textContent = result.result.added + ' added · ' + result.result.skipped + ' skipped';
  }
  function boot(result, toolOutput) {
    const envelope = unwrap(result);
    const data = envelope?._meta?.setup ?? envelope?.setup;
    const outputId = envelope?.structuredContent?.setupId ?? toolOutput?.setupId;
    if (setup?.card === 'setup' || setup?.flowCard) return;
    if (!data?.setupId || (outputId && outputId !== data.setupId) ||
        data.setupId === setup?.setupId || replacedSetupIds.has(data.setupId)) return;
    // Outside Step 1, require the host to corroborate a replacement setup
    // with its tool output before discarding the current panel.
    if (setup && by('configuration').hidden && outputId !== data.setupId) return;
    if (busy) {
      pendingSetup = [result, toolOutput];
      return;
    }
    if (setup) replacedSetupIds.add(setup.setupId);
    setup = data;
    const savedCard = bridge?.widgetState?.sendPointsCompletedCard;
    const completedCard = data.flowCard?.summary ? data.flowCard
      : data.flowCard && savedCard?.id === data.flowCard.id && savedCard.summary ? savedCard : null;
    if (completedCard) {
      showFlowCompletion(completedCard);
      closeCompletedWidget();
      return;
    }
    if (data.flowCard?.step === 'success') {
      renderSendReceipt(data.receipt);
      return;
    }
    if (data.card === 'setup' && data.completion) {
      showCompletedSetup(data.completion);
      closeCompletedWidget();
      return;
    }
    page = data.page;
    for (const id of ['search', 'department', 'amount']) by(id).value = '';
    for (const id of ['entries', 'manual-review', 'hris-content', 'employees', 'send-preview']) {
      by(id).replaceChildren();
    }
    by('wallet').replaceChildren();
    resetSpreadsheet();
    by('status').textContent = '';
    by('restart-setup').hidden = true;
    by('contacts-link').href = data.contactsUrl;
    selected = new Set(data.recipientIds);
    by('name').value = data.name;
    by('store').replaceChildren();
    for (const shop of data.shops) {
      const row = document.createElement('label');
      row.className = 'store-row';
      const item = document.createElement('input');
      item.type = 'radio';
      item.name = 'store';
      item.required = true;
      item.value = shop.id;
      item.checked = shop.id === data.shopId;
      item.dataset.currency = shop.currencyMode;
      const details = document.createElement('span');
      const title = document.createElement('strong');
      title.textContent = shop.name;
      const summary = document.createElement('small');
      const count = shop.activeProductCount;
      summary.textContent = (shop.currencyMode === 'points' ? 'Points' : 'INR Credits') +
        ' · ' + (count === 0 ? 'No active products' : count + (count === 1 ? ' active product' : ' active products'));
      details.append(title, summary);
      row.append(item, details);
      by('store').append(row);
    }
    by('no-stores').hidden = !!data.shops.length;
    by('configure-continue').disabled = !data.shops.length;
    by('setup-form').hidden = data.card === 'setup' || Boolean(data.flowCard);
    by('store').onchange();
    if (data.flowCard) {
      void safe(restoreFlowCard)();
    } else if (data.card === 'setup') {
      screen('configuration');
      void safe(restoreSetupCard)();
    } else if (data.sendReview?.preview) {
      by('amount').value = data.amount;
      displaySendReview(data.sendReview);
    } else if (data.name && data.shopId) onboarding();
    else screen('configuration');
  }
  function showFlowCompletion(flowCard) {
    if (flowCard) {
      setup.flowCard = flowCard;
      try { bridge?.setWidgetState?.({ ...bridge.widgetState, sendPointsCompletedCard: flowCard }); } catch { /* Server locks the step. */ }
    }
    for (const control of document.querySelectorAll('button, input, select')) control.disabled = true;
    for (const section of document.querySelectorAll('section')) section.hidden = true;
    if (by('name-recovery')) by('name-recovery').hidden = true;
    by('status').textContent = '';
    document.body.classList.add('is-step-complete');
    reportWidgetHeight();
  }
  function reportWidgetHeight() {
    const collapsed = document.body.classList.contains('is-step-complete') && !by('status')?.textContent;
    const measured = Math.ceil(Math.max(
      document.body.getBoundingClientRect().height,
      document.body.scrollHeight || 0,
      document.documentElement.scrollHeight || 0,
    ));
    const height = collapsed ? Math.min(measured || 0, 1) : measured;
    bridge?.notifyIntrinsicHeight?.(height);
    parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height, width: document.body.clientWidth } }, '*');
  }
  function closeCompletedWidget() {
    if (!document.body.classList.contains('is-step-complete') || by('status')?.textContent) return;
    reportWidgetHeight();
    try { void bridge?.requestClose?.(); } catch { /* Host may keep the collapsed iframe. */ }
  }
  async function restoreFlowCard() {
    by('status').textContent = 'Checking this Send Points step…';
    const { flowCard, state, page: currentPage, sendStarted } = await action('cardStatus');
    by('status').textContent = '';
    if (flowCard.summary) {
      showFlowCompletion(flowCard);
      closeCompletedWidget();
      return;
    }
    Object.assign(setup, state, { sendStarted });
    selected = new Set(setup.recipientIds);
    if (currentPage) page = setup.page = currentPage;
    const step = flowCard.step;
    if (step === 'setup') {
      by('setup-form').hidden = false;
      screen('configuration');
    } else if (step === 'methods') onboarding();
    else if (step === 'existing' || flowCard.directoryReady) showDirectory(page);
    else if (step === 'spreadsheet') screen('import');
    else if (step === 'manual') { addRow(); screen('manual'); }
    else if (step === 'hrms') { screen('hrms'); await showHris(); }
    else if (step === 'recipientReview') {
      const names = setup.recipientReview;
      by('recipient-review-count').textContent = names.length + (names.length === 1 ? ' recipient' : ' recipients');
      by('recipient-review-list').replaceChildren(...names.map(person => line(person.name + (person.department ? ' · ' + person.department : ''))));
      by('recipient-review-continue').disabled = names.length === 0;
      screen('recipient-review');
    } else if (step === 'rewards') {
      by('amount').value = setup.amount ?? '';
      await showAllocation();
    } else if (step === 'campaignReview') displaySendReview(setup.sendReview);
  }
  async function handoff(transition) {
    showFlowCompletion(transition.flowCard);
    await requestPointsFollowUp(transition.nextCard);
    closeCompletedWidget();
  }
  const followUpMessages = {
    methods: 'Continue to recipient selection.', existing: 'Select existing employees.', spreadsheet: 'Continue to spreadsheet upload.',
    manual: 'Continue to manual employee entry.', hrms: 'Continue to HRMS setup.', recipientReview: 'Review my selected recipients.',
    rewards: 'Continue to rewards.', campaignReview: 'Review my Send Points campaign.', success: 'Show my Send Points receipt.',
  };
  async function requestPointsFollowUp({ reference, step }) {
    const prompt = followUpMessages[step] || 'Continue my Send Points campaign.';
    try {
      if (reference) {
        await withTimeout(rpc('ui/update-model-context', { structuredContent: { sendPoints: { reference, step } } }), 2500).catch(() => {});
      }
      const response = typeof bridge?.sendFollowUpMessage === 'function'
        ? await withTimeout(bridge.sendFollowUpMessage({ prompt, scrollToBottom: true }), 8000)
        : await withTimeout(rpc('ui/message', { role: 'user', content: [{ type: 'text', text: prompt }] }), 8000);
      if (response?.isError) throw new Error('Host rejected follow-up.');
    } catch {
      by('status').textContent = 'Step saved. Ask ChatGPT to reopen the current Send Points step.';
    }
  }
  async function completeFlow(actionName, args) {
    await handoff(await action(actionName, args));
  }
  function showCompletedSetup(completion) {
    setup.completion = completion;
    by('setup-form').hidden = true;
    showFlowCompletion();
  }
  async function restoreSetupCard() {
    by('status').textContent = 'Checking setup…';
    const { completion } = await action('setupStatus');
    if (completion) {
      showCompletedSetup(completion);
      closeCompletedWidget();
    }
    else {
      by('setup-form').hidden = false;
      by('status').textContent = '';
    }
  }
  const selectedStore = () => by('store').querySelector('input:checked');
  by('store').onchange = () => {
    by('currency-note').hidden = selectedStore()?.dataset.currency !== 'inr';
    by('acknowledge').required = !by('currency-note').hidden;
    by('acknowledge').checked = false;
  };
  by('edit-setup').onclick = () => {
    by('store').onchange();
    by('setup-form').hidden = false;
    screen('configuration');
  };
  by('setup-form').onsubmit = event => {
    event.preventDefault();
    if (by('setup-form').hidden || by('configure-continue').disabled) return;
    void safe(async () => {
      try {
        Object.assign(setup, await action('configure', {
          name: by('name').value.trim(), shopId: selectedStore()?.value, acknowledgeCredits: by('acknowledge').checked,
          ...(setup.card === 'recipients' && { recipientsEditKey: setup.recipientsEditKey }),
        }));
      } catch (error) {
        if (setup.card === 'setup' && error.code === 'SETUP_COMPLETED') {
          by('setup-form').hidden = true;
          await restoreSetupCard();
          return;
        }
        if (error.code === 'ACTOR_INACTIVE' || error.code === 'FORBIDDEN') {
          by('status').textContent = 'Reconnect to ShelfMerch as a company admin in this setup’s workspace, then try again.';
          return;
        }
        if (error.code !== 'NOT_FOUND' &&
            !/^(?:INVALID_ARGUMENT:\s*)?This campaign setup is unavailable or expired\.$/.test(error.message)) throw error;
        by('configure-continue').disabled = true;
        by('restart-setup').hidden = setup.card === 'setup';
        by('status').textContent = setup.card === 'setup' ? 'This setup is no longer available. Ask ChatGPT to open a new Send Points setup.'
          : 'This setup is no longer available. Start a new setup in your connected workspace.';
        return;
      }
      if (setup.flowCard?.step === 'setup') {
        await handoff(setup);
        return;
      }
      if (setup.card === 'setup') {
        showCompletedSetup(setup.completion);
        await requestPointsFollowUp({ reference: setup.reference, step: 'methods' });
        closeCompletedWidget();
        return;
      }
      selected = new Set(setup.recipientIds);
      if (setup.flowCard && setup.flowCard.step !== 'methods') showDirectory(page);
      else onboarding();
    })();
  };
  by('restart-setup').onclick = safe(async () => {
    let result;
    try {
      result = await callTool('campaigns_open_points_setup', {});
    } catch {
      // A host without widget tool access still supports opening a new card from chat.
    }
    if (result?.isError || !result?._meta?.setup?.setupId ||
        (result.structuredContent?.setupId && result.structuredContent.setupId !== result._meta.setup.setupId)) {
      throw new Error('Could not open a new setup here. Ask ChatGPT to open a new Send Points setup.');
    }
    boot(result);
  });
  by('options').append(
    option('Select Existing Employees', 'Search and select from your employee directory.', 'people', () => {
      if (setup.flowCard) return completeFlow('chooseMethod', { method: 'existing' });
      showDirectory(page ?? setup.page);
    }),
    option('Upload Excel / CSV', 'Upload CSV, XLSX or XLS to add employees in bulk.', 'file', () => setup.flowCard
      ? completeFlow('chooseMethod', { method: 'spreadsheet' }) : screen('import')),
    option('Import from HRMS', 'Connect your HR platform and sync your employee directory.', 'sync', async () => {
      if (setup.flowCard) return completeFlow('chooseMethod', { method: 'hrms' });
      screen('hrms'); await showHris();
    }),
    option('Add Employees Manually', 'Add one or multiple employees.', 'add', () => {
      if (setup.flowCard) return completeFlow('chooseMethod', { method: 'manual' });
      if (!by('entries').children.length) addRow();
      by('manual-review').replaceChildren();
      screen('manual');
    }),
  );
  by('add-row').onclick = () => {
    if (by('entries').children.length < 100) addRow();
    by('manual-review').replaceChildren();
  };
  by('manual-form').oninput = () => by('manual-review').replaceChildren();
  by('manual-form').onsubmit = event => {
    event.preventDefault();
    void safe(async () => {
      const rows = Array.from(by('entries').children, row => Object.fromEntries(
        Array.from(row.querySelectorAll('input'), input => [input.name, input.value]),
      ));
      displayEmployeeReview(await action('reviewEmployees', { rows }), by('manual-review'));
    })();
  };
  by('search-form').onsubmit = event => { event.preventDefault(); void safe(() => search(1))(); };
  by('previous').onclick = safe(() => search(page.pagination.page - 1));
  by('next').onclick = safe(() => search(page.pagination.page + 1));
  by('all').onclick = safe(async () => {
    selected = new Set((await action('selection', { all: true })).recipientIds);
    showDirectory(page);
  });
  by('clear').onclick = safe(async () => {
    selected = new Set((await action('selection', { ids: [] })).recipientIds);
    showDirectory(page);
  });
  const changeFlowMethod = safe(() => completeFlow('changeMethod'));
  const changeMethod = () => setup.flowCard ? changeFlowMethod() : onboarding();
  by('add-employees').onclick = changeMethod;
  for (const item of document.querySelectorAll('[data-onboarding-back]')) {
    item.textContent = 'Change selection method';
    item.onclick = changeMethod;
  }
  async function showAllocation() {
    const { wallets } = await action('wallets');
    const select = by('wallet');
    const previous = select.value || setup.walletId;
    const choices = [['', 'Choose a budget'], ...wallets.map(wallet => [wallet.id, wallet.name + ' (' + wallet.currency + ')'])];
    select.replaceChildren(...choices.map(([value, label]) => {
      const item = document.createElement('option');
      item.value = value;
      item.textContent = label;
      return item;
    }));
    select.value = wallets.some(wallet => wallet.id === previous) ? previous : '';
    const points = setup.currency === 'points';
    by('allocation-label').textContent = points ? 'Points per recipient' : 'INR Credits per recipient';
    by('amount').min = points ? '500' : '250';
    by('amount').step = '1';
    by('amount-hint').textContent = points
      ? 'Minimum 500 points (₹250) per recipient. Whole numbers only.'
      : 'Minimum ₹250 per recipient. Whole numbers only.';
    updateAllocationButton();
    screen('allocation');
  }
  function updateAllocationButton() {
    by('review-next').disabled = !by('allocation-form').checkValidity();
  }
  by('allocation-next').onclick = safe(() => setup.flowCard ? completeFlow('reviewRecipients') : showAllocation());
  by('recipient-review-continue').onclick = safe(() => completeFlow('setRewards'));
  by('recipient-review-back').onclick = changeMethod;
  by('allocation-form').oninput = updateAllocationButton;
  by('review-back').onclick = safe(() => setup.flowCard ? completeFlow('backToRewards') : showAllocation());
  const backToFlowRecipients = safe(() => completeFlow('backToRecipients'));
  by('recipient-back').onclick = () => setup.flowCard ? backToFlowRecipients() : showDirectory(page);
  by('allocation-form').onsubmit = event => {
    event.preventDefault();
    if (!event.currentTarget.reportValidity()) return;
    void safe(async () => {
      const next = by('review-next');
      next.disabled = true;
      next.textContent = 'Preparing review…';
      try {
        const review = await action('reviewSend', { walletId: by('wallet').value, amount: Number(by('amount').value) });
        if (setup.flowCard) await handoff(review);
        else displaySendReview(review);
      } finally {
        next.textContent = 'Review campaign';
        if (!setup.flowCard?.summary) updateAllocationButton();
      }
    })();
  };
  const number = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
  const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0 });
  function summaryRows(rows, className = '') {
    const list = document.createElement('dl');
    list.className = 'sm-rows ' + className;
    for (const [label, value, tone] of rows) {
      if (value == null || value === '') continue;
      const term = document.createElement('dt');
      const description = document.createElement('dd');
      term.textContent = label;
      description.textContent = String(value);
      if (tone) description.classList.add(tone);
      list.append(term, description);
    }
    return list;
  }
  function displaySendReview(review) {
    const preview = review.preview;
    const details = by('send-preview');
    const wallet = preview.walletImpact || {};
    const points = (preview.currencyMode || setup.currency) === 'points';
    const amount = Number.isFinite(preview.creditsPerRecipient)
      ? preview.creditsPerRecipient * (points ? 2 : 1) : Number(by('amount').value);
    const campaign = document.createElement('strong');
    campaign.className = 'campaign-name';
    campaign.textContent = preview.campaignName || preview.name;
    const store = line(preview.shopName || setup.shops.find(shop => shop.id === setup.shopId)?.name || '');
    store.className = 'sm-muted review-store';
    const funding = summaryRows([['Wallet', preview.fundingName || by('wallet').selectedOptions[0]?.textContent]], 'review-wallet');
    const recipients = summaryRows([
      ['Recipients', preview.recipientCount],
      [points ? 'Points per recipient' : 'INR Credits per recipient', amount > 0 ? number.format(amount) : null],
    ]);
    const money = value => Number.isFinite(value) ? inr.format(value) : null;
    const budget = summaryRows([
      ['Required', money(preview.totalBudget)], ['Available', money(wallet.unallocatedBefore)],
      ['Remaining', money(wallet.unallocatedAfter), wallet.unallocatedAfter >= 0 ? 'positive-balance' : null],
    ], 'sm-section');
    const total = summaryRows([['Total budget', money(preview.totalBudget)]], 'sm-section');
    total.hidden = true;
    const people = document.createElement('details');
    people.className = 'review-people sm-section';
    const title = document.createElement('summary');
    title.textContent = 'Review recipients';
    people.append(title, ...(preview.recipientIdentities || []).map(person => line(person.name + ' · ' + person.email)));
    const uncertain = 'The request may have completed. Check campaign status before trying again.';
    const feedback = line('');
    feedback.setAttribute('role', 'status');
    feedback.className = 'send-feedback sm-section';
    function sending() {
      by('review-title').textContent = 'Sending points';
      by('review-icon').innerHTML = icons.gift;
      funding.hidden = budget.hidden = people.hidden = by('review-back').hidden = true;
      total.hidden = false;
      confirm.disabled = true;
      confirm.textContent = 'Sending…';
    }
    function sendStatus(message) {
      by('review-title').textContent = 'Send status';
      feedback.classList.remove('send-processing');
      feedback.textContent = message;
      confirm.hidden = true;
    }
    function recoveryAction() {
      if (!setup.flowCard || details.querySelector('.send-recovery')) return;
      const retry = button('Check or retry confirmed send', async () => { retry.remove(); await submit(true); });
      retry.className = 'send-recovery text-action';
      details.append(retry);
    }
    async function submit(retry = false) {
      if (!retry && submittedConfirmations.has(review.confirmationId)) return;
      submittedConfirmations.add(review.confirmationId);
      sending();
      feedback.classList.add('send-processing');
      feedback.textContent = 'Sending points to employees. Please wait...';
      let outcome;
      try {
        try { bridge?.setWidgetState?.({ submittedConfirmation: review.confirmationId }); } catch { /* Keep the local guard. */ }
        outcome = await action('send', { confirmationId: review.confirmationId });
      } catch (error) {
        if (error?.code === 'STALE_CARD') throw error;
        if (['IDEMPOTENT_REPLAY_IN_FLIGHT', 'SEND_POINTS_IN_PROGRESS'].includes(error?.code) ||
            /operation is already in progress|send is already running/i.test(error?.message || '')) {
          feedback.textContent = 'Your campaign is already processing. Check campaign status before trying again.';
          recoveryAction();
        } else if (error?.code === 'CONFIRMATION_EXPIRED' || error?.code === 'CONFIRMATION_INVALID') {
          sendStatus('This confirmation is no longer valid. Open a fresh campaign review.');
          by('review-back').hidden = false;
        } else {
          sendStatus(uncertain);
          recoveryAction();
        }
        return;
      }
      if (setup.flowCard && outcome?.nextCard) {
        await handoff(outcome);
        return;
      }
      if (outcome?.outcome === 'in_progress') {
        feedback.textContent = 'Your campaign is already processing. Check campaign status before trying again.';
        recoveryAction();
        return;
      }
      if (outcome?.outcome !== 'completed') {
        sendStatus(uncertain);
        recoveryAction();
        return;
      }
      renderSendReceipt(outcome);
    }
    const confirm = button('Confirm and send', () => submit());
    confirm.className = 'sm-primary';
    by('review-title').textContent = 'Review campaign';
    by('review-icon').classList.remove('is-success');
    by('review-icon').innerHTML = icons.review;
    by('review').querySelector('.card-heading')?.classList.remove('is-success');
    by('review-back').hidden = false;
    details.replaceChildren(campaign, store, funding, recipients, budget, total, people, feedback, confirm);
    if (setup.sendStarted || bridge?.widgetState?.submittedConfirmation === review.confirmationId) {
      sending();
      sendStatus(uncertain);
      recoveryAction();
    }
    screen('review');
  }
  function renderSendReceipt(outcome) {
    const name = outcome.campaignName || outcome.name;
    const reference = outcome.campaignId || outcome.id;
    const points = outcome.currencyMode === 'points';
    const details = by('send-preview');
    by('review-title').textContent = 'Send complete';
    by('review-icon').classList.add('is-success');
    by('review-icon').innerHTML = icons.check;
    by('review').querySelector('.card-heading')?.classList.add('is-success');
    by('review-back').hidden = true;
    const subtitle = line('Points sent successfully');
    subtitle.className = 'heading-sub positive-balance';
    details.replaceChildren(subtitle, summaryRows([
      ['Campaign', name],
      ['Recipients', Number.isFinite(outcome.recipientCount) ? (outcome.recipientCount === 1 ? '1 employee' : outcome.recipientCount + ' recipients') : null],
      ['Per recipient', Number.isFinite(outcome.creditsPerRecipient) ? (points ? outcome.creditsPerRecipient * 2 : outcome.creditsPerRecipient) + (points ? ' Points' : ' INR Credits') : null],
      ['Total allocation', Number.isFinite(outcome.totalBudget) ? inr.format(outcome.totalBudget) : null], ['Wallet', outcome.fundingName],
    ]));
    if (reference) {
      const ref = document.createElement('div');
      ref.className = 'receipt-reference sm-section';
      const caption = document.createElement('small');
      caption.textContent = 'Campaign reference';
      ref.append(caption, line(reference));
      details.append(ref);
    }
    screen('review');
    void rpc('ui/update-model-context', { structuredContent: {
      outcome: outcome.outcome, campaignId: reference,
      campaignName: name, recipientCount: outcome.recipientCount, creditsPerRecipient: outcome.creditsPerRecipient,
      currencyMode: outcome.currencyMode, totalBudget: outcome.totalBudget, fundingName: outcome.fundingName,
      invitationStatus: outcome.invitationStatus,
    } }).catch(() => {});
  }

  const template = 'First Name,Last Name,Email,Phone,Role,Department,Employee Code,Address,City,State,PIN Code,Country\n';
  by('template').href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(template);
  let libraryFile, pendingSpreadsheet;
  const libraryLabel = directOrigin ? 'Choose from ChatGPT' : 'Choose spreadsheet';
  function resetSpreadsheet() {
    libraryFile = undefined;
    pendingSpreadsheet = undefined;
    by('spreadsheet').value = '';
    by('spreadsheet-library-label').textContent = libraryLabel;
    by('spreadsheet-name').textContent = 'Choose spreadsheet';
    by('spreadsheet-submit').disabled = true;
    by('spreadsheet-submit').textContent = 'Upload and review';
    by('contacts-link').hidden = true;
    by('spreadsheet-review').replaceChildren();
    by('spreadsheet-review').hidden = true;
    by('spreadsheet-entry').hidden = false;
  }
  if (typeof bridge?.uploadFile !== 'function' && typeof bridge?.selectFiles === 'function' &&
      typeof bridge?.getFileDownloadUrl === 'function') {
    by('spreadsheet').hidden = !directOrigin;
    by('spreadsheet-picker').hidden = !directOrigin;
    by('spreadsheet').required = false;
    by('spreadsheet-library').hidden = false;
    by('spreadsheet-library').onclick = safe(async () => {
      const files = await withTimeout(bridge.selectFiles(), 60000);
      if (!files?.length) return;
      if (files.length !== 1) throw new Error('Choose one spreadsheet.');
      libraryFile = files[0];
      pendingSpreadsheet = undefined;
      by('spreadsheet').value = '';
      by('spreadsheet-name').textContent = 'Choose spreadsheet';
      by('spreadsheet-library-label').textContent = libraryFile.fileName || 'Spreadsheet selected';
      by('contacts-link').hidden = true;
      by('spreadsheet-submit').disabled = !libraryFile.fileId;
      by('spreadsheet-submit').textContent = 'Upload and review';
    });
  }
  by('spreadsheet').onchange = () => {
    libraryFile = undefined;
    pendingSpreadsheet = undefined;
    by('spreadsheet-library-label').textContent = libraryLabel;
    by('spreadsheet-name').textContent = by('spreadsheet').files[0]?.name || 'Choose spreadsheet';
    by('contacts-link').hidden = true;
    by('spreadsheet-submit').disabled = !by('spreadsheet').files.length;
    by('spreadsheet-submit').textContent = 'Upload and review';
  };
  async function uploadSpreadsheet(file) {
    const grant = await tool('campaigns_points_setup_begin_upload', {
      ...setupBinding(), name: file.name, size: file.size,
    });
    const url = new URL(grant.url);
    if (url.origin !== directOrigin || url.username || url.password) throw new Error('Invalid upload destination.');
    const response = await fetch(url, { method: 'PUT', headers: grant.headers, body: file,
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error('Direct upload failed.');
    pendingSpreadsheet = { file, uploadId: grant.uploadId };
  }
  function showSpreadsheetReview(name, review) {
    by('status').textContent = '';
    by('contacts-link').hidden = true;
    const output = by('spreadsheet-review');
    const file = document.createElement('div');
    file.className = 'import-file';
    file.innerHTML = icons.file;
    const filename = document.createElement('strong');
    filename.textContent = name;
    filename.tabIndex = -1;
    const badge = document.createElement('span');
    badge.className = 'sm-status';
    badge.dataset.tone = 'approved';
    badge.textContent = 'Uploaded';
    file.append(filename, badge);
    output.replaceChildren(file, summaryRows([
      ['Valid employees', review.valid ?? review.newContacts], ['Invalid rows', review.invalid], ['Duplicates', review.duplicates],
    ], 'sm-section'));
    if (review.errors.length) {
      const issues = document.createElement('details');
      const title = document.createElement('summary');
      title.textContent = 'Review row issues';
      issues.append(title, ...review.errors.map(error => line('Row ' + error.row + ' — ' + error.message)));
      output.append(issues);
    }
    if (review.confirmationId) {
      const confirm = button('Confirm and add employees', async () => {
        confirm.disabled = true;
        confirm.textContent = 'Adding employees…';
        try {
          await saveEmployees(review.confirmationId);
          resetSpreadsheet();
        } catch (error) {
          confirm.disabled = false;
          confirm.textContent = 'Confirm and add employees';
          throw error;
        }
      });
      confirm.className = 'sm-primary';
      const actions = document.createElement('div');
      actions.className = 'sm-section';
      actions.append(confirm);
      output.append(actions);
    }
    const footer = document.createElement('div');
    footer.className = 'secondary-actions';
    const replace = button('Choose another file', () => {
      resetSpreadsheet();
      (by('spreadsheet').hidden ? by('spreadsheet-library') : by('spreadsheet')).focus();
    });
    const back = button('Change selection method', () => setup.flowCard ? completeFlow('changeMethod') : onboarding());
    replace.className = back.className = 'text-action';
    footer.append(replace, back);
    output.append(footer);
    by('spreadsheet-entry').hidden = true;
    output.hidden = false;
    filename.focus();
  }
  by('spreadsheet-form').onsubmit = event => {
    event.preventDefault();
    if (by('spreadsheet-entry').hidden || by('spreadsheet-submit').disabled) return;
    void safe(async () => {
      const file = libraryFile ? undefined : by('spreadsheet').files[0];
      const name = libraryFile?.fileName ?? file?.name;
      const type = libraryFile?.mimeType ?? file?.type;
      if (!/\.(csv|xlsx|xls)$/i.test(name || '') || (file && (file.size > 5 * 1024 * 1024 || !file.size))) {
        throw new Error('Choose a CSV, XLSX, or XLS file up to 5 MB.');
      }
      const canFallback = (libraryFile?.fileId || (file && typeof bridge?.uploadFile === 'function')) &&
        typeof bridge?.getFileDownloadUrl === 'function';
      if (!(directOrigin && file) && !canFallback) {
        by('contacts-link').hidden = false;
        throw new Error('File upload is unavailable in this ChatGPT session.');
      }
      by('status').textContent = 'Uploading spreadsheet…';
      by('status').classList.add('send-processing');
      const controls = ['spreadsheet-submit', 'spreadsheet', 'spreadsheet-library'].map(by);
      for (const control of controls) control.disabled = true;
      let reviewed = false, requireReselection = false;
      try {
        if (directOrigin && file) {
          if (pendingSpreadsheet?.file !== file) {
            try { await uploadSpreadsheet(file); }
            catch (error) {
              if (error.code === 'STALE_CARD') throw error;
              by('contacts-link').hidden = false;
              if (!canFallback) throw new Error('ShelfMerch could not upload the spreadsheet. Try again or use ShelfMerch Contacts.');
              by('status').textContent = 'Uploading through ChatGPT…';
            }
          }
          if (pendingSpreadsheet?.file === file) {
            by('status').textContent = 'Checking uploaded spreadsheet…';
            let review;
            try {
              review = await tool('campaigns_points_setup_finish_upload', { ...setupBinding(),
                uploadId: pendingSpreadsheet.uploadId });
            } catch (error) {
              if (error.code === 'STALE_CARD') throw error;
              if (['UPLOAD_EXPIRED', 'NOT_FOUND', 'REVIEW_SUPERSEDED', 'INVALID_FILE'].includes(error.code)) pendingSpreadsheet = undefined;
              const message = {
                UPLOAD_EXPIRED: 'The spreadsheet upload expired. Upload the file again.',
                NOT_FOUND: 'This spreadsheet upload is unavailable. Reopen the setup and try again.',
                REVIEW_SUPERSEDED: 'A newer employee review is already open. Upload again to start a new review.',
                INVALID_FILE: 'Check the spreadsheet format and include name and work email headers. Use up to 1,000 rows per file.',
                FORBIDDEN: 'Reconnect ShelfMerch and approve employee access before trying again.',
              };
              throw new Error(Object.hasOwn(message, error.code) ? message[error.code] : 'ShelfMerch could not check the uploaded spreadsheet. Select Verify upload to try again.');
            }
            pendingSpreadsheet = undefined;
            showSpreadsheetReview(name, review);
            reviewed = true;
            return;
          }
        }
        const review = await reviewChatSpreadsheet(file, name, type);
        showSpreadsheetReview(name, review);
        reviewed = true;
      } catch (error) {
        requireReselection = ['FILE_HOST_NOT_ALLOWED', 'FILE_LINK_EXPIRED', 'FILE_DOWNLOAD_FAILED'].includes(error.cause?.code);
        throw error;
      } finally {
        const [submit, input, library] = controls;
        input.disabled = library.disabled = false;
        submit.disabled = reviewed || requireReselection || !(input.files.length || libraryFile?.fileId);
        submit.textContent = pendingSpreadsheet ? 'Verify upload' : 'Upload and review';
      }
    })();
  };
  async function reviewChatSpreadsheet(file, name, type) {
    function transferFailed(stage, classification, error) {
      transferDiagnostic(stage, classification, error, file, type);
      by('contacts-link').hidden = false;
      throw new Error('ChatGPT could not transfer this spreadsheet. Try again or import from Contacts in ShelfMerch.');
    }
    let fileId = libraryFile?.fileId;
    if (!fileId) {
      try {
        fileId = (await withTimeout(bridge.uploadFile(file), 60000))?.fileId;
      } catch (error) {
        transferFailed('uploadFile', 'rejected', error);
      }
    }
    if (!fileId) transferFailed('uploadFile', 'missing_file_id');
    let downloadUrl;
    try {
      downloadUrl = (await withTimeout(bridge.getFileDownloadUrl({ fileId }), 12000))?.downloadUrl;
    } catch (error) {
      transferFailed('getFileDownloadUrl', 'rejected', error);
    }
    if (!downloadUrl) transferFailed('getFileDownloadUrl', 'missing_download_url');
    try {
      return await tool('campaigns_points_setup_import', { ...setupBinding(),
        file: { download_url: downloadUrl, file_id: fileId, file_name: name, mime_type: type || undefined } });
    } catch (error) {
      if (error.code === 'STALE_CARD') throw error;
      if (error.code === 'INVALID_FILE') throw new Error('Check the spreadsheet format and include name and work email headers. Use up to 1,000 rows per file.');
      if (!['FILE_HOST_NOT_ALLOWED', 'FILE_LINK_EXPIRED', 'FILE_DOWNLOAD_FAILED'].includes(error.code)) {
        throw new Error('ShelfMerch could not review this spreadsheet. Try again.');
      }
      resetSpreadsheet();
      by('contacts-link').hidden = false;
      throw new Error(error.code === 'FILE_HOST_NOT_ALLOWED'
        ? 'ShelfMerch could not use this download host. Import the spreadsheet in ShelfMerch Contacts.'
        : 'ShelfMerch could not retrieve the spreadsheet. Choose it again for a fresh link.', { cause: error });
    }
  }
  by('refresh-import').onclick = safe(() => search(1));

  const hrisNames = {
    workday: 'Workday', bamboohr: 'BambooHR', gusto: 'Gusto', keka: 'Keka', deel: 'Deel',
    'ukg-pro': 'UKG Pro', hibob: 'HiBob', 'google-workspace': 'Google Workspace', 'zoho-people': 'Zoho People',
  };
  const hrisDate = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

  async function syncHrisProvider(provider) {
    const sync = await action('syncHris', { provider: provider.provider });
    if (sync.page) {
      setup.page = sync.page;
      showDirectory(sync.page);
      return;
    }
    await showHris(sync);
    by('status').textContent = 'Syncing employees…';
    for (let attempt = 0; attempt < 3; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      const read = await action('hris');
      const current = read.providers.find(item => item.provider === provider.provider);
      if (current?.syncStatus === 'failed') {
        await showHris(read);
        throw new Error('Employee sync failed. Try again or check the connection in ShelfMerch.');
      }
      if (current?.syncStatus === 'success' && current.lastSync !== provider.lastSync) {
        await search(1);
        by('status').textContent = 'Employee directory updated.';
        return;
      }
    }
    by('status').textContent = 'Sync requested. Refresh to see its status.';
  }

  async function showHris(result) {
    result ||= await action('hris');
    const container = by('hris-content');
    container.replaceChildren();
    if (!result.providers.length) container.append(line('No HRMS providers are available for this workspace.'));
    if (result.handoff) {
      const handoff = document.createElement('div');
      handoff.className = 'hris-handoff';
      handoff.append(line('Connect ' + (hrisNames[result.handoff.provider] || result.handoff.provider) + ' in ShelfMerch, then verify the connection here.'));
      if (result.url) {
        const link = document.createElement('a');
        link.className = 'sm-primary';
        link.href = result.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'Continue authorization in ShelfMerch';
        link.onclick = event => {
          if (typeof bridge?.openExternal === 'function') {
            event.preventDefault();
            bridge.openExternal({ href: result.url });
          }
        };
        handoff.append(link);
      }
      const controls = document.createElement('div');
      controls.className = 'group';
      controls.append(button('Verify connection', async () => {
        const verified = await action('checkHris');
        await showHris(verified);
        if (verified.handoff) by('status').textContent = 'Complete authorization in ShelfMerch, then verify again.';
      }), button('Cancel connection', async () => showHris(await action('cancelHris'))));
      handoff.append(controls);
      container.append(handoff);
    }
    const available = document.createElement('ul');
    for (const provider of result.providers) {
      const name = provider.name && provider.name !== provider.provider ? provider.name : hrisNames[provider.provider] || provider.provider;
      const label = document.createElement('strong');
      label.textContent = name;
      if (provider.status === 'connected') {
        const connected = document.createElement('div');
        connected.className = 'hris-connected';
        const header = document.createElement('div');
        header.className = 'hris-row';
        const badge = document.createElement('span');
        badge.className = 'sm-status';
        badge.dataset.tone = 'approved';
        badge.textContent = 'Connected';
        header.append(label, badge);
        connected.append(header);
        const lastSync = provider.lastSync ? new Date(provider.lastSync) : null;
        const details = [lastSync && Number.isFinite(lastSync.getTime()) && 'Last sync · ' + hrisDate.format(lastSync),
          provider.syncStatus && provider.syncStatus !== 'idle' && 'Sync status · ' + provider.syncStatus.replaceAll('_', ' ')].filter(Boolean);
        if (details.length) {
          const meta = document.createElement('small');
          meta.textContent = details.join(' · ');
          connected.append(meta);
        }
        const sync = button('Sync employees', async () => {
          sync.disabled = true;
          try { await syncHrisProvider(provider); }
          finally { sync.disabled = false; }
        });
        sync.className = 'sm-primary hris-sync';
        sync.setAttribute('aria-label', 'Sync employees from ' + name);
        connected.append(sync);
        container.append(connected);
      } else {
        const row = document.createElement('li');
        row.className = 'hris-row';
        const copy = document.createElement('div');
        copy.append(label);
        if (provider.status && provider.status !== 'not_connected') {
          const meta = document.createElement('small');
          meta.textContent = provider.status.replaceAll('_', ' ');
          copy.append(meta);
        }
        const connect = button('Connect', async () => showHris(await action('connectHris', { provider: provider.provider })));
        connect.setAttribute('aria-label', 'Connect ' + name);
        row.append(copy, connect);
        available.append(row);
      }
    }
    const refresh = document.createElement('div');
    refresh.className = 'group';
    for (const control of [button('Refresh sync status', () => showHris()), button('Refresh recipients', () => search(1))]) {
      control.className = 'text-action';
      refresh.append(control);
    }
    container.append(refresh);
    if (available.childElementCount) {
      const integrations = document.createElement('div');
      integrations.className = 'hris-available sm-section';
      const heading = document.createElement('h3');
      heading.textContent = 'Available integrations';
      integrations.append(heading, available);
      container.append(integrations);
    }
  }
  window.addEventListener('message', event => {
    if (event.source !== parent || event.data?.jsonrpc !== '2.0') return;
    const handler = waiting.get(event.data.id);
    if (handler) {
      waiting.delete(event.data.id);
      handler(event.data);
    } else if (event.data.method === 'ui/notifications/tool-result') boot(event.data.params);
  });
  rpc('ui/initialize', { protocolVersion: '2026-01-26', appInfo: { name: 'shelfmerch-points-setup', version: '1.0.0' }, appCapabilities: {} })
    .then(() => parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized' }, '*')).catch(() => {});
  boot(bridge?.toolResponseMetadata, bridge?.toolOutput);
  window.addEventListener('openai:set_globals', event => {
    const globals = event.detail?.globals;
    boot(globals?.toolResponseMetadata, globals?.toolOutput);
  });
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => reportWidgetHeight()).observe(document.body);
}

export function readPointsSetupApp(uri = POINTS_SETUP_URI) {
  const directOrigin = directPointsUploadOrigin();
  const heading = (icon, title) => `<header class="card-heading"><span class="heading-icon" aria-hidden="true">${icons[icon]}</span><div class="heading-copy"><h2 class="sm-title">${title}</h2></div></header>`;
  return { contents: [{ uri, mimeType: 'text/html;profile=mcp-app',
    _meta: { ui: { prefersBorder: false, ...(directOrigin && { csp: { connectDomains: [directOrigin] } }) },
      ...([POINTS_SETUP_URI, POINTS_STEP_URI].includes(uri) && { 'openai/widgetDescription':
        'The interactive Send Points card is already shown above. Acknowledge the confirmed completed choice in the user\'s language, then the next step. Use only confirmed values from the tool result. Do not repeat form instructions or invent earlier-step narration.' }) },
    text: `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
${mcpCardStyles}
${pointsSetupStyles}
</style>
<body class="sm-widget">
<section id="configuration" class="sm-card" hidden>
  <header class="card-heading"><span id="setup-icon" class="heading-icon" aria-hidden="true">${icons.store}</span><div class="heading-copy"><h2 id="setup-title" class="sm-title">Set up Send Points</h2></div></header>
  <form id="setup-form" class="stack">
    <fieldset class="store-options"><legend>Select a store</legend><div id="store"></div><p id="no-stores" hidden>No live stores are available.</p></fieldset>
    <label class="field sm-section" for="name">Campaign name<input id="name" placeholder="Enter a campaign name" maxlength="160" required></label>
    <label id="currency-note" class="inline-choice" hidden><input id="acknowledge" type="checkbox"> This store sends INR Credits. Continue with INR Credits.</label>
    <button class="sm-primary" id="configure-continue">Continue</button>
  </form>
  <div id="setup-complete" hidden></div>
  <button type="button" id="restart-setup" hidden>Start a new setup</button>
</section>
<section id="onboarding" class="sm-card" hidden>
  ${heading('people', 'Add campaign recipients')}
  <p id="onboarding-description">No employees found in your directory. Choose how you'd like to add them.</p>
  <p id="method-selection-count" aria-live="polite"></p><div id="options"></div>
</section>
<section id="manual" class="sm-card" hidden>
  ${heading('add', 'Add employees')}
  <form id="manual-form" class="stack"><div id="entries"></div><button type="button" id="add-row">Add another</button><button class="sm-primary">Review employees</button></form>
  <div id="manual-review"></div><button class="text-action" data-onboarding-back>Back</button>
</section>
<section id="import" class="sm-card" hidden>
  ${heading('people', 'Import employees')}
  <div id="spreadsheet-entry">
    <p class="muted">CSV, XLSX or XLS · Up to 5 MB and 1,000 rows</p>
    <form id="spreadsheet-form" class="stack">
      <div class="file-control">
        <input id="spreadsheet" type="file" aria-label="Employee spreadsheet" accept=".csv,.xlsx,.xls" required>
        <label class="file-picker" id="spreadsheet-picker" for="spreadsheet">${icons.upload}<strong id="spreadsheet-name">Choose spreadsheet</strong></label>
        <button type="button" id="spreadsheet-library" hidden>${icons.upload}<strong id="spreadsheet-library-label">Choose spreadsheet</strong></button>
      </div>
      <a id="template" class="import-template" download="contacts-import-template.csv">${icons.download}Download import template</a>
      <div class="sm-section"><button class="sm-primary" id="spreadsheet-submit" disabled>Upload and review</button></div>
    </form>
    <p class="fallback-slot"><a id="contacts-link" target="_blank" rel="noopener noreferrer" hidden>Open ShelfMerch Contacts</a></p>
    <div class="secondary-actions"><button class="text-action" id="refresh-import">Refresh recipients</button><button class="text-action" data-onboarding-back>Back</button></div>
  </div>
  <div id="spreadsheet-review" hidden></div>
</section>
<section id="hrms" class="sm-card" hidden>
  ${heading('sync', 'Connect HRMS')}
  <div id="hris-content"></div><div class="hris-footer"><button class="text-action" data-onboarding-back>Back</button></div>
</section>
<section id="recipients" class="sm-card" hidden>
  ${heading('select', 'Select recipients')}
  <form id="search-form"><input id="search" aria-label="Search by name or email" placeholder="Name or email" maxlength="80"><input id="department" aria-label="Department" placeholder="Department" maxlength="120"><button>Search</button></form>
  <div class="list" id="employees" role="region" aria-label="Employees"></div>
  <div class="selection-tools">
    <div class="group"><button id="previous">Previous</button><button id="next">Next</button><span id="count" aria-live="polite"></span></div>
    <div class="group"><button id="all">Select all eligible</button><button id="clear">Clear</button></div>
  </div>
  <div class="secondary-actions sm-section"><button class="text-action" id="add-employees">Change selection method</button><button class="text-action" id="edit-setup">Edit campaign details</button></div>
  <button class="sm-primary" id="allocation-next">Continue</button>
</section>
<section id="allocation" class="sm-card" hidden>
  ${heading('gift', 'Set rewards')}
  <form id="allocation-form" class="stack">
    <label class="field">Wallet<select id="wallet" required></select></label>
    <label class="field"><span id="allocation-label"></span><input id="amount" type="number" min="250" step="1" required></label>
    <p id="amount-hint" class="muted"></p>
    <div class="sm-section"><button id="review-next" class="sm-primary" disabled>Review campaign</button></div>
  </form>
  <button class="text-action" id="recipient-back">Back to recipients</button>
</section>
<section id="recipient-review" class="sm-card" hidden>
  ${heading('people', 'Review recipients')}
  <p id="recipient-review-count"></p>
  <details class="review-people sm-section"><summary>View selected employees</summary><div id="recipient-review-list"></div></details>
  <div class="sm-section"><button class="sm-primary" id="recipient-review-continue">Continue to rewards →</button></div>
  <button class="text-action" id="recipient-review-back">Change selection method</button>
</section>
<section id="review" class="sm-card" hidden aria-labelledby="review-title">
  <header class="card-heading"><span id="review-icon" class="heading-icon" aria-hidden="true"></span><div class="heading-copy"><h2 id="review-title" class="sm-title"></h2></div></header>
  <div id="send-preview"></div><button class="text-action" id="review-back">Back to rewards</button>
</section>
<section id="card-complete" class="sm-card" hidden aria-labelledby="card-complete-title">
  <header class="card-heading"><span id="card-complete-icon" class="heading-icon" aria-hidden="true">${icons.check}</span><div class="heading-copy"><h2 class="sm-title" id="card-complete-title"></h2></div></header>
  <div id="card-complete-details"></div>
</section>
<div id="name-recovery" hidden></div>
<p role="status" id="status"></p><script>${mcpCardTypographyScript}(${startPointsSetup.toString()})(${JSON.stringify(directOrigin)}, ${JSON.stringify(icons)});</script>
</body></html>`,
  }] };
}
