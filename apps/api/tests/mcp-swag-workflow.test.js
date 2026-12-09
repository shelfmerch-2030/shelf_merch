import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { deflateSync } from 'node:zlib';
import { connectTestDb, clearTestDb, disconnectTestDb } from './setup.js';
import { CatalogProduct } from '../src/modules/catalog/catalogProduct.model.js';
import { Category } from '../src/modules/catalog/category.model.js';
import { Collection } from '../src/modules/collections/collection.model.js';
import { Shop } from '../src/modules/shops/shop.model.js';
import { McpShopAssetTicket } from '../src/modules/mcp/mcpShopAssetTicket.model.js';
import { completeShopAssetUpload } from '../src/modules/mcp/shopsAssetUpload.js';
import { prepareProductArtworkUpload } from '../src/modules/mcp/productArtworkWrite.js';
import { prepareCollectionDraft, prepareCollectionPublish } from '../src/modules/mcp/shopsCollectionWrite.js';
import {
  confirmPickerDraftForCaller,
  requireSavedSwagPickerForCaller,
  prepareCollectionProductPicker,
  stagePickerSelectionForCaller,
} from '../src/modules/mcp/collectionPicker.js';
import { continueSwagWorkflow, getSwagWorkflow } from '../src/modules/mcp/swagWorkflow.js';
import { COPILOT_MCP_TOOL_NAMES } from '../src/modules/copilot/copilotMcpCatalog.js';
import * as swagRenderer from '../src/modules/copilot/swagRenderer.service.js';
import { makeTenant, makeUser } from './helpers.js';

let tenant;
let otherTenant;
let admin;
let manager;
let otherAdmin;
let contextShop;
let destinationShop;

