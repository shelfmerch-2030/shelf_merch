import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CatalogProduct } from '../src/modules/catalog/catalogProduct.model.js';
import { Category } from '../src/modules/catalog/category.model.js';
import { Collection } from '../src/modules/collections/collection.model.js';
import { Shop } from '../src/modules/shops/shop.model.js';
import * as swagRenderer from '../src/modules/copilot/swagRenderer.service.js';
import {
  confirmPickerDraftForCaller, prepareCollectionProductPicker, requireSavedSwagPickerForCaller, stagePickerSelectionForCaller,
} from '../src/modules/mcp/collectionPicker.js';
import { McpCollectionPickerTicket } from '../src/modules/mcp/mcpCollectionPickerTicket.model.js';
import { McpShopAssetTicket } from '../src/modules/mcp/mcpShopAssetTicket.model.js';
import { McpSwagWorkflow } from '../src/modules/mcp/mcpSwagWorkflow.model.js';
import { prepareProductArtworkUpload } from '../src/modules/mcp/productArtworkWrite.js';
import { storeChatArtwork } from '../src/modules/mcp/shopsAssetUpload.js';
import { prepareCollectionPublish } from '../src/modules/mcp/shopsCollectionWrite.js';
import {
  continueSwagWorkflowForCaller, getSwagWorkflowForCaller, openSwagConversationCard, readSwagConversation,
  startSwagConversation, submitSwagConversationAction,
  uploadSwagConversationArtwork,
} from '../src/modules/mcp/swagWorkflow.js';
import { png } from './fixtures/swagArtwork.js';
import { makeTenant, makeUser } from './helpers.js';
import { clearTestDb, connectTestDb, disconnectTestDb } from './setup.js';

const category = 'Phase One Apparel';
const scopes = ['shops:publish', 'shops:write'];
let tenant;
let user;
let ctx;
let product;

function context(workspace, account, granted = scopes) {
  return { authInfo: { scopes: granted, extra: { tenantId: workspace._id, userId: account.user._id } } };
}

function submission(state, action, input) {
  return { reference: state.reference, cardId: state.card.id, revision: state.card.revision, action, input };
}

function action(state, name, input) {
  return submitSwagConversationAction(ctx, submission(state, name, input));
}

function claim(state) {
  return openSwagConversationCard(ctx, { reference: state.reference, cardReference: state.nextCard.reference });
}

async function products(name) {
  const setup = await startSwagConversation(ctx);
  const named = await action(setup, 'setName', { name });
  return claim(await action(named, 'setCategories', { categories: [category] }));
}

async function stagedDraft(name) {
  const picker = await action(await products(name), 'preparePicker');
  return action(picker, 'stageSelection', { ticketId: picker.state.pickerTicketId, catalogProductIds: [String(product._id)] });
}

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(async () => {
  await clearTestDb();
  tenant = await makeTenant({ slug: 'swag-card-tenant' });
  user = await makeUser(tenant, 'company_admin', 'tenant');
  ctx = context(tenant, user);
  await Category.create({ name: category, slug: 'phase-one-apparel', status: 'active', depth: 0 });
  product = await CatalogProduct.create({ sku: 'PHASE-ONE-SKU', name: 'Test shirt', category, group: 'tee', basePriceInr: 700 });
});

