import { Readable } from 'node:stream';
import { S3Client } from '@aws-sdk/client-s3';
import * as XLSX from 'xlsx';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { Campaign } from '../src/modules/campaigns/campaign.model.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { downloadChatFileBytes } from '../src/modules/mcp/chatFileUpload.js';
import { McpPointsSetup } from '../src/modules/mcp/mcpPointsSetup.model.js';
import { beginPointsUpload, directPointsUploadOrigin, finishPointsUpload, POINTS_IMPORT_SCOPES } from '../src/modules/mcp/pointsDirectUpload.js';
import { openPointsSetup, pointsSetupAction, pointsSetupFile } from '../src/modules/mcp/pointsSetup.js';
import { WalletTransaction } from '../src/modules/wallets/walletTransaction.model.js';
import { makeTenant, makeUser } from './helpers.js';
import { clearTestDb, connectTestDb, disconnectTestDb } from './setup.js';

const configuration = {
  APP_ENV: 'staging', MCP_S3_POINTS_IMPORT_ENABLED: 'true',
  AWS_ACCESS_KEY_ID: 'test-key', AWS_SECRET_ACCESS_KEY: 'test-secret',
  S3_BUCKET_NAME: 'test-public', MCP_PRIVATE_S3_BUCKET: 'test-private', MCP_PRIVATE_S3_REGION: 'ap-south-1',
};
const original = Object.fromEntries(Object.keys(configuration).map(key => [key, env[key]]));
const fakeSign = async () => ({ url: 'https://test.invalid/upload', headers: {} });
const ada = ['Ada Lovelace', 'ada@example.com'];
const rows = [['Name', 'Email'], ada];

beforeAll(connectTestDb);
beforeEach(async () => { await clearTestDb(); Object.assign(env, configuration); });
afterEach(() => { vi.restoreAllMocks(); Object.assign(env, original); });
afterAll(disconnectTestDb);

async function admin(tenant) {
  const { user } = await makeUser(tenant, 'company_admin');
  return { authInfo: { scopes: POINTS_IMPORT_SCOPES, extra: { tenantId: String(tenant._id), userId: String(user._id) } } };
}

async function fixture() {
  const tenant = await makeTenant();
  const ctx = await admin(tenant);
  const { setupId } = await openPointsSetup(ctx);
  return { tenant, ctx, setupId, filter: { tenantId: tenant._id, _id: setupId } };
}

function spreadsheet(format, entries = rows) {
  if (format === 'csv') return Buffer.from(entries.map(row => row.join(',')).join('\n'));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(entries), 'Employees');
  return XLSX.write(book, { type: 'buffer', bookType: format === 'xls' ? 'biff8' : format, compression: true });
}

async function prepare({ ctx, setupId }, bytes, format = 'csv') {
  const { uploadId } = await beginPointsUpload(ctx, { setupId, size: bytes.length, name: 'Employees.' + format }, fakeSign);
  return { setupId, uploadId };
}

it.each(['csv', 'xls', 'xlsx'])('verifies a private %s and returns one stable preview without creating employees, a campaign or a points transfer', async format => {
  const { ctx, tenant, setupId, filter } = await fixture();
  const size = spreadsheet(format).length;
  const grant = await beginPointsUpload(ctx, { setupId, name: 'employees.' + format, size });
  const url = new URL(grant.url);
  const { userId } = ctx.authInfo.extra;
  const key = `mcp-staging/${tenant._id}/points-import/${userId}/${grant.uploadId}.${format}`;
  expect(url.origin).toBe(directPointsUploadOrigin());
  expect(url.pathname).toBe('/' + key);
  expect(url.searchParams.get('X-Amz-Expires')).toBe('90');
  expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host;if-none-match');
  expect(grant.headers['if-none-match']).toBe('*');
  const get = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({ ContentLength: size,
    ContentType: grant.headers['content-type'], Body: Readable.from([spreadsheet(format)]) });
  const finish = { setupId, uploadId: grant.uploadId };
  const review = await finishPointsUpload(ctx, finish);
  expect(review).toMatchObject({ valid: 1, invalid: 0, duplicates: 0, confirmationId: expect.any(String) });
  expect(await finishPointsUpload(ctx, finish)).toEqual(review);
  expect(get).toHaveBeenCalledOnce();
  expect(get.mock.calls[0][0].input).toEqual({ Bucket: configuration.MCP_PRIVATE_S3_BUCKET, Key: key });
  expect((await McpPointsSetup.findOne(filter)).recipientIds).toEqual([]);
  expect(await Contact.countDocuments({ tenantId: tenant._id })).toBe(0);
  expect(await Campaign.countDocuments({ tenantId: tenant._id })).toBe(0);
  expect(await WalletTransaction.countDocuments({ tenantId: tenant._id })).toBe(0);
});

