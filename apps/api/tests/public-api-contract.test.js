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
import { makeTenant } from './helpers.js';
import * as envModule from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { CatalogProduct } from '../src/modules/catalog/catalogProduct.model.js';
import { Category } from '../src/modules/catalog/category.model.js';
import { Collection } from '../src/modules/collections/collection.model.js';
import { createApiKey } from '../src/modules/apiKeys/apiKeys.service.js';
import { buildOpenApi } from '../src/modules/publicApi/openapi.js';
import { WebhookEvent } from '../src/modules/webhooks/webhook.models.js';

/**
 * Contract test: every field in a real response must be declared in the published OpenAPI schema
 * (following $ref, items, oneOf/anyOf/allOf). Undocumented fields fail the build, so the spec can't
 * silently drift from the API again.
 */

const doc = buildOpenApi('http://localhost/api/public/v1');

function resolve(schema) {
  let s = schema;
  while (s?.$ref) s = s.$ref.split('/').slice(1).reduce((o, k) => o[k], doc);
  return s ?? {};
}

/** Paths (e.g. "data[0].items[0].foo") present in `value` but not declared in `schema`. */
function undeclared(value, schema, path = '$') {
  const s = resolve(schema);
  const alternatives = s.oneOf ?? s.anyOf;
  if (alternatives) {
    const results = alternatives.map((alt) => undeclared(value, alt, path));
    return results.find((r) => r.length === 0) ?? results.sort((a, b) => a.length - b.length)[0];
  }
  if (s.allOf) {
    const merged = { type: 'object', properties: Object.assign({}, ...s.allOf.map((x) => resolve(x).properties ?? {})) };
    return undeclared(value, merged, path);
  }
  if (Array.isArray(value)) return value.flatMap((v, i) => (s.items ? undeclared(v, s.items, `${path}[${i}]`) : []));
  if (value === null || typeof value !== 'object') return [];
  if (!s.properties) return []; // free-form object (e.g. metadata)
  const out = [];
  for (const [key, v] of Object.entries(value)) {
    if (key in s.properties) out.push(...undeclared(v, s.properties[key], `${path}.${key}`));
    else if (!s.additionalProperties) out.push(`${path}.${key}`);
  }
  return out;
}

/** Checks a supertest response against the documented response for METHOD path, status. */
function expectDocumented(res, method, docPath) {
  const op = doc.paths[docPath]?.[method];
  expect(op, `${method.toUpperCase()} ${docPath} is not documented`).toBeTruthy();
  const documented = op.responses[String(res.status)];
  expect(documented, `${method.toUpperCase()} ${docPath} → ${res.status} is not documented`).toBeTruthy();
  const schema = resolve(documented).content?.['application/json']?.schema;
  expect(schema, `${method.toUpperCase()} ${docPath} → ${res.status} has no JSON schema`).toBeTruthy();
  expect(undeclared(res.body, schema), `undocumented fields in ${method.toUpperCase()} ${docPath}`).toEqual([]);
}

let app;
let tenant;
let live;
let test;
let tee;

const ADDRESS = { name: 'Asha', phone: '9876543210', line1: '12 MG Road', city: 'Bengaluru', state: 'KA', pincode: '560001' };
const api = (p) => `/api/public/v1${p}`;
let n = 0;
const call = (method, p, token, body, idem) => {
  let r = request(app)[method](api(p)).set('Authorization', `Bearer ${token}`);
  if (idem !== false && method !== 'get' && method !== 'delete') r = r.set('Idempotency-Key', `contract-${++n}`);
  return body === undefined ? r : r.send(body);
};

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
    sku: 'TEE-1',
    name: 'Crew Neck',
    brand: 'ShelfWear',
    category: 'Apparel',
    basePriceInr: 400,
    material: 'Cotton',
    printAreas: [{ key: 'front', label: 'Front', xIn: 5, yIn: 4, widthIn: 10, heightIn: 12, dpi: 300 }],
    customization: [{ method: 'dtf', printableArea: 'front', extraCostInr: 0 }],
    variants: [
      { sku: 'TEE-1-BLK-L', size: 'L', color: 'Black' },
      { sku: 'TEE-1-WHT-M', size: 'M', color: 'White' },
    ],
  });
  await CatalogProduct.create({ sku: 'MUG-1', name: 'Mug', category: 'Drinkware', basePriceInr: 199 });
  await Category.create({ name: 'Apparel', slug: 'apparel' });
  await Collection.create({ tenantId: tenant._id, code: 'C-CONTRACT', name: 'Merch', productRefs: [{ catalogProductId: tee._id }] });
});

