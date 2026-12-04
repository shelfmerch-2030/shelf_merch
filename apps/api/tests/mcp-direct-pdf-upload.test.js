import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import { S3Client } from '@aws-sdk/client-s3';
import PDFDocument from 'pdfkit';
import { Window } from 'happy-dom';
import { env } from '../src/config/env.js';
import { beginDirectPdf, beginDirectPdfSchema, finishDirectPdf, directPdfOrigin } from '../src/modules/mcp/walletsDirectUpload.js';
import { prepareWalletDocumentUpload } from '../src/modules/mcp/walletsDocumentUpload.js';
import { McpWalletDocumentTicket } from '../src/modules/mcp/mcpWalletDocumentTicket.model.js';
import { readTemporaryS3Upload, signTemporaryS3Upload } from '../src/services/storage.service.js';
import { readChatUploadApp, uploadAppResult } from '../src/modules/mcp/chatFileUploadApp.js';
import { CHAT_UPLOADS } from '../src/modules/mcp/chatFileUpload.js';
import { clearTestDb, connectTestDb, disconnectTestDb } from './setup.js';
import { makeTenant, makeUser } from './helpers.js';

const configuration = {
  APP_ENV: 'staging', MCP_S3_PDF_UPLOAD_ENABLED: 'true', STORAGE_DRIVER: 'local',
  AWS_ACCESS_KEY_ID: 'test-key', AWS_SECRET_ACCESS_KEY: 'test-secret', AWS_REGION: 'eu-north-1',
  S3_BUCKET_NAME: 'test-shelfmerch-bucket',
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
  await expect(beginDirectPdf(ctx, request, sign)).rejects.toMatchObject({ code: 'CONFIRMATION_REUSED' });
  const otherWorkspace = await fixture();
  const { user: other } = await makeUser({ _id: actor.tenantId }, 'company_admin');
  const otherUser = { authInfo: { extra: { tenantId: actor.tenantId, userId: String(other._id) } } };
  const read = vi.fn(async () => bytes);
  const finish = { ticketId, uploadId: grant.uploadId };
  for (const outsider of [otherWorkspace.ctx, otherUser]) {
    await expect(finishDirectPdf(outsider, finish, read)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }
  await expect(finishDirectPdf(ctx, { ...finish, uploadId: 'a'.repeat(32) }, read)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(read).not.toHaveBeenCalled();
  expect(await finishDirectPdf(ctx, finish, read)).toMatchObject({ ticketId, status: 'ready' });
  expect(await finishDirectPdf(ctx, finish, read)).toMatchObject({ ticketId, status: 'ready' });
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
    expect(send.mock.calls.at(-1)[0].input).toEqual({ Bucket: configuration.S3_BUCKET_NAME, Key: args.key });
  } finally {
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

it('uses the native file for the signed PUT and displays success only after ticket verification', async () => {
  const { ticketId } = await fixture();
  const window = new Window({ url: 'https://widget.example.test' });
  const put = vi.fn();
  const uploadId = 'd'.repeat(32);
  let finish;
  const callTool = vi.fn(async name => {
    if (name === 'wallets_begin_direct_pdf_upload') return { content: [],
      _meta: { directPdf: { uploadId, url: directPdfOrigin() + '/test-object', headers: {} } } };
    if (name === 'wallets_finish_direct_pdf_upload') return new Promise(resolve => { finish = resolve; });
    return {};
  });
  window.openai = { callTool, toolResponseMetadata: uploadAppResult({
    ticketId, status: 'pending', expiresAt: new Date(Date.now() + 60000).toISOString(),
  }, CHAT_UPLOADS.document)._meta };
  window.XMLHttpRequest = class {
    upload = {};
    status = 200;
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader() {}
    send(file) { put(this.method, this.url, file); this.onload(); }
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
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(put).toHaveBeenCalledExactlyOnceWith('PUT', directPdfOrigin() + '/test-object', file);
    expect(by('summary').hidden).toBe(true);
    finish({ content: [], _meta: { directPdf: { ticketId, status: 'ready' } } });
    await vi.waitFor(() => expect(by('summary').hidden).toBe(false));
  } finally {
    await window.happyDOM.abort();
  }
});
