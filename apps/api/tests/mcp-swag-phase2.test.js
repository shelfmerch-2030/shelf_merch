import { Window } from 'happy-dom';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { CatalogProduct } from '../src/modules/catalog/catalogProduct.model.js';
import { Category } from '../src/modules/catalog/category.model.js';
import * as catalogRead from '../src/modules/mcp/catalogRead.js';
import { Collection } from '../src/modules/collections/collection.model.js';
import { McpCollectionPickerTicket } from '../src/modules/mcp/mcpCollectionPickerTicket.model.js';
import { McpSwagWorkflow } from '../src/modules/mcp/mcpSwagWorkflow.model.js';
import { McpWriteConfirmation } from '../src/modules/mcp/mcpWriteConfirmation.model.js';
import { SWAG_PICKER_LEGACY_URIS, SWAG_PICKER_URI } from '../src/modules/mcp/collectionPickerApp.js';
import { registerSwagConversationTools } from '../src/modules/mcp/swagConversationTools.js';
import { PREVIOUS_SWAG_ARTWORK_URI, SWAG_ARTWORK_URI } from '../src/modules/mcp/swagPhase3App.js';
import { formatNaturalCategoryList, formatSelectedCategoryNames } from '../src/modules/mcp/swagCategories.js';
import { SWAG_CATEGORIES_LEGACY_URIS, SWAG_CATEGORIES_URI, SWAG_SETUP_LEGACY_URIS, SWAG_SETUP_URI } from '../src/modules/mcp/swagSetupApp.js';
import { continueSwagWorkflowForCaller, getSwagWorkflowForCaller, openSwagConversationCard } from '../src/modules/mcp/swagWorkflow.js';
import { makeTenant, makeUser } from './helpers.js';
import { clearTestDb, connectTestDb, disconnectTestDb } from './setup.js';

const SETUP = 'collections_open_swag_setup';
const CATEGORIES = 'collections_open_swag_step';
const PICKER = 'collections_open_swag_products';
const ACTION = 'collections_swag_card_action';
const RESUME = 'collections_resume_swag_workflow';
const tools = new Map();
const resources = new Map();
const windows = [];
let tenant;
let ctx;
let app;
let token;

function caller(tenantId, userId, scopes = ['shops:publish']) {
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

async function categoriesCard(name = 'Office collection') {
  const setup = (await tool(SETUP, { name }))._meta.swag;
  const saved = (await cardAction(setup, 'setName', { name }))._meta.swagResult;
  return { setup, saved, categories: (await tool(CATEGORIES, nextArgs(saved)))._meta.swag };
}

async function waitFor(match) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (match()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('The card did not reach its expected state.');
}

async function mount(uri, toolResult, { failHandoff = false, failContext = false, alias = false, widgetState } = {}) {
  const win = new Window({ url: 'https://chatgpt.com/swag' });
  windows.push(win);
  const messages = [];
  const actionResults = [];
  const calls = [];
  const contexts = [];
  const sizes = [];
  const claimChecks = [];
  const setTimeout = win.setTimeout.bind(win);
  win.setTimeout = (callback, delay, ...args) => {
    if (delay !== 10_000) return setTimeout(callback, delay, ...args);
    claimChecks.push(() => callback(...args));
    return 0;
  };
  let failed = false;
  let failStatus = false;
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
      if (data.method === 'ui/notifications/size-changed') sizes.push(data.params);
      if (!data.id) return;
      void (async () => {
        let result = {};
        if (data.method === 'tools/call') {
          const args = data.params.arguments;
          calls.push(args);
          if (args.action === 'status' && failStatus) {
            failStatus = false;
            result = { isError: true, content: [{ type: 'text', text: 'Status unavailable.' }] };
          } else result = await tool(data.params.name, args);
          actionResults.push({ action: args.action, result });
        }
        if (data.method === 'ui/initialize') result = { hostContext: { theme: 'dark' } };
        if (data.method === 'ui/update-model-context') {
          if (failContext) result = { isError: true };
          else contexts.push(data.params.structuredContent.swagCollection);
        }
        if (data.method === 'ui/message') result = send(data.params.content[0].text);
        const event = new win.MessageEvent('message', { data: { jsonrpc: '2.0', id: data.id, result } });
        Object.defineProperty(event, 'source', { value: host });
        win.dispatchEvent(event);
      })();
    },
  };
  Object.defineProperty(win, 'parent', { configurable: true, value: host });
  win.openai = { toolResponseMetadata: toolResult._meta, widgetState,
    setWidgetState: state => { win.openai.widgetState = state; },
    ...(alias && { sendFollowUpMessage: async ({ prompt }) => send(prompt) }),
  };
  const resource = await resources.get(uri).read();
  win.document.write(resource.contents[0].text);
  win.eval(win.document.querySelector('script').textContent);
  return { win, by: id => win.document.getElementById(id), messages, contexts, calls, actionResults, sizes, claimChecks,
    failNextStatus: () => { failStatus = true; } };
}

beforeAll(async () => {
  await connectTestDb();
  app = createApp();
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
  tenant = await makeTenant({ slug: 'phase-two-swag' });
  const admin = await makeUser(tenant, 'company_admin', 'tenant');
  token = admin.token;
  ctx = caller(tenant._id, admin.user._id);
  for (const [name, slug] of [['Apparel', 'apparel'], ['Drinkware', 'drinkware'], ['Bags', 'bags']]) {
    await Category.create({ name, slug, status: 'active', depth: 0 });
  }
  for (const [sku, name, category] of [['SHIRT', 'Soft Shirt', 'Apparel'], ['MUG', 'Desk Mug', 'Drinkware'], ['BAG', 'Canvas Bag', 'Bags']]) {
    await CatalogProduct.create({ sku, name, category, group: 'swag', basePriceInr: 400 });
  }
});

