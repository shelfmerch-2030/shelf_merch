import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';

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
import { createApiKey } from '../src/modules/apiKeys/apiKeys.service.js';
import { saveShippingRateCard } from '../src/modules/shippingRates/shippingRates.service.js';
import { clearShippingCostCache } from '../src/services/delhivery.service.js';
import {
  DEFAULT_SHIPPING_RATE_CARD,
  chargeableWeight,
  normalizeShippingRateCard,
  quoteShipping,
  zoneFor,
} from '../src/modules/shippingRates/shippingRates.js';

let app;
let tenant;
let token;

const ADDRESS = { name: 'Asha', phone: '9876543210', line1: '12 MG Road', city: 'Bengaluru', state: 'KA', pincode: '560034' };
let n = 0;
const post = (p, body) =>
  request(app).post(`/api/public/v1${p}`).set('Authorization', `Bearer ${token}`).set('Idempotency-Key', `ship-${++n}`).send(body);
const orderBody = (extra = {}) => ({ external_id: `S-${++n}`, shipping_address: ADDRESS, items: [{ sku: 'MUG-1', quantity: 2 }], ...extra });
const card = (patch = {}) => saveShippingRateCard({ ...DEFAULT_SHIPPING_RATE_CARD, enabled: true, originPincode: '560001', ...patch });

beforeAll(async () => {
  await connectTestDb();
  envModule.env.TOKEN_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  app = createApp();
});
afterAll(disconnectTestDb);

beforeEach(async () => {
  await clearTestDb();
  tenant = await makeTenant();
  token = (await createApiKey({ tenantId: tenant._id, name: 'test', mode: 'test' })).token;
  // 400 g mug, GST 18%, ₹199.
  await CatalogProduct.create({ sku: 'MUG-1', name: 'Mug', category: 'Drinkware', basePriceInr: 199, gstRate: 18, shippingWeightGrams: 400, inventory: { mode: 'made_to_order' } });
});

describe('zones and weight', () => {
  it('zones by PIN code relative to the dispatch PIN', () => {
    expect(zoneFor('560001', '560034')).toBe('local');
    expect(zoneFor('560001', '575001')).toBe('regional'); // Mangaluru, Karnataka
    expect(zoneFor('560001', '400001')).toBe('metro'); // Mumbai
    expect(zoneFor('560001', '781001')).toBe('special'); // Guwahati
    expect(zoneFor('560001', '190001')).toBe('special'); // Srinagar
    expect(zoneFor('560001', '744101')).toBe('special'); // Port Blair
    expect(zoneFor('560001', '302001')).toBe('rest_of_india'); // Jaipur
    expect(zoneFor('560001', 'abc')).toBe('rest_of_india');
  });

  it('rounds weight up to slabs and prices first + additional slabs', () => {
    const c = normalizeShippingRateCard({ ...DEFAULT_SHIPPING_RATE_CARD, enabled: true, originPincode: '560001' });
    expect(chargeableWeight(c, 120)).toBe(500);
    expect(chargeableWeight(c, 501)).toBe(1000);
    expect(chargeableWeight(c, 1600)).toBe(2000);
    // rest_of_india standard: ₹80 first 500 g + ₹70 × 3 more slabs
    expect(quoteShipping(c, { pincode: '302001', weightGrams: 1600 })).toMatchObject({ zone: 'rest_of_india', chargeableWeightGrams: 2000, amountInr: 290 });
    expect(quoteShipping(c, { pincode: '302001', weightGrams: 400, method: 'express' }).amountInr).toBe(120);
    expect(quoteShipping({ ...c, freeAboveInr: 999 }, { pincode: '302001', weightGrams: 400, subtotalInr: 1000 })).toMatchObject({ amountInr: 0, free: true });
    expect(quoteShipping({ ...c, enabled: false }, { pincode: '302001', weightGrams: 400 }).amountInr).toBe(0);
  });
});

