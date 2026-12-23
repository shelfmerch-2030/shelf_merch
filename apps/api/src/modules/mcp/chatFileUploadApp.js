import { catalogProductCardResourceDomains, catalogSiteOrigin } from './catalogProductCard.js';
import { storageImageOrigins } from '../../services/storage.service.js';
import { directPdfOrigin } from './walletsDirectUpload.js';
import { appEnv, mcpWalletTopupEnabled } from '../../config/deployment.js';
import { env } from '../../config/env.js';
import { mcpCardStyles, mcpCardTypographyScript } from './mcpCardStyles.js';
import { WALLET_DOCUMENT_TYPES } from './mcpWalletDocumentTicket.model.js';

export function uploadResourceDomains() {
  return [...new Set([...catalogProductCardResourceDomains(), ...storageImageOrigins(), catalogSiteOrigin()])];
}

export const uploadAppResourceMeta = {
  ui: { prefersBorder: false, csp: { resourceDomains: uploadResourceDomains() } },
  'openai/ui': { availableDisplayModes: ['inline'] },
};

export function uploadAppToolMeta(config) {
  return {
    ui: { resourceUri: config.uri, visibility: ['model', 'app'] },
    'openai/outputTemplate': config.uri,
  };
}

export function uploadAppResult(output, config) {
  const { ticketId, expiresAt, uploadPageUrl, swagCollectionId, browserUploadUrl, docType, status = 'pending' } = output;
  const manual = config.tool === 'wallets_store_chat_document';
  const guidance = manual && mcpWalletTopupEnabled()
    ? (status === 'ready' ? 'The PDF is already saved on this ticket. ' : 'Use this card for the PDF. ') +
      'The card verifies the PDF, collects the document number, and opens review automatically. Leave top-up details, review, and Confirm top-up request in the card.'
    : status === 'ready'
    ? 'The PDF is already uploaded. Continue the funding workflow without requesting another upload.'
    : browserUploadUrl
      ? 'The PDF upload is waiting for a file. If the card is unavailable, share browserUploadUrl so the user can sign in and upload.'
      : 'Use the upload card. It shows the file requirements and continues after ShelfMerch verifies the upload.';
  return {
    content: [{ type: 'text', text: guidance }],
    structuredContent: { ticketId, expiresAt, status, ...(docType ? { docType } : {}),
      ...(browserUploadUrl ? { browserUploadUrl } : {}) },
    _meta: { upload: {
      ticketId, expiresAt, fallbackUrl: uploadPageUrl || browserUploadUrl, kind: config.tool, swagCollectionId,
      ...(docType ? { docType } : {}),
      ...(output.topup ? { topup: output.topup } : {}),
      ...(status === 'ready' ? { resumeReady: true } : {}),
    } },
  };
}

