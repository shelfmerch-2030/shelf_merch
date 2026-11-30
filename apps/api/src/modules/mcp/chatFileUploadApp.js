export const uploadAppResourceMeta = {
  ui: { prefersBorder: true },
  'openai/ui': { availableDisplayModes: ['inline'] },
};

export function uploadAppToolMeta(config) {
  return {
    ui: { resourceUri: config.uri, visibility: ['model', 'app'] },
    'openai/outputTemplate': config.uri,
  };
}

export function uploadAppResult(output, config) {
  const { ticketId, expiresAt, uploadPageUrl } = output;
  return {
    content: [{ type: 'text', text: 'Use the upload card. Continue only when the ShelfMerch ticket is verified ready.' }],
    structuredContent: { ticketId, expiresAt, status: 'pending' },
    _meta: { upload: { ticketId, fallbackUrl: uploadPageUrl, kind: config.tool } },
  };
}

export function startUpload(config, embedded) {
  const byId = id => embedded
    ? embedded.root.querySelector('[data-upload="' + id + '"]')
    : document.getElementById(id);
  const input = byId('file');
  const browse = byId('library');
  const status = byId('status');
  const fallback = byId('fallback');
  const next = byId('next');
  const bridge = window.openai;
  const pending = new Map();
  let sequence = 0;
  let ticket;
  let active = false;
  let ready = false;

  function post(message) {
    window.parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
  }
  function request(method, params, timeoutMs) {
    if (embedded) return embedded.request(method, params);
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
  function sync() {
    input.hidden = !ticket || typeof bridge?.getFileDownloadUrl !== 'function' || typeof bridge?.uploadFile !== 'function';
    browse.hidden = !ticket || typeof bridge?.getFileDownloadUrl !== 'function' || typeof bridge?.selectFiles !== 'function';
    input.disabled = browse.disabled = active || ready;
    next.hidden = !ready;
  }
  function boot(result) {
    const envelope = result?.mcp_tool_result ?? result?.call_tool_result ?? result;
    const upload = envelope?._meta?.upload ?? envelope?.upload;
    if (ticket || !upload || upload.kind !== config.tool || !/^[a-f0-9]{32}$/.test(upload.ticketId)) return;
    ticket = upload.ticketId;
    try {
      const url = new URL(upload.fallbackUrl);
      if (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost')) {
        fallback.href = url.href;
        fallback.hidden = false;
      }
    } catch { /* Some hosts do not provide the browser fallback metadata. */ }
    sync();
    status.textContent = input.hidden && browse.hidden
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
      validate(file);
      if (!file.fileId) throw new Error('ChatGPT did not return a file ID. Try selecting it again.');
      byId('selected').textContent = file.fileName;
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
        if (embedded) result = await embedded.callTool(config.tool, args);
        else {
          try {
            result = await request('tools/call', { name: config.tool, arguments: args }, 8_000);
          } catch (error) {
            if (typeof bridge?.callTool !== 'function') throw error;
            result = await bridge.callTool(config.tool, args);
          }
        }
      } catch {
        throw new Error('ShelfMerch could not verify the upload. Try again or use the browser upload.');
      }
      result = result?.result ?? result;
      if (result?.isError) throw new Error(result.content?.[0]?.text || 'ShelfMerch could not store the file.');
      if (result?.structuredContent?.status !== 'ready' || result.structuredContent.ticketId !== ticket) {
        throw new Error('ShelfMerch has not verified this upload.');
      }
      ready = true;
      fallback.hidden = true;
      status.textContent = 'Uploaded and verified by ShelfMerch.';
      request('ui/update-model-context', { structuredContent: { ticketId: ticket, status: 'ready', next: config.next } }).catch(() => {});
      if (embedded?.autoContinue) void continueInChat(false);
    } catch (error) {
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
      validate({ fileName: file.name, mimeType: file.type });
      if (!file.size || file.size > config.maxMb * 1024 * 1024) throw new Error('Choose a non-empty file within ' + config.maxMb + ' MB.');
      byId('selected').textContent = file.name;
      status.textContent = 'Uploading to ChatGPT…';
      let uploaded;
      try { uploaded = await bridge.uploadFile(file); }
      catch { throw new Error('ChatGPT could not upload the file. Try again or use the browser upload.'); }
      return { fileId: uploaded?.fileId, fileName: file.name, mimeType: file.type };
    });
  });
  browse.addEventListener('click', () => void transfer(async () => {
    let files;
    try { files = await bridge.selectFiles(); }
    catch { throw new Error('The ChatGPT file library could not be opened.'); }
    if (files?.length > 1) throw new Error('Select just one file.');
    return files?.[0];
  }));
  async function continueInChat(allowLegacy) {
    next.disabled = true;
    const prompt = config.next + ' Ticket: ' + ticket;
    try {
      const result = await request('ui/message', { role: 'user', content: [{ type: 'text', text: prompt }] });
      if (result?.isError) throw new Error('Host rejected the message.');
    } catch {
      try {
        if (!allowLegacy || typeof bridge?.sendFollowUpMessage !== 'function') throw new Error();
        await bridge.sendFollowUpMessage({ prompt });
      } catch {
        status.textContent = 'Upload verified. Use Continue to resume in chat with ticket ' + ticket + '.';
      }
      next.disabled = false;
    }
  }
  next.addEventListener('click', () => void continueInChat(true));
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

export function uploadWidgetConfig({ tool, mime, extension, maxMb, next }) {
  return { tool, mime, extension, maxMb, next };
}

export function uploadWidgetControls({ mime, extension }, attribute = 'id') {
  return `<input ${attribute}="file" type="file" accept="${mime},${extension}" aria-label="Choose a local file" hidden>
<button type="button" ${attribute}="library" hidden>Choose from ChatGPT</button>
<div ${attribute}="selected"></div>
<p ${attribute}="status" role="status">Waiting for a ShelfMerch upload ticket…</p>
<button type="button" ${attribute}="next" hidden>Continue</button>
<a ${attribute}="fallback" target="_blank" rel="noopener noreferrer" hidden>Use browser upload</a>`;
}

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
button,input{font:inherit;max-width:100%;margin:4px 8px 4px 0}button{padding:5px 12px;border:1px solid ButtonBorder;border-radius:8px;cursor:pointer}
a{color:LinkText} [hidden]{display:none!important}
</style>
<h1>${title}</h1><p>${hint}</p>
${uploadWidgetControls(config)}
<script>${script}</script></html>`,
  }] };
}