it('keeps tenant matching, row errors and duplicate handling through a confirmed employee save and its retry', async () => {
  const scope = await fixture();
  const other = await fixture();
  await Contact.create({ tenantId: scope.tenant._id, name: 'Saved', email: 'saved@example.com' });
  await Contact.create({ tenantId: other.tenant._id, name: 'Other workspace', email: ada[1] });
  const bytes = spreadsheet('csv', [...rows, ['Repeat', 'ADA@example.com'], ['Saved', 'saved@example.com'], ['Invalid', 'no-email']]);
  const finish = await prepare(scope, bytes);
  const read = async () => bytes;
  const reviews = await Promise.all([finishPointsUpload(scope.ctx, finish, read), finishPointsUpload(scope.ctx, finish, read)]);
  expect(reviews[0]).toEqual(reviews[1]);
  expect(reviews[0]).toMatchObject({ valid: 1, invalid: 1, duplicates: 2,
    errors: [{ row: 3, message: expect.stringContaining('Duplicate') }, { row: 4, message: expect.stringContaining('Duplicate') },
      { row: 5, message: expect.stringContaining('email') }] });
  expect(await Contact.countDocuments({ tenantId: scope.tenant._id })).toBe(1);
  const save = { action: 'saveEmployees', setupId: scope.setupId, confirmationId: reviews[0].confirmationId };
  for (let i = 0; i < 2; i++) await pointsSetupAction(scope.ctx, save);
  expect(await Contact.countDocuments({ tenantId: scope.tenant._id, email: ada[1] })).toBe(1);
  expect(await Campaign.countDocuments({ tenantId: scope.tenant._id })).toBe(0);
  expect(await WalletTransaction.countDocuments({ tenantId: scope.tenant._id })).toBe(0);
});

it('rejects grants beyond 5 MB and files whose bytes do not match the grant or their declared format', async () => {
  const scope = await fixture();
  const sign = vi.fn(fakeSign);
  await expect(beginPointsUpload(scope.ctx, { setupId: scope.setupId, size: 5 * 1024 * 1024 + 1, name: 'employees.csv' }, sign)).rejects.toThrow();
  expect(sign).not.toHaveBeenCalled();
  for (const [format, bytes] of [['xlsx', spreadsheet('xls')], ['xls', spreadsheet('xlsx')], ['xlsx', spreadsheet('xlsm')],
    ['csv', Buffer.from('Name,Email\nAda\u0000,ada@example.com')], ['csv', Buffer.from('%PDF-1.7')]]) {
    const finish = await prepare(scope, bytes, format);
    await expect(finishPointsUpload(scope.ctx, finish, async () => bytes)).rejects.toMatchObject({ code: 'INVALID_FILE' });
  }
  const bytes = spreadsheet('csv');
  const finish = await prepare(scope, bytes);
  await expect(finishPointsUpload(scope.ctx, finish, async () => Buffer.concat([bytes, bytes]))).rejects.toMatchObject({ code: 'INVALID_FILE' });
  expect((await McpPointsSetup.findOne(scope.filter)).employeeReview).toBeNull();
});

it.each(['csv', 'xls', 'xlsx'])('rejects a %s with more than 1,000 employee rows', async format => {
  const scope = await fixture();
  const bytes = spreadsheet(format, [rows[0], ...Array.from({ length: 1001 }, (_, i) => ['Employee', `person${i}@example.com`])]);
  await expect(finishPointsUpload(scope.ctx, await prepare(scope, bytes, format), async () => bytes)).rejects.toMatchObject({ code: 'INVALID_FILE' });
});