export function startUpload(config, embedded) {
  const byId = id => embedded
    ? embedded.root.querySelector('[data-upload="' + id + '"]')
    : document.getElementById(id);
  const input = byId('file');
  const browse = byId('choose');
  const submit = byId('submit');
  const summary = byId('summary');
  const card = summary.closest('.upload-card');
  const selected = byId('selected');
  const transferMethod = byId('transfer-method');
  const status = byId('status');
  const fallback = byId('fallback');
  const next = byId('next');
  const topupSummary = byId('topup-summary');
  const paymentMethods = byId('payment-methods');
  const purchaseOrder = byId('choose-purchase-order');
  const onlinePayment = byId('choose-online-payment');
  const documentDetails = byId('document-details');
  const documentType = byId('document-type');
  const documentTypeRecovery = byId('document-type-recovery');
  const documentNumber = byId('document-number');
  const detailsContinue = byId('details-continue');
  const topupReview = byId('topup-review');
  const confirmTopup = byId('confirm-topup');
  const mockups = byId('mockups');
  const stores = byId('stores');
  const publish = byId('publish');
  const bridge = window.openai;
  const pending = new Map();
  let sequence = 0;
  let ticket;
  let ticketExpiry;
  let collectionId;
  let active = false;
  let uploading = false;
  let verifying = false;
  let ticketClosed = false;
  let ready = false;
  let verifiedDocType;
  let topup;
  let choosingMethod = false;
  let methodTicket;
  let topupStep;
  let reviewedTopup;
  let retry = false;
  let selection;
  let fallbackAvailable = false;
  let browserUploadOpened = false;
  let confirmShopId;
  let continued = false;
  let continuing = false;
  let reviewTimer;
  let onlinePaymentOpened = false;
  let onlinePoll;

  function post(message) {
    window.parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
  }
  function request(method, params, timeoutMs) {
    if (embedded) return embedded.request(method, params, timeoutMs);
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error('The upload host did not respond.'));
      }, timeoutMs || 45_000);
      pending.set(id, (error, result) => {
        clearTimeout(timeout);
        if (error) reject(error);
        else resolve(result);
      });
      post({ id, method, params });
    });
  }
  const canUpload = () => typeof bridge?.uploadFile === 'function';
  function pdfTransferDiagnostic(path, stage, result, status) {
    if (!config.pdfDiagnostic) return;
    console.info('ShelfMerch PDF transfer diagnostic', {
      path, stage, result, ...(Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {}),
    });
  }
  const canDownload = () => typeof bridge?.getFileDownloadUrl === 'function';
  const canChoose = () => config.directOrigin || (canDownload() &&
    (canUpload() || typeof bridge?.selectFiles === 'function'));
  function sync() {
    browse.hidden = !ticket || ready || ticketClosed || !canChoose();
    browse.disabled = input.disabled = active || ready || ticketClosed;
    browse.classList.toggle('has-file', Boolean(selection));
    browse.title = selection ? 'Choose a different file' : '';
    const chooseLabel = config.mime === 'application/pdf' ? 'Choose PDF' : 'Choose PNG';
    browse.setAttribute('aria-label', selection ? selection.fileName + '. Choose a different file' : chooseLabel);
    byId('filename').textContent = selection?.fileName || chooseLabel;
    submit.hidden = !ticket || ready || ticketClosed || !canChoose();
    submit.disabled = !selection || active || ready || ticketClosed ||
      (selection.directFailed && (!canUpload() || !canDownload()));
    submit.textContent = verifying ? 'Verifying…' : uploading ? 'Uploading…' : retry && !ticketClosed ? 'Try again' : config.button;
    submit.classList.toggle('is-busy', verifying || uploading);
    fallback.hidden = !fallbackAvailable || ready || active || ticketClosed || (canChoose() && !retry);
    next.hidden = Boolean(embedded?.onVerified) || Boolean(topup) || (config.manualVerification
      ? !ready || ticketClosed || continued || Boolean(topupStep)
      : !ready || continued || continuing);
    next.disabled = active || continuing;
    if (config.manualVerification) next.textContent = continuing ? 'Verifying…' : 'Verify upload and continue';
  }
  function showStatus(message, state = '') {
    status.textContent = message;
    status.dataset.state = state;
    status.hidden = !message;
  }
  function rememberUploadTicket(uploadedTicket = ticket) {
    if (!config.manualVerification) return;
    try {
      Promise.resolve(bridge?.setWidgetState?.({ uploadedTicket, methodTicket })).catch(() => {});
    } catch { /* The ticket still exists on the server. */ }
  }
  function clearTopupWidgetState() {
    methodTicket = undefined;
    try {
      Promise.resolve(bridge?.setWidgetState?.({ uploadedTicket: null, methodTicket: null })).catch(() => {});
    } catch { /* Host may not persist widget state. */ }
  }
  function readTopupAmount() {
    const input = byId('topup-amount-input');
    const amount = Number(input?.value);
    return Number.isFinite(amount) && amount >= 1 ? Math.floor(amount) : null;
  }
  function syncTopupAmountDisplay() {
    if (!topup) return;
    const amount = readTopupAmount() ?? topup.amount;
    topup = { ...topup, amount };
    const input = byId('topup-amount-input');
    if (input && document.activeElement !== input) input.value = String(amount);
    byId('topup-amount').textContent = formatAmount(amount, 'INR');
    if (onlinePayment) {
      const url = new URL('/dashboard/wallets', config.topupOrigin);
      url.search = new URLSearchParams({
        wallet: topup.walletId, addFunds: '1', payment: 'online', amount: String(amount),
      }).toString();
      onlinePayment.href = url.href;
    }
  }
  function boot(result) {
    const envelope = result?.mcp_tool_result ?? result?.call_tool_result ?? result;
    const upload = envelope?._meta?.upload ?? envelope?.upload;
    if (ticket || !upload || upload.kind !== config.tool) return;
    if (config.manualVerification && /^[a-f0-9]{24}$/i.test(upload.topup?.walletId) &&
        Number.isFinite(upload.topup.amount) && upload.topup.amount >= 1) {
      topup = upload.topup;
      byId('topup-wallet').textContent = topup.walletName;
      const amountInput = byId('topup-amount-input');
      if (amountInput) {
        amountInput.value = String(topup.amount);
        amountInput.hidden = false;
      }
      byId('topup-amount').hidden = true;
      syncTopupAmountDisplay();
      topupSummary.hidden = false;
    }
    if (upload.chooseMethod && topup && !choosingMethod) {
      const saved = bridge?.widgetState?.methodTicket;
      const savedOpen = saved?.walletId === topup.walletId && saved.amount === topup.amount
        && /^[a-f0-9]{32}$/.test(saved.ticketId)
        && Date.parse(saved.expiresAt) > Date.now();
      if (savedOpen) {
        methodTicket = saved;
        boot({ upload: { ...saved, kind: config.tool, topup, docType: 'Purchase Order' } });
        return;
      }
      choosingMethod = true;
      card.classList.add('choosing-payment');
      card.setAttribute('aria-labelledby', 'topup-heading');
      syncTopupAmountDisplay();
      byId('topup-heading').after(topupSummary);
      paymentMethods.hidden = false;
      return;
    }
    if (!/^[a-f0-9]{32}$/.test(upload.ticketId)) return;
    ticket = upload.ticketId;
    ticketExpiry = Date.parse(upload.expiresAt);
    if (config.documentTypes?.includes(upload.docType)) verifiedDocType = upload.docType;
    if (choosingMethod) {
      choosingMethod = false;
      paymentMethods.hidden = true;
      paymentMethods.before(topupSummary);
      card.classList.remove('choosing-payment');
      card.setAttribute('aria-labelledby', 'upload-title');
      byId('upload-title').textContent = 'Upload Purchase Order';
      byId('topup-amount').hidden = false;
      syncTopupAmountDisplay();
      methodTicket = { ticketId: ticket, expiresAt: upload.expiresAt, walletId: topup.walletId,
        amount: topup.amount };
    }
    collectionId = /^[a-f0-9]{24}$/.test(upload.swagCollectionId) ? upload.swagCollectionId : undefined;
    try {
      const url = new URL(upload.fallbackUrl);
      if (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost')) {
        fallback.href = url.href;
        fallbackAvailable = true;
        if (methodTicket) {
          url.hash = '';
          url.searchParams.set('signIn', '1');
          methodTicket.fallbackUrl = url.href;
        }
      }
    } catch { /* Some hosts do not provide the browser fallback metadata. */ }
    if (methodTicket && !bridge?.widgetState?.uploadedTicket) rememberUploadTicket(null);
    sync();
    showStatus(canChoose() || fallbackAvailable ? '' : 'File uploads are unavailable in this chat.');
    if (upload.resumeReady || (config.manualVerification && bridge?.widgetState?.uploadedTicket === ticket)) {
      void refreshUpload();
    }
  }
  async function startPurchaseOrder() {
    if (!choosingMethod || active || ticket || purchaseOrder.hidden) return;
    syncTopupAmountDisplay();
    const amount = readTopupAmount();
    if (!amount) {
      showStatus('Enter a top-up amount of at least ₹1.', 'error');
      byId('topup-amount-input')?.focus();
      return;
    }
    active = purchaseOrder.disabled = true;
    onlinePayment.setAttribute('aria-disabled', 'true');
    showStatus('Preparing PDF upload…');
    try {
      const { walletId, description } = topup;
      topup = { ...topup, amount };
      const reply = await callTool('wallets_start_topup_purchase_order', { walletId, amount, description });
      if (reply?.isError) throw new Error(reply.content?.[0]?.text || 'Couldn’t open the PDF upload.');
      boot(reply);
      if (!ticket) throw new Error('Couldn’t open the PDF upload.');
    } catch (error) {
      showStatus(error.message, 'error');
    } finally {
      active = purchaseOrder.disabled = false;
      onlinePayment.removeAttribute('aria-disabled');
      sync();
    }
  }
  function acceptedType(mime) {
    const value = String(mime || '').split(';')[0].trim().toLowerCase();
    if (!value || value === config.mime || value === 'application/octet-stream') return true;
    return config.mime === 'application/pdf' && value === 'application/x-pdf';
  }
  function validate(file) {
    if (!String(file.fileName || '').toLowerCase().endsWith(config.extension) || !acceptedType(file.mimeType)) {
      throw new Error('Choose a ' + config.extension.slice(1).toUpperCase() + ' file.');
    }
  }
  async function withTimeout(promise, timeoutMs) {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error('The upload host did not respond.');
          error.name = 'TimeoutError';
          reject(error);
        }, timeoutMs);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }
  function pdfBridgeError(error, file) {
    const names = ['Error', 'TypeError', 'AbortError', 'TimeoutError', 'NotAllowedError',
      'NotSupportedError', 'SecurityError', 'NetworkError', 'DataCloneError', 'QuotaExceededError'];
    const codes = ['UNSUPPORTED_FILE_TYPE', 'UNSUPPORTED_MIME_TYPE', 'FILE_TOO_LARGE',
      'PERMISSION_DENIED', 'NETWORK_ERROR', 'UPLOAD_FAILED'];
    const name = names.includes(error?.name) ? error.name : 'UnknownError';
    const code = codes.includes(error?.code) ? error.code : undefined;
    const status = error?.status;
    const httpStatus = Number.isInteger(status) && status >= 400 && status <= 599 ? status : undefined;
    // Classify known host messages locally. Raw errors may include signed URLs or file data.
    const message = typeof error === 'string' ? error : error?.message;
    let reason = 'REJECTED';
    if (name === 'TimeoutError') reason = 'TIMEOUT';
    else if (name === 'AbortError') reason = 'ABORTED';
    else if (httpStatus === 415 || name === 'NotSupportedError' ||
        ['UNSUPPORTED_FILE_TYPE', 'UNSUPPORTED_MIME_TYPE'].includes(code) ||
        /unsupported (?:file|mime|media) type|(?:only|supports only) (?:image|png|jpe?g)/i.test(message || '')) {
      reason = 'UNSUPPORTED_TYPE';
    } else if (httpStatus === 413 || name === 'QuotaExceededError' || code === 'FILE_TOO_LARGE' ||
        /file (?:is )?too large|(?:file|upload) size limit/i.test(message || '')) {
      reason = 'SIZE_LIMIT';
    } else if ([401, 403].includes(httpStatus) || ['NotAllowedError', 'SecurityError'].includes(name) ||
        code === 'PERMISSION_DENIED') reason = 'NOT_ALLOWED';
    else if (name === 'NetworkError' || code === 'NETWORK_ERROR') reason = 'NETWORK_ERROR';
    else if (name === 'DataCloneError') reason = 'FILE_TRANSFER_ERROR';

    const allowedMime = ['application/pdf', 'application/x-pdf', 'application/octet-stream', ''];
    console.warn('ShelfMerch PDF upload bridge rejected the file', {
      operation: 'window.openai.uploadFile',
      reason, name, code, httpStatus,
      mimeType: allowedMime.includes(file.type) ? file.type || '(empty)' : '(other)',
      sizeBytes: file.size,
      isFile: file instanceof File,
    });
    const messages = {
      TIMEOUT: 'ChatGPT did not respond in time. Try again or upload in your browser.',
      ABORTED: 'ChatGPT cancelled the upload. Try again or upload in your browser.',
      UNSUPPORTED_TYPE: 'This ChatGPT upload rejected the PDF file type. Upload in your browser.',
      SIZE_LIMIT: 'ChatGPT rejected the file size or upload quota. Upload in your browser.',
      NOT_ALLOWED: 'ChatGPT did not authorize the upload. Upload in your browser.',
      NETWORK_ERROR: 'ChatGPT reported a network error. Try again or upload in your browser.',
      FILE_TRANSFER_ERROR: 'ChatGPT could not transfer the selected file. Upload in your browser.',
    };
    return new Error(messages[reason] || 'ChatGPT rejected the upload. Upload in your browser. (' + (code || httpStatus || name) + ')',
      { cause: error });
  }
  async function callTool(name, args, timeoutMs = 60_000) {
    // ChatGPT's bridge is already initialized for its file APIs. Send a write only once.
    let result = typeof bridge?.callTool === 'function'
      ? await withTimeout(bridge.callTool(name, args), timeoutMs)
      : await request('tools/call', { name, arguments: args }, timeoutMs);
    while (result && !result.structuredContent && !result.content && !result.isError &&
      (result.mcp_tool_result || result.call_tool_result || result.result)) {
      result = result.mcp_tool_result ?? result.call_tool_result ?? result.result;
    }
    return result;
  }
  function isVerified(result) {
    const upload = result?.structuredContent;
    return !result?.isError && upload?.ticketId === ticket && upload.status === 'ready';
  }
  function continuationInstructions() {
    if (!config.documentTypes) return config.next;
    const instructions = config.next + (config.manualVerification
      ? ' Show document details, open review after the reference number is entered, and wait for Confirm top-up request before executing.' : '');
    if (verifiedDocType) {
      return instructions + ' Saved document type: ' + verifiedDocType +
        '. Carry this exact docType into review and confirmation. Omit the document-type selector.';
    }
    return instructions + ' This ticket has no saved document type. Reuse the user’s earlier exact selection when available. Otherwise ask once to recover the type: ' +
      config.documentTypes.join(', ') + '. Use the same verified PDF. The broad funding method and filename do not establish a document type.';
  }
  function verify(result) {
    ready = true;
    card.classList.add('has-upload');
    summary.hidden = false;
    selected.textContent = result.structuredContent.originalName || selection?.fileName || '';
    selected.hidden = !selected.textContent;
    if (config.pdfDiagnostic && transferMethod) {
      const method = result.structuredContent.transferMethod;
      transferMethod.textContent = method === 'direct_s3' ? 'Uploaded via Direct S3'
        : method === 'chatgpt_fallback' ? 'Uploaded via ChatGPT' : '';
      transferMethod.hidden = !transferMethod.textContent;
    }
    selection = undefined;
    showStatus('Upload complete', 'upload-complete');
    const docType = result.structuredContent.docType;
    if (config.documentTypes?.includes(docType)) verifiedDocType = docType;
    const expiresAt = Date.parse(result.structuredContent.expiresAt);
    if (Number.isFinite(expiresAt)) ticketExpiry = expiresAt;
    if (embedded?.onVerified) {
      embedded.onVerified();
      return;
    }
    if (config.manualVerification || embedded?.deferContinue) {
      if (topup) queueTopupVerify();
      return;
    }
    void publishUploadContext().then(() => continueInChat());
  }
  function publishUploadContext() {
    const context = { ticketId: ticket, status: 'ready', next: continuationInstructions(),
      ...(verifiedDocType ? { docType: verifiedDocType } : {}) };
    return request('ui/update-model-context', { structuredContent: context }, 5000).catch(() => {});
  }
  function closeTicket(message) {
    ticketClosed = true;
    selection = undefined;
    browserUploadOpened = false;
    return new Error(message);
  }
  const expiredMessage = 'This upload link expired. Open a new upload card.';
  async function checkTicket(message = 'Verifying upload…') {
    verifying = true;
    showStatus(message);
    sync();
    // Poll read-only status at most four times, with a deadline on each host call.
    // ChatGPT's call_mcp bridge is often slower than 2.5s in production; keep enough
    // headroom that a ready ticket is not mistaken for a failed verify.
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt) await new Promise(resolve => setTimeout(resolve, 1000));
        let result;
        try {
          result = await callTool(config.statusTool, { ticketId: ticket }, 15_000);
        } catch {
          continue;
        }
        if (isVerified(result)) {
          verify(result);
          return true;
        }
        const current = result?.structuredContent;
        if (!result?.isError && current?.ticketId === ticket && current.status === 'expired') throw closeTicket(expiredMessage);
        if (!result?.isError && current?.ticketId === ticket && current.status === 'consumed') {
          throw closeTicket('This file has already been used in the workflow.');
        }
      }
      if (Date.now() >= ticketExpiry) throw closeTicket(expiredMessage);
      return false;
    } finally {
      verifying = false;
      sync();
    }
  }
  async function transfer() {
    if (active || ready || ticketClosed || !ticket || !selection) return;
    const file = selection;
    active = true;
    uploading = true;
    rememberUploadTicket();
    showStatus('');
    sync();
    try {
      if (config.directOrigin && file.local && !file.directFailed) {
        let stage = 'authorize';
        let resultCode = 'request_failed';
        try {
          if (!file.directId) {
            const reply = await callTool('wallets_begin_direct_pdf_upload', {
              ticketId: ticket, name: file.fileName, size: file.local.size, mime: file.mimeType || '',
            });
            const grant = reply?._meta?.directPdf;
            resultCode = reply?.isError ? 'tool_rejected' : 'invalid_grant';
            if (reply?.isError || !grant?.uploadId || new URL(grant.url).origin !== config.directOrigin) throw new Error();
            pdfTransferDiagnostic('direct_s3', stage, 'ok');
            stage = 'put';
            resultCode = 'browser_request_failed';
            await new Promise((resolve, reject) => {
              const xhr = new XMLHttpRequest();
              xhr.open('PUT', grant.url);
              xhr.timeout = 90000;
              for (const [name, value] of Object.entries(grant.headers)) xhr.setRequestHeader(name, value);
              xhr.upload.onprogress = event => {
                if (event.lengthComputable) showStatus('Uploading PDF · ' + Math.round(event.loaded / event.total * 100) + '%');
              };
              xhr.onload = () => {
                const ok = xhr.status >= 200 && xhr.status < 300;
                pdfTransferDiagnostic('direct_s3', stage, ok ? 'ok' : 'http_error', xhr.status);
                resultCode = 'http_error';
                if (ok) resolve();
                else reject(new Error());
              };
              xhr.onerror = () => { resultCode = 'network_cors_csp_or_file_error'; reject(new Error()); };
              xhr.ontimeout = () => { resultCode = 'timeout'; reject(new Error()); };
              xhr.onabort = () => { resultCode = 'aborted'; reject(new Error()); };
              xhr.send(file.local);
            });
            file.directId = grant.uploadId;
          }
          stage = 'verify';
          resultCode = 'request_failed';
          showStatus('Verifying PDF…');
          const reply = await callTool('wallets_finish_direct_pdf_upload', { ticketId: ticket, uploadId: file.directId });
          const result = { structuredContent: reply?._meta?.directPdf };
          resultCode = reply?.isError ? 'tool_rejected' : 'unverified_ticket';
          if (reply?.isError || !isVerified(result)) throw new Error();
          pdfTransferDiagnostic('direct_s3', stage, 'ok');
          verify(result);
          return;
        } catch {
          pdfTransferDiagnostic('direct_s3', stage, resultCode);
          if (await checkTicket().catch(() => false)) return;
          // Keep retrying Direct S3. Do not fall back to ChatGPT Azure hosts when Direct S3 is configured.
          throw new Error(file.directId
            ? 'Could not verify the PDF. Check the connection and try again.'
            : 'Direct upload could not finish. Try again, or use Upload in browser.');
        }
      }
      if (config.directOrigin && file.local) {
        pdfTransferDiagnostic('direct_s3', 'route', 'chatgpt_fallback_skipped');
        throw new Error('Direct upload could not finish. Try again, or use Upload in browser.');
      }
      pdfTransferDiagnostic('chatgpt_fallback', 'route', !config.directOrigin ? 'direct_unavailable' : 'no_native_file');
      if (!file.fileId && file.local) {
        let uploaded;
        try { uploaded = await withTimeout(bridge.uploadFile(file.local), 60_000); }
        catch (error) {
          if (config.mime === 'application/pdf') throw pdfBridgeError(error, file.local);
          throw new Error('We couldn’t upload the file. Try again.');
        }
        file.fileId = uploaded?.fileId;
      }
      if (!file.fileId) throw new Error('Choose the file again and retry.');
      let downloaded;
      try {
        downloaded = await withTimeout(bridge.getFileDownloadUrl({ fileId: file.fileId }), 12_000);
      } catch {
        throw new Error('We couldn’t open the file. Try again.');
      }
      if (!downloaded?.downloadUrl) throw new Error('We couldn’t open the file. Try again.');
      const args = {
        ticketId: ticket,
        file: { download_url: downloaded.downloadUrl, file_id: file.fileId, file_name: file.fileName, mime_type: file.mimeType || undefined },
      };
      let result;
      try {
        result = await callTool(config.tool, args);
      } catch {
        // A lost reply does not tell us whether the server stored the file.
      }
      if (result?.isError) {
        const message = result.content?.[0]?.text;
        if (message?.includes('ticket expired') || Date.now() >= ticketExpiry) throw closeTicket(expiredMessage);
        if (message?.includes('valid') || message?.includes('size limit')) throw new Error(message);
        throw new Error('We couldn’t finish the upload. Try again.');
      }
      if (isVerified(result)) verify(result);
      else {
        if (!await checkTicket()) throw new Error('We couldn’t confirm the upload. Try again.');
      }
    } catch (error) {
      retry = true;
      showStatus(error.message, 'error');
    } finally {
      uploading = false;
      active = false;
      sync();
    }
  }

  function select(file) {
    retry = false;
    selection = undefined;
    try {
      validate(file);
      if (file.local && (!file.local.size || file.local.size > config.maxMb * 1024 * 1024)) {
        throw new Error('Choose a non-empty file up to ' + config.maxMb + ' MB.');
      }
      selection = file;
      showStatus('');
    } catch (error) {
      showStatus(error.message, 'error');
    }
    sync();
  }
  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file || active || ready || ticketClosed) return;
    select({ local: file, fileName: file.name, mimeType: file.type });
    if (config.mime !== 'application/pdf' || !selection) return;
    active = true;
    sync();
    let blob;
    try {
      const [head, tail] = await Promise.all([
        (blob = file.slice(0, 1024)).text(),
        (blob = file.slice(-4096)).text(),
      ]);
      if (!/%PDF-\d\.\d(?:\r|\n)/.test(head) || !/%%EOF\s*$/.test(tail)) {
        pdfTransferDiagnostic('local', 'read', 'invalid_pdf');
        selection = undefined;
        showStatus('This does not look like a complete PDF. Export it as a PDF and select it again.', 'error');
      } else pdfTransferDiagnostic('local', 'read', 'pdf_header_and_eof_readable');
    } catch (error) {
      const sliceIsFunction = typeof file.slice === 'function';
      const textIsFunction = typeof blob?.text === 'function';
      const name = ['Error', 'TypeError', 'NotReadableError', 'SecurityError', 'AbortError', 'InvalidStateError']
        .includes(error?.name) ? error.name : 'UnknownError';
      const safeMessages = {
        NotReadableError: 'The browser could not read the file.',
        SecurityError: 'The browser denied access to the file.',
        AbortError: 'The file read was cancelled.',
        InvalidStateError: 'The file could not be read in its current state.',
      };
      // Browser errors may contain file paths. Log only fixed text and known MIME types.
      console.warn('ShelfMerch PDF read diagnostic', {
        errorName: name,
        errorMessage: !sliceIsFunction ? 'File.slice is not a function.'
          : blob && !textIsFunction ? 'Blob.text is not a function.'
            : safeMessages[name] || '[redacted]',
        sliceIsFunction,
        textIsFunction,
        sizeBytes: file.size,
        mimeType: ['application/pdf', 'application/x-pdf', 'application/octet-stream', ''].includes(file.type)
          ? file.type : '(other)',
      });
      // The host can attempt the transfer even when the iframe cannot read the local bytes.
      // ShelfMerch still validates the downloaded PDF before storing it.
      if (name === 'NotReadableError') return;
      selection = undefined;
      showStatus('Could not read the selected PDF. Select it again.', 'error');
    } finally {
      active = false;
      sync();
    }
  });
  browse.addEventListener('click', async () => {
    if (canUpload() || (config.directOrigin &&
        (!selection?.directFailed || !canDownload() || typeof bridge?.selectFiles !== 'function'))) {
      input.click();
      return;
    }
    active = true;
    sync();
    try {
      const files = await bridge.selectFiles();
      if (files?.length > 1) throw new Error('Select just one file.');
      if (files?.[0]) select(files[0]);
    } catch {
      retry = true;
      showStatus('We couldn’t select the file. Try again.', 'error');
    } finally {
      active = false;
      sync();
    }
  });
  submit.addEventListener('click', () => void transfer());
  fallback.addEventListener('click', () => {
    pdfTransferDiagnostic('browser_fallback', 'route', 'opened');
    browserUploadOpened = true;
    rememberUploadTicket();
  });
  async function refreshUpload() {
    if (active || ready || ticketClosed || !ticket) return;
    active = true;
    sync();
    try {
      if (!await checkTicket(config.manualVerification ? 'Checking upload status…' : undefined)) {
        showStatus(browserUploadOpened ? 'Finish uploading in your browser.' : 'Couldn’t check the upload. Reopen this ticket to try again.');
      }
    } catch (error) {
      showStatus(error.message, 'error');
    } finally {
      active = false;
      sync();
    }
  }
  window.addEventListener('focus', () => {
    if (browserUploadOpened) void refreshUpload();
    if (onlinePaymentOpened) void checkOnlinePayment();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (browserUploadOpened) void refreshUpload();
    if (onlinePaymentOpened) void checkOnlinePayment();
  });
  function queueTopupVerify() {
    setTimeout(() => {
      if (ready && topup && !topupStep && !active && !continuing && !ticketClosed) void verifyAndContinue();
    }, 0);
  }
  async function verifyAndContinue() {
    if (!ready || active || continuing || ticketClosed || continued || topupStep) return;
    active = true;
    continuing = true;
    sync();
    try {
      // Already ready from finish/direct upload. Re-poll for freshness; if the host
      // times out or returns call_mcp 400, keep going. Expired/consumed still throw.
      await checkTicket();
      if (topup) {
        byId('summary-title').textContent = 'Document verified';
        if (verifiedDocType) showDocumentDetails();
        else {
          topupStep = 'recover-type';
          documentTypeRecovery.hidden = false;
          documentTypeRecovery.querySelector('button').focus();
          showStatus('');
        }
      }
    } catch (error) {
      if (ticketClosed) summary.hidden = true;
      showStatus(error.message, 'error');
      return;
    } finally {
      active = false;
      continuing = false;
      sync();
    }
    if (!topup) {
      publishUploadContext();
      await continueInChat();
    }
  }
  function showDocumentDetails() {
    topupStep = 'details';
    documentTypeRecovery.hidden = true;
    documentType.textContent = verifiedDocType;
    byId('document-number-label').textContent = verifiedDocType + ' number';
    documentDetails.hidden = false;
    if (detailsContinue) detailsContinue.hidden = true;
    card.setAttribute('aria-labelledby', 'document-details-heading');
    documentNumber.focus();
    showStatus('Enter the ' + verifiedDocType + ' number to review.');
    scheduleTopupReview();
  }
  function scheduleTopupReview() {
    clearTimeout(reviewTimer);
    if (topupStep !== 'details' || !documentNumber?.value.trim()) return;
    reviewTimer = setTimeout(() => {
      if (topupStep === 'details' && documentNumber.value.trim()) {
        void prepareTopupReview({ preventDefault() {} });
      }
    }, 350);
  }
  async function recoverDocumentType(docType) {
    if (topupStep !== 'recover-type' || active || ticketClosed) return;
    active = true;
    const buttons = documentTypeRecovery.querySelectorAll('button');
    for (const button of buttons) button.disabled = true;
    showStatus('Saving document type…');
    try {
      const reply = await callTool('wallets_recover_document_type', { ticketId: ticket, docType });
      const saved = reply?.structuredContent;
      if (reply?.isError || saved?.ticketId !== ticket || saved.docType !== docType) {
        throw new Error(reply?.content?.[0]?.text || 'Couldn’t save the document type. Try again.');
      }
      verifiedDocType = saved.docType;
      showDocumentDetails();
    } catch (error) {
      showStatus(error.message, 'error');
    } finally {
      active = false;
      for (const button of buttons) button.disabled = false;
    }
  }
  function formatAmount(amount, currency) {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency: currency || 'INR', minimumFractionDigits: 0 }).format(amount);
  }
  async function prepareTopupReview(event) {
    event.preventDefault();
    if (topupStep !== 'details' || ticketClosed) return;
    if (active) {
      scheduleTopupReview();
      return;
    }
    const docType = verifiedDocType;
    const docNumber = documentNumber.value.trim();
    if (!config.documentTypes.includes(docType) || !docNumber || docNumber.length > 120) {
      showStatus('Enter the ' + (docType || 'document') + ' number.', 'error');
      return;
    }
    active = documentNumber.disabled = detailsContinue.disabled = true;
    detailsContinue.textContent = 'Preparing review…';
    showStatus('');
    const input = { walletId: topup.walletId, amount: topup.amount, fundingMethod: 'po_upload',
      description: topup.description || '', documentTicketId: ticket, docType, docNumber };
    try {
      const reply = await callTool('wallets_prepare_topup', input);
      const review = reply?.structuredContent;
      const preview = review?.preview;
      if (reply?.isError || !review?.confirmationId || !preview?.documentReady ||
          preview.docType !== docType || preview.docNumber !== docNumber) {
        showStatus(reply?.content?.[0]?.text || 'Couldn’t prepare the review. Try again.', 'error');
        return;
      }
      reviewedTopup = { ...input, confirmationId: review.confirmationId, idempotencyKey: 'wallet-pdf-topup:' + ticket };
      topupStep = 'review';
      documentDetails.hidden = topupSummary.hidden = summary.hidden = true;
      byId('review-wallet-name').textContent = preview.walletName || topup.walletName || '';
      byId('review-amount').textContent = formatAmount(preview.amount, preview.currency);
      byId('review-details').replaceChildren();
      for (const [label, value] of [
        ['Verified document', selected.textContent], ['Document type', preview.docType],
        [docType + ' number', preview.docNumber], ['Approval', 'Finance approval required'],
      ]) {
        const term = document.createElement('dt');
        const detail = document.createElement('dd');
        term.textContent = label;
        detail.textContent = value;
        byId('review-details').append(term, detail);
      }
      topupReview.classList.remove('is-complete');
      byId('review-bar').hidden = true;
      byId('review-bar-labels').hidden = true;
      byId('review-bar-labels').replaceChildren();
      byId('receipt-balances').replaceChildren();
      byId('receipt-balances').hidden = true;
      byId('review-approval').hidden = true;
      confirmTopup.hidden = false;
      topupReview.hidden = false;
      card.setAttribute('aria-labelledby', 'review-heading');
      confirmTopup.focus();
    } catch {
      showStatus('Couldn’t prepare the review. Try again.', 'error');
    } finally {
      active = documentNumber.disabled = detailsContinue.disabled = false;
      detailsContinue.textContent = 'Continue';
    }
  }
  async function submitTopupRequest() {
    if (topupStep !== 'review' || active || !reviewedTopup) return;
    active = confirmTopup.disabled = true;
    confirmTopup.textContent = 'Submitting…';
    showStatus('');
    try {
      const reply = await callTool('wallets_execute_topup', reviewedTopup);
      const result = reply?.structuredContent;
      if (reply?.isError || result?.walletId !== reviewedTopup.walletId || !result.fundingApprovalStatus) {
        if (reply?._meta?.topupReviewExpired) {
          reviewedTopup = undefined;
          topupStep = 'details';
          topupReview.hidden = true;
          card.setAttribute('aria-labelledby', 'document-details-heading');
          documentDetails.hidden = topupSummary.hidden = summary.hidden = false;
          documentNumber.focus();
        }
        showStatus(reply?.content?.[0]?.text || 'Couldn’t confirm the outcome. Retry to check this request.', 'error');
        return;
      }
      showTopupSubmitted(result);
    } catch {
      showStatus('Couldn’t confirm the outcome. Retry to check this request.', 'error');
    } finally {
      active = confirmTopup.disabled = false;
      confirmTopup.textContent = 'Confirm top-up request';
    }
  }
  function showTopupSubmitted(result, prompt) {
    topupStep = 'complete';
    onlinePaymentOpened = false;
    clearTimeout(onlinePoll);
    confirmTopup.hidden = true;
    paymentMethods.hidden = true;
    topupReview.classList.add('is-complete');
    byId('review-heading').textContent = 'Top-up request submitted';
    byId('review-wallet-name').textContent = result.walletName || topup?.walletName || '';
    byId('review-amount').textContent = formatAmount(result.requestedAmount || topup?.amount, result.currency);
    const approval = byId('review-approval');
    approval.textContent = result.fundingApprovalStatus;
    approval.dataset.tone = result.fundingApprovalStatus;
    approval.hidden = false;
    const balances = byId('receipt-balances');
    balances.replaceChildren();
    for (const [label, amount] of [
      ['Current wallet balance', result.balance],
      ['Allocated budget', result.allocatedAmount],
      ['Available budget', result.unallocatedAmount],
    ]) {
      if (!Number.isFinite(amount)) continue;
      const term = document.createElement('dt');
      const value = document.createElement('dd');
      term.textContent = label;
      value.textContent = formatAmount(amount, result.currency);
      balances.append(term, value);
      balances.hidden = false;
    }
    const total = Number(result.balance);
    const allocated = Number(result.allocatedAmount);
    const available = Number(result.unallocatedAmount);
    const bar = byId('review-bar');
    const barLabels = byId('review-bar-labels');
    if (Number.isFinite(total) && total > 0 && Number.isFinite(allocated) && Number.isFinite(available)) {
      const allocatedPct = Math.max(0, Math.min(100, (allocated / total) * 100));
      const availablePct = Math.max(0, Math.min(100, (available / total) * 100));
      bar.querySelector('.allocated').style.width = allocatedPct + '%';
      bar.querySelector('.available').style.width = availablePct + '%';
      bar.hidden = false;
      const percent = n => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n) + '%';
      barLabels.replaceChildren();
      const left = document.createElement('span');
      const right = document.createElement('span');
      left.textContent = percent(allocatedPct) + ' allocated';
      right.textContent = percent(availablePct) + ' available';
      barLabels.append(left, right);
      barLabels.hidden = false;
    }
    topupReview.hidden = false;
    card.setAttribute('aria-labelledby', 'review-heading');
    clearTopupWidgetState();
    showStatus('Top-up request submitted · Finance approval: ' + result.fundingApprovalStatus, 'success');
    void acknowledgeTopup(result, prompt);
  }
  async function checkOnlinePayment() {
    if (!onlinePaymentOpened || !topup || topupStep === 'complete' || active) return;
    clearTimeout(onlinePoll);
    try {
      const reply = await callTool('wallets_get_topup_status', { walletId: topup.walletId }, 15_000);
      const result = reply?.structuredContent;
      if (reply?.isError || !result?.fundingPending || result.fundingMethod !== 'online') {
        onlinePoll = setTimeout(() => void checkOnlinePayment(), 2500);
        return;
      }
      showTopupSubmitted(result, 'The online payment is received and waiting for finance approval. The budget updates after approval.');
    } catch {
      onlinePoll = setTimeout(() => void checkOnlinePayment(), 2500);
    }
  }
  async function acknowledgeTopup(result, prompt = 'The wallet top-up request is submitted and waiting for finance approval.') {
    try {
      await request('ui/update-model-context', {
        structuredContent: {
          walletTopup: {
            submitted: true,
            walletName: topup?.walletName || '',
            amount: topup?.amount,
            fundingApprovalStatus: result?.fundingApprovalStatus || 'pending',
          },
        },
      }, 2500).catch(() => {});
      const response = typeof bridge?.sendFollowUpMessage === 'function'
        ? await bridge.sendFollowUpMessage({ prompt, scrollToBottom: true })
        : await request('ui/message', { role: 'user', content: [{ type: 'text', text: prompt }] }, 8000);
      if (response?.isError) throw new Error('Host rejected follow-up.');
    } catch {
      // The receipt stays visible even if chat follow-up is unavailable.
    }
  }
  async function continueInChat() {
    if (continued || continuing) return;
    continuing = true;
    sync();
    const prompt = config.followUpPrompt || (continuationInstructions() + ' Ticket: ' + ticket);
    try {
      if (collectionId) {
        showStatus('Creating mockups…');
        continued = await continueSwag({ artworkTicketId: ticket });
        return;
      }
      const result = typeof bridge?.sendFollowUpMessage === 'function'
        ? await withTimeout(bridge.sendFollowUpMessage({ prompt }), 8000)
        : await request('ui/message', { role: 'user', content: [{ type: 'text', text: prompt }] }, 8000);
      if (result?.isError) throw new Error('Host rejected the message.');
      continued = true;
    } catch {
      if (config.manualVerification) showStatus('Couldn’t open document details. Try again.', 'error');
      else showStatus('Upload complete', 'upload-complete');
    } finally {
      continuing = false;
      sync();
    }
  }
  async function continueSwag(args) {
    const result = await callTool('collections_continue_swag_workflow', { collectionId, ...args });
    const workflow = result?.structuredContent;
    if (result?.isError || workflow?.collectionId !== collectionId) throw new Error('Workflow unavailable');
    request('ui/update-model-context', { structuredContent: workflow }).catch(() => {});
    return paintWorkflow(workflow);
  }
  function paintWorkflow(workflow) {
    if (workflow.step === 'customize') {
      next.textContent = 'Retry mockups';
      showStatus(workflow.lastError || 'Some mockups are still missing.', 'error');
      return false;
    }
    if (!['review', 'store', 'publish', 'done'].includes(workflow.step)) throw new Error('Workflow unavailable');
    mockups.replaceChildren();
    for (const product of workflow.products) {
      if (!product.mockupUrl) throw new Error('Mockup missing');
      const url = new URL(product.mockupUrl);
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
        throw new Error('Mockup unavailable');
      }
      const figure = document.createElement('figure');
      const image = document.createElement('img');
      image.src = url.href;
      image.alt = 'Branded ' + product.name;
      const caption = document.createElement('figcaption');
      caption.textContent = product.name;
      figure.append(image, caption);
      mockups.append(figure);
    }
    stores.replaceChildren();
    publish.hidden = true;
    if (workflow.step === 'done' && workflow.published) {
      showStatus(workflow.known.name + ' was published to ' + workflow.known.storeName + '.', 'success');
    } else if (workflow.step === 'publish') {
      showStatus(workflow.lastError || 'Publish to ' + workflow.known.storeName + '?', workflow.lastError ? 'error' : '');
      publish.textContent = 'Publish to ' + workflow.known.storeName;
      confirmShopId = workflow.known.storeId;
      publish.hidden = false;
      stores.append(storeButton('Change store', () => paintWorkflow({ ...workflow, step: 'store', lastError: '' })));
    } else if (workflow.step === 'review' || workflow.step === 'store') {
      showStatus(workflow.lastError || (workflow.stores.length
        ? 'Your mockups are ready. Which store should we publish to?'
        : 'Your mockups are ready. Create a store in ShelfMerch to publish.'), workflow.lastError ? 'error' : '');
      for (const store of workflow.stores) {
        stores.append(storeButton(store.name, () => submitSwag({ reviewed: true, shopId: store.id })));
      }
    } else {
      throw new Error('Publication could not be verified');
    }
    return true;
  }
  function storeButton(label, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', action);
    return button;
  }
  async function submitSwag(args) {
    if (continuing) return;
    continuing = true;
    publish.disabled = true;
    showStatus(args.confirmPublish ? 'Publishing…' : 'Saving the store…');
    try {
      await continueSwag(args);
    } catch {
      showStatus('We couldn’t finish this step. Try again.', 'error');
    } finally {
      continuing = false;
      publish.disabled = false;
    }
  }
  publish.addEventListener('click', () => {
    if (!publish.hidden && confirmShopId) void submitSwag({ confirmPublish: true, confirmShopId });
  });
  if (!embedded?.onVerified) {
    next.addEventListener('click', () => void (config.manualVerification ? verifyAndContinue() : continueInChat()));
  }
  purchaseOrder?.addEventListener('click', () => void startPurchaseOrder());
  byId('topup-amount-input')?.addEventListener('input', () => {
    if (!choosingMethod || !topup) return;
    syncTopupAmountDisplay();
  });
  onlinePayment?.addEventListener('click', event => {
    if (active || !choosingMethod) {
      event.preventDefault();
      return;
    }
    syncTopupAmountDisplay();
    if (!readTopupAmount()) {
      event.preventDefault();
      showStatus('Enter a top-up amount of at least ₹1.', 'error');
      byId('topup-amount-input')?.focus();
      return;
    }
    if (typeof bridge?.openExternal === 'function') {
      event.preventDefault();
      bridge.openExternal({ href: onlinePayment.href });
    }
    purchaseOrder.hidden = true;
    byId('choose-payment-label').hidden = true;
    onlinePaymentOpened = true;
    showStatus('Waiting for payment. Return here after you pay in ShelfMerch.');
    void checkOnlinePayment();
  });
  documentDetails?.addEventListener('submit', event => void prepareTopupReview(event));
  documentNumber?.addEventListener('input', () => scheduleTopupReview());
  for (const button of documentTypeRecovery?.querySelectorAll('button') || []) {
    button.addEventListener('click', () => void recoverDocumentType(button.value));
  }
  confirmTopup?.addEventListener('click', () => void submitTopupRequest());
  if (embedded) {
    boot(embedded.result);
    sync();
    return;
  }
  function applyTheme(theme, variables) {
    if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme;
    for (const name of ['--color-background-primary', '--color-background-secondary',
      '--color-text-primary', '--color-text-secondary', '--color-border-primary', '--font-sans', '--font-mono']) {
      if (typeof variables?.[name] === 'string') document.documentElement.style.setProperty(name, variables[name]);
    }
  }
  applyTheme(bridge?.theme);
  function reportSize() {
    const { width, height } = card.getBoundingClientRect();
    const size = { width: Math.ceil(width), height: Math.ceil(height) };
    post({ method: 'ui/notifications/size-changed', params: size });
    bridge?.notifyIntrinsicHeight?.(size.height);
  }
  window.addEventListener('message', event => {
    const data = event.data;
    if (event.source !== window.parent || data?.jsonrpc !== '2.0') return;
    if (pending.has(data.id)) {
      const finish = pending.get(data.id);
      pending.delete(data.id);
      finish(data.error, data.result);
    } else if (data.method === 'ui/notifications/tool-result') boot(data.params);
    else if (data.method === 'ui/notifications/host-context-changed') applyTheme(data.params?.theme, data.params?.styles?.variables);
  });
  request('ui/initialize', {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'shelfmerch-file-upload', version: '1.0.0' },
    appCapabilities: { availableDisplayModes: ['inline'] },
  }).then(result => {
    applyTheme(result?.hostContext?.theme, result?.hostContext?.styles?.variables);
    post({ method: 'ui/notifications/initialized' });
    reportSize();
  }).catch(() => {});
  boot(bridge?.toolResponseMetadata);
  sync();
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(reportSize).observe(card, { box: 'border-box' });
  }
}

