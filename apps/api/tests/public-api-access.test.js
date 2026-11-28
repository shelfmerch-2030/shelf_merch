import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

vi.mock('../src/jobs/queues.js', async (importOriginal) => ({
  ...(await importOriginal()),
  enqueueWebhookDelivery: vi.fn(async () => ({ queued: true })),
}));

import request from 'supertest';
import { connectTestDb, clearTestDb, disconnectTestDb } from './setup.js';
import { makeTenant, makeUser } from './helpers.js';
import * as envModule from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { CatalogProduct } from '../src/modules/catalog/catalogProduct.model.js';
import { Order } from '../src/modules/orders/order.model.js';
import { ApiKey, CURRENT_API_VERSION } from '../src/modules/apiKeys/apiKey.model.js';
import { createApiKey, ipAllowed, normalizeAllowedIps } from '../src/modules/apiKeys/apiKeys.service.js';
import { ApiRequestLog } from '../src/modules/apiKeys/apiRequestLog.service.js';
import { WebhookEvent } from '../src/modules/webhooks/webhook.models.js';
import { checkApiErrorSpike, resetOpsWatchState } from '../src/services/opsWatch.service.js';

let app;
let tenant;
let live;
let test;
let liveKey;

const ADDRESS = { name: 'Asha Rao', phone: '9876543210', line1: '12 MG Road', line2: 'Flat 4', city: 'Bengaluru', state: 'KA', pincode: '560001' };
const api = (p) => `/api/public/v1${p}`;
let n = 0;
const call = (method, p, token, body) => {
  let r = request(app)[method](api(p));
  if (token) r = r.set('Authorization', `Bearer ${token}`);
  if (method !== 'get' && method !== 'delete') r = r.set('Idempotency-Key', `acc-${++n}`);
  return body === undefined ? r : r.send(body);
};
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
afterAll(disconnectTestDb);

beforeEach(async () => {
  await clearTestDb();
  resetOpsWatchState();
  tenant = await makeTenant();
  const k = await createApiKey({ tenantId: tenant._id, name: 'live', mode: 'live' });
  live = k.token;
  liveKey = k.apiKey;
  test = (await createApiKey({ tenantId: tenant._id, name: 'test', mode: 'test' })).token;
  await CatalogProduct.create({ sku: 'MUG-1', name: 'Mug', category: 'Drinkware', basePriceInr: 199, inventory: { mode: 'made_to_order' } });
});

describe('request logs', () => {
  it('records every authenticated request — status, duration, error code, never bodies — and lists them for the tenant', async () => {
    await call('get', '/orders', live);
    await call('get', '/orders/nope-123', live);
    const logs = await until(async () => {
      const rows = await ApiRequestLog.find({ tenantId: tenant._id }).sort({ _id: 1 }).lean();
      return rows.length === 2 ? rows : null;
    });
    expect(logs[0]).toMatchObject({ method: 'GET', path: '/api/public/v1/orders', status: 200, errorCode: null, mode: 'live' });
    expect(logs[1]).toMatchObject({ status: 404, errorCode: 'resource_missing' });
    expect(typeof logs[0].durationMs).toBe('number');
    expect(Object.keys(logs[0])).not.toContain('body');

    const admin = await makeUser(tenant, 'company_admin');
    const res = await request(app).get('/api/v1/developers/request-logs?status=errors').set('Authorization', `Bearer ${admin.token}`);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({ status: 404, apiKeyId: liveKey.id });
  });

  it('platform staff see per-key error rate and p95; a 5xx spike alerts operators once an hour', async () => {
    const now = Date.now();
    await ApiRequestLog.insertMany([
      ...Array.from({ length: 12 }, (_, i) => ({ tenantId: tenant._id, apiKeyId: liveKey.id, mode: 'live', method: 'POST', path: '/x', status: 500, durationMs: 100 + i, createdAt: new Date(now - 1000) })),
      ...Array.from({ length: 8 }, () => ({ tenantId: tenant._id, apiKeyId: liveKey.id, mode: 'live', method: 'GET', path: '/x', status: 200, durationMs: 10, createdAt: new Date(now - 1000) })),
    ]);
    const platform = await makeUser(null, 'platform_super_admin', 'platform');
    const view = await request(app).get(`/api/v1/platform/api-access?tenantId=${tenant._id}`).set('Authorization', `Bearer ${platform.token}`);
    expect(view.body.requestStats[liveKey.id]).toMatchObject({ requests: 20, serverErrors: 12, clientErrors: 0, errorRate: 60, p95Ms: 110 });

    const alert = vi.fn(async () => {});
    expect((await checkApiErrorSpike({ now, alert })).spiking).toBe(true);
    await checkApiErrorSpike({ now: now + 60_000, alert });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0]).toMatchObject({ type: 'ops_api_errors' });
  });
});

