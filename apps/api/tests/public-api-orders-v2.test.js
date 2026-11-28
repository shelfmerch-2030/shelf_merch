import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

vi.mock('../src/jobs/queues.js', async (importOriginal) => ({
  ...(await importOriginal()),
  enqueueWebhookDelivery: vi.fn(async () => ({ queued: true })),
}));

import request from 'supertest';
import { connectTestDb, clearTestDb, disconnectTestDb } from './setup.js';
import { makeTenant } from './helpers.js';
import * as envModule from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { CatalogProduct } from '../src/modules/catalog/catalogProduct.model.js';
import { Order } from '../src/modules/orders/order.model.js';
import { ProductionTask } from '../src/modules/platform/productionTask.model.js';
import { SupportTicket } from '../src/modules/support/supportTicket.model.js';
import { createApiKey } from '../src/modules/apiKeys/apiKeys.service.js';
import { createReplacementOrder } from '../src/modules/platform/platform.service.js';

let app;
let tenant;
let live;
let test;
let tee;
let mug;
let stocked;

const ADDRESS = { name: 'Asha', phone: '9876543210', line1: '12 MG Road', city: 'Bengaluru', state: 'KA', pincode: '560001' };
const api = (p) => `/api/public/v1${p}`;
let n = 0;
const call = (method, p, token, body) => {
  let r = request(app)[method](api(p)).set('Authorization', `Bearer ${token}`);
  if (method !== 'get' && method !== 'delete') r = r.set('Idempotency-Key', `v2-${++n}`);
  return body === undefined ? r : r.send(body);
};
const place = (token, external_id, items, extra = {}) => call('post', '/orders', token, { external_id, shipping_address: ADDRESS, items, ...extra });

beforeAll(async () => {
  await connectTestDb();
  envModule.env.TOKEN_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  app = createApp();
});
afterAll(disconnectTestDb);

beforeEach(async () => {
  await clearTestDb();
  tenant = await makeTenant();
  live = (await createApiKey({ tenantId: tenant._id, name: 'live', mode: 'live' })).token;
  test = (await createApiKey({ tenantId: tenant._id, name: 'test', mode: 'test' })).token;
  tee = await CatalogProduct.create({
    sku: 'TEE-1', name: 'Crew Neck', category: 'Apparel', basePriceInr: 400, productionDays: 5, inventory: { mode: 'made_to_order' },
    variants: [{ sku: 'TEE-1', size: 'L', color: 'Black' }, { sku: 'TEE-1', size: 'M', color: 'White' }],
  });
  mug = await CatalogProduct.create({ sku: 'MUG-1', name: 'Mug', category: 'Drinkware', basePriceInr: 199, inventory: { mode: 'made_to_order' } });
  stocked = await CatalogProduct.create({ sku: 'BOTTLE-1', name: 'Bottle', category: 'Drinkware', basePriceInr: 500, inventory: { mode: 'physical', available: 3, reserved: 0 } });
});

describe('order lines', () => {
  it('have ids, echo your reference and what you requested', async () => {
    const res = await place(live, 'L-1', [{ sku: 'TEE-1', size: '2XL'.replace('2XL', 'L'), color: 'black', quantity: 1, reference: 'cart-line-7' }]);
    expect(res.status).toBe(201);
    const line = res.body.items[0];
    expect(line.id).toMatch(/^[a-f\d]{24}$/);
    expect(line).toMatchObject({ reference: 'cart-line-7', color: 'Black', requested: { sku: 'TEE-1', size: 'L', color: 'black', product_id: null, variant_id: null } });
  });

  it('report the GST contained in GST-inclusive prices, matching the invoice rules', async () => {
    const res = await place(live, 'T-1', [{ sku: 'TEE-1', size: 'L', color: 'Black', quantity: 1 }, { sku: 'MUG-1', quantity: 2 }]);
    // Apparel 5%: round(400 / 1.05) = 381. Other 18%: round(199 / 1.18) = 169 × 2 = 338.
    expect(res.body.amounts).toMatchObject({ subtotal: 798, total: 798, tax: 0, tax_inclusive: true, taxable_amount: 719, tax_included: 79 });
  });

  it('estimate the ship date from production time, overridable by the production team', async () => {
    const res = await place(live, 'E-1', [{ sku: 'TEE-1', size: 'L', color: 'Black', quantity: 1 }]);
    const days = (new Date(res.body.estimated_ship_date) - new Date(res.body.created_at)) / 86_400_000;
    expect(days).toBe(7); // max(default 7, product 5)
    const order = await Order.findOne({ tenantId: tenant._id, 'apiRef.externalId': 'E-1' }).lean();
    await ProductionTask.create({ tenantId: tenant._id, orderId: order._id, expectedDispatchAt: new Date('2026-12-24T00:00:00Z') });
    expect((await call('get', `/orders/${res.body.id}`, live)).body.estimated_ship_date).toBe('2026-12-24T00:00:00.000Z');
  });
});

