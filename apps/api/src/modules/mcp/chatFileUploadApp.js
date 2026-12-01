import { catalogProductCardResourceDomains, catalogSiteOrigin } from './catalogProductCard.js';
import { storageImageOrigins } from '../../services/storage.service.js';

export function uploadResourceDomains() {
  return [...new Set([...catalogProductCardResourceDomains(), ...storageImageOrigins(), catalogSiteOrigin()])];
}

export const uploadAppResourceMeta = {
  ui: { prefersBorder: true, csp: { resourceDomains: uploadResourceDomains() } },
  'openai/ui': { availableDisplayModes: ['inline'] },
};

export function uploadAppToolMeta(config) {
  return {
    ui: { resourceUri: config.uri, visibility: ['model', 'app'] },
    'openai/outputTemplate': config.uri,
  };
}

export function uploadAppResult(output, config) {
  const { ticketId, expiresAt, uploadPageUrl, swagCollectionId } = output;
  return {
    content: [{ type: 'text', text: 'Use the upload card. Continue only when the ShelfMerch ticket is verified ready.' }],
    structuredContent: { ticketId, expiresAt, status: 'pending' },
    _meta: { upload: { ticketId, fallbackUrl: uploadPageUrl, kind: config.tool, swagCollectionId } },
  };
}

