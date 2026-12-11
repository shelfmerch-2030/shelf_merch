import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

vi.mock('../src/jobs/queues.js', async (importOriginal) => ({
  ...(await importOriginal()),
  enqueueWebhookDelivery: vi.fn(async () => ({ queued: true })),
}));
vi.mock('../src/services/storage.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  uploadFile: vi.fn(async ({ tenantId, kind }) => ({ key: `${tenantId}/${kind}/f.png`, url: `https://files.shelfmerch.test/${tenantId}/${kind}/f.png` })),
}));

import request from 'supertest';
import { connectTestDb, clearTestDb, disconnectTestDb } from './setup.js';
import { makeTenant, makeUser } from './helpers.js';
import * as envModule from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { CatalogProduct } from '../src/modules/catalog/catalogProduct.model.js';
import { Order } from '../src/modules/orders/order.model.js';
import { createApiKey, revokeApiKey } from '../src/modules/apiKeys/apiKeys.service.js';
import { ApiRequestLog } from '../src/modules/apiKeys/apiRequestLog.service.js';
import { closePlaygroundLoopback } from '../src/modules/apiKeys/apiPlayground.service.js';
import { PLAYGROUND_HEADER, signPlaygroundAssertion } from '../src/modules/apiKeys/playgroundAssertion.js';

let app;
let tenant;
let admin;
let liveKey;
let testKey;

const ADDRESS = { name: 'Asha Rao', phone: '9876543210', line1: '12 MG Road', city: 'Bengaluru', state: 'KA', pincode: '560001' };
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
const play = (body, token = admin.token) => request(app).post('/api/v1/developers/playground/request').set('Authorization', `Bearer ${token}`).send(body);
const until = async (fn, ms = 2000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
};

beforeAll(async () => {
  await connectTestDb();
  envModule.env.TOKEN_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  app = createApp();
});
afterAll(async () => {
  await closePlaygroundLoopback();
  await disconnectTestDb();
});

beforeEach(async () => {
  await clearTestDb();
  tenant = await makeTenant();
  admin = await makeUser(tenant, 'company_admin');
  liveKey = (await createApiKey({ tenantId: tenant._id, name: 'live', mode: 'live', allowedIps: ['203.0.113.0/24'] })).apiKey;
  testKey = (await createApiKey({ tenantId: tenant._id, name: 'test', mode: 'test' })).apiKey;
  await CatalogProduct.create({ sku: 'MUG-1', name: 'Mug', category: 'Drinkware', basePriceInr: 199, inventory: { mode: 'made_to_order' } });
});

