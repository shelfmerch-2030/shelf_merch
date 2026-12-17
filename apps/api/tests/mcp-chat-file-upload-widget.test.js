import { Window } from 'happy-dom';
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import PDFDocument from 'pdfkit';
import { describe, expect, it, vi } from 'vitest';
import { CHAT_UPLOADS } from '../src/modules/mcp/chatFileUpload.js';
import { readChatUploadApp, uploadAppResult } from '../src/modules/mcp/chatFileUploadApp.js';
import { env } from '../src/config/env.js';

const ticketId = 'a'.repeat(32);
const fallbackUrl = 'https://staging.shelfmerch.io/upload#uploadToken=private';
const downloadUrl = 'https://files.oaiusercontent.com/example?signature=private';

async function makePdf() {
  const pdf = new PDFDocument();
  pdf.text('Test purchase order');
  pdf.end();
  const chunks = [];
  for await (const chunk of pdf) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function mount(config, openai, onUpload, swagCollectionId, upload = {}) {
  const view = new Window({ url: 'https://widget.example.test' });
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const result = uploadAppResult({ ticketId, expiresAt, uploadPageUrl: fallbackUrl, swagCollectionId, ...upload }, config);
  if (upload.chooseMethod) result._meta.upload = { kind: config.tool, chooseMethod: true, topup: upload.topup };
  const calls = [];
  const host = {
    postMessage(data) {
      calls.push(data);
      if (!data.id) return;
      const response = data.method === 'tools/call' ? onUpload(data.params) : {};
      Promise.resolve(response).then(payload => {
        const event = new view.MessageEvent('message', {
          data: { jsonrpc: '2.0', id: data.id, result: payload },
        });
        Object.defineProperty(event, 'source', { value: host });
        view.dispatchEvent(event);
      });
    },
  };
  Object.defineProperty(view, 'parent', { value: host });
  view.openai = { ...openai, toolResponseMetadata: result._meta };
  view.document.write(readChatUploadApp(config).contents[0].text);
  view.eval(view.document.querySelector('script').textContent);
  return { view, result, calls, element: id => view.document.getElementById(id) };
}

describe('MCP file upload UI', () => {
  it.each(['Purchase Order', 'Online Payment'])('opens only the %s route after selection', async method => {
    const config = CHAT_UPLOADS.document;
    const topup = { walletId: 'b'.repeat(24), walletName: 'Company Wallet', amount: 2500 };
    const callTool = vi.fn(async () => uploadAppResult({
      ticketId, docType: 'Purchase Order', topup, status: 'pending', uploadPageUrl: fallbackUrl,
    }, config));
    const { view, element, calls } = mount(config, { callTool }, undefined, undefined, { chooseMethod: true, topup });
    try {
      const methods = element('payment-methods');
      expect(methods.hidden).toBe(false);
      expect(methods.textContent).toContain('Top up organisation wallet');
      expect(methods.textContent).toContain('Choose payment method');
      expect([...methods.querySelectorAll('button, a')].map(item => item.textContent)).toEqual(['Purchase Order', 'Online Payment']);
      expect(element('fallback').hidden).toBe(true);
      expect(element('topup-amount-input').value).toBe('2500');
      expect(callTool).not.toHaveBeenCalled();
      if (method === 'Purchase Order') {
        element('topup-amount-input').value = '7500';
        element('topup-amount-input').dispatchEvent(new view.Event('input'));
        element('choose-purchase-order').click();
        element('choose-purchase-order').dispatchEvent(new view.Event('click'));
        await vi.waitFor(() => expect(methods.hidden).toBe(true));
        expect(callTool).toHaveBeenCalledExactlyOnceWith('wallets_start_topup_purchase_order', {
          walletId: topup.walletId, amount: 7500, description: undefined,
        });
        expect(element('upload-title').textContent).toBe('Upload Purchase Order');
        expect(element('fallback').hidden).toBe(false);
      } else {
        element('topup-amount-input').value = '4200';
        element('topup-amount-input').dispatchEvent(new view.Event('input'));
        const link = element('choose-online-payment');
        const url = new URL(link.href);
        expect(url.pathname).toBe('/dashboard/wallets');
        expect(Object.fromEntries(url.searchParams)).toEqual({
          wallet: topup.walletId, addFunds: '1', payment: 'online', amount: '4200',
        });
        link.addEventListener('click', event => event.preventDefault());
        link.click();
        expect(element('choose-purchase-order').hidden).toBe(true);
        expect(element('document-details').hidden).toBe(true);
        expect(element('status').textContent).toContain('Complete Online Payment in ShelfMerch');
        expect(callTool).not.toHaveBeenCalled();
      }
      expect(calls.some(call => call.method === 'ui/message')).toBe(false);
    } finally {
      await view.happyDOM.abort();
    }
  });

  it('shows only the runtime origin on staging PDF cards with direct upload disabled', async () => {
    const previous = { NODE_ENV: env.NODE_ENV, APP_ENV: env.APP_ENV, MCP_S3_PDF_UPLOAD_ENABLED: env.MCP_S3_PDF_UPLOAD_ENABLED };
    const template = parse(readFileSync(new URL('../../../deploy/env.staging.template', import.meta.url)));
    const view = new Window({ url: 'https://widget.example.test/path?token=private' });
    try {
      Object.assign(env, { NODE_ENV: template.NODE_ENV, APP_ENV: undefined, MCP_S3_PDF_UPLOAD_ENABLED: 'false' });
      expect(readChatUploadApp(CHAT_UPLOADS.document).contents[0].text).not.toContain('pdf-runtime-origin');
      env.APP_ENV = template.APP_ENV;
      expect(env.MCP_S3_PDF_UPLOAD_ENABLED).toBe('false');
      const [resource] = readChatUploadApp(CHAT_UPLOADS.document).contents;
      expect(resource._meta.ui.csp.connectDomains).toBeUndefined();
      view.document.write(resource.text);
      const script = view.document.querySelector('script').textContent;
      const uploadStart = script.indexOf('(function startUpload');
      const originPos = script.indexOf("getElementById('pdf-runtime-origin')");
      const diagnostic = script.slice(script.lastIndexOf('(() => {', originPos), uploadStart);
      const output = view.document.getElementById('pdf-runtime-origin');
      view.eval(diagnostic);
      expect(output.textContent).toBe('https://widget.example.test');
      view.eval('Object.defineProperty(globalThis, "origin", { value: "null", configurable: true })');
      view.eval(diagnostic);
      expect(output.textContent).toBe('null (opaque origin)');
      const blockedRuntime = { get location() { throw new Error('Blocked'); } };
      new Function('globalThis', 'document', diagnostic)(blockedRuntime, view.document);
      expect(output.textContent).toBe('Unavailable');
      expect(readChatUploadApp(CHAT_UPLOADS.artwork).contents[0].text).not.toContain('pdf-runtime-origin');
      env.APP_ENV = 'production';
      expect(readChatUploadApp(CHAT_UPLOADS.document).contents[0].text).not.toContain('pdf-runtime-origin');
    } finally {
      Object.assign(env, previous);
      await view.happyDOM.abort();
    }
  });
  it('reports the padded card dimensions to both host interfaces after initialization', async () => {
    const notifyIntrinsicHeight = vi.fn();
    const { view, calls } = mount(CHAT_UPLOADS.document, { notifyIntrinsicHeight });
    try {
      vi.spyOn(view.document.querySelector('main'), 'getBoundingClientRect')
        .mockReturnValue({ width: 316.5, height: 219.2 });
      await vi.waitFor(() => expect(notifyIntrinsicHeight).toHaveBeenCalledWith(220));
      expect(calls).toContainEqual({
        jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { width: 317, height: 220 },
      });
    } finally {
      await view.happyDOM.abort();
    }
  });

  it.each([
    ['artwork', 'local'],
    ['logo', 'local'],
    ['document', 'library'],
  ])('verifies %s from %s before continuing', async (kind, origin) => {
    const config = CHAT_UPLOADS[kind];
    const fileName = 'test' + config.extension;
    const uploadFile = vi.fn(async () => ({ fileId: 'file-test' }));
    const selectFiles = vi.fn(async () => [{ fileId: 'file-test', fileName, mimeType: config.mime }]);
    const getFileDownloadUrl = vi.fn(async () => ({ downloadUrl }));
    let confirm;
    const onUpload = vi.fn(params => params.name === config.statusTool
      ? { structuredContent: { ticketId, status: 'ready', originalName: fileName } }
      : new Promise(resolve => { confirm = resolve; }));
    const { view, result, calls, element } = mount(config, {
      uploadFile: origin === 'local' ? uploadFile : undefined, selectFiles, getFileDownloadUrl,
      widgetState: { fileName: 'old-failed-upload' + config.extension },
    }, onUpload);
    try {
      expect(JSON.stringify({ content: result.content, structuredContent: result.structuredContent })).not.toContain('private');
      expect(element('fallback').hidden).toBe(true);
      expect(element('status').hidden).toBe(true);
      expect(element('summary').hidden).toBe(true);
      expect(element('submit').hidden).toBe(false);
      expect(element('submit').disabled).toBe(true);
      expect(element('submit').textContent).toBe(config.button);
      expect(element('filename').textContent).toBe(kind === 'document' ? 'Choose PDF' : 'Choose PNG');
      expect(element('check')).toBeNull();
      if (origin === 'local') {
        const file = new view.File(['file bytes'], fileName, { type: config.mime });
        Object.defineProperty(element('file'), 'files', { value: [file] });
        element('file').dispatchEvent(new view.Event('change'));
      } else element('choose').click();
      await vi.waitFor(() => expect(element('filename').textContent).toBe(fileName));
      expect(onUpload).not.toHaveBeenCalled();
      element('submit').click();
      await vi.waitFor(() => expect(onUpload).toHaveBeenCalledExactlyOnceWith({
        name: config.tool,
        arguments: { ticketId, file: { download_url: downloadUrl, file_id: 'file-test', file_name: fileName, mime_type: config.mime } },
      }));
      expect(element('next').hidden).toBe(true);
      expect(element('submit').textContent).toBe('Uploading…');
      expect(element('submit').disabled && element('choose').disabled).toBe(true);
      expect(element('summary').hidden).toBe(true);
      element('submit').dispatchEvent(new view.Event('click'));
      expect(onUpload).toHaveBeenCalledOnce();
      confirm({ structuredContent: { ticketId, status: 'ready', originalName: fileName } });
      if (kind === 'document') {
        await vi.waitFor(() => expect(element('next').hidden).toBe(false));
        expect(element('next').textContent).toBe('Verify upload and continue');
        expect(calls.some(call => ['ui/message', 'ui/update-model-context'].includes(call.method))).toBe(false);
        element('next').click();
      }
      await vi.waitFor(() => expect(calls.find(call => call.method === 'ui/message')).toBeDefined());
      expect(element('status').textContent).toBe('Upload complete');
      expect(element('selected').textContent).toBe(fileName);
      expect(element('summary').hidden).toBe(false);
      expect(element('summary').closest('.upload-card').classList.contains('has-upload')).toBe(true);
      expect(element('summary').textContent).toContain(config.successTitle || (kind === 'artwork' ? 'Artwork uploaded' : 'Document uploaded'));
      expect(element('submit').hidden).toBe(true);
      expect(JSON.stringify(calls.find(call => call.method === 'ui/update-model-context'))).not.toContain('private');
      if (kind === 'logo') {
        const contextIndex = calls.findIndex(call => call.method === 'ui/update-model-context');
        const messageIndex = calls.findIndex(call => call.method === 'ui/message');
        expect(contextIndex).toBeGreaterThanOrEqual(0);
        expect(messageIndex).toBeGreaterThan(contextIndex);
        const context = calls[contextIndex].params.structuredContent;
        expect(context.ticketId).toBe(ticketId);
        expect(context.next).toContain('logoTicketId');
        expect(context.next).toContain('shops_prepare_create or shops_prepare_update');
        expect(context.next).toContain('wait for explicit confirmation');
        const prompt = calls[messageIndex].params.content[0].text;
        expect(prompt).toBe("Your store logo is uploaded. Let's review your store details before continuing.");
        expect(prompt).not.toContain(ticketId);
        expect(prompt).not.toContain('logoTicketId');
        expect(prompt).not.toContain('shops_get_asset_upload');
        expect(prompt).not.toContain('shops_prepare_create');
        expect(prompt).not.toContain('shops_prepare_update');
      } else {
        expect(JSON.stringify(calls.find(call => call.method === 'ui/message'))).toContain(ticketId);
      }
    } finally {
      await view.happyDOM.abort();
    }
  });

  it('accepts a PDF the browser labels as a generic file', async () => {
    const config = CHAT_UPLOADS.document;
    const bytes = await makePdf();
    const uploadFile = vi.fn(async () => ({ fileId: 'file-pdf' }));
    const onUpload = vi.fn(async () => ({ structuredContent: { ticketId, status: 'ready' } }));
    const { view, element } = mount(config, {
      uploadFile,
      getFileDownloadUrl: async () => ({ downloadUrl }),
    }, onUpload);
    try {
      const file = new view.File([bytes], 'purchase-order.pdf', { type: 'application/octet-stream' });
      Object.defineProperty(element('file'), 'files', { value: [file] });
      element('file').dispatchEvent(new view.Event('change'));
      await vi.waitFor(() => expect(element('submit').disabled).toBe(false));
      element('submit').click();
      await vi.waitFor(() => expect(onUpload).toHaveBeenCalledOnce());
      expect(uploadFile).toHaveBeenCalledExactlyOnceWith(file);
      expect(Buffer.from(await uploadFile.mock.calls[0][0].arrayBuffer())).toEqual(bytes);
      expect(onUpload.mock.calls[0][0].arguments.file.mime_type).toBe('application/octet-stream');
      expect(onUpload.mock.calls[0][0].arguments.file.file_name).toBe('purchase-order.pdf');
    } finally {
      await view.happyDOM.abort();
    }
  });

  it.each([
    [Object.assign(new Error('request https://example.test/?secret=private'), { status: 415 }), 'rejected the PDF file type', 'UNSUPPORTED_TYPE'],
    [Object.assign(new Error('secret=private'), { status: 413 }), 'rejected the file size', 'SIZE_LIMIT'],
    [Object.assign(new Error('secret=private'), { name: 'TimeoutError' }), 'did not respond in time', 'TIMEOUT'],
  ])('classifies bridge rejections while keeping raw error details private', async (failure, text, reason) => {
    const bytes = await makePdf();
    const uploadFile = vi.fn(async () => { throw failure; });
    const getFileDownloadUrl = vi.fn();
    const callTool = vi.fn();
    const { view, element } = mount(CHAT_UPLOADS.document, { uploadFile, getFileDownloadUrl, callTool });
    const warn = vi.fn();
    view.console.warn = warn;
    try {
      const file = new view.File([bytes], 'private-order.pdf', { type: 'application/pdf' });
      Object.defineProperty(element('file'), 'files', { value: [file] });
      element('file').dispatchEvent(new view.Event('change'));
      await vi.waitFor(() => expect(element('submit').disabled).toBe(false));
      element('submit').click();
      await vi.waitFor(() => expect(element('status').textContent).toContain(text));
      expect(uploadFile).toHaveBeenCalledExactlyOnceWith(file);
      expect(warn.mock.calls[0][1]).toMatchObject({ reason, isFile: true, sizeBytes: bytes.length, mimeType: 'application/pdf' });
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret=private|private-order|https:/);
      expect(getFileDownloadUrl).not.toHaveBeenCalled();
      expect(callTool).not.toHaveBeenCalled();
      expect(element('fallback').hidden).toBe(false);
    } finally {
      await view.happyDOM.abort();
    }
  });

  it.each(['<html>not a PDF</html>', '%PDF-1.7\ntruncated'])('rejects invalid PDF bytes before calling the bridge', async bytes => {
    const uploadFile = vi.fn();
    const { view, element } = mount(CHAT_UPLOADS.document, { uploadFile, getFileDownloadUrl: vi.fn() });
    try {
      Object.defineProperty(element('file'), 'files', {
        value: [new view.File([bytes], 'order.pdf', { type: 'application/pdf' })],
      });
      element('file').dispatchEvent(new view.Event('change'));
      await vi.waitFor(() => expect(element('status').textContent).toContain('complete PDF'));
      expect(element('submit').disabled).toBe(true);
      expect(uploadFile).not.toHaveBeenCalled();
    } finally {
      await view.happyDOM.abort();
    }
  });

  it.each(['accepts', 'rejects'])('still calls the host when the iframe cannot read the PDF and the host %s it', async outcome => {
    const bytes = await makePdf();
    const uploadFile = vi.fn(async file => {
      expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes);
      if (outcome === 'rejects') throw Object.assign(new Error('private URL'), { status: 415 });
      return { fileId: 'file-pdf' };
    });
    const getFileDownloadUrl = vi.fn(async () => ({ downloadUrl }));
    const callTool = vi.fn(async () => ({ structuredContent: { ticketId, status: 'ready' } }));
    const { view, element } = mount(CHAT_UPLOADS.document, { uploadFile, getFileDownloadUrl, callTool });
    const warn = vi.fn();
    view.console.warn = warn;
    try {
      const file = new view.File([bytes], 'order.pdf', { type: 'application/pdf' });
      vi.spyOn(file, 'slice').mockReturnValue({
        text: async () => { throw new view.DOMException('private local path', 'NotReadableError'); },
      });
      Object.defineProperty(element('file'), 'files', { value: [file] });
      element('file').dispatchEvent(new view.Event('change'));
      await vi.waitFor(() => expect(element('submit').disabled).toBe(false));
      expect(warn).toHaveBeenCalledWith('ShelfMerch PDF read diagnostic', expect.objectContaining({
        errorName: 'NotReadableError', sliceIsFunction: true, textIsFunction: true,
        sizeBytes: bytes.length, mimeType: 'application/pdf',
      }));
      expect(element('filename').textContent).toBe('order.pdf');
      element('submit').click();
      await vi.waitFor(() => expect(element('status').textContent).toContain(
        outcome === 'accepts' ? 'Upload complete' : 'rejected the PDF file type',
      ));
      expect(uploadFile).toHaveBeenCalledExactlyOnceWith(file);
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private local path|private URL/);
      if (outcome === 'accepts') {
        expect(getFileDownloadUrl).toHaveBeenCalledExactlyOnceWith({ fileId: 'file-pdf' });
        expect(callTool).toHaveBeenCalledExactlyOnceWith(CHAT_UPLOADS.document.tool, expect.objectContaining({ ticketId }));
        expect(element('summary').hidden).toBe(false);
      } else {
        expect(getFileDownloadUrl).not.toHaveBeenCalled();
        expect(callTool).not.toHaveBeenCalled();
        expect(element('fallback').hidden).toBe(false);
      }
    } finally {
      await view.happyDOM.abort();
    }
  });

  it.each(['pending', 'ready', 'expired', 'consumed'])('checks the existing %s ticket after a lost transfer reply', async status => {
    const config = CHAT_UPLOADS.artwork;
    let checks = 0;
    let transfers = 0;
    const callTool = vi.fn(async name => {
      if (name === config.tool) {
        if (++transfers === 1) throw new Error('Tool invocation interrupted');
        return { structuredContent: { ticketId, status: 'ready' } };
      }
      const current = ++checks === 1 && status === 'ready' ? 'pending' : status;
      return { mcp_tool_result: { structuredContent: { ticketId, status: current, originalName: 'stored-artwork.png', assetUrl: '/uploads/artwork.png' } } };
    });
    const sendFollowUpMessage = vi.fn(async () => ({}));
    const { view, element, calls } = mount(config, {
      selectFiles: async () => [{ fileId: 'file-png', fileName: 'artwork.png' }],
      getFileDownloadUrl: async () => ({ downloadUrl }),
      callTool,
      sendFollowUpMessage,
    }, undefined, status === 'consumed' ? 'b'.repeat(24) : undefined);
    try {
      element('choose').click();
      await vi.waitFor(() => expect(element('submit').disabled).toBe(false));
      element('submit').click();
      if (status === 'pending' || status === 'ready') {
        await vi.waitFor(() => expect(element('status').textContent).toBe('Verifying upload…'));
        expect(element('submit').textContent).toBe('Verifying…');
        expect(element('submit').disabled).toBe(true);
        expect(element('fallback').hidden).toBe(true);
        expect(sendFollowUpMessage).not.toHaveBeenCalled();
      }
      const expected = { ready: 'Upload complete', pending: 'couldn’t confirm', expired: 'link expired', consumed: 'already been used' };
      await vi.waitFor(() => expect(element('status').textContent).toContain(expected[status]), { timeout: 4500 });
      const polls = { ready: 2, pending: 4, expired: 1, consumed: 1 };
      expect(callTool.mock.calls.map(([name]) => name)).toEqual([config.tool, ...Array(polls[status]).fill(config.statusTool)]);
      expect(callTool).toHaveBeenLastCalledWith(config.statusTool, { ticketId });
      expect(calls.some(call => call.method === 'tools/call')).toBe(false);
      expect(sendFollowUpMessage).toHaveBeenCalledTimes(status === 'ready' ? 1 : 0);
      if (status === 'pending') {
        expect(element('submit').textContent).toBe('Try again');
        expect(element('fallback').href).toBe(fallbackUrl);
        expect(element('fallback').hidden).toBe(false);
        element('submit').click();
        await vi.waitFor(() => expect(sendFollowUpMessage).toHaveBeenCalledOnce());
        expect(callTool.mock.calls.at(-1)).toEqual(callTool.mock.calls[0]);
      } else if (status === 'ready') {
        expect(element('selected').textContent).toBe('stored-artwork.png');
      } else if (status === 'expired') {
        expect(element('submit').disabled).toBe(true);
        expect(element('fallback').hidden).toBe(true);
      }
    } finally {
      await view.happyDOM.abort();
    }
  });

  it('keeps verification available when the host refuses an explicit continuation', async () => {
    const config = CHAT_UPLOADS.document;
    const sendFollowUpMessage = vi.fn()
      .mockRejectedValueOnce(new Error('Host declined'))
      .mockResolvedValueOnce({});
    const { view, element } = mount(config, {
      selectFiles: async () => [{ fileId: 'file-pdf', fileName: 'order.pdf' }],
      getFileDownloadUrl: async () => ({ downloadUrl }),
      callTool: async () => ({ structuredContent: { ticketId, status: 'ready' } }),
      sendFollowUpMessage,
    });
    try {
      element('choose').click();
      await vi.waitFor(() => expect(element('submit').disabled).toBe(false));
      element('submit').click();
      await vi.waitFor(() => expect(element('next').hidden).toBe(false));
      expect(element('status').textContent).toBe('Upload complete');
      expect(element('choose').hidden && element('submit').hidden && element('fallback').hidden).toBe(true);
      expect(sendFollowUpMessage).not.toHaveBeenCalled();
      element('next').click();
      await vi.waitFor(() => expect(element('next').disabled).toBe(false));
      expect(sendFollowUpMessage).toHaveBeenCalledOnce();
      element('next').click();
      await vi.waitFor(() => expect(sendFollowUpMessage).toHaveBeenCalledTimes(2));
      expect(element('next').hidden).toBe(true);
    } finally {
      await view.happyDOM.abort();
    }
  });

  it('recovers a browser upload on return and waits for explicit verification', async () => {
    const config = CHAT_UPLOADS.document;
    const callTool = vi.fn(async () => ({ structuredContent: { ticketId, status: 'ready', originalName: 'order.pdf' } }));
    const sendFollowUpMessage = vi.fn(async () => ({}));
    const { view, element } = mount(config, { callTool, sendFollowUpMessage });
    try {
      element('fallback').dispatchEvent(new view.Event('click'));
      view.dispatchEvent(new view.Event('focus'));
      await vi.waitFor(() => expect(element('next').hidden).toBe(false));
      expect(callTool).toHaveBeenCalledExactlyOnceWith(config.statusTool, { ticketId });
      expect(sendFollowUpMessage).not.toHaveBeenCalled();
      expect(element('status').textContent).toBe('Upload complete');
      expect(element('fallback').hidden).toBe(true);
    } finally {
      await view.happyDOM.abort();
    }
  });

  it.each([
    ['direct_s3', 'Uploaded via Direct S3', 'Work Order'],
    ['chatgpt_fallback', 'Uploaded via ChatGPT', 'Agreement'],
    [undefined, '', undefined],
  ])('resumes a ready PDF ticket from %s using only its saved document type', async (transferMethod, label, docType) => {
    const config = CHAT_UPLOADS.document;
    const previousAppEnv = env.APP_ENV;
    env.APP_ENV = 'staging';
    const callTool = vi.fn(async () => ({
      structuredContent: { ticketId, status: 'ready', originalName: 'purchase-order.pdf',
        ...(transferMethod ? { transferMethod } : {}), ...(docType ? { docType } : {}) },
    }));
    const sendFollowUpMessage = vi.fn(async () => ({}));
    const { view, element, calls } = mount(config, { callTool, sendFollowUpMessage }, undefined, undefined, {
      status: 'ready', uploadPageUrl: undefined,
    });
    try {
      await vi.waitFor(() => expect(element('next').hidden).toBe(false));
      expect(callTool).toHaveBeenCalledExactlyOnceWith(config.statusTool, { ticketId });
      expect(sendFollowUpMessage).not.toHaveBeenCalled();
      expect(element('summary').hidden).toBe(false);
      expect(element('selected').textContent).toBe('purchase-order.pdf');
      expect(element('transfer-method').hidden).toBe(!label);
      expect(element('transfer-method').textContent).toBe(label);
      expect(element('status').textContent).toBe('Upload complete');
      expect(element('submit').hidden).toBe(true);
      element('next').click();
      await vi.waitFor(() => expect(sendFollowUpMessage).toHaveBeenCalledOnce());
      const prompt = sendFollowUpMessage.mock.calls[0][0].prompt;
      const context = calls.find(call => call.method === 'ui/update-model-context').params.structuredContent;
      expect(prompt).toContain('Document reference number');
      expect(prompt).toContain('wait for explicit confirmation');
      if (docType) {
        expect(context.docType).toBe(docType);
        expect(prompt).toContain('Saved document type: ' + docType);
        expect(prompt).toContain('Omit the document-type selector');
      } else {
        expect(context).not.toHaveProperty('docType');
        expect(prompt).toContain('ask once to recover the type');
        expect(prompt).not.toContain('purchase-order.pdf');
      }
    } finally {
      env.APP_ENV = previousAppEnv;
      await view.happyDOM.abort();
    }
  });

  it('shows the verified PDF transfer method when polling recovers a lost reply', async () => {
    const config = CHAT_UPLOADS.document;
    const previousAppEnv = env.APP_ENV;
    env.APP_ENV = 'staging';
    const callTool = vi.fn()
      .mockRejectedValueOnce(new Error('Upload reply lost'))
      .mockResolvedValueOnce({ structuredContent: { ticketId, status: 'ready', transferMethod: 'chatgpt_fallback' } });
    const { view, element } = mount(config, {
      selectFiles: async () => [{ fileId: 'file-pdf', fileName: 'order.pdf' }],
      getFileDownloadUrl: async () => ({ downloadUrl }),
      callTool,
      sendFollowUpMessage: vi.fn(async () => ({})),
    });
    try {
      element('choose').click();
      await vi.waitFor(() => expect(element('submit').disabled).toBe(false));
      element('submit').click();
      await vi.waitFor(() => expect(element('summary').hidden).toBe(false));
      expect(callTool.mock.calls.map(([name]) => name)).toEqual([config.tool, config.statusTool]);
      expect(element('transfer-method').hidden).toBe(false);
      expect(element('transfer-method').textContent).toBe('Uploaded via ChatGPT');
    } finally {
      env.APP_ENV = previousAppEnv;
      await view.happyDOM.abort();
    }
  });

  it.each(['Purchase Order', 'Agreement', 'Work Order'])('preserves %s through upload, review and confirmation', async docType => {
    const config = CHAT_UPLOADS.document;
    const walletId = 'b'.repeat(24);
    // The type arrives with the ticket. Older upload or status replies can omit it.
    const ready = { structuredContent: { ticketId, status: 'ready', originalName: 'misleading-agreement.pdf' } };
    const stagedReplies = {};
    const callTool = vi.fn(async name => {
      if (name === config.tool) return ready;
      return new Promise(resolve => { stagedReplies[name] = resolve; });
    });
    const sendFollowUpMessage = vi.fn();
    const { view, element, calls } = mount(config, {
      selectFiles: async () => [{ fileId: 'file-pdf', fileName: 'order.pdf' }],
      getFileDownloadUrl: async () => ({ downloadUrl }),
      callTool, sendFollowUpMessage,
    }, undefined, undefined, { docType, topup: { walletId, walletName: 'Company budget', amount: 5000 } });
    const submit = () => element('document-details').dispatchEvent(new view.Event('submit', { cancelable: true }));
    const calledTools = () => callTool.mock.calls.map(([name]) => name);
    try {
      expect(element('topup-summary').textContent).toContain('Company budget');
      element('choose').click();
      await vi.waitFor(() => expect(element('submit').disabled).toBe(false));
      element('submit').click();
      await vi.waitFor(() => expect(element('next').disabled || element('next').hidden).toBe(false));
      expect(element('selected').textContent).toBe('misleading-agreement.pdf');
      expect(element('summary-title').textContent).toBe('Document uploaded');
      expect(element('document-details').hidden).toBe(true);
      expect(element('topup-review').hidden).toBe(true);
      expect(calledTools()).toEqual([config.tool]);

      element('next').click();
      element('next').dispatchEvent(new view.Event('click'));
      expect(element('next').disabled).toBe(true);
      expect(element('next').textContent).toBe('Verifying…');
      expect(element('document-details').hidden).toBe(true);
      expect(calledTools()).toEqual([config.tool, config.statusTool]);
      stagedReplies[config.statusTool](ready);
      await vi.waitFor(() => expect(element('document-details').hidden).toBe(false));
      expect(element('document-type-recovery').hidden).toBe(true);
      expect(element('document-type').textContent).toBe(docType);
      expect(element('document-details').querySelector('select, input[type="radio"]')).toBeNull();
      expect(element('document-number-label').textContent).toBe(docType + ' number');
      expect(element('summary-title').textContent).toBe('Document verified');
      expect(element('topup-review').hidden).toBe(true);
      submit();
      expect(calledTools()).toEqual([config.tool, config.statusTool]);

      element('document-number').value = ' REF-10 ';
      submit();
      submit();
      const details = { walletId, amount: 5000, documentTicketId: ticketId,
        docType, docNumber: 'REF-10', fundingMethod: 'po_upload', description: '' };
      expect(callTool).toHaveBeenLastCalledWith('wallets_prepare_topup', details);
      expect(element('details-continue').disabled).toBe(true);
      expect(element('topup-review').hidden).toBe(true);
      stagedReplies.wallets_prepare_topup({ structuredContent: {
        confirmationId: 'confirmation-from-server',
        preview: { ...details, currency: 'INR', walletName: 'Company budget', documentReady: true },
      } });
      await vi.waitFor(() => expect(element('topup-review').hidden).toBe(false));
      expect(element('document-details').hidden).toBe(true);
      expect(element('summary').hidden).toBe(true);
      expect(element('review-wallet-name').textContent).toBe('Company budget');
      expect(element('review-amount').textContent).toContain('5,000');
      for (const item of ['misleading-agreement.pdf', docType, docType + ' number', 'REF-10', 'Finance approval required']) {
        expect(element('review-details').textContent).toContain(item);
      }
      expect(calledTools()).toEqual([config.tool, config.statusTool, 'wallets_prepare_topup']);
      expect(element('confirm-topup').textContent).toBe('Confirm top-up request');

      element('confirm-topup').click();
      element('confirm-topup').dispatchEvent(new view.Event('click'));
      expect(element('confirm-topup').disabled).toBe(true);
      expect(calledTools()).toEqual([config.tool, config.statusTool, 'wallets_prepare_topup', 'wallets_execute_topup']);
      expect(callTool).toHaveBeenLastCalledWith('wallets_execute_topup', {
        ...details, confirmationId: 'confirmation-from-server', idempotencyKey: 'wallet-pdf-topup:' + ticketId,
      });
      stagedReplies.wallets_execute_topup({ structuredContent: {
        walletId, fundingApprovalStatus: 'pending', currency: 'INR',
        balance: 50000, allocatedAmount: 10000, unallocatedAmount: 40000,
      } });
      await vi.waitFor(() => expect(element('status').textContent).toContain('Finance approval: pending'));
      expect(element('confirm-topup').hidden).toBe(true);
      expect(element('review-approval').textContent).toBe('pending');
      expect(element('review-approval').dataset.tone).toBe('pending');
      expect(element('review-bar').hidden).toBe(false);
      expect(element('receipt-balances').textContent).toContain('50,000');
      expect(element('topup-review').classList.contains('is-complete')).toBe(true);
      element('confirm-topup').dispatchEvent(new view.Event('click'));
      expect(calledTools().filter(name => name === 'wallets_execute_topup')).toHaveLength(1);
      expect(sendFollowUpMessage).not.toHaveBeenCalled();
      expect(calls.some(call => ['ui/message', 'ui/update-model-context'].includes(call.method))).toBe(false);
    } finally {
      await view.happyDOM.abort();
    }
  });

  it('recovers a genuinely missing type on the same verified ticket before asking for a number', async () => {
    const config = CHAT_UPLOADS.document;
    const callTool = vi.fn(async (name, args) => ({
      structuredContent: name === 'wallets_recover_document_type'
        ? { ticketId, docType: args.docType }
        : { ticketId, status: 'ready', originalName: 'purchase-order.pdf' },
    }));
    const { view, element } = mount(config, { callTool }, undefined, undefined, {
      status: 'ready',
      topup: { walletId: 'b'.repeat(24), walletName: 'Company budget', amount: 5000 },
    });
    try {
      await vi.waitFor(() => expect(element('next').hidden).toBe(false));
      element('next').click();
      await vi.waitFor(() => expect(element('document-type-recovery').hidden).toBe(false));
      expect(element('document-details').hidden).toBe(true);
      expect(callTool.mock.calls.map(([name]) => name)).toEqual([config.statusTool, config.statusTool]);
      element('document-type-recovery').querySelector('[value="Work Order"]').click();
      await vi.waitFor(() => expect(element('document-details').hidden).toBe(false));
      expect(element('document-type-recovery').hidden).toBe(true);
      expect(callTool).toHaveBeenLastCalledWith('wallets_recover_document_type', { ticketId, docType: 'Work Order' });
      expect(element('document-type').textContent).toBe('Work Order');
      expect(element('document-number-label').textContent).toBe('Work Order number');
      expect(element('selected').textContent).toBe('purchase-order.pdf');
    } finally {
      await view.happyDOM.abort();
    }
  });

  it('recovers the existing file after a refresh and blocks an expired ticket at verification', async () => {
    const config = CHAT_UPLOADS.document;
    const callTool = vi.fn()
      .mockResolvedValueOnce({ structuredContent: { ticketId, status: 'ready', originalName: 'order.pdf' } })
      .mockResolvedValueOnce({ structuredContent: { ticketId, status: 'expired' } });
    const { view, element } = mount(config, { callTool, widgetState: { uploadedTicket: ticketId } });
    try {
      await vi.waitFor(() => expect(element('next').hidden).toBe(false));
      expect(element('selected').textContent).toBe('order.pdf');
      expect(element('submit').hidden).toBe(true);
      element('next').click();
      await vi.waitFor(() => expect(element('status').textContent).toContain('expired'));
      expect(element('next').hidden).toBe(true);
      expect(element('document-details').hidden).toBe(true);
      expect(callTool.mock.calls.map(([name]) => name)).toEqual([config.statusTool, config.statusTool]);
    } finally {
      await view.happyDOM.abort();
    }
  });

  it('offers the original browser handoff when file APIs are unavailable', async () => {
    const { view, element } = mount(CHAT_UPLOADS.document, {});
    try {
      expect(element('file').hidden).toBe(true);
      expect(element('choose').hidden).toBe(true);
      expect(element('fallback').href).toBe(fallbackUrl);
      expect(element('fallback').hidden).toBe(false);
      expect(element('next').hidden).toBe(true);
    } finally {
      await view.happyDOM.abort();
    }
  });

  it('renders saved mockups and requires a separate store confirmation before publishing', async () => {
    const config = CHAT_UPLOADS.artwork;
    const collectionId = 'a'.repeat(24);
    const storeId = 'b'.repeat(24);
    const products = ['Sweatshirt', 'Polo'].map(name => ({
      name, mockupUrl: 'https://staging.shelfmerch.io/uploads/mockups/' + name + '.png',
    }));
    const workflow = {
      collectionId, products, published: false,
      stores: [{ id: storeId, name: 'Team Store' }],
      known: { name: 'Team Sales', storeName: 'Team Store', storeId },
    };
    const callTool = vi.fn(async (name, args) => {
      if (name === config.tool) return { structuredContent: { ticketId, status: 'ready' } };
      return { structuredContent: {
        ...workflow,
        step: args.confirmPublish ? 'done' : args.shopId ? 'publish' : 'review',
        published: args.confirmPublish === true,
      } };
    });
    const { view, element, calls } = mount(config, {
      selectFiles: async () => [{ fileId: 'file-png', fileName: 'artwork.png' }],
      getFileDownloadUrl: async () => ({ downloadUrl }), callTool,
    }, undefined, collectionId);
    try {
      element('choose').click();
      await vi.waitFor(() => expect(element('submit').disabled).toBe(false));
      element('submit').click();
      await vi.waitFor(() => expect(element('mockups').querySelectorAll('img')).toHaveLength(2));
      expect([...element('mockups').querySelectorAll('img')].map(image => image.src))
        .toEqual(products.map(product => product.mockupUrl));
      expect(callTool).toHaveBeenLastCalledWith('collections_continue_swag_workflow', {
        collectionId, artworkTicketId: ticketId,
      });
      expect(calls.some(call => call.method === 'ui/message')).toBe(false);
      expect(element('publish').hidden).toBe(true);
      element('stores').querySelector('button').click();
      await vi.waitFor(() => expect(element('publish').hidden).toBe(false));
      expect(callTool).toHaveBeenLastCalledWith('collections_continue_swag_workflow', {
        collectionId, reviewed: true, shopId: storeId,
      });
      element('publish').click();
      await vi.waitFor(() => expect(element('status').textContent).toBe('Team Sales was published to Team Store.'));
      expect(callTool).toHaveBeenLastCalledWith('collections_continue_swag_workflow', {
        collectionId, confirmPublish: true, confirmShopId: storeId,
      });
    } finally {
      await view.happyDOM.abort();
    }
  });
});