export function uploadWidgetConfig({ tool, statusTool, button, mime, extension, maxMb, next, followUpPrompt }) {
  return { tool, statusTool, button, mime, extension, maxMb, next,
    ...(followUpPrompt ? { followUpPrompt } : {}),
    ...(tool === 'wallets_store_chat_document' ? {
      documentTypes: WALLET_DOCUMENT_TYPES, manualVerification: mcpWalletTopupEnabled(),
      topupOrigin: env.CLIENT_URL || env.APP_URL || 'http://localhost:8080',
    } : {}),
    ...(tool === 'wallets_store_chat_document' && directPdfOrigin()
      ? { directOrigin: directPdfOrigin() } : {}),
    ...(tool === 'wallets_store_chat_document' && appEnv() === 'staging'
      ? { pdfDiagnostic: true } : {}) };
}

export function uploadWidgetHeader({ title, hint }, heading = 'h1', id = 'upload-title') {
  return `<header class="upload-heading">
  <span class="upload-heading-icon" aria-hidden="true"><span></span></span>
  <div><${heading} id="${id}">${title}</${heading}><p>${hint}</p></div>
</header>`;
}

export function uploadWidgetControls({ mime, extension, button, successTitle }, attribute = 'id') {
  return `<input ${attribute}="file" type="file" accept="${mime},${extension}" aria-label="Choose a local file" hidden>
<button type="button" ${attribute}="choose" class="upload-chooser" hidden>
  <span class="upload-chooser-icon" aria-hidden="true">↑</span>
  <span ${attribute}="filename">${mime === 'application/pdf' ? 'Choose PDF' : 'Choose PNG'}</span>
</button>
<button type="button" ${attribute}="submit" class="upload-primary sm-primary" disabled hidden>${button}</button>
<div ${attribute}="summary" class="upload-summary" hidden>
  <span class="upload-summary-icon" aria-hidden="true"><svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 10.5l3.5 3.5 7.5-8"/></svg></span>
  <div class="upload-summary-copy">
    <div ${attribute}="summary-title" class="upload-summary-title">${successTitle || (mime === 'image/png' ? 'Artwork uploaded' : 'Document uploaded')}</div>
    <div ${attribute}="selected" class="upload-filename" hidden></div>
    ${mime === 'application/pdf' ? `<div ${attribute}="transfer-method" class="upload-filename" hidden></div>` : ''}
  </div>
</div>
 ${mime === 'application/pdf' ? `
<div ${attribute}="topup-summary" class="wallet-summary" hidden>
  <span class="sm-muted">Organisation wallet</span>
  <strong ${attribute}="topup-wallet"></strong>
  <label class="topup-amount-field">
    <span class="sm-muted">Top-up amount (INR)</span>
    <input ${attribute}="topup-amount-input" type="number" inputmode="numeric" min="1" step="1" required>
  </label>
  <strong ${attribute}="topup-amount" class="sm-value" hidden></strong>
</div>
<section ${attribute}="payment-methods" class="wallet-details" hidden>
  <h2 ${attribute}="topup-heading" class="sm-title">Top up organisation wallet</h2>
  <p ${attribute}="choose-payment-label" class="upload-status sm-section">Choose payment method</p>
  <div class="wallet-methods">
    <button type="button" ${attribute}="choose-purchase-order" class="upload-primary sm-primary">Purchase Order</button>
    <a ${attribute}="choose-online-payment" class="upload-primary sm-primary" target="_blank" rel="noopener noreferrer">Online Payment</a>
  </div>
</section>
<section ${attribute}="document-type-recovery" class="wallet-details" hidden>
  <h2>Recover document type</h2>
  <p class="upload-status">This ticket has no saved document type. Choose the type to continue with the same PDF.</p>
  ${WALLET_DOCUMENT_TYPES.map(type => `<button type="button" class="upload-primary" value="${type}">${type}</button>`).join('')}
</section>
<form ${attribute}="document-details" class="wallet-details" hidden>
  <h2 ${attribute}="document-details-heading">Document details</h2>
  <dl class="sm-rows"><dt>Document type</dt><dd ${attribute}="document-type"></dd></dl>
  <label><span ${attribute}="document-number-label">Document reference number</span>
    <input ${attribute}="document-number" required maxlength="120">
  </label>
  <button ${attribute}="details-continue" class="upload-primary sm-primary" hidden>Continue</button>
</form>
<section ${attribute}="topup-review" class="wallet-details topup-receipt" hidden>
  <h2 ${attribute}="review-heading" class="sm-title">Review top-up request</h2>
  <div ${attribute}="review-wallet-line" class="wallet-line">
    <h3 ${attribute}="review-wallet-name" class="wallet-name"></h3>
    <span ${attribute}="review-approval" class="sm-status" hidden></span>
  </div>
  <span class="sm-muted">Top-up amount</span>
  <strong ${attribute}="review-amount" class="sm-value"></strong>
  <div ${attribute}="review-bar" class="wallet-bar" hidden aria-hidden="true">
    <span class="allocated"></span><span class="available"></span>
  </div>
  <div ${attribute}="review-bar-labels" class="wallet-line sm-muted" hidden></div>
  <dl ${attribute}="review-details" class="sm-rows sm-section"></dl>
  <dl ${attribute}="receipt-balances" class="sm-rows sm-section" hidden></dl>
  <button type="button" ${attribute}="confirm-topup" class="upload-primary sm-primary">Confirm top-up request</button>
</section>` : ''}
<p ${attribute}="status" class="upload-status" role="status" hidden></p>
<button type="button" ${attribute}="next" class="upload-primary sm-primary" hidden>Continue</button>
<div ${attribute}="mockups" class="upload-mockups"></div>
<div ${attribute}="stores" class="upload-stores"></div>
<button type="button" ${attribute}="publish" class="upload-primary" hidden>Publish collection</button>
<a ${attribute}="fallback" class="upload-fallback" target="_blank" rel="noopener noreferrer" hidden>Upload in browser</a>`;
}

