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
const post = (p, body, t = token) =>
  request(app).post(`/api/public/v1${p}`).set('Authorization', `Bearer ${t}`).set('Idempotency-Key', `price-${++n}`).send(body);
const get = (p, t = token) => request(app).get(`/api/public/v1${p}`).set('Authorization', `Bearer ${t}`);
const quote = (body) => post('/pricing/quote', body);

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
const rateCard = (overrides = {}) =>
  saveRateCard({
    ...DEFAULT_RATE_CARD,
    enabled: true,
    pricingBasis: 'per_sq_in',
    defaultMethod: 'dtf',
    methods: {
      ...DEFAULT_RATE_CARD.methods,
      dtf: { enabled: true, ratePerSqIn: 2, minInr: 40, prices: [60, 110, 170, 240] },
      embroidery: { enabled: true, ratePerSqIn: 6, minInr: 100, prices: [120, 220, 380, 550] },
      screen_print: { enabled: false, ratePerSqIn: 1.5, minInr: 40, prices: [50, 90, 140, 200] },
    },
    ...overrides,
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
    sku: 'TEE-P',
    name: 'Crew Neck',
    category: 'Apparel',
    basePriceInr: 400,
    status: 'active',
    inventory: { mode: 'made_to_order' },
    physicalDimensions: { width: 20, height: 24 },
    printAreas: [
      { key: 'front', label: 'Front', xIn: 5, yIn: 4, widthIn: 10, heightIn: 12, dpi: 300, methods: ['dtf'] },
      { key: 'back', label: 'Back', xIn: 5, yIn: 4, widthIn: 12, heightIn: 14, dpi: 300, methods: ['dtf'] },
    ],
    variants: [
      { sku: 'TEE-P-L', size: 'L', color: 'Black' },
      { sku: 'TEE-P-XXL', size: 'XXL', color: 'Black', priceOverrideInr: 450 },
    ],
  });
});
afterEach(() => vi.restoreAllMocks());

