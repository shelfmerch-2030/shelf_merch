import { createHash, randomBytes } from 'node:crypto';
import { Window } from 'happy-dom';
import { beforeAll, afterAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { connectTestDb, clearTestDb, disconnectTestDb } from './setup.js';
import { authHeader, makeTenant, makeUser } from './helpers.js';
import { createApp } from '../src/app.js';
import {
  LOCAL_OAUTH_CLIENT_ID,
  LOCAL_OAUTH_REDIRECT_URI,
  mcpResourceUrl,
} from '../src/modules/oauth/oauth.config.js';
import {
  WALLETS_OPEN_SETUP_DESCRIPTION,
  WALLETS_PREPARE_SETUP_DESCRIPTION,
  openWalletSetup,
  walletsOpenSetupInputSchema,
  walletsPrepareSetupInputSchema,
} from '../src/modules/mcp/walletsSetupWrite.js';
import { WALLET_SETUP_URI } from '../src/modules/mcp/walletSetupApp.js';
import { Wallet } from '../src/modules/wallets/wallet.model.js';
import { McpWriteConfirmation } from '../src/modules/mcp/mcpWriteConfirmation.model.js';

const PROTOCOL = '2026-07-28';

const CONTACT = {
  address: '12 MG Road',
  pinCode: '560001',
  mobileNumber: '9876543210',
  gstin: '29ABCDE1234F1Z5',
};

const COMPLETE_FORM = {
  name: 'Org Budget 2026',
  amount: 50_000,
  fundingMethod: 'online',
  ...CONTACT,
};

let app;
let tenant;
let admin;
const windows = [];

function s256(verifier) {
  return createHash('sha256').update(verifier).digest('base64url');
}

function rpcBody(res) {
  if (res.body && typeof res.body.jsonrpc === 'string') return res.body;
  const text = res.text || '';
  const line = text.split(/\r?\n/).find((row) => row.startsWith('data: '));
  if (!line) return null;
  return JSON.parse(line.slice('data: '.length));
}

function mcpRequest(token, method, params = {}) {
  const req = request(app)
    .post('/mcp')
    .set('Accept', 'application/json, text/event-stream')
    .set('Content-Type', 'application/json')
    .set('MCP-Protocol-Version', PROTOCOL)
    .set('mcp-method', method);
  if (typeof params.name === 'string') req.set('Mcp-Name', params.name);
  if (method === 'resources/read') req.set('Mcp-Name', params.uri);
  if (token) req.set(authHeader(token));
  return req.send({
    jsonrpc: '2.0',
    id: 1,
    method,
    params: {
      ...params,
      _meta: {
        'io.modelcontextprotocol/protocolVersion': PROTOCOL,
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    },
  });
}

async function issueOauth(session, scope) {
  const agent = request.agent(app);
  const verifier = randomBytes(32).toString('base64url');
  const started = await agent.get('/auth').redirects(0).query({
    client_id: LOCAL_OAUTH_CLIENT_ID,
    redirect_uri: LOCAL_OAUTH_REDIRECT_URI,
    response_type: 'code',
    scope,
    resource: mcpResourceUrl(),
    state: 'wallet-setup-routing',
    code_challenge: s256(verifier),
    code_challenge_method: 'S256',
  });
  expect([302, 303]).toContain(started.status);
  const decision = await agent
    .post('/oauth/consent/decision')
    .set(authHeader(session.token))
    .send({ decision: 'allow', tenantId: String(tenant._id) });
  expect(decision.status, JSON.stringify(decision.body)).toBe(200);
  const resumed = await agent.get(new URL(decision.body.resumeUrl).pathname).redirects(0);
  const redirected = new URL(resumed.headers.location, 'http://127.0.0.1');
  const exchanged = await request(app).post('/token').type('form').send({
    grant_type: 'authorization_code',
    code: redirected.searchParams.get('code'),
    redirect_uri: LOCAL_OAUTH_REDIRECT_URI,
    client_id: LOCAL_OAUTH_CLIENT_ID,
    code_verifier: verifier,
    resource: mcpResourceUrl(),
  });
  expect(exchanged.status, JSON.stringify(exchanged.body)).toBe(200);
  return exchanged.body.access_token;
}

async function mountBudgetCard(token) {
  const cardRes = await mcpRequest(token, 'resources/read', { uri: WALLET_SETUP_URI });
  expect(cardRes.status, cardRes.text).toBe(200);
  const html = rpcBody(cardRes).result.contents[0].text;
  const win = new Window({ url: 'https://chatgpt.com/wallet-setup' });
  windows.push(win);
  const toolCalls = [];

  async function callServerTool(name, args) {
    toolCalls.push({ name, args });
    const res = await mcpRequest(token, 'tools/call', { name, arguments: args });
    const parsed = rpcBody(res).result;
    toolCalls[toolCalls.length - 1].result = parsed;
    return parsed;
  }

  win.openai = {
    theme: 'light',
    callTool: (name, args) => callServerTool(name, args),
  };

  Object.defineProperty(win, 'parent', {
    value: {
      postMessage(data) {
        if (!data?.id) return;
        void (async () => {
          let result = {};
          if (data.method === 'ui/initialize') result = { hostContext: { theme: 'light' } };
          else if (data.method === 'tools/call') {
            result = await callServerTool(data.params.name, data.params.arguments || {});
          }
          win.dispatchEvent(new win.MessageEvent('message', {
            source: win.parent,
            data: { jsonrpc: '2.0', id: data.id, result },
          }));
        })();
      },
    },
  });

  win.document.write(html);
  win.document.close();
  win.eval(win.document.querySelector('script').textContent);
  const by = (id) => win.document.getElementById(id);
  return { win, by, toolCalls };
}

beforeAll(async () => {
  await connectTestDb();
  app = createApp();
});

afterAll(disconnectTestDb);

beforeEach(async () => {
  await clearTestDb();
  tenant = await makeTenant({ slug: 'wallet-setup-routing' });
  admin = await makeUser(tenant, 'company_admin', 'tenant');
});

afterEach(() => {
  while (windows.length) windows.pop().close();
});

describe('organisation budget setup guided card routing', () => {
  it('exposes a zero-required-input launcher and keeps prepare strict', () => {
    expect(walletsOpenSetupInputSchema.safeParse({}).success).toBe(true);
    expect(walletsOpenSetupInputSchema.safeParse({ name: 'Prefill Only' }).success).toBe(true);
    expect(walletsPrepareSetupInputSchema.safeParse({}).success).toBe(false);
    expect(walletsPrepareSetupInputSchema.safeParse({ name: 'Only name' }).success).toBe(false);
    expect(walletsPrepareSetupInputSchema.safeParse(COMPLETE_FORM).success).toBe(true);

    expect(WALLETS_OPEN_SETUP_DESCRIPTION).toMatch(/no required arguments/i);
    expect(WALLETS_OPEN_SETUP_DESCRIPTION).toMatch(/interactive budget setup card/i);
    expect(WALLETS_OPEN_SETUP_DESCRIPTION).toMatch(/does not create a wallet/i);
    expect(WALLETS_OPEN_SETUP_DESCRIPTION).not.toMatch(/Collect every required field before calling/i);
    expect(WALLETS_PREPARE_SETUP_DESCRIPTION).toMatch(/Do not call this tool to open the setup form/i);
  });

  it('opens with empty arguments, renders the budget form, and hands completed values to prepare for preview', async () => {
    const opened = await openWalletSetup({ tenantId: tenant._id, input: {} });
    expect(opened).toMatchObject({
      availability: 'not_configured',
    });
    expect(opened.reply).toMatch(/setup card/i);
    expect(opened.reply).toMatch(/does not create a wallet/i);

    const token = await issueOauth(admin, 'catalog:read wallets:read wallets:setup');
    const tools = await mcpRequest(token, 'tools/list');
    expect(tools.status, tools.text).toBe(200);
    const byName = new Map(rpcBody(tools).result.tools.map((tool) => [tool.name, tool]));
    const open = byName.get('wallets_open_setup');
    expect(open?._meta?.ui?.resourceUri).toBe(WALLET_SETUP_URI);
    expect(open?._meta?.['openai/outputTemplate']).toBe(WALLET_SETUP_URI);
    expect(open?.inputSchema?.required || []).toEqual([]);
    expect(byName.has('wallets_setup_card_action')).toBe(true);

    const empty = await mcpRequest(token, 'tools/call', { name: 'wallets_open_setup', arguments: {} });
    expect(empty.status, empty.text).toBe(200);
    const emptyResult = rpcBody(empty).result;
    expect(emptyResult.isError).not.toBe(true);
    expect(emptyResult.structuredContent).toMatchObject({ availability: 'not_configured' });
    expect(emptyResult._meta.walletSetup.availability).toBe('not_configured');
    expect(await McpWriteConfirmation.countDocuments({ tenantId: tenant._id })).toBe(0);
    expect(await Wallet.countDocuments({ tenantId: tenant._id })).toBe(0);

    const { win, by, toolCalls } = await mountBudgetCard(token);
    expect(by('step-details').hidden).toBe(false);
    expect(by('budget-name')).toBeTruthy();
    expect(by('address')).toBeTruthy();
    expect(by('gstin')).toBeTruthy();
    expect(by('step-details').textContent).toMatch(/Budget name/i);
    expect(by('step-details').textContent).toMatch(/GSTIN/i);

    by('budget-name').value = COMPLETE_FORM.name;
    by('budget-name').dispatchEvent(new win.Event('input', { bubbles: true }));
    by('budget-amount').value = String(COMPLETE_FORM.amount);
    by('budget-amount').dispatchEvent(new win.Event('input', { bubbles: true }));
    by('address').value = COMPLETE_FORM.address;
    by('address').dispatchEvent(new win.Event('input', { bubbles: true }));
    by('pin-code').value = COMPLETE_FORM.pinCode;
    by('pin-code').dispatchEvent(new win.Event('input', { bubbles: true }));
    by('mobile-number').value = COMPLETE_FORM.mobileNumber;
    by('mobile-number').dispatchEvent(new win.Event('input', { bubbles: true }));
    by('gstin').value = COMPLETE_FORM.gstin;
    by('gstin').dispatchEvent(new win.Event('input', { bubbles: true }));
    const online = win.document.querySelector('input[name="fundingMethod"][value="online"]');
    online.checked = true;
    online.dispatchEvent(new win.Event('change', { bubbles: true }));

    expect(by('details-next').disabled).toBe(false);
    by('step-details').dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    for (let i = 0; i < 40 && by('step-review').hidden; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    expect(by('step-review').hidden).toBe(false);
    const previewCall = toolCalls.find((call) => call.name === 'wallets_setup_card_action' && call.args?.action === 'preparePreview');
    expect(previewCall).toBeTruthy();
    expect(previewCall.args).toMatchObject({
      name: COMPLETE_FORM.name,
      amount: COMPLETE_FORM.amount,
      fundingMethod: 'online',
      address: COMPLETE_FORM.address,
      pinCode: COMPLETE_FORM.pinCode,
      mobileNumber: COMPLETE_FORM.mobileNumber,
      gstin: COMPLETE_FORM.gstin,
    });
    expect(previewCall.result?.isError).not.toBe(true);
    expect(previewCall.result?._meta?.walletSetupResult?.confirmationId).toBeTruthy();
    expect(previewCall.result?._meta?.walletSetupResult?.preview?.name).toBe(COMPLETE_FORM.name);
    expect(await McpWriteConfirmation.countDocuments({ tenantId: tenant._id })).toBe(1);
    expect(await Wallet.countDocuments({ tenantId: tenant._id })).toBe(0);

    by('review-confirm').click();
    for (let i = 0; i < 40 && by('step-done').hidden; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(by('step-done').hidden).toBe(false);
    expect(by('done-rows').textContent).toContain(COMPLETE_FORM.name);
    expect(await Wallet.countDocuments({ tenantId: tenant._id })).toBe(1);
  });

  it('does not restart first-time setup when a wallet already exists', async () => {
    await Wallet.create({
      tenantId: tenant._id,
      name: 'Existing Org Budget',
      currency: 'INR',
      status: 'active',
      balance: 10_000,
      fundingMethod: 'online',
    });
    const opened = await openWalletSetup({ tenantId: tenant._id, input: {} });
    expect(opened).toMatchObject({ availability: 'configured' });
    expect(opened.reply).toMatch(/wallets_open_topup|budget_prepare_allocation/);
  });
});