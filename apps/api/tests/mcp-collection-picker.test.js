import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Window } from 'happy-dom';
import request from 'supertest';
import { connectTestDb, clearTestDb, disconnectTestDb } from './setup.js';
import { createApp } from '../src/app.js';
import { CatalogProduct } from '../src/modules/catalog/catalogProduct.model.js';
import { Collection } from '../src/modules/collections/collection.model.js';
import { Shop } from '../src/modules/shops/shop.model.js';
import { CATALOG_SEARCH_DESCRIPTION } from '../src/modules/mcp/catalogSearch.js';
import { COPILOT_MCP_TOOL_NAMES } from '../src/modules/copilot/copilotMcpCatalog.js';
import { pickerPageHtml } from '../src/modules/mcp/collectionPicker.routes.js';
import {
  getCollectionProductPicker,
  prepareCollectionProductPicker,
} from '../src/modules/mcp/collectionPicker.js';
import { makeTenant, makeUser } from './helpers.js';

let app;
let tenant;
let otherTenant;
let admin;
let manager;
let otherAdmin;
let shop;

beforeAll(async () => {
  await connectTestDb();
  app = createApp();
});

afterAll(disconnectTestDb);

beforeEach(async () => {
  await clearTestDb();
  tenant = await makeTenant({ slug: 'picker-a' });
  otherTenant = await makeTenant({ slug: 'picker-b' });
  admin = await makeUser(tenant, 'company_admin', 'tenant');
  manager = await makeUser(tenant, 'entity_manager', 'tenant');
  otherAdmin = await makeUser(otherTenant, 'company_admin', 'tenant');
  shop = await Shop.create({
    tenantId: tenant._id,
    name: 'HQ Store',
    slug: `hq-picker-${Date.now()}`,
    status: 'live',
    activeListingKeys: ['keep:listing'],
  });
});

function tokenFrom(url) {
  return new URLSearchParams(String(url).split('#')[1] || '').get('pickerToken');
}

async function catalog(category, name, extra = {}) {
  return CatalogProduct.create({
    sku: `${category}-${name}`.replace(/\s+/g, '-').slice(0, 40),
    name,
    category,
    group: 'tee',
    basePriceInr: 500,
    ...extra,
  });
}