describe('POST /orders/quote', () => {
  it('prices and validates exactly like create, but stores nothing and takes no stock', async () => {
    const q = await call('post', '/orders/quote', live, { shipping_address: ADDRESS, items: [{ sku: 'MUG-1', quantity: 2 }, { sku: 'BOTTLE-1', quantity: 1 }] });
    expect(q.status).toBe(200);
    expect(q.body).toMatchObject({ object: 'quote', amounts: { subtotal: 898, total: 898 }, items: [{ id: null, sku: 'MUG-1' }, { sku: 'BOTTLE-1' }] });
    expect(q.body.estimated_ship_date).toBeTruthy();
    expect(await Order.countDocuments({ tenantId: tenant._id })).toBe(0);
    expect((await CatalogProduct.findById(stocked._id).lean()).inventory.available).toBe(3);

    const bad = await call('post', '/orders/quote', live, { shipping_address: ADDRESS, items: [{ sku: 'TEE-1', quantity: 1 }] });
    expect(bad.status).toBe(422);
    expect(bad.body.error.details[0].code).toBe('variant_unavailable');
  });
});

describe('editing an order while received', () => {
  it('PATCH items replaces all lines and recalculates amounts', async () => {
    const created = (await place(live, 'P-1', [{ sku: 'MUG-1', quantity: 1 }])).body;
    const res = await call('patch', `/orders/${created.id}`, live, { items: [{ sku: 'TEE-1', size: 'M', color: 'White', quantity: 2, reference: 'r2' }] });
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({ sku: 'TEE-1', size: 'M', quantity: 2, reference: 'r2' });
    expect(res.body.amounts.total).toBe(800);
  });

  it('cancels a single line; the last line cancels the order; locked orders refuse', async () => {
    const created = (await place(live, 'C-1', [{ sku: 'MUG-1', quantity: 1, reference: 'a' }, { sku: 'TEE-1', size: 'L', color: 'Black', quantity: 1, reference: 'b' }])).body;
    const mugLine = created.items.find((i) => i.reference === 'a');
    const res = await call('post', `/orders/${created.id}/items/${mugLine.id}/cancel`, live, { reason: 'customer removed it' });
    expect(res.status).toBe(200);
    expect(res.body.items.map((i) => i.reference)).toEqual(['b']);
    expect(res.body.cancelled_items).toEqual([expect.objectContaining({ id: mugLine.id, reference: 'a', sku: 'MUG-1', quantity: 1, reason: 'customer removed it' })]);
    expect(res.body.amounts.total).toBe(400);

    const last = await call('post', `/orders/${created.id}/items/${res.body.items[0].id}/cancel`, live, {});
    expect(last.body.status).toBe('cancelled');

    const other = (await place(test, 'C-2', [{ sku: 'MUG-1', quantity: 1 }, { sku: 'MUG-1', quantity: 2 }])).body;
    await call('post', `/orders/${other.id}/simulate`, test, { status: 'in_production' });
    const locked = await call('post', `/orders/${other.id}/items/${other.items[0].id}/cancel`, test, {});
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe('order_locked');
  });
});

describe('physical stock', () => {
  it('is taken atomically, refused when short (nothing taken), and given back on cancel', async () => {
    const first = await place(live, 'S-1', [{ sku: 'BOTTLE-1', quantity: 2 }]);
    expect(first.status).toBe(201);
    expect((await CatalogProduct.findById(stocked._id).lean()).inventory.available).toBe(1);

    const short = await place(live, 'S-2', [{ sku: 'MUG-1', quantity: 1 }, { sku: 'BOTTLE-1', quantity: 2 }]);
    expect(short.status).toBe(422);
    expect(short.body.error.details[0]).toMatchObject({ code: 'out_of_stock', param: 'items[1].quantity' });
    expect((await CatalogProduct.findById(stocked._id).lean()).inventory.available).toBe(1);

    await call('post', `/orders/${first.body.id}/cancel`, live, {});
    expect((await CatalogProduct.findById(stocked._id).lean()).inventory.available).toBe(3);
    // A second cancel never gives stock back twice.
    await call('post', `/orders/${first.body.id}/cancel`, live, {});
    expect((await CatalogProduct.findById(stocked._id).lean()).inventory.available).toBe(3);
  });

  it('a physical product that never tracked stock is not enforced; one that ran out is', async () => {
    const untracked = await CatalogProduct.create({ sku: 'UNTRACKED', name: 'Untracked', category: 'Drinkware', basePriceInr: 100 });
    expect(untracked.inventory.mode).toBe('physical');
    expect((await place(live, 'U-1', [{ sku: 'UNTRACKED', quantity: 5 }])).status).toBe(201);

    expect((await place(live, 'U-2', [{ sku: 'BOTTLE-1', quantity: 3 }])).status).toBe(201); // now 0 left, with history
    const out = await place(live, 'U-3', [{ sku: 'BOTTLE-1', quantity: 1 }]);
    expect(out.status).toBe(422);
    expect(out.body.error.details[0].code).toBe('out_of_stock');
  });

  it('test orders never touch stock', async () => {
    await place(test, 'S-3', [{ sku: 'BOTTLE-1', quantity: 3 }]);
    expect((await CatalogProduct.findById(stocked._id).lean()).inventory.available).toBe(3);
  });
});