describe('events', () => {
  it('lists the events sent to your webhooks, in the key mode, filtered by scope, cursor-paged', async () => {
    const mk = (type, mode, i) =>
      WebhookEvent.create({ tenantId: tenant._id, publicId: `evt_${mode}_${i}`, type, mode, payload: { id: `evt_${mode}_${i}`, object: 'event', type, livemode: mode === 'live', created_at: new Date().toISOString(), data: { object: { object: 'order', id: String(i) } } } });
    for (let i = 0; i < 3; i++) await mk('order.updated', 'live', i);
    await mk('order.created', 'test', 9);
    await mk('webhook.test', 'live', 7);

    const first = await call('get', '/events?limit=2', live);
    expect(first.status).toBe(200);
    expect(first.body.data.map((e) => e.id)).toEqual(['evt_live_2', 'evt_live_1']);
    expect(first.body.has_more).toBe(true);
    const second = await call('get', `/events?limit=2&cursor=${first.body.next_cursor}`, live);
    expect(second.body.data.map((e) => e.id)).toEqual(['evt_live_0']);
    expect(second.body.next_cursor).toBeNull();

    expect((await call('get', '/events/evt_live_1', live)).body.type).toBe('order.updated');
    expect((await call('get', '/events/evt_test_9', live)).status).toBe(404);
    expect((await call('get', '/events', test)).body.data.map((e) => e.id)).toEqual(['evt_test_9']);

    const catalogOnly = (await createApiKey({ tenantId: tenant._id, name: 'c', mode: 'live', scopes: ['catalog:read'] })).token;
    expect((await call('get', '/events', catalogOnly)).body.data).toEqual([]);
    const none = (await createApiKey({ tenantId: tenant._id, name: 'w', mode: 'live', scopes: ['orders:write'] })).token;
    expect((await call('get', '/events', none)).status).toBe(403);
  });
});