describe('collection product picker', () => {
  it('keeps the picker off the embedded copilot catalog and points search at it', () => {
    expect(COPILOT_MCP_TOOL_NAMES).not.toContain('collections_prepare_product_picker');
    expect(COPILOT_MCP_TOOL_NAMES).not.toContain('collections_get_product_picker');
    expect(CATALOG_SEARCH_DESCRIPTION).toContain('do not repeat the product list');
    expect(CATALOG_SEARCH_DESCRIPTION).toContain('collections_prepare_product_picker');
    expect(CATALOG_SEARCH_DESCRIPTION).toContain('no Select control');
    const html = pickerPageHtml();
    expect(html).toContain('Continue with selected products');
    expect(html).toContain('Confirm and save draft');
    expect(html).toContain('Select');
    expect(html).not.toContain('Apparel Item');
  });

  it('shows every matching product and saves a draft from the confirmed selection', async () => {
    const apparel = [];
    for (let index = 1; index <= 26; index += 1) {
      apparel.push(await catalog('Apparel', `Apparel Item ${String(index).padStart(2, '0')}`, index === 1
        ? { primaryImageUrl: 'https://cdn.shopify.com/s/files/1/picker/polo.png', basePriceInr: 840 }
        : {}));
    }
    const badImage = await catalog('Apparel', 'Broken Image Polo', { primaryImageUrl: 'javascript:alert(1)' });
    const mug = await catalog('Drinkware', 'Desk Mug', { basePriceInr: 300, primaryImageUrl: 'https://cdn.shopify.com/s/files/1/picker/mug.png' });
    const tote = await catalog('Bags', 'Day Tote', { basePriceInr: 450, primaryImageUrl: 'https://cdn.shopify.com/s/files/1/picker/tote.png' });
    const notebook = await catalog('Stationery', 'Field Notebook', { basePriceInr: 120 });
    const phone = await catalog('Technology', 'Desk Phone', { basePriceInr: 900 });
    await catalog('Apparel', 'Hidden Polo', { status: 'archived' });

    await expect(prepareCollectionProductPicker({
      tenantId: tenant._id,
      actorUserId: manager.user._id,
      input: { categories: ['Apparel'], shopId: String(shop._id), name: 'No access' },
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const opened = await prepareCollectionProductPicker({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: {
        categories: ['Apparel', 'Drinkware', 'Bags', 'Stationery'],
        shopId: String(shop._id),
        name: 'Office kit',
      },
    });
    expect(opened.matchCount).toBe(30);
    expect(opened.pickerPageUrl).toContain(`/api/v1/mcp/collection-picker/${opened.ticketId}#pickerToken=`);
    expect(opened.published).toBe(false);
    expect(opened.instructions).toContain('30');
    const token = tokenFrom(opened.pickerPageUrl);
    const page = await request(app).get(`/api/v1/mcp/collection-picker/${opened.ticketId}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Continue with selected products');
    expect(page.text).not.toContain('Apparel Item');
    expect(page.text).not.toContain('Desk Mug');

    const first = await request(app)
      .get(`/api/v1/mcp/collection-picker/${opened.ticketId}/products?page=1`)
      .set('x-mcp-picker-token', token);
    const second = await request(app)
      .get(`/api/v1/mcp/collection-picker/${opened.ticketId}/products?page=2`)
      .set('x-mcp-picker-token', token);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body.pagination).toMatchObject({ page: 1, limit: 24, total: 30, totalPages: 2 });
    expect(second.body.pagination.page).toBe(2);
    const listed = [...first.body.items, ...second.body.items];
    expect(new Set(listed.map((item) => item.id)).size).toBe(30);
    expect(listed.map((item) => item.id)).not.toContain(String(phone._id));
    expect(listed.every((item) => item.name && item.category && Number.isInteger(item.sellingPriceInr))).toBe(true);
    const polo = listed.find((item) => item.id === String(apparel[0]._id));
    expect(polo).toMatchObject({
      name: 'Apparel Item 01',
      category: 'Apparel',
      sellingPriceInr: 840,
      primaryImageUrl: 'https://cdn.shopify.com/s/files/1/picker/polo.png',
    });
    expect(listed.find((item) => item.id === String(badImage._id)).primaryImageUrl).toBe('');
    expect(listed.map((item) => item.category).sort()).toEqual(
      [...Array(27).fill('Apparel'), 'Bags', 'Drinkware', 'Stationery'].sort(),
    );

    await request(app)
      .get(`/api/v1/mcp/collection-picker/${opened.ticketId}/products?page=1`)
      .set('x-mcp-picker-token', 'wrong-token')
      .expect(401);
    await expect(getCollectionProductPicker({
      tenantId: otherTenant._id,
      actorUserId: otherAdmin.user._id,
      ticketId: opened.ticketId,
    })).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const rejected = await request(app)
      .post(`/api/v1/mcp/collection-picker/${opened.ticketId}/prepare`)
      .set('x-mcp-picker-token', token)
      .send({ catalogProductIds: [String(phone._id)], name: 'Office kit', shopId: String(shop._id) });
    expect(rejected.status).toBe(422);
    expect(rejected.body.error.code).toBe('PRODUCT_NOT_IN_PICKER');

    const chosen = [String(apparel[0]._id), String(mug._id), String(tote._id)];
    const preview = await request(app)
      .post(`/api/v1/mcp/collection-picker/${opened.ticketId}/prepare`)
      .set('x-mcp-picker-token', token)
      .send({ catalogProductIds: chosen, name: 'Office kit', shopId: String(shop._id) });
    expect(preview.status).toBe(200);
    expect(preview.body.published).toBe(false);
    expect(preview.body.preview.products.map((item) => item.id)).toEqual(chosen);
    expect(preview.body.preview.products[1]).toMatchObject({
      name: 'Desk Mug',
      category: 'Drinkware',
      sellingPriceInr: 300,
      primaryImageUrl: 'https://cdn.shopify.com/s/files/1/picker/mug.png',
    });
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(0);

    const saved = await request(app)
      .post(`/api/v1/mcp/collection-picker/${opened.ticketId}/confirm`)
      .set('x-mcp-picker-token', token)
      .send({});
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ name: 'Office kit', status: 'draft', published: false, productCount: 3 });
    const again = await request(app)
      .post(`/api/v1/mcp/collection-picker/${opened.ticketId}/confirm`)
      .set('x-mcp-picker-token', token)
      .send({});
    expect(again.body.id).toBe(saved.body.id);
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(1);

    const stored = await Collection.findOne({ _id: saved.body.id, tenantId: tenant._id });
    expect(stored.status).toBe('draft');
    expect(stored.shopId).toBeNull();
    expect(stored.shopIds).toEqual([]);
    expect(stored.productRefs.map((ref) => String(ref.catalogProductId))).toEqual(chosen);
    expect((await Shop.findOne({ _id: shop._id, tenantId: tenant._id })).activeListingKeys).toEqual(['keep:listing']);

    const read = await getCollectionProductPicker({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      ticketId: opened.ticketId,
    });
    expect(read).toMatchObject({
      status: 'consumed',
      collectionId: saved.body.id,
      published: false,
      collectionName: 'Office kit',
    });
    expect(read.selectedProducts.map((item) => item.name)).toEqual(['Apparel Item 01', 'Desk Mug', 'Day Tote']);
    expect(read.selectedProducts[0].primaryImageUrl).toBe('https://cdn.shopify.com/s/files/1/picker/polo.png');
    expect(read.instructions).toContain('not published');
    expect(listed.find((item) => item.id === String(notebook._id)).name).toBe('Field Notebook');
  });

  it('renders images and Select controls, then confirms the chosen products', async () => {
    const calls = [];
    const apparelId = 'a'.repeat(24);
    const mugId = 'b'.repeat(24);
    const products = [
      { id: apparelId, name: 'Apparel Item 01', category: 'Apparel', sellingPriceInr: 840, primaryImageUrl: 'https://cdn.shopify.com/s/files/1/picker/polo.png' },
      { id: mugId, name: 'Desk Mug', category: 'Drinkware', sellingPriceInr: 300, primaryImageUrl: 'https://cdn.shopify.com/s/files/1/picker/mug.png' },
    ];
    const window = new Window({ url: 'http://localhost:8080/api/v1/mcp/collection-picker/ticket#pickerToken=secure-token' });
    window.fetch = async (url, options = {}) => {
      const headers = options.headers || {};
      calls.push({
        url: String(url),
        method: options.method || 'GET',
        token: headers['x-mcp-picker-token'],
        body: options.body,
      });
      const path = String(url);
      let body = {};
      if (path.endsWith('/context')) {
        body = {
          matchCount: 2,
          collectionName: 'Office kit',
          shopId: 'c'.repeat(24),
          shopLocked: true,
          shops: [{ id: 'c'.repeat(24), name: 'HQ Store' }],
          productLimit: 50,
          status: 'pending',
        };
      } else if (path.includes('/products')) {
        body = { items: products, pagination: { page: 1, limit: 24, total: 2, totalPages: 1 } };
      } else if (path.endsWith('/prepare')) {
        body = { published: false, preview: { name: 'Office kit', shopName: 'HQ Store', products } };
      } else if (path.endsWith('/confirm')) {
        body = { id: 'collection', name: 'Office kit', status: 'draft', published: false, productCount: 2 };
      }
      return new window.Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    window.document.write(pickerPageHtml());
    const script = window.document.querySelector('script')?.textContent;
    if (!script) throw new Error('picker script missing');
    window.eval(script);
    const ready = async (predicate) => {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error('picker page did not update');
    };
    await ready(() => window.document.querySelectorAll('button.select').length === 2);
    const cards = [...window.document.querySelectorAll('article.card')];
    expect(cards.map((card) => card.querySelector('img')?.getAttribute('src'))).toEqual([
      'https://cdn.shopify.com/s/files/1/picker/polo.png',
      'https://cdn.shopify.com/s/files/1/picker/mug.png',
    ]);
    expect(cards.map((card) => card.querySelector('.name').textContent)).toEqual(['Apparel Item 01', 'Desk Mug']);
    for (const button of window.document.querySelectorAll('button.select')) button.click();
    expect(window.document.getElementById('count').textContent).toBe('2 selected');
    window.document.getElementById('continue').click();
    await ready(() => window.document.getElementById('review')?.textContent.includes('Review 2 products'));
    expect(window.document.getElementById('review').textContent).toContain('not published');
    window.document.getElementById('continue').click();
    await ready(() => window.document.getElementById('done')?.textContent.includes('Draft saved'));
    expect(window.document.getElementById('done').textContent).toContain('not published');
    const prepare = calls.find((call) => call.url.endsWith('/prepare'));
    expect(prepare.token).toBe('secure-token');
    expect(JSON.parse(prepare.body).catalogProductIds).toEqual([apparelId, mugId]);
    expect(calls.some((call) => call.url.endsWith('/confirm') && call.token === 'secure-token')).toBe(true);
    await window.happyDOM.abort();
  });
});