describe('API playground', () => {
  it('serves the OpenAPI document to admins through the dashboard API', async () => {
    const res = await request(app).get('/api/v1/developers/playground/spec').set('Authorization', `Bearer ${admin.token}`);
    expect(res.status).toBe(200);
    expect(res.body.openapi).toMatch(/^3\./);
    expect(res.body.paths['/orders'].post).toBeTruthy();
  });

  it('runs a real API call with a test key — idempotency, headers, request log tagged as playground', async () => {
    const body = { external_id: 'pg-1', shipping_address: ADDRESS, items: [{ sku: 'MUG-1', quantity: 2 }] };
    const res = await play({ apiKeyId: testKey.id, method: 'POST', path: '/orders', body, idempotencyKey: 'pg-key-1' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe(201);
    expect(res.body.body).toMatchObject({ object: 'order', external_id: 'pg-1', test: true });
    expect(res.body.headers['x-request-id']).toBeTruthy();
    expect(res.body.headers['shelfmerch-version']).toBeTruthy();
    expect(res.body.request).toMatchObject({ method: 'POST', url: '/api/public/v1/orders', mode: 'test' });
    expect(JSON.stringify(res.body)).not.toMatch(/smk_(test|live)_/);

    const again = await play({ apiKeyId: testKey.id, method: 'POST', path: '/orders', body, idempotencyKey: 'pg-key-1' });
    expect(again.body.headers['idempotent-replay']).toBe('true');
    expect(await Order.countDocuments({ tenantId: tenant._id })).toBe(1);

    const log = await until(() => ApiRequestLog.findOne({ tenantId: tenant._id, method: 'POST' }).lean());
    expect(log).toMatchObject({ source: 'playground', status: 201, apiKeyId: expect.anything() });
  });

  it('passes query params and surfaces API errors as data', async () => {
    const list = await play({ apiKeyId: testKey.id, method: 'GET', path: '/orders', query: { limit: 1, status: '' } });
    expect(list.body).toMatchObject({ status: 200, body: { object: 'list' } });
    expect(list.body.request.url).toBe('/api/public/v1/orders?limit=1');

    const missing = await play({ apiKeyId: testKey.id, method: 'GET', path: '/orders/nope-123' });
    expect(missing.status).toBe(200);
    expect(missing.body).toMatchObject({ status: 404, body: { error: { code: 'resource_missing' } } });
  });

  it('live keys are read-only; reads work and bypass the IP allowlist (no secret involved)', async () => {
    const write = await play({ apiKeyId: liveKey.id, method: 'POST', path: '/orders', body: {} });
    expect(write.status).toBe(403);
    expect(write.body.code ?? write.body.error?.code).toBe('PLAYGROUND_LIVE_READ_ONLY');
    const read = await play({ apiKeyId: liveKey.id, method: 'GET', path: '/products' });
    expect(read.body.status).toBe(200);
  });

  it('uploads a file through POST /files (multipart)', async () => {
    const res = await request(app)
      .post('/api/v1/developers/playground/request')
      .set('Authorization', `Bearer ${admin.token}`)
      .field('apiKeyId', testKey.id)
      .field('method', 'POST')
      .field('path', '/files')
      .field('idempotencyKey', 'pg-file-1')
      .attach('file', PNG, { filename: 'logo.png', contentType: 'image/png' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe(201);
    expect(res.body.body).toMatchObject({ object: 'file' });
  });

  it('rejects other tenants keys, bad paths, revoked keys and non-admins', async () => {
    const other = await makeTenant();
    const otherKey = (await createApiKey({ tenantId: other._id, name: 'x', mode: 'test' })).apiKey;
    expect((await play({ apiKeyId: otherKey.id, method: 'GET', path: '/orders' })).status).toBe(404);
    for (const path of ['/orders/../keys', 'orders', '/orders?limit=1', '//evil.example/x']) {
      expect((await play({ apiKeyId: testKey.id, method: 'GET', path })).status).toBe(422);
    }
    await revokeApiKey({ tenantId: tenant._id, apiKeyId: testKey.id });
    const revoked = await play({ apiKeyId: testKey.id, method: 'GET', path: '/orders' });
    expect(revoked.body).toMatchObject({ status: 401, body: { error: { code: 'api_key_revoked' } } });

    const member = await makeUser(tenant, 'entity_manager');
    expect((await play({ apiKeyId: liveKey.id, method: 'GET', path: '/orders' }, member.token)).status).toBe(403);
  });

  it('the assertion header cannot be forged, replayed on another URL or used after expiry', async () => {
    const userId = String(admin.user?._id ?? admin.userId ?? '0'.repeat(24));
    const url = '/api/public/v1/orders';
    const good = signPlaygroundAssertion({ apiKeyId: testKey.id, userId, method: 'GET', url });
    expect((await request(app).get(url).set(PLAYGROUND_HEADER, good)).status).toBe(200);
    expect((await request(app).get('/api/public/v1/products').set(PLAYGROUND_HEADER, good)).status).toBe(401);
    expect((await request(app).post(url).set(PLAYGROUND_HEADER, good)).status).toBe(401);
    const tampered = `${good.slice(0, -1)}${good.endsWith('0') ? '1' : '0'}`;
    expect((await request(app).get(url).set(PLAYGROUND_HEADER, tampered)).status).toBe(401);
    const expired = signPlaygroundAssertion({ apiKeyId: testKey.id, userId, method: 'GET', url, now: Date.now() - 120_000 });
    expect((await request(app).get(url).set(PLAYGROUND_HEADER, expired)).status).toBe(401);
  });
});