it('rejects other users, tenants, missing scopes, replaced grants and expired grants before reading S3', async () => {
  const scope = await fixture();
  const foreign = await fixture();
  const otherAdmin = await admin(scope.tenant);
  const bytes = spreadsheet('csv');
  const replaced = await prepare(scope, bytes);
  const finish = await prepare(scope, bytes);
  const read = vi.fn();
  for (const outsider of [foreign.ctx, otherAdmin]) {
    await expect(beginPointsUpload(outsider, { setupId: scope.setupId, name: 'employees.csv', size: bytes.length }, fakeSign)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(finishPointsUpload(outsider, finish, read)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }
  const limited = { authInfo: { ...scope.ctx.authInfo, scopes: ['campaigns:draft', 'employees:read'] } };
  await expect(finishPointsUpload(limited, finish, read)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(finishPointsUpload(scope.ctx, replaced, read)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await McpPointsSetup.updateOne(scope.filter, { $set: { 'spreadsheetUpload.expiresAt': new Date(0) } });
  await expect(finishPointsUpload(scope.ctx, finish, read)).rejects.toMatchObject({ code: 'UPLOAD_EXPIRED' });
  expect(read).not.toHaveBeenCalled();
});

it('fails closed when disabled or with no private bucket and allows a safe retry after a storage failure', async () => {
  const scope = await fixture();
  const bytes = spreadsheet('csv');
  const finish = await prepare(scope, bytes);
  const read = vi.fn().mockRejectedValueOnce(new Error('request contained sensitive information')).mockResolvedValueOnce(bytes);
  env.APP_ENV = 'production';
  env.MCP_S3_POINTS_IMPORT_ENABLED = 'false';
  expect(directPointsUploadOrigin()).toBeNull();
  await expect(finishPointsUpload(scope.ctx, finish, read)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  env.MCP_S3_POINTS_IMPORT_ENABLED = 'true';
  env.MCP_PRIVATE_S3_BUCKET = env.S3_BUCKET_NAME;
  expect(directPointsUploadOrigin()).toBeNull();
  await expect(finishPointsUpload(scope.ctx, finish, read)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  env.MCP_PRIVATE_S3_BUCKET = configuration.MCP_PRIVATE_S3_BUCKET;
  expect(directPointsUploadOrigin()).toBe(`https://${configuration.MCP_PRIVATE_S3_BUCKET}.s3.${configuration.MCP_PRIVATE_S3_REGION}.amazonaws.com`);
  await expect(finishPointsUpload(scope.ctx, finish, read)).rejects.toMatchObject({ code: 'STORAGE_READ_FAILED',
    message: 'ShelfMerch could not read the uploaded spreadsheet. Try verifying again.' });
  expect((await McpPointsSetup.findOne(scope.filter)).employeeReview).toBeNull();
  await expect(finishPointsUpload(scope.ctx, finish, read)).resolves.toMatchObject({ valid: 1 });
});

it('keeps the Azure fallback working with its existing hostname policy', async () => {
  const { ctx, setupId } = await fixture();
  const bytes = spreadsheet('csv');
  const transport = {
    resolveHost: vi.fn(async () => [{ address: '1.1.1.1', family: 4 }]),
    request: vi.fn(async () => Object.assign(Readable.from([bytes]), { statusCode: 200, headers: {} })),
  };
  const download = (max, file) => downloadChatFileBytes(max, file, transport);
  const file = { file_name: 'employees.csv', mime_type: 'text/csv', file_id: 'test-file' };
  const allowed = 'oaisdmntprcentralus.blob.core.windows.net';
  await expect(pointsSetupFile(ctx, { setupId, file: { ...file, download_url: `https://${allowed}/test` } }, download)).resolves.toMatchObject({ valid: 1 });
  await expect(pointsSetupFile(ctx, { setupId, file: { ...file,
    download_url: 'https://unknown-example-account.blob.core.windows.net/test' } }, download)).rejects.toMatchObject({ code: 'FILE_HOST_NOT_ALLOWED' });
  expect(transport.resolveHost).toHaveBeenCalledExactlyOnceWith(allowed);
  expect(transport.request).toHaveBeenCalledOnce();
});
