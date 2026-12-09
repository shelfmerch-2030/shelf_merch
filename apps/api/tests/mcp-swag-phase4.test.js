import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CatalogProduct } from '../src/modules/catalog/catalogProduct.model.js';
import { Category } from '../src/modules/catalog/category.model.js';
import { Collection } from '../src/modules/collections/collection.model.js';
import { Shop } from '../src/modules/shops/shop.model.js';
import * as swagRenderer from '../src/modules/copilot/swagRenderer.service.js';
import { McpSwagWorkflow } from '../src/modules/mcp/mcpSwagWorkflow.model.js';
import { registerSwagConversationTools } from '../src/modules/mcp/swagConversationTools.js';
import {
  SWAG_PUBLISHED_URI, SWAG_PUBLISH_CONFIRM_URI, SWAG_PUBLISH_REVIEW_URI, SWAG_STORE_URI,
} from '../src/modules/mcp/swagPhase4App.js';
import { prepareCollectionPublish } from '../src/modules/mcp/shopsCollectionWrite.js';
import {
  openSwagConversationCard, readSwagConversation, resumeSwagConversation,
  submitSwagConversationAction, uploadSwagConversationArtwork,
} from '../src/modules/mcp/swagWorkflow.js';
import { png } from './fixtures/swagArtwork.js';
import { makeTenant, makeUser } from './helpers.js';
import { clearTestDb, connectTestDb, disconnectTestDb } from './setup.js';

const SETUP = 'collections_open_swag_setup';
const CATEGORIES = 'collections_open_swag_step';
const PICKER = 'collections_open_swag_products';
const ARTWORK = 'collections_open_swag_artwork';
const CUSTOMIZE = 'collections_open_swag_customize';
const REVIEW = 'collections_open_swag_review';
const STORE = 'collections_open_swag_store';
const PUBLISH_REVIEW = 'collections_open_swag_publish_review';
const PUBLISH_CONFIRM = 'collections_open_swag_publish_confirm';
const PUBLISHED = 'collections_open_swag_published';
const RESUME = 'collections_resume_swag_workflow';
const ACTION = 'collections_swag_card_action';

const tools = new Map();
const resources = new Map();
const category = 'Phase Four Apparel';
let tenant;
let user;
let ctx;
let product;
let shop;

function caller(tenantId, userId, scopes = ['shops:publish', 'shops:write']) {
  return { authInfo: { scopes, extra: { tenantId, userId } } };
}

function tool(name, args = {}, context = ctx) {
  const { spec, run } = tools.get(name);
  return run(spec.inputSchema.parse(args), context);
}

function cardAction(widget, action, input, context = ctx) {
  return tool(ACTION, { reference: widget.reference, cardId: widget.card.id, revision: widget.card.revision, action, input }, context);
}

function nextArgs(state) {
  return { reference: state.reference, cardReference: state.nextCard.reference };
}

function submission(state, action, input) {
  return { reference: state.reference, cardId: state.card.id, revision: state.card.revision, action, input };
}

function action(state, name, input) {
  return submitSwagConversationAction(ctx, submission(state, name, input));
}

