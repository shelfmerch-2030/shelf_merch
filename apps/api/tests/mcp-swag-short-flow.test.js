import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CatalogProduct } from '../src/modules/catalog/catalogProduct.model.js';
import { Category } from '../src/modules/catalog/category.model.js';
import { Collection } from '../src/modules/collections/collection.model.js';
import { Shop } from '../src/modules/shops/shop.model.js';
import * as swagRenderer from '../src/modules/copilot/swagRenderer.service.js';
import { McpSwagWorkflow } from '../src/modules/mcp/mcpSwagWorkflow.model.js';
import {
  openSwagConversationCard, readSwagConversation, startSwagConversation, submitSwagConversationAction,
  uploadSwagConversationArtwork,
} from '../src/modules/mcp/swagWorkflow.js';
import { png } from './fixtures/swagArtwork.js';
import { makeTenant, makeUser } from './helpers.js';
import { clearTestDb, connectTestDb, disconnectTestDb } from './setup.js';

const category = 'Short Flow Apparel';
let tenant;
let user;
let ctx;
let product;

function context(workspace, account) {
  return { authInfo: { scopes: ['shops:publish', 'shops:write'], extra: { tenantId: workspace._id, userId: account.user._id } } };
}

function action(state, name, input) {
  return submitSwagConversationAction(ctx, {
    reference: state.reference, cardId: state.card.id, revision: state.card.revision, action: name, input,
  });
}

function claim(state) {
  return openSwagConversationCard(ctx, { reference: state.reference, cardReference: state.nextCard.reference });
}

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(async () => {
  await clearTestDb();
  tenant = await makeTenant({ slug: 'swag-short-flow' });
  user = await makeUser(tenant, 'company_admin', 'tenant');
  ctx = context(tenant, user);
  await Category.create({ name: category, slug: 'short-flow-apparel', status: 'active', depth: 0 });
  product = await CatalogProduct.create({
    sku: 'SHORT-FLOW-SKU', name: 'Short shirt', category, group: 'tee', basePriceInr: 700,
    baseImageUrl: 'https://cdn.example.test/short-shirt.png',
    physicalDimensions: { width: 20, height: 24, length: 18 },
    printAreas: [{ key: 'front', label: 'Front', xIn: 7, yIn: 6, widthIn: 6, heightIn: 6, dpi: 300, methods: ['dtf'] }],
    variants: [{ sku: 'SHORT-FLOW-NAVY-M', color: 'Navy', size: 'M', enabled: true }],
  });
});

