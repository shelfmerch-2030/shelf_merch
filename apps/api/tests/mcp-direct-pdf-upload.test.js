import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import { S3Client } from '@aws-sdk/client-s3';
import PDFDocument from 'pdfkit';
import { Window } from 'happy-dom';
import request from 'supertest';
import { env } from '../src/config/env.js';
import { beginDirectPdf, beginDirectPdfSchema, finishDirectPdf, directPdfOrigin } from '../src/modules/mcp/walletsDirectUpload.js';
import { getWalletDocumentUpload, prepareWalletDocumentUpload, resolveSetupDocumentUrl } from '../src/modules/mcp/walletsDocumentUpload.js';
import { McpWalletDocumentTicket } from '../src/modules/mcp/mcpWalletDocumentTicket.model.js';
import { Wallet } from '../src/modules/wallets/wallet.model.js';
import { createApp } from '../src/app.js';
import { getPrivateWalletPdf, readTemporaryS3Upload, signTemporaryS3Upload } from '../src/services/storage.service.js';
import { readChatUploadApp, uploadAppResult } from '../src/modules/mcp/chatFileUploadApp.js';
import { CHAT_UPLOADS, storeChatUpload } from '../src/modules/mcp/chatFileUpload.js';
import { clearTestDb, connectTestDb, disconnectTestDb } from './setup.js';
import { authHeader, makeFundedWallet, makeTenant, makeUser } from './helpers.js';

const configuration = {
  APP_ENV: 'staging', MCP_S3_PDF_UPLOAD_ENABLED: 'true', STORAGE_DRIVER: 'local',
  AWS_ACCESS_KEY_ID: 'test-key', AWS_SECRET_ACCESS_KEY: 'test-secret', AWS_REGION: 'eu-north-1',
  S3_BUCKET_NAME: 'test-public-bucket', MCP_PRIVATE_S3_BUCKET: 'shelfmerch-mcp-private', MCP_PRIVATE_S3_REGION: 'ap-south-1',
};
const original = Object.fromEntries(Object.keys(configuration).map(key => [key, env[key]]));
let bytes;
beforeAll(async () => {
  Object.assign(env, configuration);
  await connectTestDb();
  const document = new PDFDocument();
  document.text('Test purchase order');
  document.end();
  const chunks = [];
  for await (const chunk of document) chunks.push(chunk);
  bytes = Buffer.concat(chunks);
});
beforeEach(clearTestDb);
afterAll(async () => { Object.assign(env, original); await disconnectTestDb(); });

async function fixture() {
  const tenant = await makeTenant();
  const { user } = await makeUser(tenant, 'company_admin');
  const actor = { tenantId: String(tenant._id), actorUserId: String(user._id) };
  const ctx = { authInfo: { extra: { tenantId: actor.tenantId, userId: actor.actorUserId } } };
  const { ticketId } = await prepareWalletDocumentUpload(actor);
  return { actor, ctx, ticketId, request: { ticketId, name: 'agreement.pdf', mime: 'application/pdf', size: bytes.length } };
}

it('signs the exact configured origin, size, MIME and no-overwrite precondition without any AWS call', async () => {
  const signed = await signTemporaryS3Upload({ key: 'mcp-staging/test.pdf', size: bytes.length,
    mime: 'application/pdf', expiresIn: 90 });
  const url = new URL(signed.url);
  expect(url.origin).toBe(directPdfOrigin());
  expect(url.hostname).toBe('shelfmerch-mcp-private.s3.ap-south-1.amazonaws.com');
  expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host;if-none-match');
  expect(url.searchParams.get('X-Amz-Expires')).toBe('90');
  expect([...url.searchParams.keys()].some(key => key.toLowerCase().includes('checksum'))).toBe(false);
  expect(signed.headers).toEqual({ 'content-type': 'application/pdf', 'if-none-match': '*' });
  expect(readChatUploadApp(CHAT_UPLOADS.document).contents[0]._meta.ui.csp.connectDomains).toEqual([url.origin]);
  expect(readChatUploadApp(CHAT_UPLOADS.artwork).contents[0]._meta.ui.csp.connectDomains).toBeUndefined();
});