describe('Swag Collection conversational backend', () => {
  it('routes two workflows on the same account exactly and leaves legacy discovery intact', async () => {
    await continueSwagWorkflowForCaller(ctx, { name: 'Legacy collection' });
    const firstNamed = await action(await startSwagConversation(ctx), 'setName', { name: 'First collection' });
    const secondNamed = await action(await startSwagConversation(ctx), 'setName', { name: 'Second collection' });
    const first = await action(firstNamed, 'setCategories', { categories: [category] });
    const second = await action(secondNamed, 'setCategories', { categories: [category] });
    expect((await readSwagConversation(ctx, first)).state.name).toBe('First collection');
    expect((await readSwagConversation(ctx, second)).state.name).toBe('Second collection');
    await expect(openSwagConversationCard(ctx, { reference: first.reference, cardReference: second.nextCard.reference }))
      .rejects.toMatchObject({ code: 'HANDOFF_UNAVAILABLE' });
    expect((await getSwagWorkflowForCaller(ctx)).known.name).toBe('Legacy collection');
  });

  it('checks tenant, user, scope, and current role independently of the reference', async () => {
    const state = await startSwagConversation(ctx);
    const otherTenant = await makeTenant({ slug: 'swag-card-other-tenant' });
    const otherUser = await makeUser(tenant, 'company_admin', 'tenant');
    const outsider = await makeUser(otherTenant, 'company_admin', 'tenant');
    const employee = await makeUser(tenant, 'entity_manager', 'tenant');
    for (const caller of [context(tenant, otherUser), context(otherTenant, outsider)]) {
      await expect(readSwagConversation(caller, state)).rejects.toMatchObject({ code: 'WORKFLOW_UNAVAILABLE' });
    }
    for (const caller of [context(tenant, user, ['shops:write']), context(tenant, employee)]) {
      await expect(readSwagConversation(caller, state)).rejects.toMatchObject({ status: 403 });
    }
  });

  it('rejects an invalid or expired workflow reference and permits explicit reopen after handoff expiry', async () => {
    const named = await action(await startSwagConversation(ctx), 'setName', { name: 'Expiring collection' });
    const state = await action(named, 'setCategories', { categories: [category] });
    await expect(readSwagConversation(ctx, { reference: 'sw_invalid' })).rejects.toMatchObject({ code: 'WORKFLOW_UNAVAILABLE' });
    await McpSwagWorkflow.updateOne({ tenantId: tenant._id, 'conversation.reference': state.reference }, {
      $set: { 'conversation.cards.1.referenceExpiresAt': new Date(0) },
    });
    await expect(claim(state)).rejects.toMatchObject({ code: 'HANDOFF_UNAVAILABLE' });
    const refreshed = await readSwagConversation(ctx, state);
    expect(refreshed.nextCard.reference).toBeUndefined();
    expect((await openSwagConversationCard(ctx, {
      reference: state.reference, cardId: refreshed.card.id, revision: refreshed.card.revision, reopen: true,
    })).card.step).toBe('products');
    await McpSwagWorkflow.updateOne({ tenantId: tenant._id, 'conversation.reference': state.reference }, {
      $set: { 'conversation.expiresAt': new Date(0) },
    });
    await expect(readSwagConversation(ctx, state)).rejects.toMatchObject({ code: 'WORKFLOW_UNAVAILABLE' });
  });

  it('claims a handoff once, restores completed summaries, and locks a replaced card', async () => {
    const setup = await startSwagConversation(ctx);
    const named = await action(setup, 'setName', { name: 'Locked setup' });
    const next = await action(named, 'setCategories', { categories: [category] });
    const claims = await Promise.allSettled([claim(next), claim(next)]);
    const opened = claims.find(item => item.status === 'fulfilled').value;
    expect(claims.filter(item => item.status === 'fulfilled')).toHaveLength(1);
    await expect(claim(next)).rejects.toMatchObject({ code: 'CARD_ALREADY_OPEN' });
    expect((await readSwagConversation(ctx, { reference: setup.reference, cardId: setup.card.id })).card)
      .toMatchObject({ completed: true, allowedActions: [], summary: { Collection: 'Locked setup' } });
    await expect(action(setup, 'setName', { name: 'Stale edit' })).rejects.toMatchObject({ code: 'STALE_CARD' });
    const reopened = await openSwagConversationCard(ctx, { reference: opened.reference, cardId: opened.card.id,
      revision: opened.card.revision, reopen: true });
    expect(reopened.card.id).not.toBe(opened.card.id);
    await expect(action(opened, 'preparePicker')).rejects.toMatchObject({ code: 'STALE_CARD' });
  });

  it('allows only one concurrent transition and rejects older revisions of the active card', async () => {
    const setup = await startSwagConversation(ctx);
    const outcomes = await Promise.allSettled(['First', 'Second'].map(name => action(setup, 'setName', { name })));
    expect(outcomes.filter(item => item.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.find(item => item.status === 'rejected').reason.code).toBe('STALE_CARD');
    const active = await products('Revision test');
    await action(active, 'preparePicker');
    await expect(action(active, 'preparePicker')).rejects.toMatchObject({ code: 'STALE_CARD' });
    expect((await readSwagConversation(ctx, active)).state.pickerTicketId).toBeTruthy();
  });

  it('binds picker tickets at issuance and rejects legacy writes to the bound ticket', async () => {
    const first = await action(await products('Picker first'), 'preparePicker');
    const second = await action(await products('Picker second'), 'preparePicker');
    const legacy = await prepareCollectionProductPicker({ tenantId: tenant._id, actorUserId: user.user._id,
      input: { name: 'Legacy picker', categories: [category], deferShop: true } });
    const selection = { catalogProductIds: [String(product._id)] };
    for (const ticketId of [second.state.pickerTicketId, legacy.ticketId]) {
      await expect(action(first, 'stageSelection', { ticketId, ...selection })).rejects.toMatchObject({ code: 'SWAG_RESOURCE_MISMATCH' });
    }
    const ticketId = first.state.pickerTicketId;
    await expect(stagePickerSelectionForCaller(ctx, { ticketId, ...selection })).rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
    await expect(confirmPickerDraftForCaller(ctx, { ticketId })).rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
    await expect(requireSavedSwagPickerForCaller(ctx, { ticketId })).rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(0);
  });

  it('requires explicit confirmation and saves exactly one draft across concurrent confirms', async () => {
    const staged = await stagedDraft('Single draft');
    const input = { ticketId: staged.state.pickerTicketId };
    const refreshed = await readSwagConversation(ctx, staged);
    expect(refreshed.state.picker).toEqual({ status: 'ready', selectedProductIds: [String(product._id)] });
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(0);
    const outcomes = await Promise.allSettled([action(staged, 'confirmDraft', input), action(staged, 'confirmDraft', input)]);
    expect(outcomes.filter(item => item.status === 'fulfilled')).toHaveLength(1);
    const saved = outcomes.find(item => item.status === 'fulfilled').value;
    expect(saved.nextCard.step).toBe('artwork');
    expect(saved.card.summary.Status).toBe('Draft saved');
    await expect(action(staged, 'confirmDraft', input)).rejects.toMatchObject({ code: 'STALE_CARD' });
    const [draft] = await Collection.find({ tenantId: tenant._id });
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(1);
    expect(draft).toMatchObject({ status: 'draft', shopId: null });
    expect(saved.state.collectionId).toBe(String(draft._id));
  });

  it('never adopts another workflow draft with the same name and manifest', async () => {
    const first = await stagedDraft('Same manifest');
    const second = await stagedDraft('Same manifest');
    await action(first, 'confirmDraft', { ticketId: first.state.pickerTicketId });
    await expect(action(second, 'confirmDraft', { ticketId: second.state.pickerTicketId }))
      .rejects.toMatchObject({ code: 'COLLECTION_EXISTS' });
    const refreshed = await readSwagConversation(ctx, second);
    expect(refreshed.state.collectionId).toBe('');
    expect(refreshed.card.processing).toBe(false);
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(1);
  });

  it('recovers a committed draft after a lost workflow save even after its picker ticket expires', async () => {
    const staged = await stagedDraft('Interrupted draft');
    const input = { ticketId: staged.state.pickerTicketId };
    const saved = await action(staged, 'confirmDraft', input);
    // Restore the exact workflow checkpoint left at the time of the protected write.
    await McpSwagWorkflow.updateOne({ tenantId: tenant._id, 'conversation.reference': staged.reference }, {
      $set: { collectionId: null, 'conversation.operation': { action: 'confirmDraft', retryAfter: new Date(0),
        fingerprint: createHash('sha256').update(JSON.stringify(input)).digest('hex') } },
      $pop: { 'conversation.cards': 1 },
    });
    await McpCollectionPickerTicket.deleteOne({ tenantId: tenant._id, ticketId: input.ticketId });
    expect((await readSwagConversation(ctx, staged)).state.collectionId).toBe('');
    const recovered = await action(staged, 'confirmDraft', input);
    expect(recovered.state.collectionId).toBe(saved.state.collectionId);
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(1);
  });

  it('requires the assigned draft and artwork ticket, and blocks legacy publish and upload bypasses', async () => {
    const staged = await stagedDraft('Artwork binding');
    const artwork = await claim(await action(staged, 'confirmDraft', { ticketId: staged.state.pickerTicketId }));
    const collectionId = artwork.state.collectionId;
    const tenantId = tenant._id;
    const actorUserId = user.user._id;
    const shop = await Shop.create({ tenantId, name: 'Swag destination', slug: 'swag-destination', status: 'live' });
    const looseArtwork = await prepareProductArtworkUpload({ tenantId, actorUserId, input: {} });
    await expect(action(artwork, 'prepareArtwork', { collectionId: String(shop._id) })).rejects.toMatchObject({ code: 'SWAG_RESOURCE_MISMATCH' });
    await expect(prepareProductArtworkUpload({ tenantId, actorUserId, input: {}, draftCollectionId: collectionId }))
      .rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
    const assigned = await action(artwork, 'prepareArtwork', { collectionId });
    const artworkTicketId = assigned.state.artworkTicketId;
    expect(await McpShopAssetTicket.exists({ tenantId, userId: actorUserId, ticketId: artworkTicketId, draftCollectionId: collectionId })).toBeTruthy();
    await expect(action(assigned, 'verifyArtwork', { collectionId, artworkTicketId: looseArtwork.ticketId }))
      .rejects.toMatchObject({ code: 'SWAG_RESOURCE_MISMATCH' });
    await expect(action(assigned, 'verifyArtwork', { collectionId, artworkTicketId })).rejects.toMatchObject({ code: 'ASSET_REQUIRED' });
    await expect(storeChatArtwork({ tenantId, actorUserId, ticketId: artworkTicketId })).rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
    await expect(continueSwagWorkflowForCaller(ctx, { collectionId })).rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
    await expect(prepareCollectionPublish({ tenantId, actorUserId, input: { collectionId, shopId: String(shop._id) } }))
      .rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
    expect((await Collection.findOne({ tenantId, _id: collectionId })).status).toBe('draft');
  });

  it('uses the existing artwork validator and mockup service, then binds an authorized destination without publishing', async () => {
    const staged = await stagedDraft('Artwork and destination');
    const artwork = await claim(await action(staged, 'confirmDraft', { ticketId: staged.state.pickerTicketId }));
    const { collectionId } = artwork.state;
    const assigned = await action(artwork, 'prepareArtwork', { collectionId });
    const input = { collectionId, artworkTicketId: assigned.state.artworkTicketId };
    const upload = { ...submission(assigned), ...input };
    const buffer = png(8, 8, [20, 40, 70, 255]);
    await expect(uploadSwagConversationArtwork(ctx, upload, async () => ({ buffer: Buffer.from('invalid'),
      originalname: 'fake.png', mimetype: 'image/png' }))).rejects.toBeDefined();
    const stored = await uploadSwagConversationArtwork(ctx, upload, async () => ({ buffer, originalname: 'logo.png', mimetype: 'image/png' }));
    expect(stored.status).toBe('ready');
    await CatalogProduct.updateOne({ _id: product._id }, { $set: { baseImageUrl: stored.assetUrl,
      physicalDimensions: { width: 20, height: 24, length: 18 },
      printAreas: [{ key: 'front', label: 'Front', xIn: 7, yIn: 6, widthIn: 6, heightIn: 6, dpi: 300, methods: ['dtf'] }],
      variants: [{ sku: 'PHASE-ONE-NAVY-M', color: 'Navy', size: 'M', enabled: true }],
    } });
    const rendererReady = vi.spyOn(swagRenderer, 'rendererConfigured').mockReturnValue(true);
    const render = vi.spyOn(swagRenderer, 'withSwagRenderer').mockImplementation(run => run({
      version: 'test-renderer', evaluate: async () => ({ dataUrl: `data:image/png;base64,${buffer.toString('base64')}` }),
    }));
    try {
      const verified = await action(assigned, 'verifyArtwork', input);
      expect(verified.card.step).toBe('artwork');
      const designed = await action(verified, 'applyArtwork', input);
      expect(designed.state.lastError).toBe('');
      const publish = await claim(await action(designed, 'reviewMockups', { collectionId }));
      const otherTenant = await makeTenant({ slug: 'swag-store-other-tenant' });
      const foreign = await Shop.create({ tenantId: otherTenant._id, name: 'Foreign', slug: 'foreign', status: 'live' });
      const destination = await Shop.create({ tenantId: tenant._id, name: 'Destination', slug: 'destination', status: 'live' });
      await expect(action(publish, 'selectStore', { collectionId, shopId: String(foreign._id) })).rejects.toMatchObject({ status: 404 });
      const ready = await action(publish, 'selectStore', { collectionId, shopId: String(destination._id) });
      expect(ready.card.step).toBe('publish');
      expect(ready.state.shopId).toBe(String(destination._id));
      await expect(action(ready, 'confirmPublish', { collectionId, shopId: ready.state.shopId })).rejects.toMatchObject({ code: 'CONFIRMATION_STALE' });
      const draft = await Collection.findOne({ tenantId: tenant._id, _id: collectionId });
      expect(draft.status).toBe('draft');
      expect(draft.productRefs[0].mockupUrl).toBeTruthy();
      expect(draft.shopId).toBeNull();
    } finally {
      rendererReady.mockRestore();
      render.mockRestore();
    }
  });

  it('returns to artwork with a fresh card when its exact ticket expires during customization', async () => {
    const staged = await stagedDraft('Expired artwork');
    const artwork = await claim(await action(staged, 'confirmDraft', { ticketId: staged.state.pickerTicketId }));
    const { collectionId } = artwork.state;
    const assigned = await action(artwork, 'prepareArtwork', { collectionId });
    const ticketId = assigned.state.artworkTicketId;
    const ticket = { tenantId: tenant._id, ticketId };
    await McpShopAssetTicket.updateOne(ticket, { $set: { status: 'ready', assetUrl: 'https://example.test/test-artwork.png' } });
    const verified = await action(assigned, 'verifyArtwork', { collectionId, artworkTicketId: ticketId });
    await McpShopAssetTicket.updateOne(ticket, { $set: { expiresAt: new Date(0) } });
    expect((await readSwagConversation(ctx, verified)).state.artwork.status).toBe('expired');
    await expect(action(verified, 'applyArtwork', { collectionId, artworkTicketId: ticketId }))
      .rejects.toMatchObject({ code: 'ASSET_REQUIRED' });
    const recovery = await action(verified, 'recoverArtwork', { collectionId, artworkTicketId: ticketId });
    expect(recovery.state).toMatchObject({ collectionId, artworkTicketId: '' });
    expect(recovery.card.step).toBe('artwork');
    expect(recovery.card.completed).toBe(false);
  });
});