async function reviewedDraft(name = 'New Year Collection 2027') {
  const setup = (await tool(SETUP, { name }))._meta.swag;
  const named = (await cardAction(setup, 'setName', { name }))._meta.swagResult;
  const categories = (await tool(CATEGORIES, nextArgs(named)))._meta.swag;
  const categorized = (await cardAction(categories, 'setCategories', { categories: [category] }))._meta.swagResult;
  const products = (await tool(PICKER, nextArgs(categorized)))._meta.swag;
  const prepared = (await cardAction(products, 'preparePicker'))._meta.swagResult;
  const staged = (await cardAction(prepared, 'stageSelection', {
    ticketId: prepared.state.pickerTicketId, catalogProductIds: [String(product._id)],
  }))._meta.swagResult;
  const saved = await action(staged, 'confirmDraft', { ticketId: staged.state.pickerTicketId });
  const artwork = (await tool(ARTWORK, nextArgs(saved)))._meta.swag;
  const { collectionId } = artwork.state;
  const assigned = await action(artwork, 'prepareArtwork', { collectionId });
  const input = { collectionId, artworkTicketId: assigned.state.artworkTicketId };
  const buffer = png(8, 8, [30, 60, 90, 255]);
  const stored = await uploadSwagConversationArtwork(ctx, { ...submission(assigned), ...input }, async () => ({
    buffer, originalname: 'logo.png', mimetype: 'image/png',
  }));
  await CatalogProduct.updateOne({ _id: product._id }, { $set: { baseImageUrl: stored.assetUrl } });
  const rendererReady = vi.spyOn(swagRenderer, 'rendererConfigured').mockReturnValue(true);
  const render = vi.spyOn(swagRenderer, 'withSwagRenderer').mockImplementation(run => run({
    version: 'test-renderer', evaluate: async () => ({ dataUrl: `data:image/png;base64,${buffer.toString('base64')}` }),
  }));
  try {
    const verified = await action(assigned, 'verifyArtwork', input);
    const customize = (await tool(CUSTOMIZE, nextArgs(verified)))._meta.swag;
    const designed = await action(customize, 'applyArtwork', input);
    const review = (await tool(REVIEW, nextArgs(designed)))._meta.swag;
    const reviewed = await action(review, 'reviewMockups', { collectionId });
    return { reviewed, collectionId };
  } finally {
    rendererReady.mockRestore();
    render.mockRestore();
  }
}

beforeAll(async () => {
  await connectTestDb();
  registerSwagConversationTools({
    registerTool: (name, spec, run) => tools.set(name, { spec, run }),
    registerResource: (name, uri, spec, read) => resources.set(uri, { spec, read }),
  }, (...scopes) => scopes, 'text/html;profile=mcp-app');
});
afterAll(disconnectTestDb);

beforeEach(async () => {
  await clearTestDb();
  tenant = await makeTenant({ slug: 'phase-four-swag' });
  user = await makeUser(tenant, 'company_admin', 'tenant');
  ctx = caller(tenant._id, user.user._id);
  await Category.create({ name: category, slug: 'phase-four-apparel', status: 'active', depth: 0 });
  product = await CatalogProduct.create({
    sku: 'PHASE-FOUR-SKU', name: 'Phase Hoodie', category, group: 'hoodie', basePriceInr: 1200,
    baseImageUrl: 'https://cdn.example.test/hoodie.png',
    physicalDimensions: { width: 20, height: 24, length: 18 },
    printAreas: [{ key: 'front', label: 'Front', xIn: 7, yIn: 6, widthIn: 6, heightIn: 6, dpi: 300, methods: ['dtf'] }],
    variants: [{ sku: 'PHASE-FOUR-BLK-M', color: 'Black', size: 'M', enabled: true }],
  });
  shop = await Shop.create({
    tenantId: tenant._id, name: 'Christmas Store', slug: 'christmas-store', status: 'live',
  });
});