export function startUpload(config, embedded) {
  const byId = id => embedded
    ? embedded.root.querySelector('[data-upload="' + id + '"]')
    : document.getElementById(id);
  const input = byId('file');
  const browse = byId('choose');
  const status = byId('status');
  const fallback = byId('fallback');
  const next = byId('next');
  const check = byId('check');
  const mockups = byId('mockups');
  const stores = byId('stores');
  const publish = byId('publish');
  const bridge = window.openai;
  const pending = new Map();
  let sequence = 0;
  let ticket;
  let collectionId;
  let active = false;
  let ready = false;
  let retry = false;
  let showCheck = false;
  let browserUploadOpened = false;
  let confirmShopId;
  let continued = false;
  let continuing = false;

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
  function sync() {
    browse.hidden = !ticket || ready || typeof bridge?.getFileDownloadUrl !== 'function' ||
      (!canUpload() && typeof bridge?.selectFiles !== 'function');
    browse.textContent = retry ? 'Retry upload' : config.button;
    input.disabled = browse.disabled = active || ready;
    check.hidden = !showCheck || ready;
    check.disabled = active;
    next.hidden = !ready || continued || continuing;
    next.disabled = continuing;
  }
  function boot(result) {
    const envelope = result?.mcp_tool_result ?? result?.call_tool_result ?? result;
    const upload = envelope?._meta?.upload ?? envelope?.upload;
    if (ticket || !upload || upload.kind !== config.tool || !/^[a-f0-9]{32}$/.test(upload.ticketId)) return;
    ticket = upload.ticketId;
    collectionId = /^[a-f0-9]{24}$/.test(upload.swagCollectionId) ? upload.swagCollectionId : undefined;
    try {
      const url = new URL(upload.fallbackUrl);
      if (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost')) {
        fallback.href = url.href;
        fallback.hidden = false;
      }
    } catch { /* Some hosts do not provide the browser fallback metadata. */ }
    sync();
    status.textContent = browse.hidden
      ? (fallback.hidden ? 'In-chat file selection is unavailable on this client.' : 'Use the browser upload option on this client.')
      : 'Choose one file to upload.';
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
  async function callTool(name, args) {
    // ChatGPT's bridge is already initialized for its file APIs. Send a write only once.
    let result = typeof bridge?.callTool === 'function'
      ? await bridge.callTool(name, args)
      : await request('tools/call', { name, arguments: args }, 60_000);
    while (result && !result.structuredContent && !result.content && !result.isError &&
      (result.mcp_tool_result || result.call_tool_result || result.result)) {
      result = result.mcp_tool_result ?? result.call_tool_result ?? result.result;
    }
    return result;
  }
  function isVerified(result) {
    const upload = result?.structuredContent;
    return !result?.isError && upload?.ticketId === ticket &&
      (upload.status === 'ready' || (collectionId && upload.status === 'consumed' && upload.assetUrl));
  }
  function verify(result) {
    ready = true;
    fallback.hidden = true;
    byId('selected').textContent = result.structuredContent.originalName || '';
    status.textContent = 'Uploaded and verified by ShelfMerch.';
    const context = { ticketId: ticket, status: 'ready', next: config.next };
    request('ui/update-model-context', { structuredContent: context }).catch(() => {});
    void continueInChat();
  }
  async function checkTicket() {
    const failure = 'ShelfMerch could not check this ticket. Use Check upload status to try again.';
    let result;
    try {
      result = await callTool(config.statusTool, { ticketId: ticket });
    } catch {
      throw new Error(failure);
    }
    if (isVerified(result)) {
      verify(result);
      return true;
    }
    const current = result?.structuredContent;
    if (result?.isError || current?.ticketId !== ticket) throw new Error(failure);
    if (current.status === 'pending') return false;
    if (current.status === 'expired') throw new Error('This upload ticket expired.');
    if (current.status === 'consumed') throw new Error('This upload ticket has already been used.');
    throw new Error(failure);
  }
  async function transfer(choose) {
    if (active || ready || !ticket) return;
    active = true;
    sync();
    try {
      const file = await choose();
      if (!file) {
        status.textContent = 'Choose one file to upload.';
        return;
      }
      byId('selected').textContent = file.fileName;
      validate(file);
      if (!file.fileId) throw new Error('ChatGPT did not return a file ID. Try selecting it again.');
      status.textContent = 'Transferring to ShelfMerch…';
      let downloaded;
      try {
        downloaded = await bridge.getFileDownloadUrl({ fileId: file.fileId });
      } catch {
        throw new Error('Could not open the temporary file. Select it again.');
      }
      if (!downloaded?.downloadUrl) throw new Error('Could not open the temporary file. Select it again.');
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
        if (collectionId && await checkTicket().catch(() => false)) return;
        throw new Error(result.content?.[0]?.text || 'ShelfMerch could not store the file.');
      }
      if (isVerified(result)) verify(result);
      else {
        showCheck = true;
        status.textContent = 'Checking upload status with ShelfMerch…';
        if (!await checkTicket()) throw new Error('ShelfMerch still shows this upload as pending. Retry or use browser upload.');
      }
    } catch (error) {
      retry = true;
      status.textContent = error.message;
    } finally {
      active = false;
      input.value = '';
      sync();
    }
  }

  input.addEventListener('change', () => {
    const file = input.files[0];
    if (!file) return;
    void transfer(async () => {
      byId('selected').textContent = file.name;
      validate({ fileName: file.name, mimeType: file.type });
      if (!file.size || file.size > config.maxMb * 1024 * 1024) throw new Error('Choose a non-empty file within ' + config.maxMb + ' MB.');
      status.textContent = 'Uploading to ChatGPT…';
      let uploaded;
      try { uploaded = await bridge.uploadFile(file); }
      catch { throw new Error('ChatGPT could not upload the file. Try again or use the browser upload.'); }
      return { fileId: uploaded?.fileId, fileName: file.name, mimeType: file.type };
    });
  });
  browse.addEventListener('click', () => {
    if (canUpload()) {
      input.click();
      return;
    }
    void transfer(async () => {
      let files;
      try { files = await bridge.selectFiles(); }
      catch { throw new Error('The ChatGPT file library could not be opened.'); }
      if (files?.length > 1) throw new Error('Select just one file.');
      return files?.[0];
    });
  });
  fallback.addEventListener('click', () => {
    browserUploadOpened = true;
    showCheck = true;
    sync();
  });
  async function refreshUpload() {
    if (active || ready || !ticket) return;
    active = true;
    sync();
    status.textContent = 'Checking upload status with ShelfMerch…';
    try {
      if (!await checkTicket()) status.textContent = 'ShelfMerch still shows this upload as pending.';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      active = false;
      sync();
    }
  }
  check.addEventListener('click', refreshUpload);
  window.addEventListener('focus', () => {
    if (browserUploadOpened) void refreshUpload();
  });
  async function continueInChat() {
    if (continued || continuing) return;
    continuing = true;
    sync();
    const prompt = config.next + ' Ticket: ' + ticket;
    try {
      if (collectionId) {
        status.textContent = 'Artwork verified. Creating branded mockups…';
        continued = await continueSwag({ artworkTicketId: ticket });
        return;
      }
      const result = typeof bridge?.sendFollowUpMessage === 'function'
        ? await bridge.sendFollowUpMessage({ prompt })
        : await request('ui/message', { role: 'user', content: [{ type: 'text', text: prompt }] });
      if (result?.isError) throw new Error('Host rejected the message.');
      continued = true;
    } catch {
      status.textContent = 'Upload verified. Select Continue to try again.';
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
      status.textContent = workflow.lastError || 'Some mockups are still missing.';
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
      status.textContent = workflow.known.name + ' was published to ' + workflow.known.storeName + '.';
    } else if (workflow.step === 'publish') {
      status.textContent = workflow.lastError || 'Publish to ' + workflow.known.storeName + '?';
      publish.textContent = 'Publish to ' + workflow.known.storeName;
      confirmShopId = workflow.known.storeId;
      publish.hidden = false;
      stores.append(storeButton('Change store', () => paintWorkflow({ ...workflow, step: 'store', lastError: '' })));
    } else if (workflow.step === 'review' || workflow.step === 'store') {
      status.textContent = workflow.lastError || (workflow.stores.length
        ? 'Your mockups are ready. Which store should we publish to?'
        : 'Your mockups are ready. Create a store in ShelfMerch to publish.');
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
    status.textContent = args.confirmPublish ? 'Publishing…' : 'Saving the store…';
    try {
      await continueSwag(args);
    } catch {
      status.textContent = 'ShelfMerch could not verify this step. Please try again.';
    } finally {
      continuing = false;
      publish.disabled = false;
    }
  }
  publish.addEventListener('click', () => {
    if (!publish.hidden && confirmShopId) void submitSwag({ confirmPublish: true, confirmShopId });
  });
  next.addEventListener('click', () => void continueInChat());
  if (embedded) {
    boot(embedded.result);
    sync();
    return;
  }
  window.addEventListener('message', event => {
    const data = event.data;
    if (event.source !== window.parent || data?.jsonrpc !== '2.0') return;
    if (pending.has(data.id)) {
      const finish = pending.get(data.id);
      pending.delete(data.id);
      finish(data.error, data.result);
    } else if (data.method === 'ui/notifications/tool-result') boot(data.params);
  });
  request('ui/initialize', {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'shelfmerch-file-upload', version: '1.0.0' },
    appCapabilities: { availableDisplayModes: ['inline'] },
  }).then(() => {
    post({ method: 'ui/notifications/initialized' });
  }).catch(() => {});
  boot(bridge?.toolResponseMetadata);
  sync();
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => post({ method: 'ui/notifications/size-changed', params: {
      width: document.documentElement.clientWidth, height: document.body.offsetHeight,
    } })).observe(document.body);
  }
}