function crc(buf) {
  let c = 0xffffffff;
  for (const b of buf) {
    c ^= b;
    for (let i = 0; i < 8; i += 1) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const t = Buffer.from(type);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([t, data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, c]);
}

function makePng() {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const phys = Buffer.alloc(9);
  phys.writeUInt32BE(11811, 0);
  phys.writeUInt32BE(11811, 4);
  phys[8] = 1;
  const idat = deflateSync(Buffer.from([0, 0, 0, 0]));
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('pHYs', phys),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const ARTWORK_PNG = makePng();

function actor(user, workspace) {
  return { tenantId: workspace._id, actorUserId: user.user._id };
}

function caller(user, workspace) {
  return { authInfo: { extra: { tenantId: workspace._id, userId: user.user._id } } };
}

beforeAll(connectTestDb);
afterAll(disconnectTestDb);

beforeEach(async () => {
  await clearTestDb();
  tenant = await makeTenant({ slug: 'swag-flow-a' });
  otherTenant = await makeTenant({ slug: 'swag-flow-b' });
  admin = await makeUser(tenant, 'company_admin', 'tenant');
  manager = await makeUser(tenant, 'entity_manager', 'tenant');
  otherAdmin = await makeUser(otherTenant, 'company_admin', 'tenant');
  contextShop = await Shop.create({
    tenantId: tenant._id,
    name: 'Context Store',
    slug: `context-${Date.now()}`,
    status: 'live',
    activeListingKeys: ['keep:context'],
  });
  destinationShop = await Shop.create({
    tenantId: tenant._id,
    name: 'Destination Store',
    slug: `destination-${Date.now()}`,
    status: 'live',
    activeListingKeys: ['keep:destination'],
  });
});

describe('ChatGPT swag collection workflow', () => {
  it('follows name, categories, products, artwork, designs, review, store, then explicit publish', async () => {
    const stamp = Date.now();
    const categoryName = `Field Wear ${stamp}`;
    const collectionName = `Field Kit ${stamp}`;
    await Category.create({
      name: categoryName,
      slug: `field-wear-${stamp}`,
      status: 'active',
      depth: 0,
      sortOrder: 1,
    });
    const area = {
      key: 'front',
      label: 'Front',
      xIn: 7,
      yIn: 6,
      widthIn: 6,
      heightIn: 6,
      dpi: 300,
      methods: ['dtf'],
    };
    const readyProduct = await CatalogProduct.create({
      sku: `FLOW-A-${stamp}`,
      name: `Ready ${stamp}`,
      category: categoryName,
      group: 'tee',
      basePriceInr: 700,
      physicalDimensions: { width: 20, height: 24, length: 18 },
      printAreas: [area],
      variants: [{ sku: `FLOW-A-SKU-${stamp}`, color: 'Navy', colorHex: '#112233', size: 'M', enabled: true }],
    });
    const plainProduct = await CatalogProduct.create({
      sku: `FLOW-B-${stamp}`,
      name: `Plain ${stamp}`,
      category: categoryName,
      group: 'tee',
      basePriceInr: 720,
      physicalDimensions: { width: 20, height: 24, length: 18 },
      variants: [{ sku: `FLOW-B-SKU-${stamp}`, color: 'Sand', colorHex: '#c2b280', size: 'L', enabled: true }],
    });
    await Collection.create({
      tenantId: otherTenant._id,
      name: collectionName,
      code: `C${stamp}`.slice(0, 12),
      status: 'draft',
      shopId: null,
      shopIds: [],
      productRefs: [],
    });

    const me = actor(admin, tenant);
    const empty = await getSwagWorkflow(me);
    expect(empty.step).toBe('name');
    expect(empty.known.name).toBe('');
    expect(empty.missing).toEqual(['name']);

    const skipped = await continueSwagWorkflow({ ...me, input: { categories: [categoryName] } });
    expect(skipped.step).toBe('name');
    expect(skipped.known.categories).toEqual([]);

    const named = await continueSwagWorkflow({ ...me, input: { name: collectionName } });
    expect(named.step).toBe('categories');
    expect(named.known.name).toBe(collectionName);
    expect(named.catalogCategories.map((category) => category.name)).toContain(categoryName);
    expect(named.nextInstruction).not.toContain('Ask for the swag collection name');

    const repeatedName = await continueSwagWorkflow({ ...me, input: { name: collectionName } });
    expect(repeatedName.step).toBe('categories');
    expect(repeatedName.known.name).toBe(collectionName);

    const unknown = await continueSwagWorkflow({ ...me, input: { categories: [`Missing ${stamp}`] } });
    expect(unknown.step).toBe('categories');
    expect(unknown.known.categories).toEqual([]);
    expect(unknown.lastError).toContain('ShelfMerch catalog');

    const categorized = await continueSwagWorkflow({ ...me, input: { categories: [categoryName.toLowerCase()] } });
    expect(categorized.step).toBe('products');
    expect(categorized.known.categories).toEqual([categoryName]);
    expect(categorized.pickerInput).toEqual({
      name: collectionName,
      categories: [categoryName],
      categoryIds: [expect.any(String)],
      deferShop: true,
    });
    expect(categorized.nextInstruction).not.toContain('Ask for the swag collection name');

    await expect(prepareCollectionDraft({
      ...me,
      input: {
        name: collectionName,
        shopId: String(destinationShop._id),
        catalogProductIds: [String(readyProduct._id)],
      },
    })).rejects.toMatchObject({ code: 'WORKFLOW_STEP' });

    const opened = await prepareCollectionProductPicker({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: categorized.pickerInput,
    });
    expect(opened.pickerPageUrl).toContain('#pickerToken=');
    const chat = caller(admin, tenant);
    const staged = await stagePickerSelectionForCaller(chat, {
      ticketId: opened.ticketId,
      catalogProductIds: [String(readyProduct._id), String(plainProduct._id)],
      name: collectionName,
    });
    expect(staged.published).toBe(false);
    expect(staged.preview.shopId).toBe('');
    const drafted = await confirmPickerDraftForCaller(chat, { ticketId: opened.ticketId });
    expect(drafted).toMatchObject({ status: 'draft', published: false, productCount: 2 });
    const holder = await Collection.findOne({ _id: drafted.id, tenantId: tenant._id });
    expect(holder.shopId).toBeNull();
    expect(holder.shopIds).toEqual([]);
    expect(holder.status).toBe('draft');

    await expect(prepareCollectionPublish({
      ...me,
      input: { collectionId: drafted.id, shopId: String(destinationShop._id) },
    })).rejects.toMatchObject({ code: 'WORKFLOW_STEP' });

    const productsSaved = await continueSwagWorkflow({ ...me, input: {} });
    expect(productsSaved.step).toBe('artwork');
    expect(productsSaved.collectionId).toBe(drafted.id);
    expect(productsSaved.known.productCount).toBe(2);
    expect(productsSaved.known.categories).toEqual([categoryName]);

    const pendingUpload = await prepareProductArtworkUpload({ ...me, input: { originalName: 'mark.png' } });
    const pending = await continueSwagWorkflow({
      ...me,
      input: { artworkTicketId: pendingUpload.ticketId },
    });
    expect(pending.step).toBe('artwork');
    expect(pending.lastError).toMatch(/not ready/i);
    expect(pending.known.artworkReady).toBe(false);

    const completed = await completeShopAssetUpload({
      ticketId: pendingUpload.ticketId,
      uploadToken: pendingUpload.uploadToken,
      file: { buffer: ARTWORK_PNG, originalname: 'mark.png', mimetype: 'image/png' },
    });
    await CatalogProduct.updateOne(
      { _id: readyProduct._id },
      { $set: { baseImageUrl: completed.assetUrl } },
    );
    const requests = [];
    const configured = vi.spyOn(swagRenderer, 'rendererConfigured').mockReturnValue(true);
    const render = vi.spyOn(swagRenderer, 'withSwagRenderer').mockImplementation(async (run) => {
      requests.push(1);
      return run({
        version: 'test-renderer',
        evaluate: async () => ({ dataUrl: `data:image/png;base64,${ARTWORK_PNG.toString('base64')}` }),
      });
    });
    try {
      const partial = await continueSwagWorkflow({
        ...me, input: { artworkTicketId: pendingUpload.ticketId, collectionId: drafted.id },
      });
      expect(partial.step).toBe('customize');
      expect(partial.known.artworkReady).toBe(true);
      expect(partial.known.name).toBe(collectionName);
      expect(partial.lastError).toContain(plainProduct.name);
      expect(partial.products.find((product) => product.catalogProductId === String(readyProduct._id)).designed).toBe(true);
      expect(partial.products.find((product) => product.catalogProductId === String(plainProduct._id)).designed).toBe(false);
      expect(partial.published).toBe(false);
      const firstMockup = (await Collection.findOne({ _id: drafted.id, tenantId: tenant._id })).productRefs
        .find((ref) => String(ref.catalogProductId) === String(readyProduct._id)).mockupUrl;

      await expect(prepareCollectionPublish({
        ...me,
        input: { collectionId: drafted.id, shopId: String(destinationShop._id) },
      })).rejects.toMatchObject({ code: 'WORKFLOW_STEP' });

      await CatalogProduct.updateOne(
        { _id: plainProduct._id },
        { $set: { baseImageUrl: completed.assetUrl, printAreas: [area] } },
      );
      const reviewed = await continueSwagWorkflow({ ...me, input: {} });
      expect(reviewed.step).toBe('review');
      expect(reviewed.lastError).toBe('');
      expect(reviewed.products.every((product) => product.designed && product.mockupUrl)).toBe(true);
      expect(reviewed.products).toHaveLength(2);
      const afterRetry = await Collection.findOne({ _id: drafted.id, tenantId: tenant._id });
      expect(afterRetry.artworkUrl || '').toBe('');
      expect(afterRetry.shopId).toBeNull();
      expect(afterRetry.productRefs.find((ref) => String(ref.catalogProductId) === String(readyProduct._id)).mockupUrl).toBe(firstMockup);
      expect(requests).toHaveLength(2);

      const earlyPublish = await continueSwagWorkflow({ ...me, input: { confirmPublish: true } });
      expect(earlyPublish.step).toBe('review');
      expect(earlyPublish.published).toBe(false);

      const storeStep = await continueSwagWorkflow({ ...me, input: { reviewed: true } });
      expect(storeStep.step).toBe('store');
      expect(storeStep.stores.map((store) => store.id).sort()).toEqual(
        [String(contextShop._id), String(destinationShop._id)].sort(),
      );
      expect(storeStep.known.storeId).toBe('');
      expect(storeStep.published).toBe(false);

      const chosen = await continueSwagWorkflow({
        ...me,
        input: { shopId: String(destinationShop._id) },
      });
      expect(chosen.step).toBe('publish');
      expect(chosen.known.storeId).toBe(String(destinationShop._id));
      expect(chosen.known.storeName).toBe('Destination Store');
      expect(chosen.published).toBe(false);
      expect((await Collection.findOne({ _id: drafted.id, tenantId: tenant._id })).status).toBe('draft');

      const waiting = await continueSwagWorkflow({ ...me, input: {} });
      expect(waiting.step).toBe('publish');
      expect(waiting.published).toBe(false);

      await expect(prepareCollectionPublish({
        ...me,
        input: { collectionId: drafted.id, shopId: String(contextShop._id) },
      })).rejects.toMatchObject({ code: 'WORKFLOW_STEP' });

      await expect(continueSwagWorkflow({
        ...me, input: { confirmPublish: true, confirmShopId: String(contextShop._id) },
      })).rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
      const published = await continueSwagWorkflow({
        ...me, input: { confirmPublish: true, confirmShopId: String(destinationShop._id) },
      });
      expect(published.step).toBe('done');
      expect(published.published).toBe(true);
      expect(published.known.name).toBe(collectionName);
      const live = await Collection.findOne({ _id: drafted.id, tenantId: tenant._id });
      expect(live.status).toBe('ready');
      expect(String(live.shopId)).toBe(String(destinationShop._id));
      const contextAfter = await Shop.findOne({ _id: contextShop._id, tenantId: tenant._id });
      const destinationAfter = await Shop.findOne({ _id: destinationShop._id, tenantId: tenant._id });
      expect(contextAfter.activeListingKeys).toEqual(['keep:context']);
      expect(destinationAfter.activeListingKeys).toEqual(expect.arrayContaining(['keep:destination']));
      expect(destinationAfter.activeListingKeys.some((key) => String(key).startsWith(`${drafted.id}:`))).toBe(true);
      const other = await Collection.findOne({ tenantId: otherTenant._id, name: collectionName });
      expect(other.status).toBe('draft');
      expect(other.shopIds).toEqual([]);

      const again = await continueSwagWorkflow({ ...me, input: { confirmPublish: true } });
      expect(again.step).toBe('done');
      const destinationReplay = await Shop.findOne({ _id: destinationShop._id, tenantId: tenant._id });
      expect(destinationReplay.activeListingKeys).toEqual(destinationAfter.activeListingKeys);

      const outsider = await getSwagWorkflow(actor(otherAdmin, otherTenant));
      expect(outsider.known.name).toBe('');
      expect(outsider.step).toBe('name');
      await expect(continueSwagWorkflow({
        ...actor(manager, tenant),
        input: { name: `Other ${stamp}` },
      })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(COPILOT_MCP_TOOL_NAMES).not.toContain('collections_get_swag_workflow');
      expect(COPILOT_MCP_TOOL_NAMES).not.toContain('collections_continue_swag_workflow');
    } finally {
      configured.mockRestore();
      render.mockRestore();
    }
  });

  it('resumes a ready artwork ticket in a later call without asking for another upload', async () => {
    const stamp = Date.now();
    const categoryName = `Resume Wear ${stamp}`;
    const collectionName = `Resume Kit ${stamp}`;
    await Category.create({
      name: categoryName,
      slug: `resume-wear-${stamp}`,
      status: 'active',
      depth: 0,
      sortOrder: 1,
    });
    const product = await CatalogProduct.create({
      sku: `RESUME-${stamp}`,
      name: `Resume Product ${stamp}`,
      category: categoryName,
      group: 'tee',
      basePriceInr: 640,
    });
    const me = actor(admin, tenant);
    await continueSwagWorkflow({ ...me, input: { name: collectionName } });
    const categorized = await continueSwagWorkflow({ ...me, input: { categories: [categoryName] } });
    const opened = await prepareCollectionProductPicker({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: categorized.pickerInput,
    });
    await stagePickerSelectionForCaller(caller(admin, tenant), {
      ticketId: opened.ticketId,
      catalogProductIds: [String(product._id)],
      name: collectionName,
    });
    const pickerArgs = { ticketId: opened.ticketId };
    await expect(requireSavedSwagPickerForCaller(caller(admin, tenant), pickerArgs)).rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
    const draft = await confirmPickerDraftForCaller(caller(admin, tenant), pickerArgs);
    await expect(requireSavedSwagPickerForCaller(caller(admin, tenant), pickerArgs)).resolves.toBe(draft.id);
    await expect(requireSavedSwagPickerForCaller(caller(otherAdmin, otherTenant), pickerArgs)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await McpShopAssetTicket.create({
      tenantId: otherTenant._id,
      userId: otherAdmin.user._id,
      ticketId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      tokenHash: 'other-hash',
      kind: 'product_artwork',
      status: 'ready',
      assetUrl: '/uploads/other.png',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    const pendingUpload = await prepareProductArtworkUpload({ ...me, input: { originalName: 'mark.png' } });
    const pending = await getSwagWorkflow(me);
    expect(pending.step).toBe('artwork');
    expect(pending.known.name).toBe(collectionName);
    expect(pending.known.categories).toEqual([categoryName]);
    expect(pending.artworkTicketId).toBe('');
    expect(pending.lastError.toLowerCase()).not.toContain('fail');
    expect(pending.nextInstruction).toContain('existing upload');
    expect(pending.nextInstruction).not.toContain(pendingUpload.ticketId);
    expect(pending.nextInstruction.toLowerCase()).toContain('do not say the artwork failed');

    const completed = await completeShopAssetUpload({
      ticketId: pendingUpload.ticketId,
      uploadToken: pendingUpload.uploadToken,
      file: { buffer: ARTWORK_PNG, originalname: 'mark.png', mimetype: 'image/png' },
    });
    expect(completed.status).toBe('ready');
    const resumed = await getSwagWorkflow(me);
    expect(resumed.step).toBe('customize');
    expect(resumed.artworkTicketId).toBe(pendingUpload.ticketId);
    expect(resumed.known.artworkReady).toBe(true);
    expect(resumed.known.name).toBe(collectionName);
    expect(resumed.lastError).toBe('');
    expect(resumed.nextInstruction).not.toContain('products_prepare_artwork_upload');

    const laterConversation = await getSwagWorkflow(me);
    expect(laterConversation.step).toBe('customize');
    expect(laterConversation.artworkTicketId).toBe(pendingUpload.ticketId);
    expect(laterConversation.collectionId).toBe(resumed.collectionId);

    const kept = await continueSwagWorkflow({ ...me, input: { name: `Different ${stamp}` } });
    expect(kept.step).toBe('customize');
    expect(kept.known.name).toBe(collectionName);
    expect(kept.lastError).toContain('already has a name');
  });
});