describe('the contract checker itself', () => {
  it('flags fields the schema does not declare, including nested ones', () => {
    const orderSchema = doc.components.schemas.Order;
    expect(undeclared({ object: 'order', id: 'x', items: [{ sku: 'A', print_areas: [{ area: 'front' }] }] }, orderSchema)).toEqual([]);
    expect(undeclared({ object: 'order', surprise: 1 }, orderSchema)).toEqual(['$.surprise']);
    expect(undeclared({ items: [{ sku: 'A', secret_cost: 5 }] }, orderSchema)).toEqual(['$.items[0].secret_cost']);
    expect(undeclared({ data: { object: { object: 'order', bogus: true } } }, doc.components.schemas.Event)).toEqual(['$.data.object.bogus']);
  });
});

describe('every documented response matches the OpenAPI schema', () => {
  it('orders', async () => {
    const created = await call('post', '/orders', live, {
      external_id: 'C-1',
      customer: { name: 'Asha', email: 'asha@example.com' },
      shipping_address: ADDRESS,
      items: [{ sku: 'TEE-1-BLK-L', quantity: 1 }, { sku: 'MUG-1', quantity: 2, artwork_url: 'https://cdn.example.com/a.png' }],
      notes: 'n',
      metadata: { cart: 'x' },
    });
    expect(created.status).toBe(201);
    expectDocumented(created, 'post', '/orders');
    expectDocumented(await call('get', '/orders?limit=1', live), 'get', '/orders');
    expectDocumented(await call('get', `/orders/${created.body.id}`, live), 'get', '/orders/{id}');
    expectDocumented(await call('patch', `/orders/${created.body.id}`, live, { notes: 'changed' }), 'patch', '/orders/{id}');
    expectDocumented(await call('post', `/orders/${created.body.id}/cancel`, live, { reason: 'test' }), 'post', '/orders/{id}/cancel');

    const sandbox = await call('post', '/orders', test, { external_id: 'C-2', shipping_address: ADDRESS, items: [{ sku: 'MUG-1', quantity: 1 }] });
    expectDocumented(await call('post', `/orders/${sandbox.body.id}/simulate`, test, { status: 'shipped' }), 'post', '/orders/{id}/simulate');
  });

  it('quote, bulk, line cancel and issues', async () => {
    const lines = [{ sku: 'TEE-1-BLK-L', quantity: 1, reference: 'l1' }, { sku: 'MUG-1', quantity: 1, reference: 'l2' }];
    expectDocumented(await call('post', '/orders/quote', live, { shipping_address: ADDRESS, items: lines }), 'post', '/orders/quote');
    const bulk = await call('post', '/orders/bulk', live, {
      orders: [
        { external_id: 'BK-1', shipping_address: ADDRESS, items: lines },
        { external_id: 'BK-2', shipping_address: ADDRESS, items: [{ sku: 'NOPE', quantity: 1 }] },
      ],
    });
    expectDocumented(bulk, 'post', '/orders/bulk');
    const order = bulk.body.data[0].order;
    const cancelled = await call('post', `/orders/${order.id}/items/${order.items[0].id}/cancel`, live, { reason: 'x' });
    expectDocumented(cancelled, 'post', '/orders/{id}/items/{item_id}/cancel');
    expect(cancelled.body.cancelled_items).toHaveLength(1);
    expectDocumented(await call('patch', `/orders/${order.id}`, live, { items: lines }), 'patch', '/orders/{id}');
    expectDocumented(await call('post', `/orders/${order.id}/issues`, live, { type: 'other', description: 'question' }), 'post', '/orders/{id}/issues');
  });

  it('products and catalog', async () => {
    expectDocumented(await call('get', '/products', live), 'get', '/products');
    const legacy = await call('get', '/products?type=catalog&limit=1', live);
    expectDocumented(legacy, 'get', '/products');
    expect(legacy.headers.deprecation).toBe('true');
    expect(legacy.headers.link).toContain('/catalog/products');

    expectDocumented(await call('get', '/catalog/products', live), 'get', '/catalog/products');
    expectDocumented(await call('get', `/catalog/products/${tee._id}`, live), 'get', '/catalog/products/{id}');
    expectDocumented(await call('get', '/catalog/categories', live), 'get', '/catalog/categories');

    const imp = await call('post', '/catalog/imports', live, { all: true });
    expectDocumented(imp, 'post', '/catalog/imports');
    expectDocumented(await call('get', '/catalog/imports', live), 'get', '/catalog/imports');
    expectDocumented(await call('get', `/catalog/imports/${imp.body.id}`, live), 'get', '/catalog/imports/{id}');
    expectDocumented(await call('get', `/catalog/imports/${imp.body.id}/items`, live), 'get', '/catalog/imports/{id}/items');
    expectDocumented(await call('get', '/catalog/imported', live), 'get', '/catalog/imported');
    expectDocumented(await call('delete', `/catalog/imported/${tee._id}`, live), 'delete', '/catalog/imported/{product_id}');
  });

  it('pricing', async () => {
    expectDocumented(await call('get', '/decoration-pricing', live), 'get', '/decoration-pricing');
    const q = await call('post', '/pricing/quote', live, { product_id: String(tee._id), quantity: 2, print_areas: [{ area: 'front', width_in: 4, height_in: 4 }] });
    expect(q.status).toBe(200);
    expectDocumented(q, 'post', '/pricing/quote');
    const bad = await call('post', '/pricing/quote', live, { product_id: String(tee._id), print_areas: [{ area: 'nope', width_in: 4, height_in: 4 }] });
    expect(bad.status).toBe(422);
    expectDocumented(bad, 'post', '/pricing/quote');
  });

  it('files, and orders placed with file_id and rotation', async () => {
    const png = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
    png.writeUInt32BE(13, 8);
    png.write('IHDR', 12, 'ascii');
    png.writeUInt32BE(2400, 16);
    png.writeUInt32BE(1800, 20);
    const file = await request(app).post(api('/files')).set('Authorization', `Bearer ${live}`).attach('file', png, 'logo.png');
    expect(file.status).toBe(201);
    expectDocumented(file, 'post', '/files');
    expectDocumented(await call('get', `/files/${file.body.id}`, live), 'get', '/files/{id}');
    const preview = await call('post', '/artwork/preview', live, {
      items: [{ sku: 'TEE-1-BLK-L', quantity: 1, print_areas: [{ area: 'front', file_id: file.body.id, width_in: 20 }] }],
    });
    expect(preview.status).toBe(200);
    expectDocumented(preview, 'post', '/artwork/preview');
    const order = await call('post', '/orders', live, {
      external_id: 'F-1',
      shipping_address: ADDRESS,
      items: [{ sku: 'TEE-1-BLK-L', quantity: 1, print_areas: [{ area: 'front', file_id: file.body.id, width_in: 8, rotation_deg: 15 }] }],
    });
    expect(order.status).toBe(201);
    expectDocumented(order, 'post', '/orders');
    expect((await call('get', `/catalog/products/${tee._id}`, live)).body.mockup.views[0].areas[0].key).toBe('front');
  });

  it('events, status and customer redaction', async () => {
    const order = await call('post', '/orders', live, { external_id: 'EV-1', customer: { email: 'z@example.com' }, shipping_address: ADDRESS, items: [{ sku: 'MUG-1', quantity: 1 }] });
    await WebhookEvent.create({
      tenantId: tenant._id, publicId: 'evt_contract', type: 'order.created', mode: 'live', orderId: order.body.id,
      payload: { id: 'evt_contract', object: 'event', type: 'order.created', livemode: true, created_at: new Date().toISOString(), data: { object: order.body } },
    });
    expectDocumented(await call('get', '/events', live), 'get', '/events');
    expectDocumented(await call('get', '/events/evt_contract', live), 'get', '/events/{id}');
    expectDocumented(await request(app).get(api('/status')), 'get', '/status');
    expectDocumented(await call('post', '/customers/redact', live, { email: 'z@example.com' }), 'post', '/customers/redact');
  });

  it('SKU mappings', async () => {
    expectDocumented(await call('put', '/sku-mappings/MY-TEE', live, { catalog_sku: 'TEE-1', size: 'L', color: 'Black' }), 'put', '/sku-mappings/{sku}');
    expectDocumented(await call('get', '/sku-mappings/MY-TEE', live), 'get', '/sku-mappings/{sku}');
    expectDocumented(await call('get', '/sku-mappings', live), 'get', '/sku-mappings');
    expectDocumented(await call('post', '/sku-mappings/bulk', live, { mappings: [{ sku: 'M2', catalog_sku: 'MUG-1' }, { sku: 'BAD', catalog_sku: 'NOPE' }] }), 'post', '/sku-mappings/bulk');
    expectDocumented(await call('delete', '/sku-mappings/MY-TEE', live), 'delete', '/sku-mappings/{sku}');
  });
});

