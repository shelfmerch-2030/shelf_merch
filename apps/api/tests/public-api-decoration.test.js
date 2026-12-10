import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';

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
import { SkuMapping } from '../src/modules/orderSources/skuMapping.model.js';
import { createApiKey } from '../src/modules/apiKeys/apiKeys.service.js';
import { saveRateCard } from '../src/modules/decorationPricing/decorationPricing.service.js';
import { DEFAULT_RATE_CARD } from '../src/modules/decorationPricing/decorationPricing.js';

let app;
let tenant;
let token;
let tee;

const ADDRESS = { name: 'Asha', phone: '9876543210', line1: '12 MG Road', city: 'Bengaluru', state: 'KA', pincode: '560001' };
const LOGO = 'https://cdn.client.example/logo-2400x1800.png';
let n = 0;
const post = (p, body) =>
  request(app).post(`/api/public/v1${p}`).set('Authorization', `Bearer ${token}`).set('Idempotency-Key', `deco-${++n}`).send(body);
const order = (items) => post('/orders', { external_id: `D-${++n}`, shipping_address: ADDRESS, items });

const png = (w, h) => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};

/** Per-sq-in card: DTF ₹2/sq in (min ₹40), embroidery ₹6/sq in (min ₹100); screen print off. */
const rateCard = (enabled = true) =>
  saveRateCard({
    ...DEFAULT_RATE_CARD,
    enabled,
    pricingBasis: 'per_sq_in',
    defaultMethod: 'dtf',
    methods: {
      ...DEFAULT_RATE_CARD.methods,
      dtf: { enabled: true, ratePerSqIn: 2, minInr: 40, prices: [60, 110, 170, 240] },
      embroidery: { enabled: true, ratePerSqIn: 6, minInr: 100, prices: [120, 220, 380, 550] },
      screen_print: { enabled: false, ratePerSqIn: 1.5, minInr: 40, prices: [50, 90, 140, 200] },
    },
  });

beforeAll(async () => {
  await connectTestDb();
  envModule.env.TOKEN_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  app = createApp();
});
afterAll(disconnectTestDb);

beforeEach(async () => {
  await clearTestDb();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
    String(url) === LOGO ? new Response(png(2400, 1800), { status: 200 }) : new Response('nope', { status: 404 }),
  );
  tenant = await makeTenant();
  token = (await createApiKey({ tenantId: tenant._id, name: 'k', mode: 'live' })).token;
  tee = await CatalogProduct.create({
    sku: 'TEE-D',
    name: 'Crew Neck',
    category: 'Apparel',
    basePriceInr: 400,
    inventory: { mode: 'made_to_order' },
    physicalDimensions: { width: 20, height: 24 },
    printAreas: [{ key: 'front', label: 'Front', xIn: 5, yIn: 4, widthIn: 10, heightIn: 12, dpi: 300, methods: ['dtf'] }],
    variants: [{ sku: 'TEE-D', size: 'L', color: 'Black' }],
  });
});
afterEach(() => vi.restoreAllMocks());