it('binds the object to the actor and verifies the existing PDF ticket exactly once', async () => {
  const { actor, ctx, request, ticketId } = await fixture();
  const sign = vi.fn(async () => ({ url: 'https://test.invalid/upload', headers: {} }));
  const grant = await beginDirectPdf(ctx, request, sign);
  expect(sign.mock.calls[0][0].key).toBe(`mcp-staging/${actor.tenantId}/wallet-pdf/${actor.actorUserId}/${grant.uploadId}.pdf`);
  // Retry after a failed browser PUT must mint a fresh grant (production Try again).
  const retried = await beginDirectPdf(ctx, request, sign);
  expect(retried.uploadId).not.toBe(grant.uploadId);
  expect(sign).toHaveBeenCalledTimes(2);
  const otherWorkspace = await fixture();
  const { user: other } = await makeUser({ _id: actor.tenantId }, 'company_admin');
  const otherUser = { authInfo: { extra: { tenantId: actor.tenantId, userId: String(other._id) } } };
  const read = vi.fn(async () => bytes);
  const finish = { ticketId, uploadId: retried.uploadId };
  for (const outsider of [otherWorkspace.ctx, otherUser]) {
    await expect(finishDirectPdf(outsider, finish, read)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }
  await expect(finishDirectPdf(ctx, { ticketId, uploadId: grant.uploadId }, read)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(finishDirectPdf(ctx, { ...finish, uploadId: 'a'.repeat(32) }, read)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(read).not.toHaveBeenCalled();
  const send = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({});
  try {
    const documentUrl = `mcp-private:${actor.tenantId}/wallet-pdf/${ticketId}.pdf`;
    const verified = { ticketId, status: 'ready', documentUrl, transferMethod: 'direct_s3' };
    expect(await finishDirectPdf(ctx, finish, read)).toMatchObject(verified);
    expect(await finishDirectPdf(ctx, finish, read)).toMatchObject(verified);
    expect(await getWalletDocumentUpload({ ...actor, ticketId })).toMatchObject(verified);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0].input).toMatchObject({
      Bucket: configuration.MCP_PRIVATE_S3_BUCKET, Key: documentUrl.replace('mcp-private:', 'mcp-private/'),
      Body: bytes, IfNoneMatch: '*',
    });
    expect(send.mock.calls[0][0].input.ACL).toBeUndefined();
    await expect(resolveSetupDocumentUrl({ ...actor, documentTicketId: ticketId })).resolves.toBe(documentUrl);
    await expect(resolveSetupDocumentUrl({ ...actor, documentUrl })).rejects.toMatchObject({ code: 'INVALID_DOCUMENT_URL' });
    await expect(getPrivateWalletPdf(otherWorkspace.actor.tenantId, documentUrl)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(send).toHaveBeenCalledOnce();
    await expect(beginDirectPdf(ctx, request, sign)).rejects.toMatchObject({ code: 'CONFIRMATION_UNAVAILABLE' });
  } finally { send.mockRestore(); }
  expect(read).toHaveBeenCalledOnce();
});

it('rejects mismatched object headers and enforces the signed byte count on streamed contents', async () => {
  const send = vi.spyOn(S3Client.prototype, 'send');
  const mime = 'application/pdf';
  const args = { key: 'mcp-staging/test.pdf', size: bytes.length, mime };
  try {
    for (const malformed of [
      { ContentType: 'image/png', ContentLength: bytes.length, Body: Readable.from([bytes]) },
      { ContentType: mime, ContentLength: bytes.length + 1, Body: Readable.from([bytes]) },
      { ContentType: mime, ContentLength: bytes.length, Body: Readable.from([bytes, Buffer.from('extra')]) },
      { ContentType: mime, ContentLength: bytes.length, Body: Readable.from([bytes.subarray(1)]) },
    ]) {
      send.mockResolvedValueOnce(malformed);
      await expect(readTemporaryS3Upload(args)).rejects.toMatchObject({ code: 'INVALID_FILE' });
    }
    send.mockResolvedValueOnce({ ContentType: mime, ContentLength: bytes.length, Body: Readable.from([bytes]) });
    expect(await readTemporaryS3Upload(args)).toEqual(bytes);
    expect(send.mock.calls.at(-1)[0].input).toEqual({ Bucket: configuration.MCP_PRIVATE_S3_BUCKET, Key: args.key });
  } finally {
    send.mockRestore();
  }
});

it('serves an attached private PDF only through the authorized wallet workspace', async () => {
  const tenant = await makeTenant();
  const admin = await makeUser(tenant, 'company_admin');
  const outsider = await makeUser(await makeTenant(), 'company_admin');
  const wallet = await makeFundedWallet(tenant);
  const ticketId = 'a'.repeat(32);
  const objectKey = `mcp-private/${tenant._id}/wallet-pdf/${ticketId}.pdf`;
  await Wallet.updateOne({ tenantId: tenant._id, _id: wallet._id }, {
    $set: { 'fundingDocument.fileUrl': `mcp-private:${tenant._id}/wallet-pdf/${ticketId}.pdf` },
  });
  const send = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({
    Body: Readable.from([bytes]), ContentType: 'application/pdf',
  });
  const app = createApp();
  const route = `/api/v1/wallets/${wallet._id}/funding-document`;
  try {
    await request(app).get(route).expect(401);
    await request(app).get(route).set(authHeader(outsider.token)).expect(404);
    expect(send).not.toHaveBeenCalled();
    await request(app).get(route).set(authHeader(admin.token)).expect(200)
      .expect('Content-Type', /application\/pdf/).expect('Cache-Control', 'private, no-store');
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0].input).toEqual({ Bucket: configuration.MCP_PRIVATE_S3_BUCKET, Key: objectKey });
  } finally { send.mockRestore(); }
});

