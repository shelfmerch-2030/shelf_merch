import { Window } from 'happy-dom';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { CatalogProduct } from '../src/modules/catalog/catalogProduct.model.js';
import { Category } from '../src/modules/catalog/category.model.js';
import { Collection } from '../src/modules/collections/collection.model.js';
import { Shop } from '../src/modules/shops/shop.model.js';
import * as swagRenderer from '../src/modules/copilot/swagRenderer.service.js';
import { McpShopAssetTicket } from '../src/modules/mcp/mcpShopAssetTicket.model.js';
import { McpSwagWorkflow } from '../src/modules/mcp/mcpSwagWorkflow.model.js';
import { SWAG_PICKER_URI } from '../src/modules/mcp/collectionPickerApp.js';
import * as chatFileUpload from '../src/modules/mcp/chatFileUpload.js';
import { registerSwagConversationTools } from '../src/modules/mcp/swagConversationTools.js';
import { PREVIOUS_SWAG_CUSTOMIZE_URI, PREVIOUS_SWAG_REVIEW_URI, SWAG_ARTWORK_URI, SWAG_CUSTOMIZE_URI, SWAG_REVIEW_URI } from '../src/modules/mcp/swagPhase3App.js';
import { uploadResourceDomains } from '../src/modules/mcp/chatFileUploadApp.js';
import { prepareCollectionPublish } from '../src/modules/mcp/shopsCollectionWrite.js';
import { prepareProductArtworkUpload } from '../src/modules/mcp/productArtworkWrite.js';
import {
  continueSwagWorkflowForCaller, openSwagConversationCard, readSwagConversation,
  startSwagConversation, submitSwagConversationAction, uploadSwagConversationArtwork,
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
const ACTION = 'collections_swag_card_action';
const STORE = 'collections_swag_store_artwork';
const tools = new Map();
const resources = new Map();
const windows = [];
const category = 'Phase Three Apparel';
let tenant;
let user;
let ctx;
let product;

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

function claim(state) {
  return openSwagConversationCard(ctx, { reference: state.reference, cardReference: state.nextCard.reference });
}

async function waitFor(match, attempts = 100) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (match()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('The card did not reach its expected state.');
}

async function mount(uri, toolResult, { failHandoff = false, alias = true, uploadBridge, failVerification = false } = {}) {
  const win = new Window({ url: 'https://chatgpt.com/swag' });
  windows.push(win);
  const messages = [];
  const contexts = [];
  const calls = [];
  let failed = false;
  function send(prompt) {
    messages.push(prompt);
    if (failHandoff && !failed) {
      failed = true;
      return { isError: true };
    }
    return {};
  }
  const host = {
    postMessage(data) {
      if (!data.id) return;
      void (async () => {
        let result = {};
        if (data.method === 'tools/call') {
          const args = data.params.arguments;
          calls.push({ name: data.params.name, args });
          if (args.action === 'verifyArtwork' && failVerification) {
            failVerification = false;
            result = { isError: true, content: [{ type: 'text', text: 'Try verifying again.' }] };
          } else result = await tool(data.params.name, args);
        }
        if (data.method === 'ui/initialize') result = { hostContext: { theme: 'dark' } };
        if (data.method === 'ui/update-model-context') contexts.push(data.params.structuredContent.swagCollection);
        if (data.method === 'ui/message') result = send(data.params.content[0].text);
        const event = new win.MessageEvent('message', { data: { jsonrpc: '2.0', id: data.id, result } });
        Object.defineProperty(event, 'source', { value: host });
        win.dispatchEvent(event);
      })();
    },
  };
  Object.defineProperty(win, 'parent', { configurable: true, value: host });
  win.openai = {
    ...uploadBridge,
    toolResponseMetadata: toolResult._meta,
    setWidgetState: state => { win.openai.widgetState = state; },
    ...(alias && { sendFollowUpMessage: async ({ prompt }) => send(prompt) }),
  };
  const resource = await resources.get(uri).read();
  win.document.write(resource.contents[0].text);
  win.eval(win.document.querySelector('script').textContent);
  return { win, by: id => win.document.getElementById(id), messages, contexts, calls };
}

async function stagedDraft(name = 'Phase three kit') {
  const setup = (await tool(SETUP, { name }))._meta.swag;
  const named = (await cardAction(setup, 'setName', { name }))._meta.swagResult;
  const categorized = (await cardAction(named, 'setCategories', { categories: [category] }))._meta.swagResult;
  const products = (await tool(PICKER, nextArgs(categorized)))._meta.swag;
  const prepared = (await cardAction(products, 'preparePicker'))._meta.swagResult;
  return (await cardAction(prepared, 'stageSelection', {
    ticketId: prepared.state.pickerTicketId, catalogProductIds: [String(product._id)],
  }))._meta.swagResult;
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
beforeEach(async () => {
  await clearTestDb();
  tenant = await makeTenant({ slug: 'phase-three-swag' });
  user = await makeUser(tenant, 'company_admin', 'tenant');
  ctx = caller(tenant._id, user.user._id);
  await Category.create({ name: category, slug: 'phase-three-apparel', status: 'active', depth: 0 });
  product = await CatalogProduct.create({
    sku: 'PHASE-THREE-SKU', name: 'Phase shirt', category, group: 'tee', basePriceInr: 700,
    baseImageUrl: 'https://cdn.example.test/shirt.png',
    physicalDimensions: { width: 20, height: 24, length: 18 },
    printAreas: [{ key: 'front', label: 'Front', xIn: 7, yIn: 6, widthIn: 6, heightIn: 6, dpi: 300, methods: ['dtf'] }],
    variants: [{ sku: 'PHASE-THREE-NAVY-M', color: 'Navy', size: 'M', enabled: true }],
  });
});

describe('conversational swag Phase 3 artwork and mockups', () => {
  it('allows approved image origins in current and previous mockup widget resources', async () => {
    for (const uri of [SWAG_CUSTOMIZE_URI, PREVIOUS_SWAG_CUSTOMIZE_URI, SWAG_REVIEW_URI, PREVIOUS_SWAG_REVIEW_URI]) {
      const resource = await resources.get(uri).read();
      const [content] = resource.contents;
      expect(content.text).toContain('Upload artwork');
      expect(content.text).toContain('Confirm mockups');
      expect(content._meta.ui.csp.resourceDomains).toEqual(uploadResourceDomains());
    }
  });

  it('advertises artwork, customize, and review cards without a publish opener', () => {
    expect(tools.get(ARTWORK).spec._meta.ui.resourceUri).toBe(SWAG_ARTWORK_URI);
    expect(SWAG_ARTWORK_URI).toBe('ui://shelfmerch/swag-artwork-v5.html');
    expect(tools.get(CUSTOMIZE).spec._meta.ui.resourceUri).toBe(SWAG_CUSTOMIZE_URI);
    expect(tools.get(REVIEW).spec._meta.ui.resourceUri).toBe(SWAG_REVIEW_URI);
    expect(tools.get(PICKER).spec._meta.ui.resourceUri).toBe(SWAG_PICKER_URI);
    expect(tools.has(STORE)).toBe(true);
    expect(tools.has('collections_open_swag_store')).toBe(true);
    expect(tools.has('collections_open_swag_publish_review')).toBe(true);
    expect(tools.has('collections_open_swag_publish_confirm')).toBe(true);
    expect(tools.has('collections_open_swag_published')).toBe(true);
  });

  it('hands draft confirmation to artwork without creating another draft', async () => {
    const staged = await stagedDraft();
    const saved = await action(staged, 'confirmDraft', { ticketId: staged.state.pickerTicketId });
    expect(saved.card.completed).toBe(true);
    expect(saved.nextCard.step).toBe('artwork');
    expect(saved.card.summary).toMatchObject({ Status: 'Draft saved' });
    expect(await Collection.countDocuments({ tenantId: tenant._id, status: 'draft' })).toBe(1);
    const opened = await tool(ARTWORK, nextArgs(saved));
    expect(opened.structuredContent.reply).toContain('Upload artwork');
    expect(opened._meta.swag.state.collectionId).toBe(saved.state.collectionId);
    expect((await tool(ARTWORK, nextArgs(saved))).isError).toBe(true);
    await expect(action(staged, 'confirmDraft', { ticketId: staged.state.pickerTicketId }))
      .rejects.toMatchObject({ code: 'STALE_CARD' });
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(1);
  });

  it('mounts the actual upload widget and recovers upload and verification failures without repeating a save', async () => {
    const staged = await stagedDraft('Artwork card retry');
    const saved = await action(staged, 'confirmDraft', { ticketId: staged.state.pickerTicketId });
    const opened = await tool(ARTWORK, nextArgs(saved));
    const file = { fileName: 'logo.png', mimeType: 'image/png', fileId: 'test-artwork' };
    const image = dpi => ({ buffer: png(8, 8, [20, 40, 70, 255], dpi), originalname: file.fileName, mimetype: file.mimeType });
    const download = vi.spyOn(chatFileUpload, 'downloadChatFile')
      .mockResolvedValueOnce(image(72)).mockResolvedValueOnce(image(600));
    const rendererReady = vi.spyOn(swagRenderer, 'rendererConfigured').mockReturnValue(true);
    const render = vi.spyOn(swagRenderer, 'withSwagRenderer').mockImplementation(run => run({
      version: 'test-renderer', evaluate: async () => ({ dataUrl: `data:image/png;base64,${png(8, 8, [20, 40, 70, 255]).toString('base64')}` }),
    }));
    try {
      const widget = await mount(SWAG_ARTWORK_URI, opened, { failVerification: true, uploadBridge: {
        selectFiles: async () => [file],
        getFileDownloadUrl: async () => ({ downloadUrl: 'https://files.oaiusercontent.com/artwork' }),
      } });
      const control = name => widget.by('upload').querySelector(`[data-upload="${name}"]`);
      await waitFor(() => !widget.by('upload').hidden && !control('choose').hidden);
      control('choose').click();
      await waitFor(() => !control('submit').disabled);
      expect(control('filename').textContent).toBe('logo.png');
      control('submit').click();
      await waitFor(() => control('status').textContent.includes('300 DPI') && !control('submit').disabled);
      expect(control('fallback').hidden).toBe(true);
      expect(widget.messages).toEqual([]);
      control('submit').click();
      await waitFor(() => widget.by('status').textContent === 'Try verifying again.');
      expect(control('next').hidden).toBe(true);
      widget.by('retry').click();
      await waitFor(() => widget.by('primary').textContent === 'Apply artwork' && !widget.by('primary').disabled);
      expect(widget.calls.some(call => call.args.action === 'applyArtwork')).toBe(false);
      expect(widget.by('status').textContent).not.toBe('Creating mockups…');
      const artworkTicketId = widget.calls.find(call => call.name === STORE).args.ticketId;
      const ticket = await McpShopAssetTicket.findOne({ tenantId: tenant._id, ticketId: artworkTicketId });
      await CatalogProduct.updateOne({ _id: product._id }, { $set: { baseImageUrl: ticket.assetUrl } });
      widget.by('primary').click();
      await waitFor(() => widget.calls.some(call => call.args.action === 'applyArtwork'));
      await waitFor(() => widget.by('primary').textContent === 'Confirm mockups' && widget.by('status').textContent !== 'Creating mockups…', 200);
      expect(widget.by('status').textContent).not.toBe('Creating mockups…');
      const preview = widget.by('products').querySelector('img');
      if (preview) preview.dispatchEvent(new widget.win.Event('load'));
      expect(widget.messages).toEqual([]);
      expect(widget.calls.filter(call => call.name === STORE)).toHaveLength(2);
      expect(download).toHaveBeenCalledTimes(2);
      const collectionId = saved.state.collectionId;
      expect(await McpShopAssetTicket.countDocuments({ tenantId: tenant._id, userId: user.user._id,
        draftCollectionId: collectionId, ticketId: artworkTicketId, status: { $in: ['ready', 'consumed'] } })).toBe(1);
      expect(widget.calls.some(call => call.args.action === 'applyArtwork')).toBe(true);
      const draft = await Collection.findOne({ tenantId: tenant._id, _id: collectionId });
      expect(draft).toMatchObject({ status: 'draft', shopId: null });
      expect(String(draft.productRefs[0].mockupUrl || '').trim()).not.toBe('');
    } finally {
      download.mockRestore();
      rendererReady.mockRestore();
      render.mockRestore();
    }
  });

  it('binds the exact draft and artwork ticket, rejecting foreign tickets and publish bypasses', async () => {
    const staged = await stagedDraft('Bound artwork');
    const artwork = await claim(await action(staged, 'confirmDraft', { ticketId: staged.state.pickerTicketId }));
    const collectionId = artwork.state.collectionId;
    const loose = await prepareProductArtworkUpload({ tenantId: tenant._id, actorUserId: user.user._id, input: {} });
    await expect(action(artwork, 'prepareArtwork', { collectionId: String((await Shop.create({
      tenantId: tenant._id, name: 'Other', slug: 'other', status: 'live',
    }))._id) })).rejects.toMatchObject({ code: 'SWAG_RESOURCE_MISMATCH' });
    const assigned = await action(artwork, 'prepareArtwork', { collectionId });
    expect(assigned.result.ticketId).toBe(assigned.state.artworkTicketId);
    await expect(action(assigned, 'verifyArtwork', { collectionId, artworkTicketId: loose.ticketId }))
      .rejects.toMatchObject({ code: 'SWAG_RESOURCE_MISMATCH' });
    await expect(prepareCollectionPublish({
      tenantId: tenant._id, actorUserId: user.user._id,
      input: { collectionId, shopId: String((await Shop.create({
        tenantId: tenant._id, name: 'Dest', slug: 'dest', status: 'live',
      }))._id) },
    })).rejects.toMatchObject({ code: 'WORKFLOW_STEP' });
    expect((await Collection.findOne({ _id: collectionId, tenantId: tenant._id })).status).toBe('draft');
  });

  it('uploads, customizes, and reviews mockups without publishing', async () => {
    const staged = await stagedDraft('Artwork apply');
    const artwork = await claim(await action(staged, 'confirmDraft', { ticketId: staged.state.pickerTicketId }));
    const { collectionId } = artwork.state;
    const assigned = await action(artwork, 'prepareArtwork', { collectionId });
    const input = { collectionId, artworkTicketId: assigned.state.artworkTicketId };
    const buffer = png(8, 8, [20, 40, 70, 255]);
    await expect(uploadSwagConversationArtwork(ctx, { ...submission(assigned), ...input }, async () => ({
      buffer: Buffer.from('not-png'), originalname: 'bad.png', mimetype: 'image/png',
    }))).rejects.toBeDefined();
    const stored = await uploadSwagConversationArtwork(ctx, { ...submission(assigned), ...input }, async () => ({
      buffer, originalname: 'logo.png', mimetype: 'image/png',
    }));
    expect(stored.status).toBe('ready');
    await CatalogProduct.updateOne({ _id: product._id }, { $set: { baseImageUrl: stored.assetUrl } });
    const rendererReady = vi.spyOn(swagRenderer, 'rendererConfigured').mockReturnValue(true);
    const render = vi.spyOn(swagRenderer, 'withSwagRenderer').mockImplementation(run => run({
      version: 'test-renderer', evaluate: async () => ({ dataUrl: `data:image/png;base64,${buffer.toString('base64')}` }),
    }));
    try {
      const verified = await action(assigned, 'verifyArtwork', input);
      expect(verified.card.step).toBe('artwork');
      const designed = await action(verified, 'applyArtwork', input);
      expect(render).toHaveBeenCalledTimes(1);
      expect(designed.state.lastError).toBe('');
      expect(designed.card.step).toBe('artwork');
      const openedReview = await tool(ARTWORK, { name: 'Artwork apply', reopen: true });
      expect(openedReview.structuredContent.reply).toMatch(/mockup/i);
      const review = openedReview._meta.swag;
      expect(review.state.products[0].mockupStatus).toBe('completed');
      const widget = await mount(SWAG_ARTWORK_URI, openedReview);
      const image = () => widget.by('products').querySelector('img');
      await waitFor(() => image() && !widget.by('panel').hidden);
      expect(widget.by('primary').disabled).toBe(true);
      const savedUrl = image().src;
      image().dispatchEvent(new widget.win.Event('error'));
      expect(widget.by('products').textContent).toContain('Preview couldn’t load');
      expect(image()).toBeNull();
      widget.by('primary').dispatchEvent(new widget.win.Event('click'));
      expect(widget.calls.some(call => call.args.action === 'reviewMockups')).toBe(false);
      widget.by('products').querySelector('.retry-preview').click();
      expect(image().src).toBe(savedUrl);
      expect(widget.by('primary').disabled).toBe(true);
      image().dispatchEvent(new widget.win.Event('load'));
      expect(widget.by('products').textContent).toContain('Mockup ready');
      expect(widget.by('primary').disabled).toBe(false);
      widget.by('primary').click();
      await waitFor(() => widget.by('panel').hidden);
      expect(widget.win.document.body.classList.contains('is-step-complete')).toBe(true);
      expect(widget.by('status').textContent).toBe('');
      expect(widget.win.getComputedStyle(widget.win.document.querySelector('.sm-card')).display).toBe('none');
      expect(render).toHaveBeenCalledTimes(1);
      const confirmed = await readSwagConversation(ctx, { reference: review.reference, cardId: review.card.id });
      expect(confirmed.card.completed).toBe(true);
      expect(confirmed.nextCard.step).toBe('publish');
      const draft = await Collection.findOne({ _id: collectionId, tenantId: tenant._id });
      expect(draft.status).toBe('draft');
      expect(draft.productRefs[0].mockupUrl).toBeTruthy();
      expect(draft.shopId).toBeNull();
    } finally {
      rendererReady.mockRestore();
      render.mockRestore();
    }
  });

  it('recovers expired artwork without recreating the draft and rejects stale customize cards', async () => {
    const staged = await stagedDraft('Expired during customize');
    const artwork = await claim(await action(staged, 'confirmDraft', { ticketId: staged.state.pickerTicketId }));
    const { collectionId } = artwork.state;
    const assigned = await action(artwork, 'prepareArtwork', { collectionId });
    const ticketId = assigned.state.artworkTicketId;
    await McpShopAssetTicket.updateOne({ tenantId: tenant._id, ticketId }, {
      $set: { status: 'ready', assetUrl: 'https://example.test/test-artwork.png' },
    });
    const verified = await action(assigned, 'verifyArtwork', { collectionId, artworkTicketId: ticketId });
    await McpShopAssetTicket.updateOne({ tenantId: tenant._id, ticketId }, { $set: { expiresAt: new Date(0) } });
    expect((await readSwagConversation(ctx, verified)).state.artwork.status).toBe('expired');
    const recovery = await action(verified, 'recoverArtwork', { collectionId, artworkTicketId: ticketId });
    expect(recovery.state).toMatchObject({ collectionId, artworkTicketId: '' });
    expect(recovery.card.step).toBe('artwork');
    expect(await Collection.countDocuments({ tenantId: tenant._id, _id: collectionId })).toBe(1);
    await expect(action(verified, 'recoverArtwork', { collectionId, artworkTicketId: ticketId }))
      .rejects.toMatchObject({ code: 'STALE_CARD' });
  });

  it('isolates simultaneous workflows and cross-tenant artwork tickets', async () => {
    const first = await stagedDraft('First kit');
    const second = await stagedDraft('Second kit');
    const firstSaved = await action(first, 'confirmDraft', { ticketId: first.state.pickerTicketId });
    const secondSaved = await action(second, 'confirmDraft', { ticketId: second.state.pickerTicketId });
    expect(firstSaved.state.collectionId).not.toBe(secondSaved.state.collectionId);
    const firstArtwork = await claim(firstSaved);
    const secondArtwork = await claim(secondSaved);
    const prepared = await action(firstArtwork, 'prepareArtwork', { collectionId: firstArtwork.state.collectionId });
    await expect(action(secondArtwork, 'verifyArtwork', {
      collectionId: secondArtwork.state.collectionId, artworkTicketId: prepared.state.artworkTicketId,
    })).rejects.toMatchObject({ code: 'SWAG_RESOURCE_MISMATCH' });
    const outsider = await makeTenant({ slug: 'phase-three-other' });
    const outsiderAdmin = await makeUser(outsider, 'company_admin', 'tenant');
    expect((await tool(ARTWORK, nextArgs(firstSaved), caller(outsider._id, outsiderAdmin.user._id))).isError).toBe(true);
  });

  it('keeps legacy discovery and conversational cards independent, with no unintended publication', async () => {
    await continueSwagWorkflowForCaller(ctx, { name: 'Legacy collection' });
    const staged = await stagedDraft('Conversational only');
    const saved = await action(staged, 'confirmDraft', { ticketId: staged.state.pickerTicketId });
    expect((await Collection.findOne({ _id: saved.state.collectionId, tenantId: tenant._id })).status).toBe('draft');
    expect(await McpSwagWorkflow.countDocuments({ tenantId: tenant._id, 'conversation.draftId': { $exists: true } })).toBe(1);
    expect(createHash('sha256').update(String(saved.state.collectionId)).digest('hex')).toHaveLength(64);
  });
});
