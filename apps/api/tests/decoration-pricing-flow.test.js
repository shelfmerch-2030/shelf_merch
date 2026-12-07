import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { connectTestDb, clearTestDb, disconnectTestDb } from './setup.js';
import { createApp } from '../src/app.js';
import { CatalogProduct } from '../src/modules/catalog/catalogProduct.model.js';
import { Collection } from '../src/modules/collections/collection.model.js';
import { buildBrandedProductListings } from '../src/modules/storefront/brandedShopProducts.js';
import { resolveLineItems } from '../src/modules/orders/orderItemResolver.js';
import { listingKey } from '../src/modules/shops/listingKeys.js';
import { DEFAULT_RATE_CARD } from '../src/modules/decorationPricing/decorationPricing.js';
import { authHeader, makeShop, makeTenant, makeUser } from './helpers.js';

let app;
let tenant;
let shop;
let collection;
let product;
let superAdmin;
let companyAdmin;

beforeAll(async () => {
  await connectTestDb();
  app = createApp();
});
afterAll(disconnectTestDb);

beforeEach(async () => {
  await clearTestDb();
  tenant = await makeTenant();
  superAdmin = await makeUser(null, 'platform_super_admin', 'platform');
  companyAdmin = await makeUser(tenant, 'company_admin', 'tenant');
  product = await CatalogProduct.create({
    sku: `SM-TEE-${Date.now()}`,
    name: 'Core Tee',
    category: 'Apparel',
    basePriceInr: 499,
    customizationMethods: ['dtf', 'embroidery'],
    printAreas: [
      { key: 'front', label: 'Front', xIn: 4, yIn: 4, widthIn: 12, heightIn: 14, methods: ['dtf', 'embroidery'] },
      { key: 'left', label: 'Left chest', xIn: 12, yIn: 5, widthIn: 4, heightIn: 4, methods: ['embroidery'] },
    ],
    variants: [
      { color: 'White', size: 'M', sku: 'TEE-W-M' },
      { color: 'White', size: 'L', sku: 'TEE-W-L', priceOverrideInr: 549 },
    ],
  });
  shop = await makeShop(tenant);
  collection = await Collection.create({
    tenantId: tenant._id,
    code: 'C100000001',
    name: 'Onboarding',
    status: 'ready',
    shopIds: [shop._id],
    productRefs: [
      {
        catalogProductId: product._id,
        name: 'Core Tee',
        inheritArtwork: false,
        placements: [
          { key: 'front', xPct: 50, yPct: 40, wPct: 30, rot: 0, artworkUrl: '/a.png', method: 'dtf', artWidthIn: 10, artHeightIn: 10 },
          { key: 'left', xPct: 60, yPct: 30, wPct: 10, rot: 0, artworkUrl: '/b.png', method: 'embroidery', artWidthIn: 3.5, artHeightIn: 3 },
        ],
      },
    ],
  });
  shop.activeListingKeys = [listingKey(collection._id, product._id)];
  await shop.save();
});

async function enableDefaults() {
  return request(app)
    .put('/api/v1/platform/decoration-pricing')
    .set(authHeader(superAdmin.token))
    .send({ ...DEFAULT_RATE_CARD, enabled: true });
}

describe('decoration pricing flow', () => {
  it('saved designs report their decoration charge to the dashboard', async () => {
    const off = await request(app).get('/api/v1/collections').set(authHeader(companyAdmin.token));
    expect(off.status).toBe(200);
    expect(off.body[0].productRefs[0].decorationPriceInr).toBeUndefined();

    expect((await enableDefaults()).status).toBe(200);
    const on = await request(app).get('/api/v1/collections').set(authHeader(companyAdmin.token));
    const ref = on.body[0].productRefs[0];
    expect(ref.decorationPriceInr).toBe(300);
    expect(ref.decoration.map((l) => [l.key, l.methodLabel, l.priceInr])).toEqual([
      ['front', 'DTF print', 200],
      ['left', 'Embroidery', 100],
    ]);
  });

  it('leaves prices unchanged until a super admin enables the rate card', async () => {
    const [listing] = await buildBrandedProductListings(shop);
    expect(listing.basePriceInr).toBe(499);
    expect(listing.decorationPriceInr).toBeUndefined();
  });

  it('only super admins can change the rate card; anyone can read it', async () => {
    const denied = await request(app)
      .put('/api/v1/platform/decoration-pricing')
      .set(authHeader(companyAdmin.token))
      .send({ ...DEFAULT_RATE_CARD, enabled: true });
    expect(denied.status).toBe(403);

    const saved = await enableDefaults();
    expect(saved.status).toBe(200);
    expect(saved.body.enabled).toBe(true);
    expect(saved.body.methodLabels.engraving).toBe('Laser engraving');

    const read = await request(app).get('/api/v1/catalog/decoration-pricing');
    expect(read.status).toBe(200);
    expect(read.body.methods.dtf.prices).toEqual([60, 110, 170, 240]);
  });

  it('rejects an invalid rate card', async () => {
    const res = await request(app)
      .put('/api/v1/platform/decoration-pricing')
      .set(authHeader(superAdmin.token))
      .send({ ...DEFAULT_RATE_CARD, enabled: true, methods: { dtf: { enabled: true, prices: [-1] } } });
    expect(res.status).toBe(400);
  });

  it('adds decoration to storefront listings and API order lines', async () => {
    expect((await enableDefaults()).status).toBe(200);

    // Default per-sq-in card. Front: DTF ₹2 × 100 sq in = ₹200. Left: embroidery 10.5 sq in → ₹100 minimum.
    const [listing] = await buildBrandedProductListings(shop);
    expect(listing.productPriceInr).toBe(499);
    expect(listing.decorationPriceInr).toBe(300);
    expect(listing.basePriceInr).toBe(799);
    expect(listing.variants.find((v) => v.size === 'L').priceOverrideInr).toBe(849);
    expect(listing.decoration.map((l) => l.methodLabel)).toEqual(['DTF print', 'Embroidery']);

    const { items, errors } = await resolveLineItems({
      tenantId: tenant._id,
      lines: [{ sku: listingKey(collection._id, product._id), qty: 2, variant: { size: 'M', color: 'White' } }],
    });
    expect(errors).toEqual([]);
    expect(items[0].unitPriceInr).toBe(799);
    expect(items[0].decorationInr).toBe(300);
    expect(items[0].placements.map((p) => [p.key, p.method, p.decorationInr])).toEqual([
      ['front', 'dtf', 200],
      ['left', 'embroidery', 100],
    ]);
  });
});