describe('decoration charge on API orders', () => {
  it('print_areas: charged at the exact printed size (8×6 in DTF = 48 sq in × ₹2 = ₹96)', async () => {
    await rateCard();
    const res = await order([{ sku: 'TEE-D', size: 'L', color: 'Black', quantity: 3, print_areas: [{ area: 'front', artwork_url: LOGO, width_in: 8 }] }]);
    expect(res.status).toBe(201);
    const line = res.body.items[0];
    expect(line).toMatchObject({ unit_price: 496, decoration_price: 96 });
    expect(line.decoration).toEqual([{ area: 'front', method: 'dtf', width_in: 8, height_in: 6, price: 96, sized_by: 'placement' }]);
    expect(line.print_areas[0].method).toBe('dtf');
    expect(res.body.amounts).toMatchObject({ subtotal: 1488, decoration: 288, total: 1488 });

    // Production sees the charged method on the placement, like a branded design.
    const stored = (await Order.findOne({ tenantId: tenant._id, _id: res.body.id }).lean()).items[0];
    expect(stored.placements[0]).toMatchObject({ key: 'front', method: 'dtf', artWidthIn: 8, artHeightIn: 6, decorationInr: 96 });
  });

  it('artwork_url only: priced as the whole primary print area (10×12 in = 120 sq in × ₹2 = ₹240)', async () => {
    await rateCard();
    const res = await order([{ sku: 'TEE-D', size: 'L', color: 'Black', quantity: 1, artwork_url: LOGO }]);
    expect(res.status).toBe(201);
    expect(res.body.items[0]).toMatchObject({ unit_price: 640, decoration_price: 240, print_areas: [] });
    expect(res.body.items[0].decoration).toEqual([{ area: 'front', method: 'dtf', width_in: 10, height_in: 12, price: 240, sized_by: 'full_area' }]);
  });

  it('the client can choose an offered method; one not offered is rejected with the alternatives', async () => {
    await rateCard();
    const emb = await order([{ sku: 'TEE-D', size: 'L', color: 'Black', quantity: 1, print_areas: [{ area: 'front', artwork_url: LOGO, width_in: 8, method: 'embroidery' }] }]);
    expect(emb.status).toBe(201);
    expect(emb.body.items[0]).toMatchObject({ unit_price: 688, decoration_price: 288 });

    const bad = await order([{ sku: 'TEE-D', size: 'L', color: 'Black', quantity: 1, artwork_url: LOGO, method: 'screen_print' }]);
    expect(bad.status).toBe(422);
    expect(bad.body.error.details[0]).toMatchObject({ param: 'items[0].method', code: 'decoration_method_unavailable' });
    expect(bad.body.error.details[0].message).toContain('DTF print');
  });

  it('quotes show the same charge before ordering', async () => {
    await rateCard();
    const q = await post('/orders/quote', { shipping_address: ADDRESS, items: [{ sku: 'TEE-D', size: 'L', color: 'Black', quantity: 2, print_areas: [{ area: 'front', artwork_url: LOGO, width_in: 8 }] }] });
    expect(q.status).toBe(200);
    expect(q.body.amounts).toMatchObject({ subtotal: 992, decoration: 192 });
    expect(q.body.items[0].decoration_price).toBe(96);
  });

  it('no charge: rate card off, blank lines, and SKU mappings with a fixed (all-in) price', async () => {
    await rateCard(false);
    const off = await order([{ sku: 'TEE-D', size: 'L', color: 'Black', quantity: 1, artwork_url: LOGO }]);
    expect(off.body.items[0]).toMatchObject({ unit_price: 400, decoration_price: 0 });

    await rateCard();
    const blank = await order([{ sku: 'TEE-D', size: 'L', color: 'Black', quantity: 1 }]);
    expect(blank.body.items[0]).toMatchObject({ unit_price: 400, decoration_price: 0, decoration: [] });

    await SkuMapping.create({ tenantId: tenant._id, connectionId: null, externalSku: 'MY-TEE', catalogProductId: tee._id, variant: { size: 'L', color: 'Black' }, artworkUrl: LOGO, unitPriceInr: 999 });
    const fixed = await order([{ sku: 'MY-TEE', quantity: 1 }]);
    expect(fixed.status).toBe(201);
    expect(fixed.body.items[0]).toMatchObject({ unit_price: 999, decoration_price: 0 });

    // Mapped artwork without a fixed price is charged like artwork_url.
    await SkuMapping.updateOne({ tenantId: tenant._id, externalSku: 'MY-TEE' }, { $set: { unitPriceInr: null } });
    const mapped = await order([{ sku: 'MY-TEE', quantity: 1 }]);
    expect(mapped.body.items[0]).toMatchObject({ unit_price: 640, decoration_price: 240 });
  });
});