describe('Swag Collection short conversational flow', () => {
  it('keeps name and categories on one setup card before opening products', async () => {
    const setup = await startSwagConversation(ctx, { name: 'Welcome kit' });
    expect(setup.card.step).toBe('setup');
    expect(setup.state).toMatchObject({ name: 'Welcome kit', setupSaved: false });
    expect(setup.state.catalogCategories).toContain(category);

    const named = await action(setup, 'setName', { name: 'Welcome kit' });
    expect(named.card).toMatchObject({ step: 'setup', completed: false });
    expect(named.nextCard).toBeUndefined();
    expect(named.state.name).toBe('Welcome kit');

    const saved = await action(named, 'setCategories', { categories: [category] });
    expect(saved.card.completed).toBe(true);
    expect(saved.nextCard.step).toBe('products');
    expect(saved.card.summary).toMatchObject({ Collection: 'Welcome kit', Categories: category });
  });

  it('keeps artwork verification, mockups, and review on one card, then opens publish', async () => {
    const setup = await startSwagConversation(ctx);
    const named = await action(setup, 'setName', { name: 'Artwork kit' });
    const categorized = await action(named, 'setCategories', { categories: [category] });
    const products = await claim(categorized);
    const prepared = await action(products, 'preparePicker');
    const staged = await action(prepared, 'stageSelection', {
      ticketId: prepared.state.pickerTicketId, catalogProductIds: [String(product._id)],
    });
    const saved = await action(staged, 'confirmDraft', { ticketId: staged.state.pickerTicketId });
    const artwork = await claim(saved);
    expect(artwork.card.step).toBe('artwork');

    const assigned = await action(artwork, 'prepareArtwork', { collectionId: artwork.state.collectionId });
    const input = { collectionId: artwork.state.collectionId, artworkTicketId: assigned.state.artworkTicketId };
    const stored = await uploadSwagConversationArtwork(ctx, {
      reference: assigned.reference, cardId: assigned.card.id, revision: assigned.card.revision, ...input,
    }, async () => ({ buffer: png(8, 8, [20, 40, 70, 255]), originalname: 'logo.png', mimetype: 'image/png' }));
    await CatalogProduct.updateOne({ _id: product._id }, { $set: { baseImageUrl: stored.assetUrl } });

    const rendererReady = vi.spyOn(swagRenderer, 'rendererConfigured').mockReturnValue(true);
    const render = vi.spyOn(swagRenderer, 'withSwagRenderer').mockImplementation(run => run({
      version: 'test-renderer', evaluate: async () => ({ dataUrl: `data:image/png;base64,${png(8, 8, [20, 40, 70, 255]).toString('base64')}` }),
    }));
    try {
      const verified = await action(assigned, 'verifyArtwork', input);
      expect(verified.card).toMatchObject({ step: 'artwork', completed: false });
      expect(verified.nextCard).toBeUndefined();
      expect(verified.card.allowedActions).toEqual(expect.arrayContaining(['applyArtwork', 'recoverArtwork']));

      const designed = await action(verified, 'applyArtwork', input);
      expect(designed.card).toMatchObject({ step: 'artwork', completed: false });
      expect(designed.state.lastError).toBe('');
      expect(designed.state.products[0].designed).toBe(true);
      expect(designed.card.allowedActions).toContain('reviewMockups');

      const reviewed = await action(designed, 'reviewMockups', { collectionId: input.collectionId });
      expect(reviewed.card.completed).toBe(true);
      expect(reviewed.nextCard.step).toBe('publish');
      expect((await Collection.findOne({ _id: input.collectionId, tenantId: tenant._id })).status).toBe('draft');
    } finally {
      rendererReady.mockRestore();
      render.mockRestore();
    }
  });

  it('keeps store selection and Confirm & Publish on one publish card, then leaves the receipt', async () => {
    const setup = await startSwagConversation(ctx);
    const named = await action(setup, 'setName', { name: 'Publish kit' });
    const categorized = await action(named, 'setCategories', { categories: [category] });
    const products = await claim(categorized);
    const prepared = await action(products, 'preparePicker');
    const staged = await action(prepared, 'stageSelection', {
      ticketId: prepared.state.pickerTicketId, catalogProductIds: [String(product._id)],
    });
    const saved = await action(staged, 'confirmDraft', { ticketId: staged.state.pickerTicketId });
    const artwork = await claim(saved);
    const assigned = await action(artwork, 'prepareArtwork', { collectionId: artwork.state.collectionId });
    const input = { collectionId: artwork.state.collectionId, artworkTicketId: assigned.state.artworkTicketId };
    const stored = await uploadSwagConversationArtwork(ctx, {
      reference: assigned.reference, cardId: assigned.card.id, revision: assigned.card.revision, ...input,
    }, async () => ({ buffer: png(8, 8, [20, 40, 70, 255]), originalname: 'logo.png', mimetype: 'image/png' }));
    await CatalogProduct.updateOne({ _id: product._id }, { $set: { baseImageUrl: stored.assetUrl } });
    const rendererReady = vi.spyOn(swagRenderer, 'rendererConfigured').mockReturnValue(true);
    const render = vi.spyOn(swagRenderer, 'withSwagRenderer').mockImplementation(run => run({
      version: 'test-renderer', evaluate: async () => ({ dataUrl: `data:image/png;base64,${png(8, 8, [20, 40, 70, 255]).toString('base64')}` }),
    }));
    try {
      const verified = await action(assigned, 'verifyArtwork', input);
      const designed = await action(verified, 'applyArtwork', input);
      const reviewed = await action(designed, 'reviewMockups', { collectionId: input.collectionId });
      const shop = await Shop.create({ tenantId: tenant._id, name: 'Launch store', slug: 'launch-store', status: 'live' });
      const publish = await claim(reviewed);
      expect(publish.card.step).toBe('publish');
      expect(publish.state.stores?.length).toBeGreaterThan(0);
      const selected = await action(publish, 'selectStore', { collectionId: input.collectionId, shopId: String(shop._id) });
      expect(selected.card).toMatchObject({ step: 'publish', completed: false });
      expect(selected.state.shopId).toBe(String(shop._id));
      expect(selected.state.publishReview).toMatchObject({ storeName: 'Launch store', readyToPublish: true });

      const preparedPublish = await action(selected, 'reviewPublish', { collectionId: input.collectionId, shopId: String(shop._id) });
      expect(preparedPublish.card).toMatchObject({ step: 'publish', completed: false });
      expect(preparedPublish.card.allowedActions).toEqual(expect.arrayContaining(['confirmPublish', 'cancelPublish']));

      await expect(action(preparedPublish, 'confirmPublish', { collectionId: input.collectionId, shopId: String(shop._id) }))
        .resolves.toMatchObject({ nextCard: { step: 'published' } });
      const receipt = await claim(await readSwagConversation(ctx, preparedPublish));
      expect(receipt.card.step).toBe('published');
      expect(receipt.state.publishReceipt).toMatchObject({
        verified: true, collectionName: 'Publish kit', shopName: 'Launch store', publishedProductCount: 1,
      });
    } finally {
      rendererReady.mockRestore();
      render.mockRestore();
    }
  });

  it('maps an in-progress legacy name card onto the combined setup step', async () => {
    const started = await startSwagConversation(ctx, { name: 'Legacy kit' });
    await McpSwagWorkflow.updateOne({ tenantId: tenant._id, 'conversation.reference': started.reference }, {
      $set: { 'conversation.cards.0.step': 'name' },
    });
    const resumed = await readSwagConversation(ctx, started);
    expect(resumed.card.step).toBe('setup');
    expect(resumed.card.allowedActions).toEqual(expect.arrayContaining(['setName', 'setCategories']));
  });
});