describe('shipping on API orders', () => {
  it('rate card off: shipping stays 0 and shipping_charge is null (unchanged behaviour)', async () => {
    const res = await post('/orders/quote', orderBody());
    expect(res.status).toBe(200);
    expect(res.body.amounts).toMatchObject({ subtotal: 398, shipping: 0, total: 398 });
    expect(res.body.shipping_charge).toBeNull();
  });

  it('quote shows the shipping charge before ordering, and the order charges exactly that', async () => {
    const withoutShipping = await post('/orders/quote', orderBody());
    await card();
    // 2 × 400 g + 100 g packaging = 900 g → 1000 g; local standard ₹40 + ₹30.
    const quote = await post('/orders/quote', orderBody());
    expect(quote.status).toBe(200);
    expect(quote.body.shipping_charge).toEqual({ amount: 70, zone: 'local', weight_grams: 900, chargeable_weight_grams: 1000, free: false, source: 'rate_card' });
    expect(quote.body.amounts).toMatchObject({ subtotal: 398, shipping: 70, total: 468 });
    // GST inside shipping (18%) joins tax_included: 70 − 70/1.18 = 10.68
    expect(quote.body.amounts.tax_included - withoutShipping.body.amounts.tax_included).toBeCloseTo(10.68, 2);
    expect(quote.body.amounts.taxable_amount - withoutShipping.body.amounts.taxable_amount).toBeCloseTo(59.32, 2);

    const created = await post('/orders', orderBody());
    expect(created.status).toBe(201);
    expect(created.body.amounts).toMatchObject({ shipping: 70, total: 468 });
    expect(created.body.shipping_charge).toMatchObject({ amount: 70, zone: 'local' });

    const express = await post('/orders/quote', orderBody({ shipping_method: 'express', shipping_address: { ...ADDRESS, pincode: '400001' } }));
    // metro express: ₹95 + ₹80
    expect(express.body.shipping_charge).toMatchObject({ zone: 'metro', amount: 175 });
  });

  it('free shipping threshold, express switched off, and products without a weight', async () => {
    await card({ freeAboveInr: 300, expressEnabled: false });
    const free = await post('/orders/quote', orderBody());
    expect(free.body.shipping_charge).toMatchObject({ amount: 0, free: true });
    expect(free.body.amounts.total).toBe(398);

    const express = await post('/orders/quote', orderBody({ shipping_method: 'express' }));
    expect(express.status).toBe(422);
    expect(express.body.error.details[0]).toMatchObject({ param: 'shipping_method', code: 'shipping_method_unavailable' });

    await card();
    await CatalogProduct.updateOne({ sku: 'MUG-1' }, { $unset: { shippingWeightGrams: 1 } });
    const fallback = await post('/orders/quote', orderBody());
    // default 300 g × 2 + 100 g = 700 g → 1000 g
    expect(fallback.body.shipping_charge).toMatchObject({ weight_grams: 700, chargeable_weight_grams: 1000 });
  });

  it('re-prices shipping when lines change; orders placed before shipping was charged keep 0', async () => {
    await card();
    const created = await post('/orders', orderBody({ items: [{ sku: 'MUG-1', quantity: 1, reference: 'a' }, { sku: 'MUG-1', quantity: 2, reference: 'b' }] }));
    // 3 × 400 + 100 = 1300 → 1500 g: ₹40 + 2 × ₹30
    expect(created.body.amounts.shipping).toBe(100);
    const line = created.body.items.find((i) => i.reference === 'b');
    const after = await post(`/orders/${created.body.id}/items/${line.id}/cancel`, {});
    expect(after.status).toBe(200);
    // 400 + 100 = 500 g: ₹40
    expect(after.body.amounts).toMatchObject({ shipping: 40, total: 239 });

    await card({ enabled: false });
    const old = await post('/orders', orderBody());
    await card();
    const patched = await request(app)
      .patch(`/api/public/v1/orders/${old.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `ship-${++n}`)
      .send({ items: [{ sku: 'MUG-1', quantity: 3 }] });
    expect(patched.status).toBe(200);
    expect(patched.body.amounts).toMatchObject({ shipping: 0, total: 597 });
    expect(await Order.countDocuments({ tenantId: tenant._id })).toBe(2);
  });
});

describe('Delhivery live rates', () => {
  let fetchSpy;
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    clearShippingCostCache();
    envModule.env.DELHIVERY_API_TOKEN = 'test-token';
    fetchSpy = vi.spyOn(globalThis, 'fetch');
  });
  afterEach(() => {
    fetchSpy.mockRestore();
    envModule.env.DELHIVERY_API_TOKEN = '';
  });
  const delhivery = (handler) =>
    fetchSpy.mockImplementation(async (url, init) => {
      const u = String(url);
      if (!u.includes('/api/kinko/v1/invoice/charges/')) return realFetch(url, init);
      return handler(new URL(u));
    });

  it('prices from Delhivery cost + markup, caches it so the order matches the quote, and records the source', async () => {
    await card({ source: 'delhivery', markupPct: 10, markupInr: 5 });
    const calls = [];
    delhivery((u) => {
      calls.push(Object.fromEntries(u.searchParams));
      return new Response(JSON.stringify([{ total_amount: 100, gross_amount: 84.75 }]), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const quote = await post('/orders/quote', orderBody());
    // 100 × 1.10 + 5
    expect(quote.body.shipping_charge).toMatchObject({ amount: 115, source: 'delhivery', weight_grams: 900 });
    expect(calls[0]).toMatchObject({ md: 'S', o_pin: '560001', d_pin: '560034', cgm: '900', pt: 'Pre-paid' });
    const created = await post('/orders', orderBody());
    expect(created.body.shipping_charge).toMatchObject({ amount: 115, source: 'delhivery' });
    expect(calls).toHaveLength(1);

    await post('/orders/quote', orderBody({ shipping_method: 'express' }));
    expect(calls[1]).toMatchObject({ md: 'E' });
  });

  it('falls back to the rate card when Delhivery fails', async () => {
    await card({ source: 'delhivery' });
    delhivery(() => new Response('oops', { status: 500 }));
    const quote = await post('/orders/quote', orderBody());
    expect(quote.status).toBe(200);
    expect(quote.body.shipping_charge).toMatchObject({ amount: 70, source: 'rate_card' });
  });
});

describe('platform admin', () => {
  it('edits the rate card (needs a dispatch PIN to switch on) and previews prices', async () => {
    const admin = await makeUser(null, 'platform_super_admin', 'platform');
    const auth = (r) => r.set('Authorization', `Bearer ${admin.token}`);
    const current = await auth(request(app).get('/api/v1/platform/shipping-rates'));
    expect(current.status).toBe(200);
    expect(current.body).toMatchObject({ enabled: false, zoneLabels: { local: 'Same city' } });

    const { zoneLabels: _labels, ...body } = current.body;
    const bad = await auth(request(app).put('/api/v1/platform/shipping-rates')).send({ ...body, enabled: true, originPincode: '' });
    expect(bad.status).toBe(400);
    const ok = await auth(request(app).put('/api/v1/platform/shipping-rates')).send({ ...body, enabled: true, originPincode: '560001' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ enabled: true, originPincode: '560001' });

    const preview = await auth(request(app).post('/api/v1/platform/shipping-rates/preview')).send({ card: body, pincode: '302001', weightGrams: 1600 });
    expect(preview.body).toMatchObject({ zone: 'rest_of_india', amountInr: 290 });

    const tenantAdmin = await makeUser(tenant, 'company_admin');
    expect((await request(app).put('/api/v1/platform/shipping-rates').set('Authorization', `Bearer ${tenantAdmin.token}`).send(body)).status).toBe(403);
  });
});
