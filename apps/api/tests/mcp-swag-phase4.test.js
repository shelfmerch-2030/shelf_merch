import { Window } from 'happy-dom';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CatalogProduct } from '../src/modules/catalog/catalogProduct.model.js';
import { Category } from '../src/modules/catalog/category.model.js';
import { Collection } from '../src/modules/collections/collection.model.js';
import { Shop } from '../src/modules/shops/shop.model.js';
import * as swagRenderer from '../src/modules/copilot/swagRenderer.service.js';
import { AuditLog } from '../src/modules/auditLogs/auditLog.model.js';
import { McpSwagWorkflow } from '../src/modules/mcp/mcpSwagWorkflow.model.js';
import { McpWriteConfirmation } from '../src/modules/mcp/mcpWriteConfirmation.model.js';
import { uploadResourceDomains } from '../src/modules/mcp/chatFileUploadApp.js';
import { registerSwagConversationTools } from '../src/modules/mcp/swagConversationTools.js';
import {
  PREVIOUS_SWAG_PUBLISH_REVIEW_URI, PREVIOUS_SWAG_PUBLISHED_URI, SWAG_PUBLISHED_LEGACY_URIS, SWAG_PUBLISHED_URI, SWAG_PUBLISH_CONFIRM_URI,
  SWAG_PUBLISH_REVIEW_URI, SWAG_STORE_URI,
} from '../src/modules/mcp/swagPhase4App.js';
import { executeCollectionPublish, prepareCollectionPublish } from '../src/modules/mcp/shopsCollectionWrite.js';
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
const windows = [];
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
  const categorized = (await cardAction(named, 'setCategories', { categories: [category] }))._meta.swagResult;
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
    const designed = await action(verified, 'applyArtwork', input);
    const reviewed = await action(designed, 'reviewMockups', { collectionId });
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
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.abort();
});

async function waitFor(match) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (match()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('The card did not reach its expected state.');
}

