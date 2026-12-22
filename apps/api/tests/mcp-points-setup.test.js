import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import * as XLSX from 'xlsx';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { env } from '../src/config/env.js';
import { McpPointsSetup } from '../src/modules/mcp/mcpPointsSetup.model.js';
import { openPointsSetup, POINTS_RECIPIENTS_URI, pointsSetupAction, pointsSetupFile } from '../src/modules/mcp/pointsSetup.js';
import { readPointsSetupApp } from '../src/modules/mcp/pointsSetupApp.js';
import { connectTestDb, disconnectTestDb, clearTestDb } from './setup.js';
import { makeTenant, makeUser, makeFundedWallet, makeShop } from './helpers.js';
import { Campaign } from '../src/modules/campaigns/campaign.model.js';
import * as merge from '../src/modules/integrations/merge/merge.service.js';

const scopes = ['campaigns:draft', 'employees:read', 'employees:write', 'wallets:read', 'wallets:allocate', 'campaigns:send'];

async function company() {
  const tenant = await makeTenant();
  const { user } = await makeUser(tenant, 'company_admin');
  return { tenant, ctx: { authInfo: { scopes, extra: { tenantId: String(tenant._id), userId: String(user._id) } } } };
}

describe('MCP Send Points employee onboarding', () => {
  beforeAll(connectTestDb);
  beforeEach(clearTestDb);
  afterAll(disconnectTestDb);

  it('allows one initial setup submission, keeps its summary immutable, and still supports editing from recipients', async () => {
    const { ctx, tenant } = await company();
    const other = await company();
    const shop = await makeShop(tenant, { name: 'Rewards store', currencyMode: 'points' });
    const { setupId } = await openPointsSetup(ctx, {}, { conversational: true });
    const args = { setupId, action: 'configure', name: 'First campaign', shopId: String(shop._id) };
    const status = () => pointsSetupAction(ctx, { setupId, action: 'setupStatus' });
    const next = (caller = ctx) => openPointsSetup(caller, { setupId }, { recipients: true });
    await expect(next()).rejects.toMatchObject({ code: 'SETUP_INCOMPLETE' });
    expect(await status()).toEqual({ completion: null });
    const [a, b] = await Promise.allSettled([pointsSetupAction(ctx, args), pointsSetupAction(ctx, args)]);
    const results = [a, b];
    const completion = { name: args.name, storeName: shop.name, currency: 'points' };
    expect(results.filter(entry => entry.status === 'fulfilled').map(entry => entry.value.completion)).toEqual([completion]);
    expect(results.find(entry => entry.status === 'rejected')?.reason).toMatchObject({ code: 'SETUP_COMPLETED' });
    await expect(next(other.ctx)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(pointsSetupAction(other.ctx, { setupId, action: 'setupStatus' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const recipients = await next();
    expect(recipients).toMatchObject({ setupId, card: 'recipients', recipientsEditKey: expect.any(String) });
    await expect(pointsSetupAction(ctx, { ...args, name: 'Stale edit' })).rejects.toMatchObject({ code: 'SETUP_COMPLETED' });
    await pointsSetupAction(ctx, { ...args, name: 'Edited from recipients', recipientsEditKey: recipients.recipientsEditKey });
    expect(await next()).toMatchObject({ name: 'Edited from recipients' });
    expect(await status()).toEqual({ completion });
    expect(await openPointsSetup(ctx, { setupId })).toMatchObject({ card: 'setup', completion });
    expect(await Campaign.countDocuments({ tenantId: tenant._id })).toBe(0);
  });

  it.each(['host bridge', 'MCP message', 'rejected bridge'])('locks the setup after one %s handoff and renders recipients in a separate widget', async transport => {
    const { ctx, tenant } = await company();
    const shop = await makeShop(tenant, { name: 'Rewards store', currencyMode: 'inr' });
    await Contact.create({ tenantId: tenant._id, name: 'Ada Doe', email: 'ada@example.com' });
    const original = await openPointsSetup(ctx, {}, { conversational: true });
    const usesBridge = transport !== 'MCP message';
    const followUp = vi.fn(async () => {
      if (transport === 'rejected bridge') throw new Error('Host rejected');
      return {};
    });
    const postMessage = vi.fn();
    const callTool = vi.fn(async (_tool, args) => {
      const result = await pointsSetupAction(ctx, args);
      return { ...(args.action === 'configure' && { structuredContent: result }), _meta: { setupResult: result }, content: [] };
    });
    const windows = [];
    function mount(setup, uri) {
      const window = new Window({ url: 'https://widget.example.test' });
      windows.push(window);
      const parent = { postMessage(message) {
        if (message.method === 'ui/message') postMessage(message);
        queueMicrotask(() => window.dispatchEvent(new window.MessageEvent('message', {
          source: parent, data: { id: message.id, jsonrpc: '2.0', result: {} },
        })));
      } };
      Object.defineProperty(window, 'parent', { value: parent });
      window.openai = { toolResponseMetadata: { setup }, callTool,
        ...(usesBridge && { sendFollowUpMessage: followUp }) };
      window.document.write(readPointsSetupApp(uri).contents[0].text);
      window.eval(window.document.querySelector('script').textContent);
      return id => window.document.getElementById(id);
    }
    try {
      const by = mount(original);
      await vi.waitFor(() => expect(by('setup-form').hidden).toBe(false));
      by('store').querySelector('input').checked = true;
      by('store').dispatchEvent(new windows[0].Event('change'));
      by('acknowledge').checked = true;
      by('name').value = 'December rewards';
      by('configure-continue').click();
      by('configure-continue').click();
      await vi.waitFor(() => expect(windows[0].document.body.classList.contains('is-step-complete')).toBe(true));
      expect(by('setup-complete').hidden).toBe(true);
      expect(by('configuration').hidden).toBe(true);
      expect(by('configure-continue').disabled).toBe(true);
      expect(by('onboarding').hidden).toBe(true);
      expect(followUp.mock.calls.length + postMessage.mock.calls.length).toBe(1);
      const visible = JSON.stringify((usesBridge ? followUp : postMessage).mock.calls);
      expect(visible).toContain('Continue to recipient selection.');
      expect(visible).not.toMatch(/campaigns_open_points|setupId|[a-f0-9]{24}/);
      if (transport === 'rejected bridge') {
        await vi.waitFor(() => expect(by('status').textContent).toContain('Step saved. Ask ChatGPT'));
      }

      const refreshed = mount(original);
      const reopened = mount(await openPointsSetup(ctx, { setupId: original.setupId }));
      await vi.waitFor(() => expect(windows[1].document.body.classList.contains('is-step-complete')).toBe(true));
      for (const previous of [refreshed, reopened]) {
        expect(previous('setup-form').hidden).toBe(true);
        expect(previous('configuration').hidden).toBe(true);
        expect(previous('configure-continue').disabled).toBe(true);
        previous('configure-continue').click();
      }
      const recipients = mount(await openPointsSetup(ctx, { setupId: original.setupId }, { recipients: true }), POINTS_RECIPIENTS_URI);
      expect(recipients('onboarding').hidden).toBe(false);
      recipients('options').querySelector('button').click();
      expect(recipients('employees').textContent).toContain('Ada Doe');
      expect(by('onboarding').hidden).toBe(true);
      expect(callTool.mock.calls.filter(([, args]) => args.action === 'configure')).toHaveLength(1);
      expect(followUp.mock.calls.length + postMessage.mock.calls.length).toBe(1);
    } finally {
      await Promise.all(windows.map(window => window.happyDOM.abort()));
    }
  });

  it.each([
    ['uploadFile', 'rejected', 'NotReadableError'],
    ['uploadFile', 'timeout', 'TimeoutError'],
    ['uploadFile', 'missing_file_id', null],
    ['getFileDownloadUrl', 'rejected', null],
    ['getFileDownloadUrl', 'timeout', 'TimeoutError'],
    ['getFileDownloadUrl', 'missing_download_url', null],
  ])('logs safe diagnostics for %s %s', async (stage, classification, errorName) => {
    const window = new Window({ url: 'https://widget.example.test' });
    Object.defineProperty(window, 'parent', { value: { postMessage() {} } });
    const warn = vi.fn();
    Object.defineProperty(window, 'console', { value: { warn } });
    const setTimeout = window.setTimeout.bind(window);
    window.setTimeout = (callback, delay, ...args) => setTimeout(callback, delay === 60000 || delay === 12000 ? 10 : delay, ...args);
    const sensitive = 'https://example.test/private.xlsx?token=secret';
    const transfer = () => {
      if (classification === 'timeout') return new Promise(() => {});
      if (classification === 'rejected') return Promise.reject({ name: errorName || sensitive, message: sensitive });
      return Promise.resolve({});
    };
    const uploadFile = vi.fn(stage === 'uploadFile' ? transfer : async () => ({ fileId: 'private-id' }));
    const getFileDownloadUrl = vi.fn(transfer);
    const callTool = vi.fn();
    window.openai = {
      toolResponseMetadata: { setup: {
        setupId: 'a'.repeat(24), name: 'Rewards', shopId: 'b'.repeat(24), shops: [],
        recipientIds: [], page: { items: [], pagination: { total: 0 } },
      } },
      uploadFile, getFileDownloadUrl, callTool,
    };
    try {
      window.document.write(readPointsSetupApp().contents[0].text);
      window.eval(window.document.querySelector('script').textContent);
      const by = id => window.document.getElementById(id);
      const file = new window.File(['private spreadsheet bytes'], 'private.xlsx', {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      Object.defineProperty(by('spreadsheet'), 'files', { value: [file] });
      by('spreadsheet').dispatchEvent(new window.Event('change'));
      by('spreadsheet-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
      await vi.waitFor(() => expect(by('status').textContent).toBe(
        'ChatGPT could not transfer this spreadsheet. Try again or import from Contacts in ShelfMerch.',
      ));
      expect(warn).toHaveBeenCalledExactlyOnceWith('[ShelfMerch] Spreadsheet transfer', {
        stage, classification, errorName, mimeCategory: 'xlsx', sizeBytes: file.size, nativeFile: true,
      });
      expect(by('contacts-link').hidden).toBe(false);
      expect(getFileDownloadUrl).toHaveBeenCalledTimes(stage === 'uploadFile' ? 0 : 1);
      expect(callTool).not.toHaveBeenCalled();
    } finally {
      await window.happyDOM.abort();
    }
  });

  it.each(['points', 'inr'])('continues from the %s store rows when the bridge returns a public tool result', async (currencyMode) => {
    const { ctx, tenant } = await company();
    const shop = await makeShop(tenant, { name: 'Rewards store', currencyMode, activeListingKeys: ['test-product'] });
    await Contact.create({ tenantId: tenant._id, name: 'Ada Doe', email: 'ada@example.com' });
    const setup = await openPointsSetup(ctx);
    expect(setup.shops[0]).toMatchObject({ name: 'Rewards store', activeProductCount: 1, currencyMode });
    const window = new Window({ url: 'https://widget.example.test' });
    Object.defineProperty(window, 'parent', { value: { postMessage() {} } });
    const callTool = vi.fn(async (_name, args) => ({
      result: { mcp_tool_result: { structuredContent: await pointsSetupAction(ctx, args), content: [] } },
    }));
    window.openai = { toolResponseMetadata: { setup }, callTool };
    try {
      window.document.write(readPointsSetupApp().contents[0].text);
      window.eval(window.document.querySelector('script').textContent);
      const by = id => window.document.getElementById(id);
      const radio = by('store').querySelector('input[type=radio]');
      expect(by('store').textContent).toContain('Rewards store');
      expect(by('store').textContent).toContain((currencyMode === 'points' ? 'Points' : 'INR Credits') + ' · 1 active product');
      radio.checked = true;
      radio.dispatchEvent(new window.Event('change', { bubbles: true }));
      expect(by('currency-note').hidden).toBe(currencyMode === 'points');
      by('acknowledge').checked = currencyMode === 'inr';
      by('name').value = 'Employee rewards';
      by('setup-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
      await vi.waitFor(() => expect(by('onboarding').hidden, by('status').textContent).toBe(false));
      by('options').querySelector('button').click();
      expect(by('employees').textContent).toContain('Ada Doe');
      expect(callTool).toHaveBeenCalledExactlyOnceWith('campaigns_points_setup_action', {
        setupId: setup.setupId, action: 'configure', name: 'Employee rewards', shopId: String(shop._id),
        acknowledgeCredits: currencyMode === 'inr',
      });
      expect(await openPointsSetup(ctx, { setupId: setup.setupId })).toMatchObject({
        name: 'Employee rewards', shopId: String(shop._id), currency: currencyMode,
      });
    } finally {
      await window.happyDOM.abort();
    }
  });

  it('uses the replacement setup on Continue when the first setup is no longer available', async () => {
    const { ctx, tenant } = await company();
    const shop = await makeShop(tenant, { currencyMode: 'points' });
    const stale = await openPointsSetup(ctx);
    const fresh = await openPointsSetup(ctx);
    const owner = { tenantId: tenant._id, userId: ctx.authInfo.extra.userId };
    const persisted = await McpPointsSetup.findOne({ ...owner, _id: fresh.setupId });
    expect(persisted.expiresAt.getTime()).toBeGreaterThan(Date.now());
    await McpPointsSetup.deleteOne({ ...owner, _id: stale.setupId });
    const configure = { action: 'configure', name: 'Employee rewards', shopId: String(shop._id) };
    const { user: otherAdmin } = await makeUser(tenant, 'company_admin');
    const otherCtx = { authInfo: { ...ctx.authInfo, extra: { ...ctx.authInfo.extra, userId: String(otherAdmin._id) } } };
    await expect(pointsSetupAction(otherCtx, { ...configure, setupId: fresh.setupId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(pointsSetupAction(ctx, { ...configure, setupId: stale.setupId })).rejects.toMatchObject({
      code: 'NOT_FOUND', message: 'This campaign setup is unavailable or expired.',
    });
    const window = new Window({ url: 'https://widget.example.test' });
    Object.defineProperty(window, 'parent', { value: { postMessage() {} } });
    const callTool = vi.fn(async (_name, args) => ({ structuredContent: await pointsSetupAction(ctx, args) }));
    window.openai = { toolResponseMetadata: { setup: stale }, callTool };
    try {
      window.document.write(readPointsSetupApp().contents[0].text);
      window.eval(window.document.querySelector('script').textContent);
      const by = id => window.document.getElementById(id);
      const initialize = (setup, setupId = setup.setupId) => window.dispatchEvent(new window.CustomEvent('openai:set_globals', {
        detail: { globals: { toolResponseMetadata: { setup }, toolOutput: { setupId } } },
      }));
      initialize(fresh);
      initialize(stale, fresh.setupId);
      expect(by('store').querySelectorAll('input')).toHaveLength(1);
      by('store').querySelector('input').checked = true;
      by('name').value = configure.name;
      initialize(fresh);
      // An internally consistent replay from the old call must leave Step 1 intact.
      initialize(stale);
      by('setup-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
      await vi.waitFor(() => expect(by('onboarding').hidden, by('status').textContent).toBe(false));
      expect(callTool).toHaveBeenCalledExactlyOnceWith('campaigns_points_setup_action', {
        ...configure, setupId: fresh.setupId, acknowledgeCredits: false,
      });
      expect(await openPointsSetup(ctx, { setupId: fresh.setupId })).toMatchObject({
        name: configure.name, shopId: configure.shopId, currency: 'points',
      });
    } finally {
      await window.happyDOM.abort();
    }
  });

  it('offers an explicit restart after reconnecting to a different workspace', async () => {
    const original = await company();
    const current = await company();
    const oldShop = await makeShop(original.tenant, { name: 'Old workspace store' });
    await makeShop(current.tenant, { name: 'Current workspace store' });
    const stale = await openPointsSetup(original.ctx);
    let replacementId;
    const window = new Window({ url: 'https://widget.example.test' });
    Object.defineProperty(window, 'parent', { value: { postMessage() {} } });
    const callTool = vi.fn(async (name, args) => {
      if (name === 'campaigns_open_points_setup') {
        const setup = await openPointsSetup(current.ctx, args);
        replacementId = setup.setupId;
        return { structuredContent: { setupId: setup.setupId }, _meta: { setup } };
      }
      try {
        return { structuredContent: await pointsSetupAction(current.ctx, args) };
      } catch (error) {
        return { isError: true, structuredContent: { code: error.code }, content: [{ text: error.message }] };
      }
    });
    window.openai = { toolResponseMetadata: { setup: stale }, callTool };
    try {
      window.document.write(readPointsSetupApp().contents[0].text);
      window.eval(window.document.querySelector('script').textContent);
      const by = id => window.document.getElementById(id);
      const oldRadio = by('store').querySelector('input');
      expect(oldRadio.value).toBe(String(oldShop._id));
      oldRadio.checked = true;
      by('name').value = 'Old workspace campaign';
      by('setup-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
      await vi.waitFor(() => expect(by('restart-setup').hidden).toBe(false));
      expect(by('status').textContent).toBe('This setup is no longer available. Start a new setup in your connected workspace.');
      expect(callTool).toHaveBeenCalledTimes(1);
      by('restart-setup').click();
      await vi.waitFor(() => expect(by('store').textContent).toContain('Current workspace store'));
      expect(callTool).toHaveBeenLastCalledWith('campaigns_open_points_setup', {});
      expect(replacementId).not.toBe(stale.setupId);
      expect(await McpPointsSetup.findOne({
        tenantId: current.tenant._id, userId: current.ctx.authInfo.extra.userId, _id: replacementId,
      }).lean()).toMatchObject({ name: '', shopId: '', recipientIds: [] });
      expect(by('name').value).toBe('');
      expect(by('store').querySelector('input:checked')).toBeNull();
      expect(by('restart-setup').hidden).toBe(true);
    } finally {
      await window.happyDOM.abort();
    }
  });

  it('offers four onboarding options for an empty directory and requires confirmation to create contacts', async () => {
    const { ctx, tenant } = await company();
    const { setupId, page } = await openPointsSetup(ctx);
    expect(page.items).toEqual([]);
    const html = readPointsSetupApp().contents[0].text;
    for (const title of ['Select Existing Employees', 'Upload Excel / CSV', 'Import from HRMS', 'Add Employees Manually']) expect(html).toContain(title);
    const action = (action, args = {}) => pointsSetupAction(ctx, { setupId, action, ...args });
    await expect(action('saveEmployees', { confirmationId: 'missing' })).rejects.toMatchObject({ status: 409 });
    const rows = [{ name: 'Ada Doe', email: 'ada@example.com' }, { name: 'Invalid', email: 'bad' },
      { name: 'Duplicate', email: 'ADA@example.com' }];
    const review = await action('reviewEmployees', { rows });
    expect(review).toMatchObject({ newContacts: 1, invalid: 1, duplicates: 1 });
    expect(await Contact.countDocuments({ tenantId: tenant._id })).toBe(0);
    const result = await action('saveEmployees', { confirmationId: review.confirmationId });
    expect(result.result).toMatchObject({ added: 1 });
    expect(result.recipientIds).toEqual([]);
    expect(result.page.items[0].name).toBe('Ada Doe');
    await action('saveEmployees', { confirmationId: review.confirmationId });
    expect(await Contact.countDocuments({ tenantId: tenant._id })).toBe(1);
  });

  it.each(['csv', 'xlsx', 'xls'])('reads %s bytes and previews without persistence', async (format) => {
    const { ctx, tenant } = await company();
    const { setupId } = await openPointsSetup(ctx);
    const columns = [['First Name', 'Last Name', 'Email'], ['Ada', 'Doe', 'ada@example.com']];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(columns), 'Employees');
    const bytes = format === 'csv' ? Buffer.from(columns.map(row => row.join(',')).join('\n'))
      : XLSX.write(book, { type: 'buffer', bookType: format === 'xls' ? 'biff8' : 'xlsx' });
    const args = { setupId, file: { file_name: 'employees.' + format } };
    await expect(pointsSetupFile(ctx, args, async () => Buffer.from('%PDF-1.4'))).rejects.toMatchObject({ code: 'INVALID_FILE' });
    const review = await pointsSetupFile(ctx, args, async () => bytes);
    expect(review).toMatchObject({ newContacts: 1, invalid: 0, duplicates: 0 });
    expect(await Contact.countDocuments({ tenantId: tenant._id })).toBe(0);
    const result = await pointsSetupAction(ctx, { setupId, action: 'saveEmployees', confirmationId: review.confirmationId });
    expect(result.page.items[0].name).toBe('Ada Doe');
    expect(await pointsSetupFile(ctx, args, async () => bytes)).toMatchObject({ duplicates: 1, newContacts: 0 });
  });

  it.each(['local', 'library'])('uses the %s widget file bridge and returns to recipients after confirmed import', async (source) => {
    const { ctx, tenant } = await company();
    const setup = await openPointsSetup(ctx);
    const window = new Window({ url: 'https://widget.example.test' });
    const csv = 'Name,Email\nGrace Hopper,grace@example.com\n';
    const callTool = vi.fn(async (name, args) => ({
      _meta: { setupResult: name === 'campaigns_points_setup_import'
        ? await pointsSetupFile(ctx, args, async () => Buffer.from(csv))
        : await pointsSetupAction(ctx, args) },
    }));
    window.openai = {
      toolResponseMetadata: { setup: { ...setup, name: 'Test campaign', shopId: 'shop' } },
      callTool,
      uploadFile: source === 'local' ? vi.fn(async () => ({ fileId: 'test-file' })) : undefined,
      selectFiles: vi.fn(async () => [{ fileId: 'test-file', fileName: 'employees.csv', mimeType: 'text/csv' }]),
      getFileDownloadUrl: vi.fn(async () => ({ downloadUrl: 'https://files.oaiusercontent.com/test' })),
    };
    const parent = { postMessage() {} };
    Object.defineProperty(window, 'parent', { value: parent });
    try {
      window.document.write(readPointsSetupApp().contents[0].text);
      window.eval(window.document.querySelector('script').textContent);
      const by = id => window.document.getElementById(id);
      expect(by('manual').hidden).toBe(true);
      by('options').querySelectorAll('button')[1].click();
      await Promise.resolve();
      const file = new window.File([csv], 'employees.csv', { type: 'text/csv' });
      if (source === 'local') {
        Object.defineProperty(by('spreadsheet'), 'files', { value: [file] });
        by('spreadsheet').dispatchEvent(new window.Event('change'));
      } else {
        by('spreadsheet-library').click();
        await vi.waitFor(() => expect(by('spreadsheet-submit').disabled).toBe(false));
      }
      by('spreadsheet-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
      await vi.waitFor(() => expect(by('spreadsheet-review').textContent, by('status').textContent).toContain('Valid employees1'));
      if (source === 'local') expect(window.openai.uploadFile).toHaveBeenCalledWith(file);
      else expect(window.openai.selectFiles).toHaveBeenCalledOnce();
      expect(await Contact.countDocuments({ tenantId: tenant._id })).toBe(0);
      const confirm = by('spreadsheet-review').querySelector('button');
      confirm.click();
      confirm.click();
      await vi.waitFor(() => expect(by('employees').textContent).toContain('Grace Hopper'));
      expect(callTool.mock.calls.filter(([, args]) => args.action === 'saveEmployees')).toHaveLength(1);
      expect(by('count').textContent).toBe('0 selected');
    } finally {
      await window.happyDOM.abort();
    }
  });

  it('paginates, searches by work email, preserves selection, and rejects cross-tenant access', async () => {
    const { ctx, tenant } = await company();
    const other = await company();
    const items = await Contact.insertMany(Array.from({ length: 56 }, (_, i) => ({
      tenantId: tenant._id, name: 'Employee ' + String(i).padStart(2, '0'), email: 'person' + i + '@example.com',
      department: i % 2 ? 'Sales' : 'Engineering',
    })));
    const foreign = await Contact.create({ tenantId: other.tenant._id, name: 'Foreign', email: 'foreign@example.com' });
    const { setupId, page } = await openPointsSetup(ctx);
    expect(page.pagination).toMatchObject({ total: 56, totalPages: 3 });
    const action = (action, args = {}) => pointsSetupAction(ctx, { setupId, action, ...args });
    const page3 = await action('directory', { page: 3 });
    expect(page3.page.items).toHaveLength(6);
    const found = await action('directory', { query: 'person55@', department: 'Sales' });
    expect(found.page.items.map(item => item.name)).toEqual(['Employee 55']);
    const ids = [String(items[0]._id), String(items[55]._id)];
    await action('selection', { ids });
    expect((await openPointsSetup(ctx, { setupId })).recipientIds).toEqual(ids);
    await expect(openPointsSetup(other.ctx, { setupId })).rejects.toMatchObject({ status: 404 });
    await expect(action('selection', { ids: [String(foreign._id)] })).rejects.toMatchObject({ status: 404 });
    await expect(pointsSetupAction({ authInfo: { ...ctx.authInfo, scopes: scopes.slice(0, 2) } },
      { setupId, action: 'reviewEmployees', rows: [] })).rejects.toMatchObject({ status: 403 });
  });

  it('restores a provider handoff and handles expiry and cancellation', async () => {
    const previous = env.MERGE_API_KEY;
    env.MERGE_API_KEY = 'test-key-unused-for-local-handoff';
    try {
      const { ctx } = await company();
      const { setupId } = await openPointsSetup(ctx);
      const action = (action, args = {}) => pointsSetupAction(ctx, { setupId, action, ...args });
      const start = await action('connectHris', { provider: 'workday' });
      expect(new URL(start.url).searchParams.get('provider')).toBe('workday');
      expect((await action('hris')).handoff.provider).toBe('workday');
      expect((await action('checkHris')).handoff.provider).toBe('workday');
      await McpPointsSetup.updateOne({ _id: setupId, tenantId: ctx.authInfo.extra.tenantId },
        { $set: { 'hrisHandoff.expiresAt': new Date(0) } });
      await expect(action('checkHris')).rejects.toMatchObject({ status: 410 });
      expect((await action('cancelHris')).handoff).toBeNull();
    } finally {
      env.MERGE_API_KEY = previous;
    }
  });

  it('keeps campaign state and previews the actual points and INR conversions without sending', async () => {
    const { ctx, tenant } = await company();
    const wallet = await makeFundedWallet(tenant, { amount: 1000 });
    const points = await makeShop(tenant, { currencyMode: 'points', name: 'Points store' });
    const credits = await makeShop(tenant, { currencyMode: 'inr', name: 'Credits store' });
    const contact = await Contact.create({ tenantId: tenant._id, name: 'Ada', email: 'ada@example.com' });
    const { setupId } = await openPointsSetup(ctx);
    const action = (action, args = {}) => pointsSetupAction(ctx, { setupId, action, ...args });
    const name = 'New hire rewards';
    await action('configure', { name, shopId: String(points._id) });
    await action('selection', { ids: [String(contact._id)] });
    const reward = { walletId: String(wallet._id), amount: 500 };
    expect((await action('reviewSend', reward)).preview).toMatchObject({ recipientCount: 1, totalBudget: 250 });
    await expect(action('configure', { name, shopId: String(credits._id) })).rejects.toMatchObject({ status: 422 });
    await action('configure', { name, shopId: String(credits._id), acknowledgeCredits: true });
    expect((await action('reviewSend', reward)).preview).toMatchObject({ recipientCount: 1, totalBudget: 500 });
    expect(await openPointsSetup(ctx, { setupId })).toMatchObject({ name, currency: 'inr', recipientIds: [String(contact._id)] });
    await expect(action('reviewSend', { ...reward, amount: 2000 })).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
    expect(await Campaign.countDocuments({ tenantId: tenant._id })).toBe(0);
  });

  it('requests a sync only for a verified connected provider in the same tenant', async () => {
    const prior = env.MERGE_API_KEY;
    env.MERGE_API_KEY = 'configured-for-test';
    const connection = { status: 'connected', encryptedAccountToken: 'never-returned' };
    const list = vi.spyOn(merge, 'listMergeConnections').mockResolvedValue({
      connections: [{ provider: 'workday', status: 'connected', id: 'test-id', lastSyncStatus: 'idle' }],
    });
    const owned = vi.spyOn(merge, 'getOwnedMergeConnection').mockResolvedValue(connection);
    const enqueue = vi.spyOn(merge, 'enqueueMergeConnectionSync').mockResolvedValue({ queued: true });
    try {
      const { ctx, tenant } = await company();
      const { setupId } = await openPointsSetup(ctx);
      const action = (provider) => pointsSetupAction(ctx, { setupId, action: 'syncHris', provider });
      await expect(action('bamboohr')).rejects.toMatchObject({ status: 409 });
      expect(enqueue).not.toHaveBeenCalled();
      const result = await action('workday');
      expect(result.queued).toBe(true);
      expect(owned).toHaveBeenCalledWith(expect.objectContaining({ tenantId: String(tenant._id), connectionId: 'test-id' }));
      expect(enqueue).toHaveBeenCalledWith(connection, expect.objectContaining({ reason: 'manual' }));
      expect(JSON.stringify(result)).not.toContain('never-returned');
    } finally {
      env.MERGE_API_KEY = prior;
      list.mockRestore();
      owned.mockRestore();
      enqueue.mockRestore();
    }
  });
});
