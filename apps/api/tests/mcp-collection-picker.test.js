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
import { collectionPickerAppHtml, collectionPickerAppResourceMeta, collectionPickerAppToolMeta, collectionPickerToolMeta } from '../src/modules/mcp/collectionPickerApp.js';
import {
  collectionPickerToolResult,
  confirmPickerDraftForCaller,
  getCollectionProductPicker,
  listPickerProductsForCaller,
  prepareCollectionProductPicker,
  stagePickerSelectionForCaller,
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
    expect(COPILOT_MCP_TOOL_NAMES).not.toContain('collections_list_picker_products');
    expect(COPILOT_MCP_TOOL_NAMES).not.toContain('collections_stage_picker_selection');
    expect(COPILOT_MCP_TOOL_NAMES).not.toContain('collections_confirm_picker_draft');
    expect(CATALOG_SEARCH_DESCRIPTION).toContain('do not repeat the product list');
    expect(CATALOG_SEARCH_DESCRIPTION).toContain('collections_prepare_product_picker');
    expect(CATALOG_SEARCH_DESCRIPTION).toContain('no Select control');
    expect(collectionPickerToolMeta()['openai/outputTemplate']).toBe('ui://shelfmerch/collection-product-picker-v9.html');
    expect(collectionPickerAppToolMeta().ui.visibility).toEqual(['app']);
    expect(collectionPickerAppResourceMeta()['openai/ui'].availableDisplayModes).toEqual(['inline']);
    expect(collectionPickerAppResourceMeta()['openai/ui'].preferredDisplayMode).toBe('inline');
    const html = pickerPageHtml();
    expect(html).toContain('Continue with selected products');
    expect(html).toContain('Confirm and save draft');
    expect(html).toContain('Select');
    expect(html).not.toContain('Apparel Item');
    const app = collectionPickerAppHtml();
    expect(app).toContain('ui/notifications/tool-result');
    expect(app).toContain('tools/call');
    expect(app).toContain('Confirm and save draft');
    expect(app).toContain('Review selection');
    expect(app).toContain('Select');
    expect(app).not.toContain('Apparel Item');
    const linked = collectionPickerToolResult({
      ticketId: 'abc12345',
      status: 'pending',
      matchCount: 30,
      categories: ['Apparel'],
      pickerPageUrl: 'https://example.test/picker#pickerToken=secret',
      collectionName: '',
      shopId: '',
      shopName: '',
      selectedProducts: [],
      collectionId: '',
      published: false,
      instructions: 'Choose products.',
    });
    expect(linked.content[0].text).toContain('https://example.test/picker#pickerToken=secret');
    const inline = collectionPickerToolResult(linked.structuredContent, {
      cardVisible: true,
      picker: { products: [{ id: 'a'.repeat(24), name: 'Hidden from the model', primaryImageUrl: 'https://cdn.shopify.com/polo.png' }] },
    });
    expect(inline.content[0].text).not.toContain('http');
    expect(inline.structuredContent.pickerPageUrl).toBeUndefined();
    expect(inline._meta.picker.products[0].primaryImageUrl).toContain('https://cdn.shopify.com/polo.png');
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

  it.each(['regular', 'swag', 'retry'])('loads later pages and hands off the %s draft inside the picker', async (flow) => {
    const deferred = flow !== 'regular';
    const artworkId = 'f'.repeat(32);
    let artworkAttempts = 0;
    const apparelId = 'a'.repeat(24);
    const mugId = 'b'.repeat(24);
    const toteId = 'c'.repeat(24);
    const notebookId = 'd'.repeat(24);
    const shopId = 'e'.repeat(24);
    const pageOne = [
      { id: apparelId, name: 'Apparel Item 01', category: 'Apparel', sellingPriceInr: 840, primaryImageUrl: 'https://cdn.shopify.com/s/files/1/picker/polo.png' },
      { id: mugId, name: 'Desk Mug', category: 'Drinkware', sellingPriceInr: 300, primaryImageUrl: 'https://cdn.shopify.com/s/files/1/picker/mug.png' },
    ];
    const pageTwo = [
      { id: toteId, name: 'Day Tote', category: 'Bags', sellingPriceInr: 450, primaryImageUrl: 'https://cdn.shopify.com/s/files/1/picker/tote.png' },
      { id: notebookId, name: 'Field Notebook', category: 'Stationery', subcategory: 'Notes', sellingPriceInr: 120, primaryImageUrl: 'javascript:alert(1)' },
    ];
    const calls = [];
    const view = new Window({ url: 'https://chatgpt.com/picker' });
    view.openai = {
      selectFiles: async () => [{ fileId: 'file-artwork', fileName: 'mark.png', mimeType: 'image/png' }],
      getFileDownloadUrl: async () => ({ downloadUrl: 'https://files.oaiusercontent.com/artwork?temporary=1' }),
    };
    const deliver = (data) => {
      const event = new view.MessageEvent('message', { data });
      Object.defineProperty(event, 'source', { value: host });
      view.dispatchEvent(event);
    };
    const host = {
      postMessage(data) {
        calls.push(data);
        if (data.method === 'ui/initialize') {
          deliver({
            jsonrpc: '2.0',
            id: data.id,
            result: {
              protocolVersion: '2026-01-26',
              hostCapabilities: { serverTools: {} },
              hostContext: { availableDisplayModes: ['inline', 'fullscreen'], displayMode: 'inline' },
            },
          });
          deliver({
            jsonrpc: '2.0',
            method: 'ui/notifications/tool-result',
            params: {
              structuredContent: {
                ticketId: 'ticket1234',
                status: 'pending',
                matchCount: 4,
                categories: ['Apparel', 'Drinkware', 'Bags', 'Stationery'],
                collectionName: 'Office kit',
                shopId: deferred ? '' : shopId,
                shopName: 'HQ Store',
              },
              _meta: {
                picker: {
                  products: pageOne,
                  pagination: { page: 1, limit: 2, total: 4, totalPages: 2 },
                  shops: [{ id: shopId, name: 'HQ Store' }],
                  shopLocked: !deferred,
                  shopDeferred: deferred,
                  productLimit: 50,
                  collectionName: 'Office kit',
                  shopId: deferred ? '' : shopId,
                  shopName: 'HQ Store',
                  pickerPageUrl: 'https://example.test/picker#pickerToken=secret',
                },
              },
            },
          });
        } else if (data.method === 'tools/call' && data.params.name === 'collections_list_picker_products') {
          deliver({
            jsonrpc: '2.0',
            id: data.id,
            result: {
              structuredContent: {
                items: pageTwo,
                pagination: { page: 2, limit: 2, total: 4, totalPages: 2 },
                shops: [{ id: shopId, name: 'HQ Store' }],
                shopLocked: !deferred,
                shopDeferred: deferred,
                productLimit: 50,
                collectionName: 'Office kit',
                shopId: deferred ? '' : shopId,
                shopName: 'HQ Store',
                status: 'pending',
              },
            },
          });
        } else if (data.method === 'tools/call' && data.params.name === 'collections_stage_picker_selection') {
          deliver({
            jsonrpc: '2.0',
            id: data.id,
            result: { structuredContent: { status: 'ready', published: false, preview: { name: 'Office kit', shopId, shopName: 'HQ Store', products: [] } } },
          });
        } else if (data.method === 'tools/call' && data.params.name === 'collections_confirm_picker_draft') {
          deliver({
            jsonrpc: '2.0',
            id: data.id,
            result: { structuredContent: { id: 'collection', name: 'Office kit', status: 'draft', published: false, productCount: 2 } },
          });
        } else if (data.method === 'tools/call' && data.params.name === 'products_prepare_picker_artwork_upload') {
          artworkAttempts += 1;
          deliver({ jsonrpc: '2.0', id: data.id, result: flow === 'retry' && artworkAttempts === 1
            ? { isError: true, content: [{ type: 'text', text: 'Could not open uploader.' }] }
            : {
              structuredContent: { status: 'pending', ticketId: artworkId },
              _meta: { upload: { kind: 'products_store_chat_artwork', ticketId: artworkId } },
            } });
        } else if (data.method === 'tools/call' && data.params.name === 'products_store_chat_artwork') {
          deliver({ jsonrpc: '2.0', id: data.id, result: { structuredContent: { status: 'ready', ticketId: artworkId } } });
        } else if (data.method === 'ui/update-model-context' || data.method === 'ui/message') {
          deliver({ jsonrpc: '2.0', id: data.id, result: {} });
        }
      },
    };
    Object.defineProperty(view, 'parent', { configurable: true, value: host });
    view.document.write(collectionPickerAppHtml());
    const script = view.document.querySelector('script')?.textContent;
    if (!script) throw new Error('picker app script missing');
    view.eval(script);
    const ready = async (predicate) => {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`picker app did not update: ${view.document.body.textContent}`);
    };
    await ready(() => view.document.getElementById('progress')?.textContent === '4 products');
    expect(view.document.querySelector('.picker-header h1').textContent).toBe('Select products');
    const reviewButton = view.document.getElementById('review-button');
    expect(reviewButton.disabled).toBe(true);
    expect(calls.find((call) => call.method === 'ui/initialize')?.params.appCapabilities.availableDisplayModes).toEqual(['inline']);
    expect(calls.some((call) => call.method === 'ui/request-display-mode')).toBe(false);
    expect(view.document.body.textContent).not.toContain('pickerToken');
    const names = new Set();
    const list = view.document.getElementById('list');
    for (const top of [0, 114, 228, 342, 456]) {
      list.scrollTop = top;
      list.dispatchEvent(new view.Event('scroll'));
      for (const node of view.document.querySelectorAll('.name')) names.add(node.textContent);
    }
    expect([...names]).toEqual(expect.arrayContaining(['Apparel Item 01', 'Desk Mug', 'Day Tote', 'Field Notebook']));
    const notebook = [...view.document.querySelectorAll('article.card')].find((card) => card.querySelector('.name')?.textContent === 'Field Notebook');
    expect(notebook?.querySelector('img')).toBeFalsy();
    list.scrollTop = 0;
    list.dispatchEvent(new view.Event('scroll'));
    const polo = [...view.document.querySelectorAll('article.card')].find((card) => card.querySelector('.name')?.textContent === 'Apparel Item 01');
    const mug = [...view.document.querySelectorAll('article.card')].find((card) => card.querySelector('.name')?.textContent === 'Desk Mug');
    expect(polo.querySelector('img').getAttribute('src')).toBe('https://cdn.shopify.com/s/files/1/picker/polo.png');
    expect(polo.querySelector('.price').textContent).toBe('₹840');
    expect(mug.querySelector('.category').textContent).toBe('Drinkware');
    polo.querySelector('button.select').click();
    const poloAction = () => view.document.querySelector('article.card button.select');
    expect(poloAction().textContent).toBe('Selected');
    expect(poloAction().getAttribute('aria-pressed')).toBe('true');
    expect(poloAction().closest('.product-row').dataset.selected).toBe('true');
    expect(reviewButton.disabled).toBe(false);
    poloAction().click();
    expect(view.document.getElementById('count').textContent).toBe('0 selected');
    expect(poloAction().textContent).toBe('Select');
    expect(reviewButton.disabled).toBe(true);
    poloAction().click();
    mug.querySelector('button.select').click();
    expect(view.document.getElementById('count').textContent).toBe('2 selected');
    view.document.getElementById('review-button').click();
    expect(view.document.getElementById('review').textContent).toContain('Review 2 products');
    expect(view.document.getElementById('review').textContent).toContain('not published');
    view.document.getElementById('confirm').click();
    await ready(() => view.document.getElementById('done')?.textContent.includes('Draft saved'));
    expect(view.document.getElementById('done').textContent).toContain('not published');
    const stage = calls.find((call) => call.method === 'tools/call' && call.params.name === 'collections_stage_picker_selection');
    expect(stage.params.arguments).toEqual({
      ticketId: 'ticket1234',
      catalogProductIds: [apparelId, mugId],
      name: 'Office kit',
      ...(deferred ? {} : { shopId }),
    });
    expect(calls.some((call) => call.method === 'tools/call' && call.params.name === 'collections_confirm_picker_draft' && call.params.arguments.ticketId === 'ticket1234')).toBe(true);
    if (deferred) {
      if (flow === 'retry') {
        const button = view.document.getElementById('continue-artwork');
        await ready(() => !button.hidden);
        button.click();
      }
      const artwork = view.document.getElementById('artwork');
      await ready(() => !artwork.hidden);
      expect(calls.some(call => call.method === 'ui/message')).toBe(false);
      artwork.querySelector('[data-upload="choose"]').click();
      const upload = artwork.querySelector('[data-upload="submit"]');
      await ready(() => !upload.disabled);
      upload.click();
      await ready(() => calls.some(call => call.method === 'ui/message'));
      const handoff = calls.find(call => call.method === 'ui/message').params.content[0].text;
      expect(handoff).toContain(artworkId);
      expect(handoff).toContain('Do not publish');
    } else expect(artworkAttempts).toBe(0);
    await view.happyDOM.abort();
  });

  it('saves a draft from the in-chat picker tools without the browser token', async () => {
    const polo = await catalog('Apparel', 'Chat Polo', { primaryImageUrl: 'https://cdn.shopify.com/s/files/1/picker/polo.png', basePriceInr: 840 });
    const mug = await catalog('Drinkware', 'Chat Mug', { basePriceInr: 300 });
    const opened = await prepareCollectionProductPicker({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: { categories: ['Apparel', 'Drinkware'], shopId: String(shop._id), name: 'Chat kit' },
    });
    const caller = { authInfo: { extra: { tenantId: tenant._id, userId: admin.user._id } } };
    const other = { authInfo: { extra: { tenantId: otherTenant._id, userId: otherAdmin.user._id } } };
    const managerCaller = { authInfo: { extra: { tenantId: tenant._id, userId: manager.user._id } } };
    await expect(listPickerProductsForCaller(managerCaller, { ticketId: opened.ticketId, page: 1 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(listPickerProductsForCaller(other, { ticketId: opened.ticketId, page: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const page = await listPickerProductsForCaller(caller, { ticketId: opened.ticketId, page: 1 });
    expect(page.items.map((item) => item.name).sort()).toEqual(['Chat Mug', 'Chat Polo']);
    expect(page.items.find((item) => item.name === 'Chat Polo').primaryImageUrl).toBe('https://cdn.shopify.com/s/files/1/picker/polo.png');
    expect(page.shopLocked).toBe(true);
    const ids = page.items.map((item) => item.id);
    await stagePickerSelectionForCaller(caller, {
      ticketId: opened.ticketId,
      catalogProductIds: [String(polo._id), String(mug._id)],
      name: 'Chat kit',
      shopId: String(shop._id),
    });
    const saved = await confirmPickerDraftForCaller(caller, { ticketId: opened.ticketId });
    expect(saved).toMatchObject({ status: 'draft', published: false, productCount: 2, name: 'Chat kit' });
    const stored = await Collection.findOne({ _id: saved.id, tenantId: tenant._id });
    expect(stored.status).toBe('draft');
    expect(stored.shopId).toBeNull();
    expect(stored.shopIds).toEqual([]);
    expect(stored.productRefs.map((ref) => String(ref.catalogProductId))).toEqual([String(polo._id), String(mug._id)]);
    expect(ids).toEqual(expect.arrayContaining([String(polo._id), String(mug._id)]));
  });
});