export const uploadCardStyles = `
.upload-card{--upload-surface:var(--sm-field);--upload-border:var(--sm-border);--upload-muted:var(--sm-muted);display:grid;gap:16px;align-items:start}
.upload-card [hidden]{display:none!important}
.upload-card :is(h1,h2){font-size:19px;line-height:1.35;letter-spacing:-.015em;margin:0;overflow-wrap:anywhere}
.upload-card .upload-heading{display:grid;grid-template-columns:44px minmax(0,1fr);gap:12px;align-items:center}
.upload-heading-icon{display:grid;place-items:center;width:44px;height:44px;border-radius:12px;background:var(--upload-surface);color:var(--upload-muted)}
.upload-heading-icon span{display:block;width:14px;height:18px;border:1.5px solid currentColor;border-radius:3px;position:relative}
.upload-heading-icon span::after{content:"";position:absolute;left:3px;right:3px;top:6px;height:3px;border-block:1px solid currentColor}
.upload-card:is(.has-upload,.choosing-payment) :is(header,.pdf-upload-diagnostic){display:none}
.upload-card header p{color:var(--upload-muted);margin:3px 0 0;font-size:14px;line-height:1.5}
.upload-card button{font:inherit;cursor:pointer}
.upload-card button:disabled{cursor:default;opacity:.65}
.upload-card :is(button,a):focus-visible{outline:2px solid currentColor;outline-offset:3px}
.upload-chooser{box-sizing:border-box;display:flex;align-items:center;gap:12px;width:100%;min-width:0;min-height:56px;text-align:left;padding:10px 14px;border:1px dashed var(--upload-border);border-radius:12px;background:var(--upload-surface);color:inherit}
.upload-card .upload-chooser{font-weight:600;line-height:1.5}
.upload-chooser-icon,.upload-summary-icon{display:grid;place-items:center;flex:0 0 34px;height:34px;border-radius:10px;font-size:17px;font-weight:600}
.upload-chooser-icon{background:light-dark(#e8e8e8,#373737)}
.upload-chooser:hover:not(:disabled){border-color:var(--upload-muted)}
.upload-chooser.has-file{border-style:solid}
.upload-chooser span,.upload-filename{overflow-wrap:anywhere}
.upload-filename{color:var(--upload-muted);font-size:13px}
.upload-summary{display:flex;align-items:center;gap:14px;padding:2px 0}
.upload-summary-icon{width:34px;border-radius:999px;background:#16c656;color:#0b0b0b}
.upload-summary-copy{min-width:0}
.upload-summary-title{font-size:17px;font-weight:700;line-height:1.3;letter-spacing:-.015em}
.upload-summary .upload-filename{font-size:13.5px;line-height:1.4;margin-top:2px}
.upload-card .upload-primary{justify-self:start;min-height:38px;max-width:100%;padding:8px 16px;border:0;border-radius:999px;background:light-dark(#171717,#f4f4f4);color:light-dark(#fff,#171717);font-weight:600;line-height:1.4;white-space:normal;overflow-wrap:anywhere}
.upload-card .upload-primary:hover:not(:disabled){opacity:.85}
.upload-primary.is-busy::before{content:"";display:inline-block;width:.8em;height:.8em;margin-inline-end:.55em;border:1.5px solid currentColor;border-inline-end-color:transparent;border-radius:50%;animation:upload-spin .7s linear infinite}
@keyframes upload-spin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.upload-primary.is-busy::before{animation:none}}
.upload-status{margin:0;font-size:13px;color:var(--upload-muted)}
.upload-status[data-state="success"]{color:light-dark(#17633c,#90d9aa);font-weight:600}
.has-upload .upload-status[data-state="upload-complete"]{position:absolute;width:1px;height:1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.upload-status[data-state="error"]{color:light-dark(#a12626,#ffada7)}
.wallet-details,.wallet-details label{display:grid;gap:8px}
.wallet-details a.upload-primary{box-sizing:border-box;text-decoration:none}
.wallet-details input{box-sizing:border-box;width:100%;padding:8px;border:1px solid var(--upload-border);border-radius:8px;background:var(--upload-surface);color:inherit;font:inherit}
.wallet-summary{display:grid;gap:4px}
.wallet-summary .sm-value{margin-block-end:4px}
.topup-amount-field{display:grid;gap:4px}
.topup-amount-field input{box-sizing:border-box;width:100%;padding:8px;border:1px solid var(--upload-border);border-radius:8px;background:var(--upload-surface);color:inherit;font:inherit;font-variant-numeric:tabular-nums}
.choosing-payment .topup-amount-field{display:grid}
.choosing-payment #topup-amount{display:none!important}
.upload-card:not(.choosing-payment) .topup-amount-field{display:none}
.upload-card:not(.choosing-payment) #topup-amount:not([hidden]){display:block}
.wallet-methods{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(145px,100%),1fr));gap:10px}
.topup-receipt{gap:12px}
.topup-receipt .wallet-line{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}
.topup-receipt .wallet-name{margin:0;font-size:16px;font-weight:650;overflow-wrap:anywhere}
.topup-receipt .sm-value{color:var(--sm-success);font-size:clamp(28px,6vw,44px);letter-spacing:-.03em}
.topup-receipt .sm-status{text-transform:capitalize}
.topup-receipt .sm-status[data-tone="pending"]{color:light-dark(#794500,#ffda8b);background:light-dark(#fff0cf,#493414)}
.topup-receipt .sm-status[data-tone="approved"]{color:var(--sm-success);background:light-dark(#e5f4eb,#19372a)}
.topup-receipt .wallet-bar{display:flex;height:10px;background:var(--sm-border);border-radius:99px;overflow:hidden}
.topup-receipt .wallet-bar .allocated{background:light-dark(#526689,#a8bbdf)}
.topup-receipt .wallet-bar .available{background:light-dark(#11864b,#37c57b)}
.topup-receipt .sm-rows.sm-section{margin-top:2px}
.topup-receipt.is-complete .upload-primary{display:none}
.pdf-upload-diagnostic{color:var(--sm-muted);font-size:12px;overflow-wrap:anywhere}
.pdf-upload-diagnostic summary{cursor:pointer}
.upload-fallback{justify-self:start;color:var(--upload-muted);font-size:12px;text-underline-offset:3px}
.upload-card :is(.upload-mockups,.upload-stores):empty{display:none}
.upload-mockups{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px}
.upload-mockups figure{margin:0}
.upload-mockups img{width:100%;height:160px;object-fit:contain;border-radius:8px}
.upload-stores{display:flex;gap:8px;flex-wrap:wrap}
.upload-stores button{padding:6px 12px;border:1px solid var(--upload-border);border-radius:999px;background:var(--upload-surface);color:inherit}
`;