export function uploadWidgetConfig({ tool, statusTool, button, mime, extension, maxMb, next }) {
  return { tool, statusTool, button, mime, extension, maxMb, next };
}

export function uploadWidgetControls({ mime, extension, button }, attribute = 'id') {
  return `<input ${attribute}="file" type="file" accept="${mime},${extension}" aria-label="Choose a local file" hidden>
<button type="button" ${attribute}="choose" hidden>${button}</button>
<div ${attribute}="selected"></div>
<p ${attribute}="status" role="status">Waiting for a ShelfMerch upload ticket…</p>
<button type="button" ${attribute}="next" hidden>Continue</button>
<button type="button" ${attribute}="check" hidden>Check upload status</button>
<div ${attribute}="mockups" class="upload-mockups"></div>
<div ${attribute}="stores"></div>
<button type="button" ${attribute}="publish" hidden>Publish collection</button>
<a ${attribute}="fallback" target="_blank" rel="noopener noreferrer" hidden>Use browser upload</a>`;
}

export const uploadMockupStyles = `
.upload-mockups{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px}
.upload-mockups figure{margin:0}
.upload-mockups img{width:100%;height:160px;object-fit:contain;border-radius:8px}
`;

export function readChatUploadApp(config) {
  const { title, hint } = config;
  const script = '(' + startUpload.toString() + ')(' + JSON.stringify(uploadWidgetConfig(config)) + ');';
  return { contents: [{
    uri: config.uri,
    mimeType: 'text/html;profile=mcp-app',
    _meta: uploadAppResourceMeta,
    text: `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;margin:0;padding:16px;color:var(--color-text-primary,CanvasText);background:var(--color-background-primary,Canvas);color-scheme:light dark}
h1{font-size:17px;margin:0}p{margin:6px 0 12px}p:last-of-type{margin-bottom:4px}
button,input{font:inherit;max-width:100%;margin:4px 8px 4px 0}button{padding:7px 12px;border:1px solid ButtonBorder;border-radius:8px;cursor:pointer}
#choose{font-weight:600}#selected{overflow-wrap:anywhere}
${uploadMockupStyles}
a{color:LinkText} [hidden]{display:none!important}
</style>
<h1>${title}</h1><p>${hint}</p>
${uploadWidgetControls(config)}
<script>${script}</script></html>`,
  }] };
}