describe('conversational swag collection cards', () => {
  it('advertises fresh picker and artwork resources and serves corrected markup at the previous URLs', async () => {
    expect(tools.get(CATEGORIES).spec._meta.ui.resourceUri).toBe('ui://shelfmerch/swag-categories-v6.html');
    expect(tools.get(SETUP).spec._meta.ui.resourceUri).toBe('ui://shelfmerch/swag-setup-v2.html');
    for (const uri of [SWAG_SETUP_URI, ...SWAG_SETUP_LEGACY_URIS]) {
      const { contents: [card] } = await resources.get(uri).read();
      expect(card.text).toContain('id="name"');
    }
    expect(tools.get(PICKER).spec._meta.ui.resourceUri).toBe('ui://shelfmerch/swag-products-v7.html');
    expect(tools.get('collections_open_swag_artwork').spec._meta.ui.resourceUri).toBe('ui://shelfmerch/swag-artwork-v2.html');
    for (const uri of [SWAG_CATEGORIES_URI, ...SWAG_CATEGORIES_LEGACY_URIS]) {
      const { contents: [card] } = await resources.get(uri).read();
      expect(card.text).toContain('category-grid');
      expect(card.text).toContain('unwrapDepartmentChildren');
    }
    for (const uri of [SWAG_PICKER_URI, ...SWAG_PICKER_LEGACY_URIS]) {
      const { contents: [card] } = await resources.get(uri).read();
      expect(card.text).toContain('const SWAG_MODE = true;');
      expect(card.text).not.toContain('data-upload=');
    }
    for (const uri of [SWAG_ARTWORK_URI, PREVIOUS_SWAG_ARTWORK_URI]) {
      const { contents: [card] } = await resources.get(uri).read();
      expect(card.text).toContain('data-upload="choose"');
    }
  });

  it('advertises the new templates over /mcp, retains the legacy tool, and requests the existing publish scope', async () => {
    function rpc(method, params = {}) {
      const call = request(app).post('/mcp').set('Authorization', 'Bearer ' + token)
        .set('Accept', 'application/json, text/event-stream').set('MCP-Protocol-Version', '2026-07-28')
        .set('mcp-method', method);
      if (params.name) call.set('Mcp-Name', params.name);
      return call.send({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {},
      } } });
    }
    const response = await rpc('tools/list');
    expect(response.status).toBe(200);
    const body = response.body?.result ? response.body
      : JSON.parse(response.text.split(/\r?\n/).find(line => line.startsWith('data: ')).slice(6));
    const listed = new Map(body.result.tools.map(item => [item.name, item]));
    expect(listed.get(SETUP)._meta['openai/outputTemplate']).toBe(SWAG_SETUP_URI);
    expect(listed.get(CATEGORIES)._meta['openai/outputTemplate']).toBe(SWAG_CATEGORIES_URI);
    expect(listed.get(CATEGORIES).inputSchema).toMatchObject({ type: 'object', properties: { name: { type: 'string' } } });
    expect(listed.get(PICKER)._meta['openai/outputTemplate']).toBe(SWAG_PICKER_URI);
    expect(listed.get(PICKER).inputSchema).toMatchObject({ type: 'object', properties: { name: { type: 'string' }, reopen: { type: 'boolean' } } });
    expect(listed.has('collections_get_swag_workflow')).toBe(true);
    const denied = await rpc('tools/call', { name: SETUP, arguments: { name: 'No write scope' } });
    expect(denied.status).toBe(403);
    expect(`${denied.headers['www-authenticate'] || ''} ${JSON.stringify(denied.body)}`).toContain('shops:publish');
    const deniedPicker = await rpc('tools/call', { name: PICKER, arguments: { name: 'No publish scope' } });
    expect(deniedPicker.status).toBe(403);
    expect(await McpSwagWorkflow.countDocuments({ tenantId: tenant._id })).toBe(0);
  });

  it('registers three resources and an app-only action, and prefills a validated name without committing setup', async () => {
    expect(tools.get(SETUP).spec._meta.ui.resourceUri).toBe(SWAG_SETUP_URI);
    expect(tools.get(CATEGORIES).spec._meta.ui.resourceUri).toBe(SWAG_CATEGORIES_URI);
    expect(tools.get(PICKER).spec._meta.ui.resourceUri).toBe(SWAG_PICKER_URI);
    expect(tools.get(ACTION).spec._meta.ui.visibility).toEqual(['app']);
    const empty = await tool(SETUP);
    expect(empty.structuredContent).toMatchObject({ reply: 'Continue in the Swag Collection setup card.', setupSaved: false });
    const opened = await tool(SETUP, { name: '  Welcome kits  ' });
    const app = await mount(SWAG_SETUP_URI, opened);
    await waitFor(() => !app.by('continue').disabled);
    expect(app.by('name').value).toBe('Welcome kits');
    expect(app.by('shop')).toBeNull();
    expect(opened._meta.swag.card.step).toBe('name');
    expect(opened._meta.swag.nextCard).toBeUndefined();
    expect(opened.structuredContent).toEqual({ reply: 'Continue in the setup card for Welcome kits.', collectionName: 'Welcome kits', setupSaved: false });
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(0);
  });

  it('saves setup and multiple categories on separate turns, then browses the exact picker without saving a draft', async () => {
    const initial = await tool(SETUP, { name: 'Starter kit' });
    const setup = await mount(SWAG_SETUP_URI, initial, { alias: true });
    await waitFor(() => !setup.by('continue').disabled);
    setup.by('continue').click();
    setup.by('continue').click();
    await waitFor(() => setup.messages.length === 1);
    expect(setup.by('title').textContent).toBe('Collection setup complete');
    expect(setup.by('summary').textContent).toContain('Starter kit');
    expect(setup.messages).toEqual(['Continue to category selection.']);
    expect(setup.calls.filter(call => call.action === 'setName')).toHaveLength(1);
    const categoryContext = setup.contexts[0];
    expect(categoryContext).toMatchObject({ collectionName: 'Starter kit', setupSaved: true, step: 'categories' });
    const openedCategories = await tool(CATEGORIES, { reference: categoryContext.reference, cardReference: categoryContext.cardReference });
    expect(openedCategories.structuredContent.reply).toMatch(/^Choose the product categories/);
    const categories = await mount(SWAG_CATEGORIES_URI, openedCategories);
    const categoryLabels = () => [...categories.by('categories').querySelectorAll('label')];
    await waitFor(() => categoryLabels().length === 3);
    expect(categoryLabels().map(label => label.textContent).sort()).toEqual(['Apparel', 'Bags', 'Drinkware']);
    for (const label of categoryLabels()) if (label.textContent !== 'Bags') label.querySelector('input').click();
    expect(categories.by('count').textContent).toBe('2 selected');
    categories.by('continue').click();
    await waitFor(() => categories.messages.length === 1);
    expect(categories.by('summary').hidden).toBe(true);
    expect(categories.by('title').textContent).toBe('✓ Categories selected');
    expect(categories.by('retry').hidden).toBe(true);
    expect(categories.messages).toEqual(['Show products for my selected categories.']);
    const productContext = categories.contexts[0];
    const request = { reference: productContext.reference, cardReference: productContext.cardReference };
    const openedPicker = await tool(PICKER, request);
    expect(openedPicker._meta.swag.state.categories.sort()).toEqual(['Apparel', 'Drinkware']);
    expect(await McpCollectionPickerTicket.countDocuments({ tenantId: tenant._id })).toBe(0);
    expect((await tool(PICKER, request)).isError).toBe(true);
    const picker = await mount(SWAG_PICKER_URI, openedPicker);
    await waitFor(() => picker.by('list').querySelectorAll('.product-row').length === 2);
    expect(picker.by('artwork')).toBeNull();
    expect(picker.by('continue-artwork')).toBeNull();
    expect(picker.win.document.querySelector('[data-upload]')).toBeNull();
    expect(picker.by('list').textContent).toContain('Desk Mug');
    expect(picker.by('list').textContent).not.toContain('Canvas Bag');
    expect(picker.by('name').readOnly).toBe(true);
    expect(picker.by('search-form')).toBeNull();
    const firstToggle = picker.by('list').querySelector('button.select');
    expect(firstToggle.textContent).toBe('+');
    firstToggle.click();
    expect(picker.by('list').querySelector('button.select').textContent).toBe('−');
    expect(picker.by('count').textContent).toBe('1 selected');
    expect(picker.by('list').textContent).toContain('Soft Shirt');
    const reopened = await mount(SWAG_PICKER_URI, openedPicker, { widgetState: picker.win.openai.widgetState });
    await waitFor(() => reopened.by('list').querySelectorAll('.product-row').length === 2);
    expect(reopened.by('count').textContent).toBe('1 selected');
    expect(await McpCollectionPickerTicket.countDocuments({ tenantId: tenant._id })).toBe(1);
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(0);
    reopened.by('review-button').click();
    expect(reopened.by('review').hidden).toBe(false);
    expect(reopened.by('confirm').hidden).toBe(false);
    expect(reopened.win.document.querySelector('[data-upload]')).toBeNull();
    expect(reopened.messages).toEqual([]);
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(0);
    reopened.by('confirm').click();
    await waitFor(() => reopened.by('done').textContent.includes('Starter kit'));
    expect(await Collection.countDocuments({ tenantId: tenant._id, status: 'draft', shopId: null })).toBe(1);
    expect(await Collection.countDocuments({ tenantId: tenant._id, status: 'ready' })).toBe(0);
    await waitFor(() => reopened.messages.includes('Continue to artwork upload.'));
    expect(reopened.by('recover-swag').hidden).toBe(true);
    expect(reopened.contexts.at(-1)).toMatchObject({ step: 'artwork' });
    const { reference, cardReference } = reopened.contexts.at(-1);
    const artwork = await tool('collections_open_swag_artwork', { reference, cardReference });
    expect(artwork._meta.swag.card.step).toBe('artwork');
    expect(artwork._meta.swag.state.collectionId).toBeTruthy();
    await waitFor(() => reopened.claimChecks.length === 1);
    reopened.claimChecks.shift()();
    await waitFor(() => reopened.actionResults.filter(call => call.action === 'status').length === 2);
    expect(reopened.by('recover-swag').hidden).toBe(true);
    const completedPicker = await mount(SWAG_PICKER_URI, openedPicker);
    await waitFor(() => completedPicker.by('picker').classList.contains('swag-completed'));
    expect(completedPicker.by('confirm').hidden).toBe(true);
    expect(completedPicker.by('confirm').disabled).toBe(true);
    expect(completedPicker.messages).toEqual([]);
    expect(completedPicker.by('artwork')).toBeNull();
  });

  it('keeps unsaved setup active during text-only resume and labels an older replaced card accurately', async () => {
    const initial = await tool(SETUP, { name: 'Prefilled only' });
    const status = await tool(RESUME, { name: 'Prefilled only' });
    expect(status._meta.swag.card.id).toBe(initial._meta.swag.card.id);
    expect(status._meta.swag.state.setupSaved).toBe(false);
    const { reference, card } = initial._meta.swag;
    await openSwagConversationCard(ctx, { reference, cardId: card.id, revision: card.revision, reopen: true }, 'name');
    const reopened = await mount(SWAG_SETUP_LEGACY_URIS[0], initial);
    await waitFor(() => reopened.by('title').textContent === 'Setup continued in another card');
    expect(reopened.by('continue').disabled).toBe(true);
    expect(reopened.messages).toEqual([]);
  });

  it('opens saved categories without model context and explicitly recovers an unopened-in-chat picker', async () => {
    const name = 'Winter Swag Collection';
    const initial = await tool(SETUP, { name });
    const setup = await mount(SWAG_SETUP_URI, initial, { failContext: true });
    await waitFor(() => !setup.by('continue').disabled);
    setup.by('continue').click();
    await waitFor(() => setup.messages.length === 1);
    expect(setup.messages).toEqual(['Continue to category selection.']);
    expect(setup.contexts).toEqual([]);
    const saved = setup.actionResults.find(result => result.action === 'setName').result._meta.swagResult;
    const status = await tool(RESUME, { name });
    expect(status.structuredContent).toMatchObject({ collectionName: name, step: 'categories', reopen: false });
    expect(status.structuredContent.reply).toContain(`Setup for ${name} is saved`);
    expect(status._meta.swag.card.opened).toBe(false);
    const competing = await Promise.all([tool(CATEGORIES), tool(CATEGORIES)]);
    const [opened] = competing.filter(result => !result.isError);
    expect(competing.filter(result => !result.isError)).toHaveLength(1);
    expect(opened.structuredContent).toMatchObject({ collectionName: name, setupSaved: true });
    expect(opened._meta.swag.reference).toBe(saved.reference);
    expect((await tool(CATEGORIES, nextArgs(saved))).isError).toBe(true);

    const missing = await tool(RESUME, { name });
    expect(missing.structuredContent).toMatchObject({ step: 'categories', reopen: true });
    const recovered = await tool(CATEGORIES, { name, reopen: true });
    expect(recovered._meta.swag.card.id).not.toBe(opened._meta.swag.card.id);
    expect((await cardAction(opened._meta.swag, 'setCategories', { categories: ['Apparel'] }))._meta.swagError.code).toBe('STALE_CARD');
    const widget = await mount(SWAG_CATEGORIES_URI, recovered);
    await waitFor(() => !widget.by('setup').hidden && widget.by('categories').querySelectorAll('input').length === 3);
    expect(widget.by('collection').textContent).toBe(name);
    expect(await McpSwagWorkflow.countDocuments({ tenantId: tenant._id })).toBe(1);
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(0);
  });

  it('preserves an exact handoff after a category load failure and resolves named recovery without guessing', async () => {
    const initial = (await tool(SETUP, { name: 'Winter' }))._meta.swag;
    const saved = (await cardAction(initial, 'setName', { name: 'Winter' }))._meta.swagResult;
    const catalog = vi.spyOn(catalogRead, 'listCatalogCategories').mockRejectedValueOnce(new Error('Catalog unavailable'));
    try {
      const failed = await tool(CATEGORIES, nextArgs(saved));
      expect(failed.isError).toBe(true);
      expect(failed._meta?.swag).toBeUndefined();
    } finally {
      catalog.mockRestore();
    }
    expect((await tool(CATEGORIES, nextArgs(saved)))._meta.swag.card.step).toBe('categories');
    const second = (await tool(SETUP, { name: 'Spring' }))._meta.swag;
    await cardAction(second, 'setName', { name: 'Spring' });
    expect((await tool(CATEGORIES)).isError).toBe(true);
    const teammate = await makeUser(tenant, 'company_admin', 'tenant');
    expect((await tool(CATEGORIES, { name: 'Spring' }, caller(tenant._id, teammate.user._id))).isError).toBe(true);
    expect((await tool(CATEGORIES, { name: 'Spring' }))._meta.swag.state.name).toBe('Spring');
    expect(tools.get(CATEGORIES).spec.inputSchema.safeParse({ reference: saved.reference, name: 'Spring' }).success).toBe(false);
  });

  it('opens the saved product picker when the category handoff loses model context and restores a saved selection on reopen', async () => {
    const name = 'SWAG EASY COLLECTION';
    const { categories } = await categoriesCard(name);
    const categoryWidget = await mount(SWAG_CATEGORIES_URI, { _meta: { swag: categories } }, { failContext: true });
    const categoryList = () => [...categoryWidget.by('categories').querySelectorAll('label')];
    await waitFor(() => categoryList().length === 3);
    for (const label of categoryList()) if (['Apparel', 'Bags'].includes(label.textContent)) label.querySelector('input').click();
    categoryWidget.by('continue').click();
    await waitFor(() => categoryWidget.messages.length === 1);
    expect(categoryWidget.contexts).toEqual([]);
    expect(categoryWidget.messages).toEqual(['Show products for my selected categories.']);
    expect(categoryWidget.by('continue').disabled).toBe(true);

    const resume = await tool(RESUME, { name });
    expect(resume.structuredContent).toMatchObject({ step: 'products', collectionName: name, reopen: false });
    expect(resume._meta.swag.card.opened).toBe(false);
    const opened = await tool(PICKER);
    expect(opened._meta.swag.state.categories).toEqual(['Apparel', 'Bags']);
    expect(await McpCollectionPickerTicket.countDocuments({ tenantId: tenant._id })).toBe(0);
    const picker = await mount(SWAG_PICKER_URI, opened);
    await waitFor(() => picker.by('list').querySelectorAll('.product-row').length === 2);
    expect(picker.by('list').textContent).toContain('Soft Shirt');
    expect(picker.by('list').textContent).toContain('Canvas Bag');
    expect(picker.by('list').textContent).not.toContain('Desk Mug');
    const status = (await cardAction(opened._meta.swag, 'status'))._meta.swagResult;
    const product = await CatalogProduct.findOne({ sku: 'SHIRT' });
    await cardAction(status, 'stageSelection', { ticketId: status.state.pickerTicketId, catalogProductIds: [String(product._id)] });

    expect((await tool(PICKER, { name })).isError).toBe(true);
    const recovered = await tool(PICKER, { name, reopen: true });
    expect(recovered._meta.swag.card.id).not.toBe(opened._meta.swag.card.id);
    expect(recovered._meta.swag.state.pickerTicketId).toBe(status.state.pickerTicketId);
    const activePicker = await mount(SWAG_PICKER_URI, recovered);
    await waitFor(() => activePicker.by('count').textContent === '1 selected');
    const oldPicker = await mount(SWAG_PICKER_LEGACY_URIS[0], opened);
    await waitFor(() => oldPicker.by('picker').querySelector('h1').textContent === 'Product selection continued in another card');
    expect(oldPicker.by('confirm').disabled).toBe(true);
    expect(await McpCollectionPickerTicket.countDocuments({ tenantId: tenant._id })).toBe(1);
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(0);
  });

  it('requires exact owned routing for product recovery and never substitutes an invalid handoff', async () => {
    const first = await categoriesCard('First product workflow');
    const second = await categoriesCard('Second product workflow');
    const saved = (await cardAction(first.categories, 'setCategories', { categories: ['Apparel'] }))._meta.swagResult;
    await cardAction(second.categories, 'setCategories', { categories: ['Bags'] });
    expect((await tool(PICKER)).content[0].text).toContain('Multiple saved');
    expect((await tool(PICKER, { ...nextArgs(saved), reference: second.saved.reference })).isError).toBe(true);
    expect(tools.get(PICKER).spec.inputSchema.safeParse({ reference: saved.reference, name: 'First product workflow' }).success).toBe(false);
    await McpSwagWorkflow.updateOne({ tenantId: tenant._id, 'conversation.reference': saved.reference },
      { $set: { 'conversation.cards.2.referenceExpiresAt': new Date(0) } });
    expect((await tool(PICKER, nextArgs(saved))).isError).toBe(true);
    const teammate = await makeUser(tenant, 'company_admin', 'tenant');
    const outside = await makeTenant({ slug: 'foreign-product-recovery' });
    const outsideAdmin = await makeUser(outside, 'company_admin', 'tenant');
    for (const identity of [caller(tenant._id, teammate.user._id), caller(outside._id, outsideAdmin.user._id),
      caller(tenant._id, ctx.authInfo.extra.userId, ['catalog:read'])]) {
      expect((await tool(PICKER, { name: 'First product workflow' }, identity)).isError).toBe(true);
    }
    const attempts = await Promise.all([
      tool(PICKER, { name: 'First product workflow' }), tool(PICKER, { name: 'First product workflow' }),
    ]);
    const opened = attempts.filter(result => !result.isError);
    expect(opened).toHaveLength(1);
    expect(opened[0]._meta.swag.state.categories).toEqual(['Apparel']);
    expect((await cardAction(second.categories, 'status'))._meta.swagResult.nextCard.step).toBe('products');
  });

  it.each(['rejected', 'unclaimed', 'unknown'])('recovers a %s artwork handoff after saving just one draft', async (scenario) => {
    const { categories } = await categoriesCard(`Artwork handoff ${scenario}`);
    const saved = (await cardAction(categories, 'setCategories', { categories: ['Apparel'] }))._meta.swagResult;
    const openedPicker = await tool(PICKER, nextArgs(saved));
    const picker = await mount(SWAG_PICKER_URI, openedPicker, { failHandoff: scenario === 'rejected', alias: true });
    const recovery = picker.by('recover-swag');
    picker.by('picker').getBoundingClientRect = () => ({ height: recovery.hidden ? 84 : 132 });
    await waitFor(() => picker.by('list').querySelector('button.select'));
    picker.by('list').querySelector('button.select').click();
    picker.by('review-button').click();
    picker.by('confirm').click();
    await waitFor(() => picker.messages.length === 1);
    expect(picker.by('list').hidden).toBe(true);
    expect(picker.by('review').hidden).toBe(true);
    expect(picker.by('confirm').disabled).toBe(true);
    expect(picker.win.document.documentElement.classList.contains('swag-summary')).toBe(true);
    expect(picker.win.getComputedStyle(picker.by('picker')).maxHeight).toBe('none');
    expect(picker.sizes.some(size => size.height === 84)).toBe(true);
    if (scenario !== 'rejected') {
      await waitFor(() => picker.claimChecks.length === 1);
      expect(recovery.hidden).toBe(true);
      if (scenario === 'unknown') picker.failNextStatus();
      picker.claimChecks.shift()();
    }
    await waitFor(() => !recovery.hidden && !recovery.disabled);
    expect(picker.sizes.at(-1).height).toBe(132);
    expect(picker.messages).toHaveLength(1);
    if (scenario === 'unknown') {
      expect(recovery.textContent).toBe('Check next step');
      recovery.click();
      await waitFor(() => recovery.textContent === 'Open artwork step' && !recovery.disabled);
      expect(picker.messages).toHaveLength(1);
    } else expect(recovery.textContent).toBe('Open artwork step');
    if (scenario === 'unclaimed') {
      const reopened = await mount(SWAG_PICKER_URI, openedPicker);
      await waitFor(() => reopened.claimChecks.length === 1);
      expect(reopened.by('confirm').disabled).toBe(true);
      expect(reopened.by('recover-swag').hidden).toBe(true);
      reopened.claimChecks.shift()();
      await waitFor(() => !reopened.by('recover-swag').hidden);
      expect(reopened.by('recover-swag').textContent).toBe('Open artwork step');
      expect(reopened.messages).toEqual([]);
    }
    recovery.click();
    recovery.click();
    await waitFor(() => picker.messages.length === 2 && recovery.hidden);
    expect(picker.sizes.at(-1).height).toBe(84);
    expect(picker.calls.filter(call => call.action === 'confirmDraft')).toHaveLength(1);
    expect(picker.calls.some(call => ['applyArtwork', 'confirmPublish'].includes(call.action))).toBe(false);
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(1);
    expect(await Collection.countDocuments({ tenantId: tenant._id, status: 'draft', shopId: null })).toBe(1);
  });

  it('keeps a completed card locked and retries a failed handoff without repeating the save', async () => {
    const opened = await tool(SETUP, { name: 'Saved only once' });
    const app = await mount(SWAG_SETUP_URI, opened, { failHandoff: true });
    await waitFor(() => !app.by('continue').disabled);
    app.by('continue').click();
    await waitFor(() => !app.by('retry').hidden && !app.by('retry').disabled);
    expect(app.by('status').textContent).toMatch(/saved/i);
    expect(app.by('continue').disabled).toBe(true);
    app.by('retry').click();
    app.by('retry').click();
    await waitFor(() => app.by('status').textContent === 'Next step requested.');
    expect(app.calls.filter(call => call.action === 'setName')).toHaveLength(1);
    expect(app.messages).toEqual(['Continue to category selection.', 'Continue to category selection.']);
    const resumed = await mount(SWAG_SETUP_URI, opened, { widgetState: app.win.openai.widgetState });
    await waitFor(() => resumed.by('summary').textContent.includes('Saved only once'));
    expect(resumed.by('continue').disabled).toBe(true);
    expect(resumed.by('retry').textContent).toBe('Check next step');
    expect(resumed.messages).toEqual([]);
    resumed.by('retry').click();
    await waitFor(() => resumed.by('retry').textContent === 'Open next step');
    expect(resumed.messages).toEqual([]);
    expect((await cardAction(opened._meta.swag, 'setName', { name: 'Stale name' }))._meta.swagError.code).toBe('STALE_CARD');
  });

  it('rejects cross-workflow, cross-user, cross-tenant, wrong-step, and unauthorized MCP requests', async () => {
    const first = await categoriesCard('First workflow');
    const second = await categoriesCard('Second workflow');
    const other = await makeUser(tenant, 'company_admin', 'tenant');
    const outside = await makeTenant({ slug: 'phase-two-other' });
    const outsideAdmin = await makeUser(outside, 'company_admin', 'tenant');
    const saved = (await cardAction(first.categories, 'setCategories', { categories: ['Apparel'] }))._meta.swagResult;
    expect((await tool(PICKER, { ...nextArgs(saved), reference: second.saved.reference })).isError).toBe(true);
    expect((await tool(CATEGORIES, nextArgs(saved))).isError).toBe(true);
    for (const identity of [caller(tenant._id, other.user._id), caller(outside._id, outsideAdmin.user._id),
      caller(tenant._id, ctx.authInfo.extra.userId, ['catalog:read'])]) {
      expect((await tool(PICKER, nextArgs(saved), identity)).isError).toBe(true);
    }
    expect((await tool(PICKER, nextArgs(saved)))._meta.swag.state.name).toBe('First workflow');
    expect((await cardAction(second.categories, 'status'))._meta.swagResult.state.name).toBe('Second workflow');
  });

  it('renews an expired next-card reference without replaying the saved action', async () => {
    const setup = (await tool(SETUP, { name: 'Resume named collection' }))._meta.swag;
    const saved = (await cardAction(setup, 'setName', { name: 'Resume named collection' }))._meta.swagResult;
    await McpSwagWorkflow.updateOne({ tenantId: tenant._id, 'conversation.reference': saved.reference },
      { $set: { 'conversation.cards.1.referenceExpiresAt': new Date(0) } });
    expect((await tool(CATEGORIES, nextArgs(saved))).isError).toBe(true);
    const renewed = (await cardAction(saved, 'renewHandoff'))._meta.swagResult;
    expect(renewed.nextCard.reference).not.toBe(saved.nextCard.reference);
    expect((await tool(CATEGORIES, nextArgs(renewed)))._meta.swag.card.step).toBe('categories');
    expect((await tool(CATEGORIES, nextArgs(renewed))).isError).toBe(true);
    await McpSwagWorkflow.updateOne({ tenantId: tenant._id, 'conversation.reference': saved.reference },
      { $set: { 'conversation.expiresAt': new Date(0) } });
    expect((await cardAction(setup, 'status'))._meta.swagError.code).toBe('WORKFLOW_UNAVAILABLE');
    expect((await tool(CATEGORIES, { ...nextArgs(renewed), reference: 'sw_' + '0'.repeat(48) })).isError).toBe(true);
  });

  it('keeps legacy discovery and validation independent of new cards', async () => {
    await continueSwagWorkflowForCaller(ctx, { name: 'Legacy collection' });
    const { categories } = await categoriesCard('New collection');
    const invalid = (await cardAction(categories, 'setCategories', { categories: ['Invented category'] }))._meta.swagResult;
    expect(invalid.card.completed).toBe(false);
    expect(invalid.state.lastError).toContain('Invented category');
    expect((await getSwagWorkflowForCaller(ctx)).known.name).toBe('Legacy collection');
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(0);
  });

  it('shows department level-1 categories immediately, expands deeper subcategories on demand, and keeps selections through handoff', async () => {
    const apparel = await Category.findOne({ name: 'Apparel' });
    const tops = await Category.create({ name: 'Tops', slug: 'tops', parentId: apparel._id, depth: 1 });
    const polo = await Category.create({ name: 'Polo', slug: 'polo', parentId: tops._id, depth: 2 });
    await CatalogProduct.create({ sku: 'ID-POLO', name: 'Catalog polo', category: 'Apparel', subcategory: 'Tops',
      childCategory: 'Polo', categoryIds: [polo._id], group: 'swag', basePriceInr: 300 });
    await CatalogProduct.create({ sku: 'LEGACY-POLO', name: 'Legacy polo', category: 'Apparel', subcategory: 'Tops',
      childCategory: 'Polo', group: 'swag', basePriceInr: 300 });
    const { categories } = await categoriesCard('Hierarchy kit');
    const view = await mount(SWAG_CATEGORIES_URI, { _meta: { swag: categories } });
    const inputs = () => view.by('categories').querySelectorAll('input[type=checkbox]');
    const toggle = name => view.by('categories').querySelector(`button[aria-label="${name}"]`).click();
    await waitFor(() => inputs().length === 4);
    expect(view.by('categories').textContent).toContain('Tops');
    expect(view.by('categories').textContent).not.toContain('Polo');
    toggle('Expand Tops');
    const checkbox = name => Array.from(inputs()).find(input => input.parentElement.textContent === name);
    checkbox('Polo').click();
    expect(checkbox('Apparel').checked).toBe(false);
    toggle('Collapse Tops');
    expect(view.by('categories').querySelector('.category-children').hidden).toBe(true);
    expect(view.by('count').textContent).toBe('1 selected');
    toggle('Expand Tops');
    expect(checkbox('Polo').checked).toBe(true);
    checkbox('Apparel').click();
    expect(view.by('count').textContent).toBe('2 selected');
    view.by('continue').click();
    await waitFor(() => view.contexts.length === 1);
    const { reference, cardReference } = view.contexts[0];
    const picker = (await tool(PICKER, { reference, cardReference }))._meta.swag;
    expect(picker.state.categories).toEqual(['Apparel > Tops > Polo', 'Apparel']);
    const prepared = (await cardAction(picker, 'preparePicker'))._meta.swagResult;
    const page = (await cardAction(prepared, 'listProducts', { ticketId: prepared.state.pickerTicketId }))._meta.swagResult;
    expect(page.items.map(item => item.name).sort()).toEqual(['Catalog polo', 'Legacy polo', 'Soft Shirt']);
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(0);
  });

  it('renders all three departments expanded in a multi-column grid, unwraps duplicate Apparel, and filters accurately by stable IDs', async () => {
    await Category.deleteMany({});
    await CatalogProduct.deleteMany({});
    const apparel = await Category.create({ name: 'Apparel', slug: 'apparel', depth: 0, sortOrder: 1 });
    const apparelInner = await Category.create({ name: 'Apparel', slug: 'apparel-inner', parentId: apparel._id, depth: 1 });
    const tshirts = await Category.create({ name: 'T-Shirts', slug: 't-shirts', parentId: apparelInner._id, depth: 2 });
    const polos = await Category.create({ name: 'Polo Shirts', slug: 'polo-shirts', parentId: apparelInner._id, depth: 2 });

    const accessories = await Category.create({ name: 'Accessories', slug: 'accessories', depth: 0, sortOrder: 2 });
    const drinkware = await Category.create({ name: 'Drinkware', slug: 'drinkware', parentId: accessories._id, depth: 1 });
    const mugs = await Category.create({ name: 'Mugs', slug: 'mugs', parentId: drinkware._id, depth: 2 });
    const tumblers = await Category.create({ name: 'Tumblers', slug: 'tumblers', parentId: drinkware._id, depth: 2 });
    const stationery = await Category.create({ name: 'Stationery', slug: 'stationery', parentId: accessories._id, depth: 1 });
    await Category.create({ name: 'Diaries', slug: 'diaries', parentId: stationery._id, depth: 2 });
    await Category.create({ name: 'Bags', slug: 'bags', parentId: accessories._id, depth: 1 });

    const home = await Category.create({ name: 'Home & Living', slug: 'home-living', depth: 0, sortOrder: 3 });
    const kitchenware = await Category.create({ name: 'Kitchenware', slug: 'kitchenware', parentId: home._id, depth: 1 });
    const appliances = await Category.create({ name: 'Home Appliances', slug: 'home-appliances', parentId: home._id, depth: 1 });

    await CatalogProduct.create({ sku: 'POLO-1', name: 'Classic Polo', category: 'Apparel', subcategory: 'Apparel', childCategory: 'Polo Shirts', categoryIds: [polos._id], group: 'swag', basePriceInr: 450 });
    await CatalogProduct.create({ sku: 'TEE-1', name: 'Crew Tee', category: 'Apparel', subcategory: 'Apparel', childCategory: 'T-Shirts', categoryIds: [tshirts._id], group: 'swag', basePriceInr: 350 });
    await CatalogProduct.create({ sku: 'MUG-1', name: 'Ceramic Mug', category: 'Accessories', subcategory: 'Drinkware', childCategory: 'Mugs', categoryIds: [mugs._id], group: 'swag', basePriceInr: 250 });
    await CatalogProduct.create({ sku: 'TUMB-1', name: 'Steel Tumbler', category: 'Accessories', subcategory: 'Drinkware', childCategory: 'Tumblers', categoryIds: [tumblers._id], group: 'swag', basePriceInr: 600 });
    await CatalogProduct.create({ sku: 'KITCH-1', name: 'Glass Kettle', category: 'Home & Living', subcategory: 'Kitchenware', categoryIds: [kitchenware._id], group: 'swag', basePriceInr: 1400 });
    await CatalogProduct.create({ sku: 'APP-1', name: 'Garment Steamer', category: 'Home & Living', subcategory: 'Home Appliances', categoryIds: [appliances._id], group: 'swag', basePriceInr: 2000 });

    const { categories } = await categoriesCard('Full Catalog Kit');
    const view = await mount(SWAG_CATEGORIES_URI, { _meta: { swag: categories } });
    const root = view.by('categories');
    const inputs = () => Array.from(root.querySelectorAll('input[type=checkbox]'));
    const byLabel = name => inputs().filter(input => input.parentElement.textContent === name);

    await waitFor(() => root.querySelectorAll('.category-department').length === 3);
    expect(Array.from(root.querySelectorAll('.category-department')).map(el => el.getAttribute('aria-label')))
      .toEqual(['Apparel', 'Accessories', 'Home & Living']);
    expect(root.querySelectorAll('.category-grid').length).toBe(3);

    // Duplicate Apparel wrapper is removed visually; its real leaf children are visible immediately.
    expect(byLabel('Apparel')).toHaveLength(1);
    expect(byLabel('Apparel')[0].value).toBe(String(apparel._id));
    expect(byLabel('T-Shirts')).toHaveLength(1);
    expect(byLabel('Polo Shirts')[0].value).toBe(String(polos._id));

    // Level-1 categories under Accessories and Home & Living are visible immediately.
    for (const label of ['Drinkware', 'Stationery', 'Bags', 'Kitchenware', 'Home Appliances']) {
      expect(byLabel(label)).toHaveLength(1);
    }
    // Deeper subcategories are collapsed until expanded on demand.
    expect(byLabel('Mugs')).toHaveLength(0);
    expect(byLabel('Diaries')).toHaveLength(0);

    root.querySelector('button[aria-label="Expand Drinkware"]').click();
    expect(byLabel('Mugs')[0].value).toBe(String(mugs._id));
    expect(byLabel('Tumblers')[0].value).toBe(String(tumblers._id));

    byLabel('Polo Shirts')[0].click();
    byLabel('Mugs')[0].click();
    byLabel('Home & Living')[0].click();
    expect(view.by('count').textContent).toBe('3 selected');

    view.by('continue').click();
    await waitFor(() => view.contexts.length === 1);
    const { reference, cardReference } = view.contexts[0];
    const picker = (await tool(PICKER, { reference, cardReference }))._meta.swag;
    expect(picker.state.categories).toEqual([
      'Apparel > Apparel > Polo Shirts',
      'Accessories > Drinkware > Mugs',
      'Home & Living',
    ]);
    const prepared = (await cardAction(picker, 'preparePicker'))._meta.swagResult;
    const page = (await cardAction(prepared, 'listProducts', { ticketId: prepared.state.pickerTicketId }))._meta.swagResult;
    // Includes Polo Shirts, Mugs, and all Home & Living descendants — no Crew Tee, no Steel Tumbler, no duplicates.
    expect(page.items.map(item => item.name).sort()).toEqual([
      'Ceramic Mug',
      'Classic Polo',
      'Garment Steamer',
      'Glass Kettle',
    ]);
  });

  it('rejects ambiguous names and filters exact children by ID or legacy product path', async () => {
    const apparel = await Category.findOne({ name: 'Apparel' });
    const bags = await Category.findOne({ name: 'Bags' });
    const apparelTravel = await Category.create({ name: 'Travel', slug: 'travel', parentId: apparel._id, depth: 1 });
    const bagsTravel = await Category.create({ name: 'Travel', slug: 'travel', parentId: bags._id, depth: 1 });
    for (const [name, category, ids] of [['Travel shirt', 'Apparel', [apparelTravel._id]], ['Travel bag', 'Bags', [bagsTravel._id]],
      ['Legacy travel shirt', 'Apparel', []], ['Legacy travel bag', 'Bags', []]]) {
      await CatalogProduct.create({ sku: name, name, category, subcategory: 'Travel', categoryIds: ids, group: 'swag', basePriceInr: 300 });
    }
    const { categories } = await categoriesCard('Exact child');
    const rejected = (await cardAction(categories, 'setCategories', { categories: ['Travel'] }))._meta.swagResult;
    expect(rejected.card.completed).toBe(false);
    expect(rejected.state.lastError).toContain('full category path');
    const saved = (await cardAction(rejected, 'setCategories', { categories: ['Apparel > Travel'] }))._meta.swagResult;
    const picker = (await tool(PICKER, nextArgs(saved)))._meta.swag;
    const prepared = (await cardAction(picker, 'preparePicker'))._meta.swagResult;
    const ticketId = prepared.state.pickerTicketId;
    const page = (await cardAction(prepared, 'listProducts', { ticketId }))._meta.swagResult;
    expect(page.items.map(item => item.name).sort()).toEqual(['Legacy travel shirt', 'Travel shirt']);
    const unrelated = await CatalogProduct.findOne({ name: 'Travel bag' });
    const staged = await cardAction(prepared, 'stageSelection', { ticketId, catalogProductIds: [String(unrelated._id)] });
    expect(staged._meta.swagError.code).toBe('PRODUCT_NOT_IN_PICKER');
  });

  it('surfaces recoverable _meta.swagError messages on confirm without generic fallback and preserves selection', async () => {
    await Collection.create({
      tenantId: tenant._id,
      code: 'C999999999',
      name: 'Existing Swag',
      status: 'draft',
      createdBy: ctx.authInfo.extra.userId,
      productRefs: [],
    });
    const { categories } = await categoriesCard('Existing Swag');
    const saved = (await cardAction(categories, 'setCategories', { categories: ['Apparel'] }))._meta.swagResult;
    const openedPicker = await tool(PICKER, nextArgs(saved));
    const picker = await mount(SWAG_PICKER_URI, openedPicker, { alias: true });
    await waitFor(() => picker.by('list').querySelector('button.select'));
    picker.by('list').querySelector('button.select').click();
    picker.by('review-button').click();
    expect(picker.by('count').textContent).toBe('1 selected');
    picker.by('confirm').click();
    await waitFor(() => picker.by('status').textContent.includes('already exists'));
    expect(picker.by('status').textContent).not.toContain('The product picker could not update.');
    expect(picker.by('count').textContent).toBe('1 selected');
    expect(picker.by('review').hidden).toBe(false);
    expect(picker.by('confirm').disabled).toBe(false);
    expect(picker.by('recover-swag').hidden).toBe(false);
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(1);
  });

  it('re-stages and safely confirms draft after a recoverable CONFIRMATION_EXPIRED error', async () => {
    const shirt = await CatalogProduct.findOne({ sku: 'SHIRT' });
    const { categories } = await categoriesCard('Expired Confirmation Kit');
    const saved = (await cardAction(categories, 'setCategories', { categories: ['Apparel'] }))._meta.swagResult;
    const openedPicker = await tool(PICKER, nextArgs(saved));
    const prepared = (await cardAction(openedPicker._meta.swag, 'preparePicker'))._meta.swagResult;
    const ticketId = prepared.state.pickerTicketId;
    await cardAction(prepared, 'stageSelection', { ticketId, catalogProductIds: [String(shirt._id)] });
    await McpWriteConfirmation.updateMany({ tenantId: tenant._id }, { $set: { expiresAt: new Date(Date.now() - 60_000) } });

    const picker = await mount(SWAG_PICKER_URI, openedPicker, { alias: true });
    await waitFor(() => picker.by('count').textContent === '1 selected');
    picker.by('review-button').click();
    picker.by('confirm').click();
    await waitFor(() => picker.by('status').textContent.includes('expired'));
    expect(picker.by('status').textContent).not.toContain('The product picker could not update.');
    expect(picker.by('count').textContent).toBe('1 selected');
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(0);

    picker.by('confirm').click();
    await waitFor(() => picker.by('picker').classList.contains('swag-completed'));
    expect(picker.calls.filter(call => call.action === 'stageSelection')).toHaveLength(1);
    expect(picker.calls.filter(call => call.action === 'confirmDraft')).toHaveLength(2);
    expect(await Collection.countDocuments({ tenantId: tenant._id, status: 'draft', shopId: null })).toBe(1);
    expect(await Collection.countDocuments({ tenantId: tenant._id, status: 'ready' })).toBe(0);
  });

  it('recovers from stale card revision and locks already-completed stale picker cards safely', async () => {
    const shirt = await CatalogProduct.findOne({ sku: 'SHIRT' });
    const { categories } = await categoriesCard('Stale Revision Kit');
    const saved = (await cardAction(categories, 'setCategories', { categories: ['Apparel'] }))._meta.swagResult;
    const openedPicker = await tool(PICKER, nextArgs(saved));
    const picker = await mount(SWAG_PICKER_URI, openedPicker, { alias: true });
    await waitFor(() => picker.by('list').querySelector('button.select'));
    picker.by('list').querySelector('button.select').click();
    picker.by('review-button').click();

    // Advance card revision externally to simulate a stale client revision on the same active card.
    const wf = await McpSwagWorkflow.findOne({ tenantId: tenant._id, name: 'Stale Revision Kit' });
    wf.conversation.cards.at(-1).revision += 1;
    wf.markModified('conversation');
    await wf.save();

    picker.by('confirm').click();
    await waitFor(() => picker.by('status').textContent.includes('current Swag Collection step'));
    expect(picker.by('count').textContent).toBe('1 selected');
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(0);

    // Status refresh in catch updated the card revision, so retrying confirms cleanly once.
    picker.by('confirm').click();
    await waitFor(() => picker.by('picker').classList.contains('swag-completed'));
    expect(await Collection.countDocuments({ tenantId: tenant._id, status: 'draft', shopId: null })).toBe(1);

    // A second stale picker instance for an already-completed card must lock without duplicating the draft.
    const { categories: c2 } = await categoriesCard('Already Completed Kit');
    const s2 = (await cardAction(c2, 'setCategories', { categories: ['Apparel'] }))._meta.swagResult;
    const opened2 = await tool(PICKER, nextArgs(s2));
    const stalePicker = await mount(SWAG_PICKER_URI, opened2, { alias: true });
    await waitFor(() => stalePicker.by('list').querySelector('button.select'));
    stalePicker.by('list').querySelector('button.select').click();
    stalePicker.by('review-button').click();

    const latest = (await cardAction(opened2._meta.swag, 'status'))._meta.swagResult;
    const staged = (await cardAction(latest, 'stageSelection', {
      ticketId: latest.state.pickerTicketId, catalogProductIds: [String(shirt._id)],
    }))._meta.swagResult;
    await cardAction(staged, 'confirmDraft', { ticketId: latest.state.pickerTicketId });

    stalePicker.by('confirm').click();
    await waitFor(() => stalePicker.by('picker').classList.contains('swag-completed'));
    expect(stalePicker.by('confirm').disabled).toBe(true);
    expect(await Collection.countDocuments({ tenantId: tenant._id, name: 'Already Completed Kit' })).toBe(1);
  });

  it('formats selected category names cleanly, collapses completed category card, and narrates naturally on product picker open', async () => {
    expect(formatSelectedCategoryNames([
      'Apparel',
      'Apparel > Apparel > Crew Neck',
      'Apparel > Apparel > Polo',
      'Apparel > Apparel > Hoodies & Sweatshirts',
      'Drinkware',
      'Stationery',
      'Bags',
    ])).toEqual([
      'Apparel',
      'Crew Neck',
      'Polo',
      'Hoodies & Sweatshirts',
      'Drinkware',
      'Stationery',
      'Bags',
    ]);
    expect(formatNaturalCategoryList([
      'Apparel', 'Crew Neck', 'Polo', 'Hoodies & Sweatshirts', 'Drinkware', 'Stationery', 'Bags',
    ])).toBe('Apparel, Crew Neck, Polo, Hoodies & Sweatshirts, Drinkware, Stationery, and Bags');
    expect(formatSelectedCategoryNames(['Men > Accessories', 'Women > Accessories'])).toEqual([
      'Men › Accessories',
      'Women › Accessories',
    ]);

    const apparelRoot = await Category.findOne({ slug: 'apparel' });
    const redundant = await Category.create({ name: 'Apparel', slug: 'apparel-nested', status: 'active', parentId: apparelRoot._id, depth: 1 });
    const polo = await Category.create({ name: 'Polo', slug: 'polo', status: 'active', parentId: redundant._id, depth: 2 });
    const drinkware = await Category.findOne({ slug: 'drinkware' });
    const bags = await Category.findOne({ slug: 'bags' });

    const setup = (await tool(SETUP, { name: 'Natural Categories Kit' }))._meta.swag;
    const savedName = (await cardAction(setup, 'setName', { name: 'Natural Categories Kit' }))._meta.swagResult;
    const openedCategories = await tool(CATEGORIES, nextArgs(savedName));

    // Normal completion: collapses to compact read-only bar without large summary, "Next step requested.", or "Check next step".
    const app = await mount(SWAG_CATEGORIES_URI, openedCategories);
    await waitFor(() => app.by('categories').querySelectorAll('input[type="checkbox"]').length > 0);
    for (const id of [String(polo._id), String(drinkware._id), String(bags._id)]) {
      const box = app.by('categories').querySelector(`input[value="${id}"]`);
      if (box) box.click();
    }
    // Expand Apparel if Polo checkbox is inside nested children; otherwise submit via saved card action.
    const boxes = [...app.by('categories').querySelectorAll('input[type="checkbox"]')];
    if (!boxes.some(box => box.checked)) boxes[0].click();
    app.by('continue').click();
    await waitFor(() => app.messages.length === 1);
    expect(app.by('setup').hidden).toBe(true);
    expect(app.by('fields').disabled).toBe(true);
    expect(app.by('summary').hidden).toBe(true);
    expect(app.by('title').textContent).toBe('✓ Categories selected');
    expect(app.by('status').textContent).toBe('');
    expect(app.by('retry').hidden).toBe(true);
    expect(app.win.document.querySelector('.sm-card').classList.contains('sm-compact')).toBe(true);
    expect(app.messages).toEqual(['Show products for my selected categories.']);

    // Backend state preserves exact saved categoryIds, and opening Product Picker returns natural ChatGPT narration.
    const setup2 = (await tool(SETUP, { name: 'Natural Reply Kit' }))._meta.swag;
    const saved2 = (await cardAction(setup2, 'setName', { name: 'Natural Reply Kit' }))._meta.swagResult;
    const cat2 = await tool(CATEGORIES, nextArgs(saved2));
    const savedCats = (await cardAction(cat2._meta.swag, 'setCategories', {
      categories: [String(apparelRoot._id), String(polo._id), String(drinkware._id), String(bags._id)],
    }))._meta.swagResult;
    expect(savedCats.card.summary.Categories).toBe('Apparel, Polo, Drinkware, Bags');
    expect(savedCats.card.summary.Categories).not.toContain('Apparel > Apparel');

    const openedPicker = await tool(PICKER, nextArgs(savedCats));
    expect(openedPicker.structuredContent.reply).toBe([
      '✅ **Categories selected!**',
      '',
      "I've added **Apparel, Polo, Drinkware, and Bags** to your collection.",
      '',
      "Now, let's choose the products you'd like to include.",
    ].join('\n'));
    expect(openedPicker.structuredContent.reply).not.toContain('Apparel > Apparel');
    expect(openedPicker.structuredContent.reply).not.toContain(String(polo._id));

    // Failed handoff recovery remains unobtrusive and functional without re-saving setCategories.
    const setup3 = (await tool(SETUP, { name: 'Handoff Retry Kit' }))._meta.swag;
    const saved3 = (await cardAction(setup3, 'setName', { name: 'Handoff Retry Kit' }))._meta.swagResult;
    const cat3 = await tool(CATEGORIES, nextArgs(saved3));
    const failing = await mount(SWAG_CATEGORIES_URI, cat3, { failHandoff: true });
    await waitFor(() => failing.by('categories').querySelectorAll('input[type="checkbox"]').length > 0);
    failing.by('categories').querySelector('input[type="checkbox"]').click();
    failing.by('continue').click();
    await waitFor(() => !failing.by('retry').hidden && !failing.by('retry').disabled);
    expect(failing.by('retry').textContent).toBe('Open next step');
    expect(failing.by('summary').hidden).toBe(true);
    failing.by('retry').click();
    await waitFor(() => failing.messages.length === 2 && failing.by('retry').hidden);
    expect(failing.calls.filter(call => call.action === 'setCategories')).toHaveLength(1);
    expect(failing.by('status').textContent).toBe('');
  });

  it('renders clean 6-item Swag picker with single-line header, circular +/- toggles, View more batching, and no search or inner scroll', async () => {
    const extra = Array.from({ length: 13 }, (_, index) => ({
      sku: `APP-${index + 1}`,
      name: `Apparel Item ${String(index + 1).padStart(2, '0')}`,
      category: 'Apparel',
      group: 'swag',
      basePriceInr: 350 + index * 10,
    }));
    await CatalogProduct.insertMany(extra);

    const { categories } = await categoriesCard('Wipro Store');
    const saved = (await cardAction(categories, 'setCategories', { categories: ['Apparel'] }))._meta.swagResult;
    const openedPicker = await tool(PICKER, nextArgs(saved));
    const picker = await mount(SWAG_PICKER_URI, openedPicker);

    await waitFor(() => picker.by('list').querySelectorAll('.product-row').length === 6);
    expect(picker.by('picker').querySelector('h1').textContent).toBe('Select products for Wipro Store');
    expect(picker.by('progress').textContent).toBe('6 of 14 products shown');
    expect(picker.by('count').textContent).toBe('0 selected');
    expect(picker.by('search-form')).toBeNull();
    expect(picker.win.document.querySelector('input[type="search"]')).toBeNull();
    expect(picker.win.getComputedStyle(picker.by('list')).overflow).toBe('visible');

    // Select first item using circular + button -> flips to −.
    picker.by('list').querySelector('button.select').click();
    expect(picker.by('list').querySelector('button.select').textContent).toBe('−');
    expect(picker.by('count').textContent).toBe('1 selected');

    // View more loads next batch of 6 (12 of 14) and preserves selection.
    expect(picker.by('view-more').hidden).toBe(false);
    expect(picker.by('view-more').textContent).toBe('View more');
    picker.by('view-more').click();
    await waitFor(() => picker.by('list').querySelectorAll('.product-row').length === 12);
    expect(picker.by('progress').textContent).toBe('12 of 14 products shown');
    expect(picker.by('count').textContent).toBe('1 selected');
    expect(picker.by('list').querySelector('button.select').textContent).toBe('−');

    // Final View more loads remaining 2 (14 of 14) and hides View more.
    picker.by('view-more').click();
    await waitFor(() => picker.by('list').querySelectorAll('.product-row').length === 14);
    expect(picker.by('progress').textContent).toBe('14 of 14 products shown');
    expect(picker.by('view-more').hidden).toBe(true);

    // Review selection opens review state with selected item intact.
    picker.by('review-button').click();
    expect(picker.by('review').hidden).toBe(false);
    expect(picker.by('view-more').hidden).toBe(true);
    expect(picker.by('confirm').hidden).toBe(false);
  });
});