export function readChatUploadApp(config) {
  const { title } = config;
  const widget = uploadWidgetConfig(config);
  const showOrigin = appEnv() === 'staging' && config.tool === 'wallets_store_chat_document';
  const originDiagnostic = showOrigin ? `
    (() => {
      const output = document.getElementById('pdf-runtime-origin');
      let origin;
      try {
        origin = globalThis.location?.origin;
        if (globalThis.origin === 'null') origin = 'null';
      } catch { origin = undefined; }
      output.textContent = origin === 'null' ? 'null (opaque origin)' : origin || 'Unavailable';
    })();
  ` : '';
  const script = '(' + startUpload.toString() + ')(' + JSON.stringify(widget) + ');';
  return { contents: [{
    uri: config.uri,
    mimeType: 'text/html;profile=mcp-app',
    _meta: widget.directOrigin ? {
      ...uploadAppResourceMeta,
      ui: { ...uploadAppResourceMeta.ui, csp: { ...uploadAppResourceMeta.ui.csp, connectDomains: [widget.directOrigin] } },
    } : uploadAppResourceMeta,
    text: `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>
${mcpCardStyles}
${uploadCardStyles}
</style>
<body class="sm-widget"><main class="upload-card sm-card" aria-labelledby="upload-title">
${uploadWidgetHeader(config)}
${showOrigin ? '<details class="pdf-upload-diagnostic"><summary>Upload diagnostics</summary>Widget origin: <code id="pdf-runtime-origin">Unavailable</code><br>Direct S3: ' +
      (widget.directOrigin || 'Unavailable for this API process') + '</details>' : ''}
${uploadWidgetControls(config)}
</main>
<script>${mcpCardTypographyScript}${originDiagnostic}${script}</script></body></html>`,
  }] };
}