it.each(['', configuration.S3_BUCKET_NAME])('fails closed when the configured private bucket is %j', async bucket => {
  const { actor, ticketId } = await fixture();
  env.MCP_PRIVATE_S3_BUCKET = bucket;
  const send = vi.spyOn(S3Client.prototype, 'send');
  try {
    expect(directPdfOrigin()).toBeNull();
    await expect(signTemporaryS3Upload({ key: 'mcp-staging/file.pdf', size: bytes.length,
      mime: 'application/pdf', expiresIn: 30 })).rejects.toMatchObject({ code: 'PRIVATE_STORAGE_UNAVAILABLE' });
    await expect(CHAT_UPLOADS.document.store({ ...actor, ticketId, loadFile: async () => ({
      buffer: bytes, originalname: 'test.pdf', mimetype: 'application/pdf',
    }) })).rejects.toMatchObject({ code: 'PRIVATE_STORAGE_UNAVAILABLE' });
    expect(send).not.toHaveBeenCalled();
    expect((await McpWalletDocumentTicket.findOne({ tenantId: actor.tenantId, ticketId })).status).toBe('pending');
  } finally {
    env.MCP_PRIVATE_S3_BUCKET = configuration.MCP_PRIVATE_S3_BUCKET;
    send.mockRestore();
  }
});

it('leaves a failed transfer pending and rejects invalid bytes, MIME, size and expired grants', async () => {
  const { ctx, actor, ticketId, request } = await fixture();
  for (const input of [{ mime: 'image/png' }, { name: 'file.xlsx' }, { size: 25 * 1024 * 1024 + 1 }, { key: 'arbitrary' }]) {
    expect(beginDirectPdfSchema.safeParse({ ...request, ...input }).success).toBe(false);
  }
  const { uploadId } = await beginDirectPdf(ctx, request, async () => ({ url: 'https://test.invalid', headers: {} }));
  const finish = { ticketId, uploadId };
  await expect(finishDirectPdf(ctx, finish, async () => { throw new Error('object unavailable'); })).rejects.toThrow();
  await expect(finishDirectPdf(ctx, finish, async () => Buffer.from('not a PDF'))).rejects.toMatchObject({ status: 415 });
  const filter = { tenantId: actor.tenantId, ticketId };
  expect((await McpWalletDocumentTicket.findOne(filter)).status).toBe('pending');
  await McpWalletDocumentTicket.updateOne(filter, { $set: { 'directUpload.expiresAt': new Date(0) } });
  const read = vi.fn();
  await expect(finishDirectPdf(ctx, finish, read)).rejects.toMatchObject({ code: 'CONFIRMATION_EXPIRED' });
  expect(read).not.toHaveBeenCalled();
});

