import { POINTS_SETUP_URI } from './pointsSetup.js';
import { directPointsUploadOrigin } from './pointsDirectUpload.js';

function startPointsSetup(directOrigin) {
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
  async function tool(name, args) {
    const result = await callTool(name, args);
    if (result?.isError) {
      const error = new Error(result.content?.[0]?.text || 'ShelfMerch could not complete this step.');
      error.code = result.structuredContent?.code;
      throw error;
    }
    const payload = args.action === 'configure' ? result?.structuredContent : result?._meta?.setupResult;
    if (!payload) throw new Error('ChatGPT did not return the ShelfMerch response. Reopen the setup to check your progress.');
    return payload;
  }
  async function action(action, args = {}) {
    try {
      return await tool('campaigns_points_setup_action', { setupId: setup.setupId, action, ...args });
    } catch (error) {
      if ((action === 'reviewSend' || action === 'send') &&
          ([error?.status, error?.statusCode, error?.code].some(value => [401, 403, 'FORBIDDEN', 'insufficient_scope'].includes(value)) ||
            /insufficient[_\s]scope|permission is required|\b(?:401|403)\b/i.test(error?.message || ''))) {
        throw new Error('Reconnect ShelfMerch and approve wallet allocation and campaign sending permissions, then try again.');
      }
      throw error;
    }
  }
  function safe(fn) {
    return async () => {
      if (busy) return;
      busy = true;
      by('status').textContent = '';
      try { await fn(); }
      catch (error) { by('status').textContent = error.message; }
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
    mark.textContent = icon;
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
    for (const el of document.querySelectorAll('section')) el.hidden = el.id !== id;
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
      label.append(checkbox, document.createTextNode(item.name + (item.department ? ' · ' + item.department : '')));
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
    if (review.confirmationId) output.append(button('Confirm and add employees', async () => {
      const result = await action('saveEmployees', { confirmationId: review.confirmationId });
      setup.page = result.page;
      selected = new Set(result.recipientIds);
      showDirectory(result.page);
      by('status').textContent = result.result.added + ' added · ' + result.result.skipped + ' skipped';
    }));
  }
  function boot(result, toolOutput) {
    const envelope = unwrap(result);
    const data = envelope?._meta?.setup ?? envelope?.setup;
    const outputId = envelope?.structuredContent?.setupId ?? toolOutput?.setupId;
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
    page = data.page;
    for (const id of ['search', 'department', 'amount', 'spreadsheet']) by(id).value = '';
    for (const id of ['entries', 'manual-review', 'spreadsheet-review', 'hris-content', 'employees', 'send-preview']) {
      by(id).replaceChildren();
    }
    by('send-preview').classList.remove('send-success');
    libraryFile = undefined;
    pendingSpreadsheet = undefined;
    by('spreadsheet-library').textContent = directOrigin ? 'Choose from ChatGPT' : 'Choose spreadsheet';
    by('spreadsheet-name').textContent = 'Choose spreadsheet';
    by('spreadsheet-submit').disabled = true;
    by('spreadsheet-submit').textContent = 'Upload and review';
    by('contacts-link').hidden = true;
    by('allocation-form').hidden = false;
    by('recipient-back').hidden = false;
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
    by('store').onchange();
    if (data.sendReview?.preview) {
      page = data.page;
      by('amount').value = data.amount;
      by('allocation-form').hidden = data.sendStarted;
      by('recipient-back').hidden = data.sendStarted;
      screen('allocation');
      displaySendReview(data.sendReview);
    } else if (data.name && data.shopId) onboarding();
    else screen('configuration');
  }
  const selectedStore = () => by('store').querySelector('input:checked');
  by('store').onchange = () => {
    by('currency-note').hidden = selectedStore()?.dataset.currency !== 'inr';
    by('acknowledge').required = !by('currency-note').hidden;
    by('acknowledge').checked = false;
  };
  by('edit-setup').onclick = () => {
    by('store').onchange();
    screen('configuration');
  };
  by('setup-form').onsubmit = event => {
    event.preventDefault();
    void safe(async () => {
      try {
        Object.assign(setup, await action('configure', {
          name: by('name').value.trim(), shopId: selectedStore()?.value, acknowledgeCredits: by('acknowledge').checked,
        }));
      } catch (error) {
        if (error.code === 'ACTOR_INACTIVE' || error.code === 'FORBIDDEN') {
          by('status').textContent = 'Reconnect to ShelfMerch as a company admin in this setup’s workspace, then try again.';
          return;
        }
        if (error.code !== 'NOT_FOUND' &&
            !/^(?:INVALID_ARGUMENT:\s*)?This campaign setup is unavailable or expired\.$/.test(error.message)) throw error;
        by('configure-continue').disabled = true;
        by('restart-setup').hidden = false;
        by('status').textContent = 'This setup is no longer available. Start a new setup in your connected workspace.';
        return;
      }
      selected = new Set(setup.recipientIds);
      onboarding();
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
        result.structuredContent?.setupId !== result._meta.setup.setupId) {
      throw new Error('Could not open a new setup here. Ask ChatGPT to open a new Send Points setup.');
    }
    boot(result);
  });
  by('options').append(
    option('Select Existing Employees', 'Search and select from your employee directory.', '✓', () => {
      showDirectory(page ?? setup.page);
    }),
    option('Upload Excel / CSV', 'Upload CSV, XLSX or XLS to add employees in bulk.', '↑', () => screen('import')),
    option('Import from HRMS', 'Connect your HR platform and sync your employee directory.', '↔', async () => { screen('hrms'); await showHris(); }),
    option('Add Employees Manually', 'Add one or multiple employees.', '+', () => {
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
  by('add-employees').onclick = onboarding;
  for (const item of document.querySelectorAll('[data-onboarding-back]')) {
    item.textContent = 'Change selection method';
    item.onclick = onboarding;
  }
  by('allocation-next').onclick = safe(async () => {
    const { wallets } = await action('wallets');
    const previous = by('wallet').value;
    by('wallet').replaceChildren(new Option('Choose a budget', ''), ...wallets.map(wallet =>
      new Option(wallet.name + ' (' + wallet.currency + ')', wallet.id)));
    if (wallets.some(wallet => wallet.id === previous)) by('wallet').value = previous;
    by('allocation-label').textContent = setup.currency === 'points' ? 'Points per recipient' : 'INR Credits per recipient';
    screen('allocation');
  });
  by('allocation-form').oninput = () => by('send-preview').replaceChildren();
  by('recipient-back').onclick = () => showDirectory(page);
  by('allocation-form').onsubmit = event => {
    event.preventDefault();
    void safe(async () => {
      const review = await action('reviewSend', { walletId: by('wallet').value.trim(), amount: Number(by('amount').value) });
      displaySendReview(review);
    })();
  };
  function displaySendReview(review) {
      const preview = review.preview;
      const details = by('send-preview');
      const wallet = preview.walletImpact;
      details.replaceChildren(
        line(preview.name + ' · ' + setup.shops.find(shop => shop.id === setup.shopId)?.name),
        line(preview.recipientCount + ' recipients · ' + by('amount').value + ' ' + (setup.currency === 'points' ? 'Points' : 'INR Credits') + ' each'),
        line('Required ₹' + preview.totalBudget + ' · Available ₹' + wallet.unallocatedBefore + ' · Remaining ₹' + wallet.unallocatedAfter),
      );
      const people = document.createElement('details');
      const title = document.createElement('summary');
      title.textContent = 'Review recipients';
      people.append(title, ...preview.recipientIdentities.map(person => line(person.name + ' · ' + person.email)));
      const uncertain = 'The request may have completed. Check campaign status before trying again.';
      const feedback = line('');
      feedback.setAttribute('role', 'status');
      feedback.className = 'send-feedback';
      const confirm = button('Confirm and send', async () => {
        if (submittedConfirmations.has(review.confirmationId)) return;
        submittedConfirmations.add(review.confirmationId);
        confirm.disabled = true;
        by('allocation-form').hidden = true;
        by('recipient-back').hidden = true;
        feedback.classList.add('send-processing');
        feedback.textContent = 'Sending points to employees. Please wait...';
        let outcome;
        try {
          try { bridge?.setWidgetState?.({ submittedConfirmation: review.confirmationId }); } catch { /* Keep the local guard. */ }
          outcome = await action('send', { confirmationId: review.confirmationId });
        } catch (error) {
          if (['IDEMPOTENT_REPLAY_IN_FLIGHT', 'SEND_POINTS_IN_PROGRESS'].includes(error?.code) ||
              /operation is already in progress|send is already running/i.test(error?.message || '')) {
            feedback.textContent = 'Your campaign is already processing. Check campaign status before trying again.';
          } else if (error?.code === 'CONFIRMATION_EXPIRED' || error?.code === 'CONFIRMATION_INVALID') {
            feedback.classList.remove('send-processing');
            feedback.textContent = 'This confirmation is no longer valid. Open a fresh campaign review.';
          } else {
            feedback.classList.remove('send-processing');
            feedback.textContent = uncertain;
          }
          return;
        }
        if (outcome?.outcome === 'in_progress') {
          feedback.textContent = 'Your campaign is already processing. Check campaign status before trying again.';
          return;
        }
        if (outcome?.outcome !== 'completed') {
          feedback.classList.remove('send-processing');
          feedback.textContent = uncertain;
          return;
        }
        const name = outcome.campaignName || outcome.name;
        const reference = outcome.campaignId || outcome.id || outcome.confirmationId;
        const points = outcome.currencyMode === 'points';
        const heading = document.createElement('h3');
        heading.textContent = 'Points sent successfully';
        details.classList.add('send-success');
        const entries = document.createElement('dl');
        entries.className = 'receipt-details';
        function receiptRow(label, value) {
          const term = document.createElement('dt');
          const description = document.createElement('dd');
          term.textContent = label;
          description.textContent = value;
          entries.append(term, description);
        }
        if (name) receiptRow('Campaign', name);
        if (Number.isFinite(outcome.recipientCount)) {
          receiptRow('Recipients', outcome.recipientCount === 1 ? '1 employee' : outcome.recipientCount + ' recipients');
        }
        if (Number.isFinite(outcome.creditsPerRecipient)) {
          receiptRow('Per recipient', (points ? outcome.creditsPerRecipient * 2 : outcome.creditsPerRecipient) +
            (points ? ' Points' : ' INR Credits'));
        }
        if (Number.isFinite(outcome.totalBudget)) receiptRow('Total allocation', '₹' + outcome.totalBudget.toLocaleString('en-IN'));
        if (outcome.fundingName) receiptRow('Wallet', outcome.fundingName);
        details.replaceChildren(heading, entries);
        if (reference) {
          const ref = document.createElement('div');
          ref.className = 'receipt-reference';
          const caption = document.createElement('small');
          caption.textContent = 'Campaign reference';
          ref.append(caption, line(reference));
          details.append(ref);
        }
        void rpc('ui/update-model-context', { structuredContent: {
          outcome: outcome.outcome, campaignId: outcome.campaignId || outcome.id, confirmationId: outcome.confirmationId,
          campaignName: name, recipientCount: outcome.recipientCount, creditsPerRecipient: outcome.creditsPerRecipient,
          currencyMode: outcome.currencyMode, totalBudget: outcome.totalBudget, fundingName: outcome.fundingName,
          invitationStatus: outcome.invitationStatus,
        } }).catch(() => {});
      });
      const submitted = setup.sendStarted || bridge?.widgetState?.submittedConfirmation === review.confirmationId;
      confirm.disabled = Boolean(submitted);
      if (submitted) {
        by('allocation-form').hidden = true;
        by('recipient-back').hidden = true;
        feedback.textContent = uncertain;
      }
      details.append(people, confirm, feedback);
  }

  const template = 'First Name,Last Name,Email,Phone,Role,Department,Employee Code,Address,City,State,PIN Code,Country\n';
  by('template').href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(template);
  let libraryFile, pendingSpreadsheet;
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
      by('spreadsheet-library').textContent = libraryFile.fileName || 'Spreadsheet selected';
      by('spreadsheet-review').replaceChildren();
      by('spreadsheet-submit').disabled = !libraryFile.fileId;
      by('spreadsheet-submit').textContent = 'Upload and review';
    });
  }
  by('spreadsheet').onchange = () => {
    libraryFile = undefined;
    pendingSpreadsheet = undefined;
    by('spreadsheet-library').textContent = directOrigin ? 'Choose from ChatGPT' : 'Choose spreadsheet';
    by('spreadsheet-name').textContent = by('spreadsheet').files[0]?.name || 'Choose spreadsheet';
    by('spreadsheet-review').replaceChildren();
    by('contacts-link').hidden = true;
    by('spreadsheet-submit').disabled = !by('spreadsheet').files.length;
    by('spreadsheet-submit').textContent = 'Upload and review';
  };
  async function uploadSpreadsheet(file) {
    const grant = await tool('campaigns_points_setup_begin_upload', {
      setupId: setup.setupId, name: file.name, size: file.size,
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
    displayEmployeeReview(review, output);
    output.prepend(line(name + ' · Uploaded and checked'));
  }
  by('spreadsheet-form').onsubmit = event => {
    event.preventDefault();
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
            catch {
              by('contacts-link').hidden = false;
              if (!canFallback) throw new Error('ShelfMerch could not upload the spreadsheet. Try again or use ShelfMerch Contacts.');
              by('status').textContent = 'Uploading through ChatGPT…';
            }
          }
          if (pendingSpreadsheet?.file === file) {
            by('status').textContent = 'Checking uploaded spreadsheet…';
            let review;
            try {
              review = await tool('campaigns_points_setup_finish_upload', { setupId: setup.setupId,
                uploadId: pendingSpreadsheet.uploadId });
            } catch (error) {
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
      return await tool('campaigns_points_setup_import', { setupId: setup.setupId,
        file: { download_url: downloadUrl, file_id: fileId, file_name: name, mime_type: type || undefined } });
    } catch (error) {
      if (error.code === 'INVALID_FILE') throw new Error('Check the spreadsheet format and include name and work email headers. Use up to 1,000 rows per file.');
      if (!['FILE_HOST_NOT_ALLOWED', 'FILE_LINK_EXPIRED', 'FILE_DOWNLOAD_FAILED'].includes(error.code)) {
        throw new Error('ShelfMerch could not review this spreadsheet. Try again.');
      }
      libraryFile = undefined;
      by('spreadsheet').value = '';
      by('spreadsheet-library').textContent = directOrigin ? 'Choose from ChatGPT' : 'Choose spreadsheet';
      by('spreadsheet-name').textContent = 'Choose spreadsheet';
      by('contacts-link').hidden = false;
      throw new Error(error.code === 'FILE_HOST_NOT_ALLOWED'
        ? 'ShelfMerch could not use this download host. Import the spreadsheet in ShelfMerch Contacts.'
        : 'ShelfMerch could not retrieve the spreadsheet. Choose it again for a fresh link.', { cause: error });
    }
  }
  by('refresh-import').onclick = safe(() => search(1));

  async function showHris(result) {
    result ||= await action('hris');
    const container = by('hris-content');
    container.replaceChildren();
    if (!result.providers.length) container.append(line('No HRMS providers are available for this workspace.'));
    if (result.handoff) {
      if (result.url) {
        const link = document.createElement('a');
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
        container.append(link);
      }
      container.append(button('Verify connection', async () => {
        const verified = await action('checkHris');
        await showHris(verified);
        if (verified.handoff) by('status').textContent = 'Complete authorization in ShelfMerch, then verify again.';
      }), button('Cancel connection', async () => showHris(await action('cancelHris'))));
    }
    for (const provider of result.providers) {
      const connected = provider.status === 'connected';
      const detail = [provider.status.replaceAll('_', ' '), provider.lastSync && 'Last sync ' + new Date(provider.lastSync).toLocaleString(),
        provider.syncStatus && provider.syncStatus !== 'idle' && provider.syncStatus.replaceAll('_', ' ')].filter(Boolean).join(' · ');
      container.append(line(provider.name + ' · ' + detail));
      container.append(connected
        ? button('Sync employees', async () => {
          const sync = await action('syncHris', { provider: provider.provider });
          if (sync.page) {
            setup.page = sync.page;
            showDirectory(sync.page);
          } else {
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
        })
        : button('Connect ' + provider.name, async () => showHris(await action('connectHris', { provider: provider.provider }))));
    }
    container.append(button('Refresh sync status', () => showHris()), button('Refresh recipients', () => search(1)));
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
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => {
    const height = Math.ceil(document.body.getBoundingClientRect().height);
    bridge?.notifyIntrinsicHeight?.(height);
    parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height, width: document.body.clientWidth } }, '*');
  }).observe(document.body);
}

export function readPointsSetupApp(uri = POINTS_SETUP_URI) {
  const directOrigin = directPointsUploadOrigin();
  return { contents: [{ uri, mimeType: 'text/html;profile=mcp-app',
    _meta: { ui: { prefersBorder: true, ...(directOrigin && { csp: { connectDomains: [directOrigin] } }) } },
    text: `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{color-scheme:dark}body{box-sizing:border-box;margin:0;padding:clamp(16px,4vw,24px);font:14px/1.5 system-ui,sans-serif;background:var(--color-background-primary,#171717);color:var(--color-text-primary,#f4f4f4)}
[hidden]{display:none!important}h2{font-size:19px;line-height:1.35;margin:0 0 8px}p{margin:5px 0 12px}small{display:block;color:#bdbdbd;margin-top:3px}button,input,select{font:inherit;color:inherit}input:not([type=checkbox]),select,button{padding:8px 12px;border:1px solid #535353;border-radius:10px;background:#262626;max-width:100%;box-sizing:border-box}button{cursor:pointer}button:disabled{opacity:.55;cursor:default}button:focus-visible,a:focus-visible{outline:2px solid #b3d1ff;outline-offset:2px}.option{display:block;width:100%;text-align:left;padding:13px 16px;margin:8px 0}.group,form,.employee{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.employee{margin:8px 0}.employee input{flex:1 1 125px;min-width:0}.primary{background:#f1f1f1;color:#171717;font-weight:600}.list{padding:8px 0}.list label{display:flex;align-items:center;gap:8px;padding:5px 0}.muted{color:#bdbdbd}a{color:#b3d1ff}#status{overflow-wrap:anywhere}</style>
<style>
#send-preview .send-feedback:empty{display:none}.send-processing{display:flex;align-items:center;gap:9px}.send-processing::before{content:"";width:14px;height:14px;flex:none;border:2px solid currentColor;border-inline-end-color:transparent;border-radius:50%;animation:send-spin .8s linear infinite}@keyframes send-spin{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.send-processing::before{animation:none}}.send-success{margin-top:12px;padding:12px 16px;border:1px solid #535353;border-radius:12px}.send-success h3{margin:0 0 8px}
#setup-form{display:grid;gap:16px}#setup-form fieldset{padding:0;margin:0;border:0;min-width:0}#setup-form legend,#setup-form>label{font-weight:600}#store{display:grid;gap:8px;margin-top:8px}.store-row{display:flex;align-items:center;gap:12px;padding:12px;border:1px solid #535353;border-radius:12px;cursor:pointer;min-width:0;overflow-wrap:anywhere}.store-row:has(input:checked){border-color:#b3d1ff;background:#262626}.store-row input{flex:none;accent-color:#b3d1ff}.store-row small{margin-top:2px}#name{width:100%;margin-top:6px}#configure-continue{width:100%}
</style>
<style>
:root{--card:#171717;--field:#232323;--stroke:#414141;--muted:#bdbdbd;--success:#45df85}
body{background:var(--card)}
h2{font-size:21px;margin-bottom:16px}
button,input:not([type=checkbox]):not([type=radio]),select{min-height:40px}
button,input:not([type=checkbox]),select{border-color:var(--stroke);background:var(--field)}
button:hover:not(:disabled),.store-row:hover,.file-picker:hover{border-color:#777}
.primary{background:#f4f4f4;color:#171717}
.primary:disabled,#allocation-form:has(:invalid) .primary{background:#393939;color:#c6c6c6;opacity:1}
.store-row{border-color:var(--stroke)}
.store-row:has(input:checked){border-color:var(--success);background:#202820}
.store-row input{accent-color:var(--success)}
#options{display:grid;gap:8px}
.option{display:grid;grid-template-columns:22px minmax(0,1fr) auto;align-items:center;gap:12px;margin:0;padding:11px 14px}
.option::after{content:"›";font-size:20px;color:var(--muted)}
.option-icon{font-size:18px;text-align:center;color:#ddd}
.option small{line-height:1.35}
#method-selection-count:empty,#status:empty,.fallback-slot:has([hidden]){display:none}
#spreadsheet-form,#allocation-form{display:grid;gap:12px;align-items:stretch}
#allocation-form label{display:grid;gap:5px}
#allocation-form input,#allocation-form select,#allocation-form .primary,#spreadsheet-submit{width:100%}
.file-control{position:relative}
.file-control input[type=file]{position:absolute;width:1px;height:1px;opacity:0;inset:0;padding:0;min-height:0}
.file-picker,#spreadsheet-library{display:grid;justify-items:center;gap:4px;width:100%;box-sizing:border-box;padding:16px 12px;border:1px dashed #646464;border-radius:12px;background:#202020;text-align:center;cursor:pointer}
.file-picker:focus-within,.file-control input:focus-visible + .file-picker{outline:2px solid #b3d1ff;outline-offset:2px}
.file-picker strong,#spreadsheet-library{overflow-wrap:anywhere}
.file-picker small{margin:0}
.file-icon{font-size:20px;line-height:1}
.file-control:has(input:valid) .file-picker{border-style:solid}
.secondary-actions{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;margin-top:12px}
.text-action{background:none;border-color:transparent;color:#b3d1ff;padding:4px 0;text-decoration:underline;text-underline-offset:3px}
#search-form{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;gap:8px}
#search-form input{min-width:0;width:100%}
.list label{margin:0;padding:8px 4px;border-bottom:1px solid #303030}
.list input[type=checkbox]{accent-color:var(--success)}
.selection-tools{margin-block:8px;justify-content:space-between}
#count{white-space:nowrap;font-weight:600}
#allocation-next{margin-inline-start:auto}
#status{margin-top:12px}
#status.send-processing::before{color:var(--success)}
.send-success{background:#141414;border-color:#383838;padding:16px 18px}
.send-success h3{display:flex;align-items:center;gap:10px;margin:0;padding-bottom:14px;border-bottom:1px solid #303030}
.send-success h3::before{content:"✓";color:var(--success);border:1px solid currentColor;border-radius:50%;width:18px;height:18px;display:grid;place-items:center;font-size:12px;line-height:1}
.receipt-details{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2fr);gap:8px 12px;margin:14px 0}
.receipt-details dt,.receipt-reference small{color:var(--muted)}
.receipt-details dd{margin:0;text-align:right;font-weight:600;overflow-wrap:anywhere}
.receipt-reference{border-top:1px solid #303030;padding-top:10px}
.receipt-reference p{font-weight:600;overflow-wrap:anywhere;margin-bottom:0}
@media(max-width:360px){#search-form{grid-template-columns:1fr}#allocation-next{width:100%}}
</style>
<section id="configuration" hidden><h2>Set up Send Points</h2><form id="setup-form"><fieldset><legend>Select a store</legend><div id="store"></div><p id="no-stores" hidden>No live stores are available.</p></fieldset><label for="name">Campaign name<input id="name" placeholder="Enter a campaign name" maxlength="160" required></label><label id="currency-note" hidden><input id="acknowledge" type="checkbox"> This store sends INR Credits. Continue with INR Credits.</label><button class="primary" id="configure-continue">Continue</button></form><button type="button" id="restart-setup" hidden>Start a new setup</button></section>
<section id="onboarding" hidden><h2>Add campaign recipients</h2><p id="onboarding-description">No employees found in your directory. Choose how you'd like to add them.</p><p id="method-selection-count" aria-live="polite"></p><div id="options"></div></section>
<section id="manual" hidden><h2>Add employees</h2><form id="manual-form"><div id="entries"></div><button type="button" id="add-row">Add another</button><button class="primary">Review employees</button></form><div id="manual-review"></div><button data-onboarding-back>Back</button></section>
<section id="import" hidden><h2>Import employees</h2><p class="muted">CSV, XLSX or XLS · Up to 5 MB and 1,000 rows</p><form id="spreadsheet-form"><div class="file-control"><input id="spreadsheet" type="file" aria-label="Employee spreadsheet" accept=".csv,.xlsx,.xls" required><label class="file-picker" id="spreadsheet-picker" for="spreadsheet"><span class="file-icon" aria-hidden="true">↑</span><strong id="spreadsheet-name">Choose spreadsheet</strong></label><button type="button" id="spreadsheet-library" hidden>Choose spreadsheet</button></div><a id="template" download="contacts-import-template.csv">Download import template</a><button class="primary" id="spreadsheet-submit" disabled>Upload and review</button></form><div id="spreadsheet-review"></div><p class="fallback-slot"><a id="contacts-link" target="_blank" rel="noopener noreferrer" hidden>Open ShelfMerch Contacts</a></p><div class="secondary-actions"><button class="text-action" id="refresh-import">Refresh recipients</button><button class="text-action" data-onboarding-back>Back</button></div></section>
<section id="hrms" hidden><h2>Connect HRMS</h2><div id="hris-content"></div><button data-onboarding-back>Back</button></section>
<section id="recipients" hidden><h2>Select recipients</h2><form id="search-form"><input id="search" aria-label="Search by name or email" placeholder="Name or email" maxlength="80"><input id="department" aria-label="Department" placeholder="Department" maxlength="120"><button>Search</button></form><div class="list" id="employees"></div><div class="group"><button id="previous">Previous</button><button id="next">Next</button><span id="count"></span><button id="all">Select all eligible</button><button id="clear">Clear</button></div><p></p><div class="group"><button id="add-employees">Change selection method</button><button id="edit-setup">Edit campaign details</button><button class="primary" id="allocation-next">Continue</button></div></section>
<section id="allocation" hidden><h2>Set rewards</h2><form id="allocation-form"><label>Wallet<select id="wallet" required></select></label><label><span id="allocation-label"></span><input id="amount" type="number" min="1" step="1" required></label><button class="primary">Review campaign</button></form><div id="send-preview"></div><button class="text-action" id="recipient-back">Back to recipients</button></section>
<p role="status" id="status"></p><script>(${startPointsSetup.toString()})(${JSON.stringify(directOrigin)});</script>`,
  }] };
}