describe('POST /pricing/quote', () => {
  it('prices a design per variant: base + Σ method × printed size', async () => {
    await rateCard();
    const res = await quote({
      product_id: String(tee._id),
      quantity: 3,
      print_areas: [
        { area: 'front', method: 'dtf', width_in: 4, height_in: 4 }, // 16 sq in × ₹2 = ₹32 → minimum ₹40
        { area: 'back', method: 'embroidery', width_in: 10, height_in: 12 }, // 120 × ₹6 = ₹720
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      object: 'price_quote',
      product_id: String(tee._id),
      base_price: 400,
      decoration_price: 760,
      unit_price: 1160,
      line_total: 3480,
      quantity: 3,
      decoration_enabled: true,
      tax_inclusive: true,
    });
    expect(res.body.decoration).toEqual([
      expect.objectContaining({ area: 'front', method: 'dtf', width_in: 4, height_in: 4, sq_in: 16, price: 40 }),
      expect.objectContaining({ area: 'back', method: 'embroidery', width_in: 10, height_in: 12, sq_in: 120, price: 720 }),
    ]);
    expect(res.body.variants.map((v) => [v.size, v.base_price, v.unit_price])).toEqual([
      ['L', 400, 1160],
      ['XXL', 450, 1210],
    ]);
    expect(typeof res.body.rate_card_updated_at).toBe('string');
  });

  it.each([
    { width: 8, rotation: 0, charge: 96 },
    { width: 16, rotation: 90, charge: 216 },
  ])('matches the order quote for a $width-inch design rotated $rotation degrees', async ({ width, rotation, charge }) => {
    await rateCard();
    const design = { area: 'front', width_in: width, height_in: width * 0.75, rotation_deg: rotation };
    const q = await quote({ product_id: 'TEE-P', variant_id: String(tee.variants[0]._id), print_areas: [design] });
    expect(q.status).toBe(200);
    expect(q.body).toMatchObject({ base_price: 400, decoration_price: charge, unit_price: 400 + charge });
    expect(q.body.variants).toHaveLength(1);

    const o = await post('/orders/quote', {
      shipping_address: ADDRESS,
      items: [{ variant_id: String(tee.variants[0]._id), quantity: 1, print_areas: [{ ...design, artwork_url: LOGO }] }],
    });
    expect(o.status).toBe(200);
    expect(o.body.items[0]).toMatchObject({ unit_price: q.body.unit_price, decoration_price: q.body.decoration_price });
  });

  it('size tiers: flat price for the tier the artwork falls in', async () => {
    await rateCard({ pricingBasis: 'tiers' });
    const res = await quote({ product_id: 'TEE-P', print_areas: [{ area: 'front', method: 'dtf', width_in: 6, height_in: 6 }] }); // 36 sq in → Medium
    expect(res.status).toBe(200);
    expect(res.body.decoration[0]).toMatchObject({ sq_in: 36, size_tier: 'Medium', price: 110 });
  });

  it('a blank product or a switched-off rate card costs only the base price', async () => {
    await rateCard();
    const blank = await quote({ product_id: 'TEE-P' });
    expect(blank.body).toMatchObject({ unit_price: 400, decoration_price: 0, decoration: [] });
    expect(blank.body.print_areas.map((a) => a.key)).toEqual(['front', 'back']);

    await rateCard({ enabled: false });
    const off = await quote({ product_id: 'TEE-P', print_areas: [{ area: 'front', method: 'screen_print', width_in: 8, height_in: 6 }] });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ unit_price: 400, decoration_price: 0, decoration_enabled: false });
  });

  it('fits oversize art and rejects unknown areas and methods that are not offered', async () => {
    await rateCard();
    const fitted = await quote({ product_id: 'TEE-P', print_areas: [{ area: 'front', width_in: 11, height_in: 6 }] });
    expect(fitted.status).toBe(200);
    expect(fitted.body.decoration[0]).toMatchObject({ width_in: 10, requested_width_in: 11, requested_height_in: 6 });
    expect(fitted.body.decoration[0].height_in).toBeCloseTo(60 / 11, 10);

    const res = await quote({
      product_id: 'TEE-P',
      print_areas: [
        { area: 'sleeve', width_in: 2, height_in: 2 },
        { area: 'front', width_in: 11, height_in: 6 },
        { area: 'back', method: 'screen_print', width_in: 4, height_in: 4 },
      ],
    });
    expect(res.status).toBe(422);
    expect(res.body.error.details.map((d) => [d.param, d.code])).toEqual([
      ['print_areas[0].area', 'print_area_not_found'],
      ['print_areas[2].method', 'decoration_method_unavailable'],
    ]);

    const byVariantSku = await quote({ product_id: 'TEE-P-XXL' });
    expect(byVariantSku.status).toBe(200);
    expect(byVariantSku.body.product_id).toBe(String(tee._id));

    const missing = await quote({ product_id: 'NOPE' });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('product_not_found');

    const noHeight = await quote({ product_id: 'TEE-P', print_areas: [{ area: 'front', width_in: 4 }] });
    expect(noHeight.status).toBe(400);
  });
});

describe('GET /decoration-pricing', () => {
  it('returns the live rate card with when it last changed', async () => {
    const before = await get('/decoration-pricing');
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ object: 'decoration_rate_card', enabled: false, updated_at: null });

    await rateCard();
    const res = await get('/decoration-pricing');
    expect(res.body).toMatchObject({ enabled: true, pricing_basis: 'per_sq_in', default_method: 'dtf', currency: 'INR', tax_inclusive: true });
    expect(res.body.methods.find((m) => m.method === 'dtf')).toMatchObject({ enabled: true, rate_per_sq_in: 2, min_price: 40, label: 'DTF print' });
    expect(res.body.size_tiers.at(-1).max_sq_in).toBeNull();
    expect(typeof res.body.updated_at).toBe('string');
  });

  it('needs the catalog:read scope', async () => {
    const limited = (await createApiKey({ tenantId: tenant._id, name: 'orders only', mode: 'live', scopes: ['orders:read'] })).token;
    expect((await get('/decoration-pricing', limited)).status).toBe(403);
    expect((await post('/pricing/quote', { product_id: 'TEE-P' }, limited)).status).toBe(403);
  });
});