describe('one pagination style', () => {
  it('every list pages with cursor, and next_cursor is null on the last page', async () => {
    await CatalogProduct.create({ sku: 'CAP-1', name: 'Cap', category: 'Headwear', basePriceInr: 224 });
    for (const id of ['P-1', 'P-2', 'P-3']) await call('post', '/orders', live, { external_id: id, shipping_address: ADDRESS, items: [{ sku: 'MUG-1', quantity: 1 }] });
    await call('post', '/sku-mappings/bulk', live, { mappings: ['A', 'B', 'C'].map((sku) => ({ sku, catalog_sku: 'MUG-1' })) });
    await call('post', '/catalog/imports', live, { all: true });
    await call('post', '/catalog/imports', live, { product_ids: [String(tee._id)] });

    const lists = ['/orders', '/sku-mappings', '/catalog/products', '/catalog/imports', '/catalog/imported', '/products?type=catalog&'];
    for (const base of lists) {
      const sep = base.endsWith('&') ? '' : '?';
      const seen = [];
      let cursor = null;
      for (let page = 0; page < 10; page += 1) {
        const res = await call('get', `${base}${sep}limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, live);
        expect(res.status, base).toBe(200);
        expect(res.body.object, base).toBe('list');
        seen.push(...res.body.data);
        if (!res.body.has_more) {
          expect(res.body.next_cursor, `${base} last page`).toBeNull();
          break;
        }
        expect(typeof res.body.next_cursor, base).toBe('string');
        cursor = res.body.next_cursor;
      }
      expect(seen.length, `${base} returned nothing`).toBeGreaterThan(1);
    }
  });

  it('starting_after still works as a deprecated alias, and a bad cursor is a 400', async () => {
    await call('post', '/sku-mappings/bulk', live, { mappings: ['A', 'B', 'C'].map((sku) => ({ sku, catalog_sku: 'MUG-1' })) });
    const old = await call('get', '/sku-mappings?limit=2&starting_after=B', live);
    expect(old.body.data.map((m) => m.sku)).toEqual(['C']);
    const bad = await call('get', '/orders?cursor=not-an-order', live);
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatchObject({ code: 'invalid_cursor', param: 'cursor' });
  });
});

describe('product resources share ids', () => {
  it('/products items carry product_id and variants[].id usable for ordering', async () => {
    const res = await call('get', '/products?type=listing', live);
    const item = res.body.data[0];
    expect(item).toMatchObject({ product_id: String(tee._id), type: 'listing' });
    const variant = item.variants.find((v) => v.size === 'M');
    const order = await call('post', '/orders', live, { external_id: 'V-1', shipping_address: ADDRESS, items: [{ variant_id: variant.id, quantity: 1 }] });
    expect(order.status).toBe(201);
    expect(order.body.items[0]).toMatchObject({ size: 'M', color: 'White', product_id: String(tee._id) });
  });
});