describe('POST /orders/bulk', () => {
  it('creates, rejects and recognises existing orders per row; re-sending is safe', async () => {
    await place(live, 'B-EXISTING', [{ sku: 'MUG-1', quantity: 1 }]);
    const batch = {
      orders: [
        { external_id: 'B-1', shipping_address: ADDRESS, items: [{ sku: 'MUG-1', quantity: 1 }] },
        { external_id: 'B-2', shipping_address: ADDRESS, items: [{ sku: 'NOPE', quantity: 1 }] },
        { external_id: 'B-EXISTING', shipping_address: ADDRESS, items: [{ sku: 'MUG-1', quantity: 1 }] },
      ],
    };
    const res = await call('post', '/orders/bulk', live, batch);
    expect(res.status).toBe(200);
    expect(res.body.summary).toEqual({ created: 1, exists: 1, failed: 1 });
    expect(res.body.data.map((d) => [d.external_id, d.result])).toEqual([['B-1', 'created'], ['B-2', 'failed'], ['B-EXISTING', 'exists']]);
    expect(res.body.data[1].error).toMatchObject({ code: 'validation_failed', details: [expect.objectContaining({ code: 'unknown_sku' })] });
    expect(res.body.data[2].order_id).toMatch(/^[a-f\d]{24}$/);

    const again = await call('post', '/orders/bulk', live, { orders: [batch.orders[0]] });
    expect(again.body.summary).toEqual({ created: 0, exists: 1, failed: 0 });
  });
});

describe('GET /orders filters', () => {
  it('filters by customer email, SKU, number and creation date', async () => {
    const a = (await place(live, 'F-1', [{ sku: 'MUG-1', quantity: 1 }], { customer: { name: 'A', email: 'Asha@Example.com' } })).body;
    await place(live, 'F-2', [{ sku: 'TEE-1', size: 'L', color: 'Black', quantity: 1 }], { customer: { name: 'B', email: 'bob@example.com' } });
    const ids = async (qs) => (await call('get', `/orders?${qs}`, live)).body.data.map((o) => o.external_id).sort();
    expect(await ids('customer_email=asha@example.com')).toEqual(['F-1']);
    expect(await ids('sku=TEE-1')).toEqual(['F-2']);
    expect(await ids(`number=${a.number}`)).toEqual(['F-1']);
    expect(await ids(`created_from=${new Date(Date.now() - 60_000).toISOString()}`)).toEqual(['F-1', 'F-2']);
    expect(await ids(`created_to=${new Date(Date.now() - 60_000).toISOString()}`)).toEqual([]);
  });
});

describe('issues and replacements', () => {
  it('reports an issue as a support ticket linked to the order', async () => {
    const created = (await place(live, 'I-1', [{ sku: 'MUG-1', quantity: 1 }])).body;
    const res = await call('post', `/orders/${created.id}/issues`, live, { type: 'damaged', description: 'Mug arrived cracked', photo_urls: ['https://cdn.example.com/p1.jpg'] });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ object: 'order_issue', order_id: created.id, type: 'damaged' });
    const ticket = await SupportTicket.findOne({ _id: res.body.id, tenantId: tenant._id }).lean();
    expect(ticket).toMatchObject({ type: 'replacement', relatedOrderId: expect.anything() });
    expect(ticket.attachments[0].url).toBe('https://cdn.example.com/p1.jpg');
  });

  it('a replacement of an API order is visible to the client, linked to the original', async () => {
    const created = (await place(live, 'R-1', [{ sku: 'MUG-1', quantity: 1 }])).body;
    const { replacement } = await createReplacementOrder({ orderId: created.id, reason: 'damaged in transit', actor: null });
    const res = await call('get', `/orders/${replacement._id}`, live);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ external_id: 'R-1-R1', replacement_of: created.id, test: false });
    expect(res.body.amounts.total).toBe(0);
  });
});
