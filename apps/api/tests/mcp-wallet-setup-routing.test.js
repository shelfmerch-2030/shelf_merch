import { createHash, randomBytes } from 'node:crypto';
import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest';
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
  BUDGET_PREPARE_DESCRIPTION,
} from '../src/modules/mcp/budgetsWrite.js';
import {
  WALLETS_OPEN_SETUP_DESCRIPTION,
  WALLETS_PREPARE_SETUP_DESCRIPTION,
  openWalletSetup,
  walletsOpenSetupInputSchema,
  walletsPrepareSetupInputSchema,
} from '../src/modules/mcp/walletsSetupWrite.js';
import { WALLETS_PREPARE_TOPUP_DESCRIPTION } from '../src/modules/mcp/walletsTopupWrite.js';
import { WALLET_BALANCES_DESCRIPTION } from '../src/modules/mcp/walletsRead.js';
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

describe('organisation budget setup natural-language routing metadata', () => {
  it('routes setup phrases to wallets_open_setup as the interactive form opener', () => {
    for (const phrase of [
      'set up organisation budget',
      'create company budget',
      'configure initial wallet',
    ]) {
      expect(WALLETS_OPEN_SETUP_DESCRIPTION.toLowerCase()).toContain(phrase);
    }
    expect(WALLETS_OPEN_SETUP_DESCRIPTION).toMatch(/interactive organisation budget setup form/i);
    expect(WALLETS_OPEN_SETUP_DESCRIPTION).toMatch(/Do not ask for those fields in chat/i);
    expect(WALLETS_OPEN_SETUP_DESCRIPTION).toMatch(/Do not call wallets_prepare_setup to open the form/i);
    expect(WALLETS_OPEN_SETUP_DESCRIPTION).not.toMatch(/Collect every required field before calling/i);
    expect(WALLETS_OPEN_SETUP_DESCRIPTION).not.toMatch(/call wallets_prepare_setup next so ChatGPT opens/i);
    expect(WALLETS_OPEN_SETUP_DESCRIPTION).toMatch(/budget_prepare_allocation/);
    expect(WALLETS_OPEN_SETUP_DESCRIPTION).toMatch(/wallets_open_topup|wallets_prepare_topup/);

    expect(WALLETS_PREPARE_SETUP_DESCRIPTION).toMatch(/Call only after the wallets_open_setup interactive form is submitted/i);
    expect(WALLETS_PREPARE_SETUP_DESCRIPTION).toMatch(/Do not call this tool to open the setup form/i);
    expect(WALLETS_PREPARE_SETUP_DESCRIPTION).not.toMatch(/Collect every required field before calling/i);
    expect(WALLETS_PREPARE_SETUP_DESCRIPTION).toMatch(/budget_prepare_allocation/);
    expect(WALLETS_PREPARE_SETUP_DESCRIPTION).toMatch(/wallets_open_topup|wallets_prepare_topup/);

    expect(WALLET_BALANCES_DESCRIPTION).toMatch(/wallets_open_setup/);
    expect(WALLET_BALANCES_DESCRIPTION).toMatch(/do not call wallets_prepare_setup until that form is submitted/i);
    expect(BUDGET_PREPARE_DESCRIPTION).toMatch(/wallets_open_setup|wallets_prepare_setup/);
    expect(WALLETS_PREPARE_TOPUP_DESCRIPTION).toMatch(/wallets_open_setup|wallets_prepare_setup/);

    // Open carries the same interactive form schema as prepare (required budget + billing fields).
    expect(walletsOpenSetupInputSchema.safeParse({}).success).toBe(false);
    expect(walletsOpenSetupInputSchema.safeParse({ name: 'Only name' }).success).toBe(false);
    expect(walletsOpenSetupInputSchema.safeParse(COMPLETE_FORM).success).toBe(true);
    expect(walletsPrepareSetupInputSchema.safeParse({ name: 'Only name' }).success).toBe(false);
    expect(walletsPrepareSetupInputSchema.safeParse(COMPLETE_FORM).success).toBe(true);
  });

  it('opens the form on wallets_open_setup and only hands completed values to prepare', async () => {
    const opened = await openWalletSetup({ tenantId: tenant._id, input: COMPLETE_FORM });
    expect(opened).toMatchObject({
      availability: 'not_configured',
      nextTool: 'wallets_prepare_setup',
      collectInChat: false,
      setup: expect.objectContaining({
        name: COMPLETE_FORM.name,
        amount: COMPLETE_FORM.amount,
        fundingMethod: COMPLETE_FORM.fundingMethod,
        address: COMPLETE_FORM.address,
        pinCode: COMPLETE_FORM.pinCode,
        mobileNumber: COMPLETE_FORM.mobileNumber,
        gstin: COMPLETE_FORM.gstin,
      }),
    });
    expect(opened.confirmationId).toBeUndefined();
    expect(opened.reply).toMatch(/form submitted/i);
    expect(opened.reply).toMatch(/wallets_prepare_setup/);
    expect(opened.reply).not.toMatch(/so the interactive setup form opens/i);
    expect(await McpWriteConfirmation.countDocuments({ tenantId: tenant._id })).toBe(0);

    const token = await issueOauth(admin, 'catalog:read wallets:read wallets:setup');
    const tools = await mcpRequest(token, 'tools/list');
    expect(tools.status, tools.text).toBe(200);
    const byName = new Map(rpcBody(tools).result.tools.map((tool) => [tool.name, tool]));
    const open = byName.get('wallets_open_setup');
    const prepare = byName.get('wallets_prepare_setup');
    expect(open?.title).toMatch(/organisation budget/i);
    expect(open?.description).toContain('set up organisation budget');
    expect(open?.description).toMatch(/opens the interactive organisation budget setup form/i);
    expect(open?.description).not.toContain('Collect every required field before calling');
    expect(open?.description).not.toMatch(/call wallets_prepare_setup next so ChatGPT opens/i);
    expect(open?.inputSchema?.required || open?.inputSchema?.properties).toBeTruthy();
    const required = open?.inputSchema?.required || [];
    for (const field of ['name', 'address', 'pinCode', 'mobileNumber', 'gstin']) {
      expect(required, `open schema should require ${field}`).toContain(field);
      expect(open.inputSchema.properties?.[field]).toBeTruthy();
      expect(prepare.inputSchema.properties?.[field]).toBeTruthy();
    }
    expect(prepare?.description).toMatch(/Call only after the wallets_open_setup interactive form is submitted/i);
    expect(prepare?.description).toMatch(/Do not call this tool to open the setup form/i);

    const empty = await mcpRequest(token, 'tools/call', { name: 'wallets_open_setup', arguments: {} });
    expect(empty.status, empty.text).toBe(200);
    const emptyResult = rpcBody(empty).result;
    expect(emptyResult.isError).toBe(true);

    const call = await mcpRequest(token, 'tools/call', {
      name: 'wallets_open_setup',
      arguments: COMPLETE_FORM,
    });
    expect(call.status, call.text).toBe(200);
    const result = rpcBody(call).result;
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      availability: 'not_configured',
      nextTool: 'wallets_prepare_setup',
      collectInChat: false,
      setup: expect.objectContaining({ name: COMPLETE_FORM.name, gstin: COMPLETE_FORM.gstin }),
    });
    expect(result.structuredContent.confirmationId).toBeUndefined();
    expect(await McpWriteConfirmation.countDocuments({ tenantId: tenant._id })).toBe(0);

    const prepared = await mcpRequest(token, 'tools/call', {
      name: 'wallets_prepare_setup',
      arguments: result.structuredContent.setup,
    });
    expect(prepared.status, prepared.text).toBe(200);
    const preparedResult = rpcBody(prepared).result;
    expect(preparedResult.isError).not.toBe(true);
    expect(preparedResult.structuredContent.confirmationId).toBeTruthy();
    expect(await McpWriteConfirmation.countDocuments({ tenantId: tenant._id })).toBe(1);
  });

  it('does not route existing-wallet tenants into first-time setup', async () => {
    await Wallet.create({
      tenantId: tenant._id,
      name: 'Existing Org Budget',
      currency: 'INR',
      status: 'active',
      balance: 10_000,
      fundingMethod: 'online',
    });
    const opened = await openWalletSetup({ tenantId: tenant._id, input: COMPLETE_FORM });
    expect(opened).toMatchObject({ availability: 'configured' });
    expect(opened.nextTool).toBeUndefined();
    expect(opened.setup).toBeUndefined();
    expect(opened.reply).toMatch(/wallets_open_topup|budget_prepare_allocation/);
    expect(opened.reply).not.toMatch(/wallets_prepare_setup/);
  });
});