it.each([false, true])('records ChatGPT verification with an earlier failed direct attempt: %s', async failedDirect => {
  const { actor, ctx, ticketId, request } = await fixture();
  const read = vi.fn(async () => { throw new Error('Temporary object unavailable'); });
  let directArgs;
  if (failedDirect) {
    const { uploadId } = await beginDirectPdf(ctx, request, async () => ({ url: 'https://test.invalid', headers: {} }));
    directArgs = { ticketId, uploadId };
    await expect(finishDirectPdf(ctx, directArgs, read)).rejects.toThrow('Temporary object unavailable');
  }
  const pending = await getWalletDocumentUpload({ ...actor, ticketId });
  expect(pending.status).toBe('pending');
  expect(pending).not.toHaveProperty('transferMethod');
  const send = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({});
  const load = vi.fn(async () => ({ buffer: bytes, originalname: 'agreement.pdf', mimetype: 'application/pdf' }));
  try {
    const stored = await storeChatUpload(CHAT_UPLOADS.document, ctx, { ticketId }, load);
    expect(stored).toMatchObject({ ticketId, status: 'ready', transferMethod: 'chatgpt_fallback' });
    expect(await getWalletDocumentUpload({ ...actor, ticketId })).toMatchObject(stored);
    if (directArgs) expect(await finishDirectPdf(ctx, directArgs, read)).toMatchObject(stored);
    expect(load).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledTimes(failedDirect ? 1 : 0);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0].input.Bucket).toBe(configuration.MCP_PRIVATE_S3_BUCKET);
  } finally { send.mockRestore(); }
});

it.each(['success', 'blocked', 'http_403'])('traces the native PDF transfer when PUT is %s', async outcome => {
  const { ticketId } = await fixture();
  const window = new Window({ url: 'https://widget.example.test' });
  const diagnostic = vi.spyOn(window.console, 'info').mockImplementation(() => {});
  const schedule = window.setTimeout.bind(window);
  window.setTimeout = (callback, delay, ...args) => schedule(callback, delay === 1000 ? 1 : delay, ...args);
  const signed = directPdfOrigin() + '/test-object?signature=secret';
  const put = vi.fn();
  const uploadId = 'd'.repeat(32);
  let finish;
  const callTool = vi.fn(async name => {
    if (name === 'wallets_begin_direct_pdf_upload') return { content: [],
      _meta: { directPdf: { uploadId, url: signed, headers: {} } } };
    if (name === 'wallets_finish_direct_pdf_upload') return new Promise(resolve => { finish = resolve; });
    if (name === CHAT_UPLOADS.document.tool) return {
      structuredContent: { ticketId, status: 'ready', transferMethod: 'chatgpt_fallback' },
    };
    return {};
  });
  const uploadFile = vi.fn(async () => ({ fileId: 'chat-pdf' }));
  window.openai = {
    callTool,
    uploadFile,
    getFileDownloadUrl: async () => ({ downloadUrl: 'https://files.oaiusercontent.com/test' }),
    toolResponseMetadata: uploadAppResult({
      ticketId, status: 'pending', expiresAt: new Date(Date.now() + 60000).toISOString(),
    }, CHAT_UPLOADS.document)._meta,
  };
  window.XMLHttpRequest = class {
    upload = {};
    status = outcome === 'http_403' ? 403 : 200;
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader() {}
    send(file) {
      put(this.method, this.url, file);
      if (outcome === 'blocked') this.onerror();
      else this.onload();
    }
  };
  try {
    window.document.write(readChatUploadApp(CHAT_UPLOADS.document).contents[0].text);
    window.eval(window.document.querySelector('script').textContent);
    const by = id => window.document.getElementById(id);
    const file = new window.File([bytes], 'agreement.pdf', { type: 'application/pdf' });
    Object.defineProperty(by('file'), 'files', { value: [file] });
    by('file').dispatchEvent(new window.Event('change'));
    await vi.waitFor(() => expect(by('submit').disabled).toBe(false));
    by('submit').click();
    if (outcome !== 'success') {
      await vi.waitFor(() => expect(by('status').textContent).toContain('Direct upload could not finish'));
      const expected = outcome === 'blocked' ? { result: 'network_cors_csp_or_file_error' } : { result: 'http_error', status: 403 };
      expect(diagnostic).toHaveBeenCalledWith('ShelfMerch PDF transfer diagnostic',
        expect.objectContaining({ path: 'direct_s3', stage: 'put', ...expected }));
      expect(callTool.mock.calls.some(([name]) => name === 'wallets_finish_direct_pdf_upload')).toBe(false);
      expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('secret');
      expect(by('submit').textContent).toBe('Try again');
      // Retry stays on Direct S3 — no ChatGPT Azure fallback when Direct S3 is configured.
      callTool.mockClear();
      uploadFile.mockClear();
      by('submit').click();
      await vi.waitFor(() => expect(by('status').textContent).toContain('Direct upload could not finish'));
      expect(uploadFile).not.toHaveBeenCalled();
      expect(callTool.mock.calls.some(([name]) => name === CHAT_UPLOADS.document.tool)).toBe(false);
      expect(by('summary').hidden).toBe(true);
      return;
    }
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(put).toHaveBeenCalledExactlyOnceWith('PUT', signed, file);
    expect(by('summary').hidden).toBe(true);
    finish({ content: [], _meta: { directPdf: { ticketId, status: 'ready', transferMethod: 'direct_s3' } } });
    await vi.waitFor(() => expect(by('summary').hidden).toBe(false));
    expect(by('transfer-method').hidden).toBe(false);
    expect(by('transfer-method').textContent).toBe('Uploaded via Direct S3');
    expect(by('next').textContent).toBe('Verify upload and continue');
    expect(by('document-details').hidden).toBe(true);
    expect(callTool.mock.calls.map(([name]) => name)).toEqual([
      'wallets_begin_direct_pdf_upload', 'wallets_finish_direct_pdf_upload',
    ]);
  } finally {
    diagnostic.mockRestore();
    await window.happyDOM.abort();
  }
});