describe('conversational swag Phase 4 store selection, review, publish, and resume', () => {
  it('registers Phase 4 tools and widget URIs', () => {
    expect(tools.get(STORE).spec._meta.ui.resourceUri).toBe(SWAG_STORE_URI);
    expect(tools.get(PUBLISH_REVIEW).spec._meta.ui.resourceUri).toBe(SWAG_PUBLISH_REVIEW_URI);
    expect(tools.get(PUBLISH_CONFIRM).spec._meta.ui.resourceUri).toBe(SWAG_PUBLISH_CONFIRM_URI);
    expect(tools.get(PUBLISHED).spec._meta.ui.resourceUri).toBe(SWAG_PUBLISHED_URI);
    expect(tools.has(RESUME)).toBe(true);
  });

  it('completes mockup review -> store -> final review -> explicit confirm -> verified published receipt', async () => {
    const { reviewed, collectionId } = await reviewedDraft();
    expect(reviewed.nextCard.step).toBe('store');

    const openedStore = await tool(STORE, nextArgs(reviewed));
    expect(openedStore.structuredContent.reply).toContain('destination store');
    const storeCard = openedStore._meta.swag;
    expect(storeCard.state.stores).toEqual([
      expect.objectContaining({ id: String(shop._id), name: 'Christmas Store' }),
    ]);

    const selected = await action(storeCard, 'selectStore', { collectionId, shopId: String(shop._id) });
    expect(selected.card.completed).toBe(true);
    expect(selected.nextCard.step).toBe('publish');

    // Previous store card is locked
    await expect(action(storeCard, 'selectStore', { collectionId, shopId: String(shop._id) }))
      .rejects.toMatchObject({ code: 'STALE_CARD' });

    const openedReview = await tool(PUBLISH_REVIEW, nextArgs(selected));
    const reviewCard = openedReview._meta.swag;
    expect(reviewCard.state.publishReview).toMatchObject({
      collectionName: 'New Year Collection 2027',
      storeName: 'Christmas Store',
      totalProducts: 1,
      missingMockups: 0,
      readyToPublish: true,
    });
    // Opening final review never publishes
    expect((await Collection.findOne({ _id: collectionId, tenantId: tenant._id })).status).toBe('draft');

    const prepared = await action(reviewCard, 'reviewPublish', { collectionId, shopId: String(shop._id) });
    expect(prepared.card.completed).toBe(true);
    expect(prepared.nextCard.step).toBe('confirmPublish');

    const openedConfirm = await tool(PUBLISH_CONFIRM, nextArgs(prepared));
    const confirmCard = openedConfirm._meta.swag;
    // Opening confirm card never publishes
    expect((await Collection.findOne({ _id: collectionId, tenantId: tenant._id })).status).toBe('draft');

    const confirmed = await action(confirmCard, 'confirmPublish', {
      collectionId,
      shopId: String(shop._id),
      manifestHash: confirmCard.state.publishReview.manifestHash,
    });
    expect(confirmed.card.completed).toBe(true);
    expect(confirmed.nextCard.step).toBe('published');
    expect(confirmed.result.verified).toBe(true);
    expect(confirmed.result.publishedProductCount).toBe(1);

    const openedPublished = await tool(PUBLISHED, nextArgs(confirmed));
    expect(openedPublished.structuredContent.reply).toContain('New Year Collection 2027 is published to Christmas Store');
    expect(openedPublished._meta.swag.state.publishReceipt).toMatchObject({
      verified: true,
      collectionName: 'New Year Collection 2027',
      shopName: 'Christmas Store',
      publishedProductCount: 1,
    });

    // Legacy publish bypass still blocked for conversational drafts before confirmation
    expect((await Collection.findOne({ _id: collectionId, tenantId: tenant._id })).status).toBe('ready');
    expect((await Shop.findOne({ _id: shop._id, tenantId: tenant._id })).activeListingKeys)
      .toContain(`${collectionId}:${product._id}`);
  });

  it('rejects cross-tenant stores and invalidates confirmation if manifest changes', async () => {
    const { reviewed, collectionId } = await reviewedDraft('Stale Manifest Collection');
    const storeCard = (await tool(STORE, nextArgs(reviewed)))._meta.swag;
    const otherTenant = await makeTenant({ slug: 'foreign-tenant-p4' });
    const foreignShop = await Shop.create({ tenantId: otherTenant._id, name: 'Foreign Store', slug: 'foreign-p4', status: 'live' });

    await expect(action(storeCard, 'selectStore', { collectionId, shopId: String(foreignShop._id) }))
      .rejects.toMatchObject({ status: 404 });

    // External publish bypass is still rejected
    await expect(prepareCollectionPublish({
      tenantId: tenant._id, actorUserId: user.user._id,
      input: { collectionId, shopId: String(shop._id) },
    })).rejects.toMatchObject({ code: 'WORKFLOW_STEP' });

    const selected = await action(storeCard, 'selectStore', { collectionId, shopId: String(shop._id) });
    const reviewCard = (await tool(PUBLISH_REVIEW, nextArgs(selected)))._meta.swag;
    const prepared = await action(reviewCard, 'reviewPublish', { collectionId, shopId: String(shop._id) });
    const confirmCard = (await tool(PUBLISH_CONFIRM, nextArgs(prepared)))._meta.swag;

    // Mutate collection manifest after review -> confirmation must be rejected as stale
    await Collection.updateOne({ _id: collectionId, tenantId: tenant._id }, { $set: { name: 'Renamed After Review' } });
    const staleResult = await cardAction(confirmCard, 'confirmPublish', {
      collectionId,
      shopId: String(shop._id),
      manifestHash: confirmCard.state.publishReview.manifestHash,
    });
    expect(staleResult.isError).toBeUndefined();
    expect(staleResult.structuredContent).toMatchObject({ success: false, code: 'CONFIRMATION_STALE' });
    expect((await Collection.findOne({ _id: collectionId, tenantId: tenant._id })).status).toBe('draft');
  });

  it('recovers safely when already published (retry after lost response) without duplicate publish', async () => {
    const { reviewed, collectionId } = await reviewedDraft('Idempotent Publish');
    const storeCard = (await tool(STORE, nextArgs(reviewed)))._meta.swag;
    const selected = await action(storeCard, 'selectStore', { collectionId, shopId: String(shop._id) });
    const reviewCard = (await tool(PUBLISH_REVIEW, nextArgs(selected)))._meta.swag;
    const prepared = await action(reviewCard, 'reviewPublish', { collectionId, shopId: String(shop._id) });
    const confirmCard = (await tool(PUBLISH_CONFIRM, nextArgs(prepared)))._meta.swag;

    // Simulate backend publish having completed before response reached the client
    await Collection.updateOne({ _id: collectionId, tenantId: tenant._id }, {
      $set: { status: 'ready', shopId: shop._id, shopIds: [shop._id] },
    });
    await Shop.updateOne({ _id: shop._id, tenantId: tenant._id }, {
      $addToSet: { activeListingKeys: `${collectionId}:${product._id}` },
    });

    const recovered = await action(confirmCard, 'confirmPublish', {
      collectionId,
      shopId: String(shop._id),
    });
    expect(recovered.nextCard.step).toBe('published');
    expect(recovered.result.verified).toBe(true);
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(1);
  });

  it('resumes an expired workflow by unambiguous name and handles ambiguous lookups safely', async () => {
    const { reviewed: first, collectionId: firstId } = await reviewedDraft('Summer Swag');
    await McpSwagWorkflow.updateOne(
      { tenantId: tenant._id, 'conversation.reference': first.reference },
      { $set: { 'conversation.expiresAt': new Date(0) } },
    );

    // Expired reference is rejected by direct read
    await expect(readSwagConversation(ctx, { reference: first.reference, cardId: first.card.id }))
      .rejects.toMatchObject({ code: 'WORKFLOW_UNAVAILABLE' });

    // Resume by unambiguous name succeeds without creating another draft
    const resumed = await tool(RESUME, { name: 'Summer Swag' });
    expect(resumed.structuredContent.resumed).toBe(true);
    expect(resumed._meta.swag.card.step).toBe('store');
    expect(resumed._meta.swag.state.collectionId).toBe(firstId);
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(1);

    // Create a second workflow -> omitting name is ambiguous and returns recoverable outcome
    await reviewedDraft('Winter Swag');
    const ambiguous = await tool(RESUME, {});
    expect(ambiguous.isError).toBeUndefined();
    expect(ambiguous.structuredContent).toMatchObject({
      success: false,
      code: 'WORKFLOW_AMBIGUOUS',
    });
    expect(ambiguous.structuredContent.matches.length).toBe(2);
  });
});