async function mountReview(uri, toolResult) {
  const win = new Window({ url: 'https://chatgpt.com/swag' });
  windows.push(win);
  const calls = [];
  const host = {
    postMessage(data) {
      if (!data.id) return;
      void (async () => {
        let result = {};
        if (data.method === 'tools/call') {
          calls.push({ name: data.params.name, args: data.params.arguments });
          result = await tool(data.params.name, data.params.arguments);
        }
        if (data.method === 'ui/initialize') result = { hostContext: { theme: 'dark' } };
        const event = new win.MessageEvent('message', { data: { jsonrpc: '2.0', id: data.id, result } });
        Object.defineProperty(event, 'source', { value: host });
        win.dispatchEvent(event);
      })();
    },
  };
  Object.defineProperty(win, 'parent', { configurable: true, value: host });
  win.openai = { toolResponseMetadata: toolResult._meta, setWidgetState: () => {} };
  const resource = await resources.get(uri).read();
  win.document.write(resource.contents[0].text);
  win.eval(win.document.querySelector('script').textContent);
  return { win, calls, resource };
}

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
    expect(SWAG_PUBLISHED_URI).toBe('ui://shelfmerch/swag-published-v4.html');
    expect(resources.has(PREVIOUS_SWAG_PUBLISHED_URI)).toBe(true);
    expect(SWAG_PUBLISHED_LEGACY_URIS.every(uri => resources.has(uri))).toBe(true);
    expect(tools.has(RESUME)).toBe(true);
  });

  it('renders the published receipt as a ChatGPT success card and keeps legacy published URIs readable', async () => {
    const html = (await resources.get(SWAG_PUBLISHED_URI).read()).contents[0].text;
    expect(html).toContain('card-heading');
    expect(html).toContain('published-card');
    expect(html).toContain('html,body{height:auto;min-height:0}');
    expect(html).toContain('Published successfully');
    expect((await resources.get(PREVIOUS_SWAG_PUBLISHED_URI).read()).contents[0].text).toContain('published-card');
    expect((await resources.get(SWAG_PUBLISHED_LEGACY_URIS[0]).read()).contents[0].text).toContain('Collection published');

    const { reviewed, collectionId } = await reviewedDraft('Receipt Design Collection');
    const storeCard = (await tool(STORE, nextArgs(reviewed)))._meta.swag;
    const selected = await action(storeCard, 'selectStore', { collectionId, shopId: String(shop._id) });
    const prepared = await action(selected, 'reviewPublish', { collectionId, shopId: String(shop._id) });
    const confirmed = await action(prepared, 'confirmPublish', {
      collectionId, shopId: String(shop._id), manifestHash: prepared.state.publishReview.manifestHash,
    });
    const openedPublished = await tool(PUBLISHED, nextArgs(confirmed));
    const { win } = await mountReview(SWAG_PUBLISHED_URI, openedPublished);
    await waitFor(() => win.document.getElementById('subtitle')?.textContent === 'Published successfully');
    expect(win.document.getElementById('title').textContent).toBe('Collection published');
    expect(win.document.getElementById('heading').classList.contains('is-success')).toBe(true);
    expect(win.document.getElementById('details').textContent).toContain('Receipt Design Collection');
    expect(win.document.getElementById('details').textContent).toContain('Christmas Store');
    expect(win.document.querySelector('#details .sm-status')?.textContent).toBe('Published');
    expect(win.document.querySelector('#details a')?.href).toMatch(/^https?:\/\//);
    expect(win.document.getElementById('primary').hidden).toBe(true);
  });

  it('completes mockup review -> store -> final review -> explicit confirm -> verified published receipt', async () => {
    const { reviewed, collectionId } = await reviewedDraft();
    expect(reviewed.nextCard.step).toBe('publish');

    const openedStore = await tool(STORE, nextArgs(reviewed));
    expect(openedStore.structuredContent.reply).toContain('destination store');
    const storeCard = openedStore._meta.swag;
    expect(storeCard.card.step).toBe('publish');
    expect(storeCard.state.stores).toEqual([
      expect.objectContaining({ id: String(shop._id), name: 'Christmas Store' }),
    ]);

    const selected = await action(storeCard, 'selectStore', { collectionId, shopId: String(shop._id) });
    expect(selected.card.completed).toBe(false);
    expect(selected.card.step).toBe('publish');
    expect(selected.state.publishReview).toMatchObject({
      collectionName: 'New Year Collection 2027',
      storeName: 'Christmas Store',
      totalProducts: 1,
      missingMockups: 0,
      readyToPublish: true,
    });
    expect((await Collection.findOne({ _id: collectionId, tenantId: tenant._id })).status).toBe('draft');

    const prepared = await action(selected, 'reviewPublish', { collectionId, shopId: String(shop._id) });
    expect(prepared.card.completed).toBe(false);
    expect(prepared.card.step).toBe('publish');
    expect((await Collection.findOne({ _id: collectionId, tenantId: tenant._id })).status).toBe('draft');

    const confirmed = await action(prepared, 'confirmPublish', {
      collectionId,
      shopId: String(shop._id),
      manifestHash: prepared.state.publishReview.manifestHash,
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
    const prepared = await action(selected, 'reviewPublish', { collectionId, shopId: String(shop._id) });

    // Mutate collection manifest after review -> confirmation must be rejected as stale
    await Collection.updateOne({ _id: collectionId, tenantId: tenant._id }, { $set: { name: 'Renamed After Review' } });
    const staleResult = await cardAction(prepared, 'confirmPublish', {
      collectionId,
      shopId: String(shop._id),
      manifestHash: prepared.state.publishReview.manifestHash,
    });
    expect(staleResult.isError).toBeUndefined();
    expect(staleResult.structuredContent).toMatchObject({ success: false, code: 'CONFIRMATION_STALE' });
    expect((await Collection.findOne({ _id: collectionId, tenantId: tenant._id })).status).toBe('draft');
  });

  it('recovers safely when already published (retry after lost response) without duplicate publish', async () => {
    const { reviewed, collectionId } = await reviewedDraft('Idempotent Publish');
    const storeCard = (await tool(STORE, nextArgs(reviewed)))._meta.swag;
    const selected = await action(storeCard, 'selectStore', { collectionId, shopId: String(shop._id) });
    const prepared = await action(selected, 'reviewPublish', { collectionId, shopId: String(shop._id) });

    // Simulate backend publish having completed before response reached the client
    await Collection.updateOne({ _id: collectionId, tenantId: tenant._id }, {
      $set: { status: 'ready', shopId: shop._id, shopIds: [shop._id] },
    });
    await Shop.updateOne({ _id: shop._id, tenantId: tenant._id }, {
      $addToSet: { activeListingKeys: `${collectionId}:${product._id}` },
    });

    const recovered = await action(prepared, 'confirmPublish', {
      collectionId,
      shopId: String(shop._id),
    });
    expect(recovered.nextCard.step).toBe('published');
    expect(recovered.result.verified).toBe(true);
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(1);
  });

  it('isolates the active publish operation from other admins, direct calls, and repeated card requests', async () => {
    const { reviewed, collectionId } = await reviewedDraft('Concurrent Publication');
    const input = { collectionId, shopId: String(shop._id) };
    const storeCard = (await tool(STORE, nextArgs(reviewed)))._meta.swag;
    const selected = await action(storeCard, 'selectStore', input);
    const prepared = await action(selected, 'reviewPublish', input);
    const filter = { tenantId: tenant._id, 'conversation.draftId': collectionId };
    const workflow = await McpSwagWorkflow.findOne(filter).lean();
    const { confirmationId, idempotencyKey } = workflow.conversation.publishAttempt;
    const otherAdmin = await makeUser(tenant, 'company_admin', 'tenant');
    const otherCtx = caller(tenant._id, otherAdmin.user._id);
    const direct = { tenantId: tenant._id, actorUserId: user.user._id, input, confirmationId, idempotencyKey };

    // Hold the legitimate request after its workflow lease is saved but before
    // the underlying confirmation is consumed. Competing calls see the same DB state.
    let reachedConsume;
    const consuming = new Promise(resolve => { reachedConsume = resolve; });
    let releaseConsume;
    const released = new Promise(resolve => { releaseConsume = resolve; });
    const updateConfirmation = McpWriteConfirmation.findOneAndUpdate.bind(McpWriteConfirmation);
    const spy = vi.spyOn(McpWriteConfirmation, 'findOneAndUpdate').mockImplementation(async (...args) => {
      if (args[0].confirmationId === confirmationId && args[1].$set?.status === 'consumed') {
        reachedConsume();
        await released;
      }
      return updateConfirmation(...args);
    });
    const confirmed = action(prepared, 'confirmPublish', input);
    try {
      await Promise.race([consuming, confirmed]);
      const claimed = await McpSwagWorkflow.findOne(filter).lean();
      expect(claimed.conversation.operation.action).toBe('confirmPublish');
      const workflowPublish = { workflowId: claimed._id, revision: claimed.__v };

      await expect(prepareCollectionPublish({ ...direct, actorUserId: otherAdmin.user._id }))
        .rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
      await expect(executeCollectionPublish(direct)).rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
      await expect(executeCollectionPublish({ ...direct, workflowPublish, actorUserId: otherAdmin.user._id }))
        .rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
      await expect(executeCollectionPublish({ ...direct, workflowPublish, idempotencyKey: 'unrelated-publish-key' }))
        .rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
      await expect(executeCollectionPublish({ ...direct, workflowPublish, confirmationId: 'unrelated-confirmation-id' }))
        .rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
      await expect(executeCollectionPublish({ ...direct, workflowPublish: { ...workflowPublish, workflowId: shop._id } }))
        .rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
      await expect(executeCollectionPublish({ ...direct, workflowPublish: { ...workflowPublish, revision: workflow.__v } }))
        .rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
      await expect(action(prepared, 'confirmPublish', input)).rejects.toMatchObject({ code: 'CARD_BUSY' });
      await expect(submitSwagConversationAction(otherCtx, submission(prepared, 'confirmPublish', input)))
        .rejects.toMatchObject({ code: 'WORKFLOW_UNAVAILABLE' });
      expect((await McpWriteConfirmation.findOne({ tenantId: tenant._id, confirmationId })).status).toBe('pending');
      expect((await Collection.findOne({ _id: collectionId, tenantId: tenant._id }).select('status'))?.status)
        .toBe('draft');
    } finally {
      releaseConsume();
      await confirmed.finally(() => spy.mockRestore());
    }
    expect((await confirmed).result.verified).toBe(true);
    expect(await AuditLog.countDocuments({ tenantId: tenant._id, action: 'collection.publish' })).toBe(1);
    await expect(executeCollectionPublish(direct)).rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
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
    expect(resumed._meta.swag.card.step).toBe('publish');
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

  it('configures approved image CSP origins on Final Review and renders loading, loaded, error, retry, and missing states safely', async () => {
    // CSP resourceDomains match approved origins with no wildcards, and legacy v1 URI remains registered
    expect(resources.has(SWAG_PUBLISH_REVIEW_URI)).toBe(true);
    expect(resources.has(PREVIOUS_SWAG_PUBLISH_REVIEW_URI)).toBe(true);
    const reviewResource = await resources.get(SWAG_PUBLISH_REVIEW_URI).read();
    const domains = reviewResource.contents[0]._meta.ui.csp.resourceDomains;
    expect(domains).toEqual(uploadResourceDomains());
    expect(domains.some(origin => origin.includes('*'))).toBe(false);

    const { reviewed, collectionId } = await reviewedDraft('Mockup Preview Check');
    const storeCard = (await tool(STORE, nextArgs(reviewed)))._meta.swag;
    const selected = await action(storeCard, 'selectStore', { collectionId, shopId: String(shop._id) });
    const openedReview = { _meta: { swag: selected }, structuredContent: { reply: '' } };
    const productState = openedReview._meta.swag.state.products[0];
    expect(productState.mockupUrl).toMatch(/^https?:\/\//);
    expect(productState.variant).toMatchObject({ color: 'Black', size: 'M' });
    expect(productState.placement).toMatchObject({ area: 'front' });

    const { win, calls } = await mountReview(SWAG_PUBLISH_REVIEW_URI, openedReview);
    await waitFor(() => !win.document.getElementById('primary')?.disabled && Boolean(win.document.querySelector('.product img')));
    const cardEl = win.document.querySelector('.product');
    const imgEl = cardEl.querySelector('img');
    const badgeEl = cardEl.querySelector('.badge');
    const retryBtn = cardEl.querySelector('.retry-preview');

    // Uses exact saved mockupUrl and starts in loading state
    expect(imgEl.src).toBe(productState.mockupUrl);
    expect(cardEl.textContent).toContain('Black · M');
    expect(cardEl.textContent).toContain('Area: front');
    expect(badgeEl.dataset.state).toBe('loading');

    // Simulate image load error -> shows preview-error and Retry preview without publishing
    imgEl.dispatchEvent(new win.Event('error'));
    expect(badgeEl.dataset.state).toBe('preview-error');
    expect(badgeEl.textContent).toContain('couldn’t load');
    expect(retryBtn.hidden).toBe(false);

    // Clicking Retry preview calls read-only status, picks up updated mockupUrl, and loads cleanly without publishing
    const refreshedUrl = 'https://cdn.example.test/refreshed-mockup.png';
    await Collection.updateOne(
      { _id: collectionId, tenantId: tenant._id, 'productRefs.catalogProductId': product._id },
      { $set: { 'productRefs.$.mockupUrl': refreshedUrl } },
    );
    const statusCallsBefore = calls.filter(c => c.args.action === 'status').length;
    retryBtn.click();
    await waitFor(() => calls.filter(c => c.args.action === 'status').length > statusCallsBefore);
    await waitFor(() => win.document.querySelector('.product img')?.src === refreshedUrl);
    const retriedImg = win.document.querySelector('.product img');
    retriedImg.dispatchEvent(new win.Event('load'));
    expect(badgeEl.dataset.state).toBe('completed');
    expect(badgeEl.textContent).toBe('Mockup ready');
    expect(retriedImg.hidden).toBe(false);
    expect(calls.some(c => c.args.action === 'confirmPublish')).toBe(false);
    expect((await Collection.findOne({ _id: collectionId, tenantId: tenant._id })).status).toBe('draft');

    // Missing customization displays distinctly and disables Continue to publish confirmation
    await Collection.updateOne(
      { _id: collectionId, tenantId: tenant._id, 'productRefs.catalogProductId': product._id },
      { $set: { 'productRefs.$.mockupUrl': '' } },
    );
    const missingStatus = await readSwagConversation(ctx, { reference: openedReview._meta.swag.reference, cardId: openedReview._meta.swag.card.id });
    expect(missingStatus.state.products[0].designed).toBe(false);
    expect(missingStatus.state.products[0].mockupStatus).toBe('missing');
    expect(missingStatus.state.publishReview.readyToPublish).toBe(false);
  });
});