it('continues Verify after Direct S3 ready when status poll fails', async () => {
  const { ticketId } = await fixture();
  const window = new Window({ url: 'https://widget.example.test' });
  const schedule = window.setTimeout.bind(window);
  // Only collapse the 1s status-poll gap; leave host call timeouts intact.
  window.setTimeout = (callback, delay, ...args) => schedule(callback, delay === 1000 ? 1 : delay, ...args);
  const signed = directPdfOrigin() + '/test-object?signature=secret';
  const uploadId = 'd'.repeat(32);
  const walletId = 'b'.repeat(24);
  let finish;
  const callTool = vi.fn(async name => {
    if (name === 'wallets_begin_direct_pdf_upload') {
      return { content: [], _meta: { directPdf: { uploadId, url: signed, headers: {} } } };
    }
    if (name === 'wallets_finish_direct_pdf_upload') return new Promise(resolve => { finish = resolve; });
    if (name === CHAT_UPLOADS.document.statusTool) throw new Error('call_mcp 400');
    return {};
  });
  window.openai = {
    callTool,
    toolResponseMetadata: uploadAppResult({
      ticketId,
      status: 'pending',
      docType: 'Purchase Order',
      topup: { walletId, walletName: 'Company budget', amount: 5000 },
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    }, CHAT_UPLOADS.document)._meta,
  };
  window.XMLHttpRequest = class {
    upload = {};
    status = 200;
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader() {}
    send() { this.onload(); }
  };
  try {
    window.document.write(readChatUploadApp(CHAT_UPLOADS.document).contents[0].text);
    window.eval(window.document.querySelector('script').textContent);
    const by = id => window.document.getElementById(id);
    expect(by('topup-wallet').textContent).toBe('Company budget');
    const file = new window.File([bytes], 'agreement.pdf', { type: 'application/pdf' });
    Object.defineProperty(by('file'), 'files', { value: [file] });
    by('file').dispatchEvent(new window.Event('change'));
    await vi.waitFor(() => expect(by('submit').disabled).toBe(false));
    by('submit').click();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    finish({
      content: [],
      _meta: { directPdf: { ticketId, status: 'ready', transferMethod: 'direct_s3', docType: 'Purchase Order' } },
    });
    await vi.waitFor(() => expect(by('summary').hidden).toBe(false));
    expect(by('next').textContent).toBe('Verify upload and continue');
    expect(by('next').hidden).toBe(false);
    by('next').click();
    by('next').dispatchEvent(new window.Event('click'));
    await vi.waitFor(() => expect(callTool.mock.calls.some(([name]) => name === CHAT_UPLOADS.document.statusTool)).toBe(true));
    await vi.waitFor(() => expect(by('summary-title').textContent).toBe('Document verified'));
    expect(by('document-details').hidden).toBe(false);
    expect(by('status').textContent).not.toContain('Couldn’t verify the document');
  } finally {
    await window.happyDOM.abort();
  }
});