describe('keys', () => {
  it('every response says which API version the key is on', async () => {
    const res = await call('get', '/orders', live);
    expect(res.headers['shelfmerch-version']).toBe(CURRENT_API_VERSION);
  });

  it('roll: new secret, same settings; the old key works until the overlap ends (0 = revoked now)', async () => {
    const admin = await makeUser(tenant, 'company_admin');
    const roll = await request(app).post(`/api/v1/developers/keys/${liveKey.id}/roll`).set('Authorization', `Bearer ${admin.token}`).send({ overlapHours: 2 });
    expect(roll.status).toBe(201);
    expect(roll.body.apiKey).toMatchObject({ name: 'live', mode: 'live', rolledFromId: liveKey.id });
    expect(roll.body.token).toMatch(/^smk_live_/);
    const hours = (new Date(roll.body.previous.expiresAt) - Date.now()) / 3600_000;
    expect(hours).toBeGreaterThan(1.9);
    expect(hours).toBeLessThanOrEqual(2);
    expect((await call('get', '/orders', live)).status).toBe(200);
    expect((await call('get', '/orders', roll.body.token)).status).toBe(200);

    const again = await request(app).post(`/api/v1/developers/keys/${roll.body.apiKey.id}/roll`).set('Authorization', `Bearer ${admin.token}`).send({ overlapHours: 0 });
    expect(again.body.previous.revokedAt).toBeTruthy();
    expect((await call('get', '/orders', roll.body.token)).status).toBe(401);
  });

  it('IP allowlist: requests from other IPs are refused (and still logged for the tenant)', async () => {
    expect(ipAllowed('::ffff:127.0.0.1', ['127.0.0.1'])).toBe(true);
    expect(ipAllowed('10.1.2.3', ['10.0.0.0/8'])).toBe(true);
    expect(ipAllowed('11.1.2.3', ['10.0.0.0/8'])).toBe(false);
    expect(ipAllowed('2001:db8::5', ['2001:db8::/32'])).toBe(true);
    expect(ipAllowed('1.2.3.4', [])).toBe(true);
    expect(normalizeAllowedIps(['10.0.0.1/32', '10.0.0.1'])).toEqual(['10.0.0.1']);
    expect(() => normalizeAllowedIps(['10.0.0.300'])).toThrow();

    const admin = await makeUser(tenant, 'company_admin');
    const bad = await request(app).patch(`/api/v1/developers/keys/${liveKey.id}`).set('Authorization', `Bearer ${admin.token}`).send({ allowedIps: ['not-an-ip'] });
    expect(bad.status).toBe(400);
    const set = await request(app).patch(`/api/v1/developers/keys/${liveKey.id}`).set('Authorization', `Bearer ${admin.token}`).send({ allowedIps: ['203.0.113.0/24'] });
    expect(set.body.allowedIps).toEqual(['203.0.113.0/24']);

    const refused = await call('get', '/orders', live);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('api_key_ip_not_allowed');
    expect(await until(() => ApiRequestLog.findOne({ tenantId: tenant._id, status: 403 }).lean())).toBeTruthy();

    await ApiKey.updateOne({ _id: liveKey.id, tenantId: tenant._id }, { $set: { allowedIps: ['127.0.0.1', '::1'] } });
    expect((await call('get', '/orders', live)).status).toBe(200);
  });

  it('ShelfMerch ops can issue a key for a tenant (shown once, audited)', async () => {
    const platform = await makeUser(null, 'platform_super_admin', 'platform');
    const res = await request(app)
      .post('/api/v1/platform/api-access/keys')
      .set('Authorization', `Bearer ${platform.token}`)
      .send({ tenantId: String(tenant._id), name: 'Onboarding', mode: 'test', scopes: ['orders:read'] });
    expect(res.status).toBe(201);
    expect(res.body.token).toMatch(/^smk_test_/);
    expect((await call('get', '/orders', res.body.token)).status).toBe(200);
    expect((await call('post', '/orders', res.body.token, { shipping_address: ADDRESS, items: [{ sku: 'MUG-1', quantity: 1 }] })).status).toBe(403);
  });
});

describe('POST /customers/redact', () => {
  it('erases personal data on closed orders (and their stored events), leaves open orders and other customers alone', async () => {
    const place = (external_id, email) =>
      call('post', '/orders', live, { external_id, customer: { name: 'Asha Rao', email }, shipping_address: ADDRESS, items: [{ sku: 'MUG-1', quantity: 1 }] });
    const done = (await place('R-1', 'asha@example.com')).body;
    const open = (await place('R-2', 'ASHA@example.com')).body;
    const other = (await place('R-3', 'ravi@example.com')).body;
    await Order.updateOne({ _id: done.id, tenantId: tenant._id }, { $set: { status: 'delivered' } });
    await WebhookEvent.create({ tenantId: tenant._id, publicId: 'evt_r', type: 'order.delivered', mode: 'live', orderId: done.id, payload: { id: 'evt_r', data: { object: { customer: { name: 'Asha Rao', email: 'asha@example.com' }, shipping_address: { ...ADDRESS } } } } });

    const res = await call('post', '/customers/redact', live, { email: 'Asha@Example.com' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ object: 'customer_redaction', redacted_orders: 1, open_orders: 1 });

    const redacted = (await call('get', `/orders/${done.id}`, live)).body;
    expect(redacted.customer).toEqual({ name: '[redacted]', email: '', phone: '' });
    expect(redacted.shipping_address).toMatchObject({ name: '[redacted]', phone: '', line1: '[redacted]', line2: '', city: 'Bengaluru', pincode: '560001' });
    const ev = await WebhookEvent.findOne({ tenantId: tenant._id, publicId: 'evt_r' }).lean();
    expect(ev.payload.data.object.customer.email).toBe('');
    expect(ev.payload.data.object.shipping_address.line1).toBe('[redacted]');
    expect((await call('get', `/orders/${open.id}`, live)).body.customer.email).toBe('ASHA@example.com');
    expect((await call('get', `/orders/${other.id}`, live)).body.customer.name).toBe('Asha Rao');
  });
});

describe('GET /status', () => {
  it('needs no key and exposes no internals', async () => {
    const res = await request(app).get(api('/status'));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ object: 'status', components: { api: 'operational' } });
    expect(Object.keys(res.body).sort()).toEqual(['checked_at', 'components', 'object', 'status']);
  });
});
