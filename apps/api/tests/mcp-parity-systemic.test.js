import { createHash, randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { clearTestDb, connectTestDb, disconnectTestDb } from './setup.js';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { makeTenant, makeUser } from './helpers.js';
import { clearTenantLimitCache } from '../src/services/tenantGuardrails.service.js';
import {
  LOCAL_OAUTH_CLIENT_ID,
  LOCAL_OAUTH_REDIRECT_URI,
  mcpResourceUrl,
  oauthIssuer,
} from '../src/modules/oauth/oauth.config.js';
import { shelfMerchMcpHandler } from '../src/modules/mcp/createShelfMerchMcp.js';
import { Shop } from '../src/modules/shops/shop.model.js';
import { Wallet } from '../src/modules/wallets/wallet.model.js';
import { WalletTransaction } from '../src/modules/wallets/walletTransaction.model.js';
import { Entity } from '../src/modules/entities/entity.model.js';
import { Category } from '../src/modules/catalog/category.model.js';
import { CatalogProduct } from '../src/modules/catalog/catalogProduct.model.js';
import { Collection } from '../src/modules/collections/collection.model.js';
import { DEFAULT_STORE_BUILDER_CATEGORIES } from '../src/modules/shops/storeBuilderCategories.js';
import { readSwagPhase4App, SWAG_STORE_URI } from '../src/modules/mcp/swagPhase4App.js';
import { readSwagSetupApp, SWAG_CATEGORIES_URI } from '../src/modules/mcp/swagSetupApp.js';
import { readCollectionPickerApp, SWAG_PICKER_URI } from '../src/modules/mcp/collectionPickerApp.js';
import { readSwagPhase3App, SWAG_ARTWORK_URI } from '../src/modules/mcp/swagPhase3App.js';

const PROTOCOL = '2026-07-28';

const savedEnv = {};
function setEnv(patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in savedEnv)) savedEnv[k] = env[k];
    env[k] = v;
  }
}

function restoreEnv() {
  for (const [k, v] of Object.entries(savedEnv)) env[k] = v;
  for (const k of Object.keys(savedEnv)) delete savedEnv[k];
}

function s256(verifier) {
  return createHash('sha256').update(verifier).digest('base64url');
}

function rpcBody(res) {
  if (res.body && typeof res.body === 'object' && res.body.jsonrpc) return res.body;
  const line = String(res.text || '').split(/\r?\n/).find((row) => row.startsWith('data: '));
  return line ? JSON.parse(line.slice('data: '.length)) : res.body;
}

async function listToolsForEnv(appEnvValue, origin) {
  setEnv({
    APP_ENV: appEnvValue,
    APP_URL: origin,
    CLIENT_URL: origin,
    MCP_GUIDED_SWAG_ENABLED: 'true',
    MCP_CONVERSATIONAL_POINTS_ENABLED: 'true',
    MCP_WALLET_TOPUP_ENABLED: 'true',
    MCP_S3_PDF_UPLOAD_ENABLED: 'false',
    MCP_S3_POINTS_IMPORT_ENABLED: 'false',
  });
  const response = await shelfMerchMcpHandler.fetch(
    new Request(`${origin}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    }),
  );
  expect(response.status).toBe(200);
  const raw = await response.text();
  const dataLine = raw.split(/\r?\n/).find((line) => line.startsWith('data:'));
  const body = JSON.parse(dataLine ? dataLine.slice(5).trim() : raw);
  return body?.result?.tools ?? [];
}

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

function makeLogoPng() {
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
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('pHYs', phys), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

let app;

function mcpCall(token, method, params = {}) {
  const req = request(app)
    .post('/mcp')
    .set('Accept', 'application/json, text/event-stream')
    .set('Content-Type', 'application/json')
    .set('MCP-Protocol-Version', PROTOCOL)
    .set('Mcp-Method', method);
  if (typeof params.name === 'string') req.set('Mcp-Name', params.name);
  if (method === 'resources/read') req.set('Mcp-Name', params.uri);
  if (token) req.set('Authorization', 'Bearer ' + token);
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

async function issueOauth(tenant, userSession, scope) {
  const agent = request.agent(app);
  const verifier = randomBytes(32).toString('base64url');
  const started = await agent.get('/auth').redirects(0).query({
    client_id: LOCAL_OAUTH_CLIENT_ID,
    redirect_uri: LOCAL_OAUTH_REDIRECT_URI,
    response_type: 'code',
    scope,
    resource: mcpResourceUrl(),
    state: 'parity-state',
    code_challenge: s256(verifier),
    code_challenge_method: 'S256',
  });
  expect([302, 303]).toContain(started.status);
  const decision = await agent
    .post('/oauth/consent/decision')
    .set('Authorization', 'Bearer ' + userSession.token)
    .send({ decision: 'allow', tenantId: String(tenant._id) });
  expect(decision.status).toBe(200);
  const resumed = await agent.get(new URL(decision.body.resumeUrl).pathname).redirects(0);
  const redirected = new URL(resumed.headers.location, oauthIssuer());
  const exchanged = await request(app).post('/token').type('form').send({
    grant_type: 'authorization_code',
    code: redirected.searchParams.get('code'),
    redirect_uri: LOCAL_OAUTH_REDIRECT_URI,
    client_id: LOCAL_OAUTH_CLIENT_ID,
    code_verifier: verifier,
    resource: mcpResourceUrl(),
  });
  expect(exchanged.status).toBe(200);
  return exchanged.body.access_token;
}

async function loginAdmin(tenant, role = 'company_admin') {
  const email = `${role}-${tenant.slug}-${randomBytes(3).toString('hex')}@test.io`;
  const password = 'correct-horse-1';
  const made = await makeUser(tenant, role, 'tenant', { email, password });
  const login = await request(app).post('/api/v1/auth/login').send({ email, password });
  expect(login.status).toBe(200);
  return { ...made, token: login.body.accessToken };
}

beforeAll(async () => {
  await connectTestDb();
  app = createApp();
});

afterAll(disconnectTestDb);

beforeEach(async () => {
  await clearTestDb();
  clearTenantLimitCache();
});

afterEach(() => {
  restoreEnv();
});

describe('MCP staging vs production manifest & routing parity', () => {
  it('registers identical effective MCP tool manifests in staging and production', async () => {
    const stagingTools = await listToolsForEnv('staging', 'https://staging.shelfmerch.io');
    const prodTools = await listToolsForEnv('production', 'https://shelfmerch.io');

    expect(prodTools.map((t) => t.name)).toEqual(stagingTools.map((t) => t.name));
    expect(prodTools).toEqual(stagingTools);
  });

  it('routes ChatGPT deterministically to guided tools while keeping legacy tools callable for non-ChatGPT clients', async () => {
    const tools = await listToolsForEnv('production', 'https://shelfmerch.io');
    const byName = new Map(tools.map((t) => [t.name, t]));

    // Guided public entry tools
    expect(byName.get('shops_open_create_setup')?._meta?.ui?.resourceUri).toBe('ui://shelfmerch/store-create-v4.html');
    expect(byName.get('shops_open_create_setup')?._meta?.['openai/visibility']).toBeUndefined();
    expect(byName.get('collections_open_swag_setup')?._meta?.['openai/visibility']).toBeUndefined();
    expect(byName.get('wallets_open_topup')?._meta?.['openai/visibility']).toBeUndefined();
    expect(byName.get('campaigns_open_points_setup')?._meta?.['openai/visibility']).toBeUndefined();

    // Legacy tools remain registered & callable for non-ChatGPT MCP clients, but private to ChatGPT model selection
    for (const legacy of [
      'shops_prepare_create',
      'shops_execute_create',
      'collections_get_swag_workflow',
      'collections_continue_swag_workflow',
      'collections_prepare_product_picker',
      'collections_get_product_picker',
      'shops_prepare_collection_draft',
      'shops_execute_collection_draft',
      'shops_prepare_collection_publish',
      'shops_execute_collection_publish',
      'wallets_prepare_topup',
      'wallets_execute_topup',
    ]) {
      expect(byName.has(legacy)).toBe(true);
      expect(byName.get(legacy)?._meta?.['openai/visibility']).toBe('private');
    }

    // No contradictory legacy Swag routing instructions remain on catalog_search
    expect(byName.get('catalog_search')?.description).not.toContain('collections_prepare_product_picker');
    expect(byName.get('catalog_search')?.description).not.toContain('collections_get_swag_workflow');
  });
});

describe('OAuth 403 insufficient_scope step-up challenges', () => {
  it('includes RFC 9728 resource_metadata and cumulative scopes on HTTP 403 tool challenges', async () => {
    const tenant = await makeTenant({ slug: 'oauth-403-parity' });
    const admin = await loginAdmin(tenant);
    const readToken = await issueOauth(tenant, admin, 'catalog:read wallets:read');
    const expectedMetadata = `${oauthIssuer()}/.well-known/oauth-protected-resource/mcp`;

    const deniedStore = await mcpCall(readToken, 'tools/call', {
      name: 'shops_open_create_setup',
      arguments: { name: 'Parity Store' },
    });
    expect(deniedStore.status).toBe(403);
    const storeHeader = deniedStore.headers['www-authenticate'] || '';
    expect(storeHeader).toContain('error="insufficient_scope"');
    expect(storeHeader).toContain(`resource_metadata="${expectedMetadata}"`);
    expect(storeHeader).toContain('shops:write');
    expect(storeHeader).toContain('catalog:read');
    expect(storeHeader).toContain('wallets:read');

    const publishOnly = await issueOauth(tenant, admin, 'catalog:read shops:publish');
    const deniedArtworkAction = await mcpCall(publishOnly, 'tools/call', {
      name: 'collections_swag_card_action',
      arguments: {
        reference: 'sw_' + 'a'.repeat(48),
        cardId: 'b'.repeat(32),
        action: 'prepareArtwork',
        input: {},
      },
    });
    expect(deniedArtworkAction.status).toBe(403);
    const artworkHeader = deniedArtworkAction.headers['www-authenticate'] || '';
    expect(artworkHeader).toContain('error="insufficient_scope"');
    expect(artworkHeader).toContain(`resource_metadata="${expectedMetadata}"`);
    expect(artworkHeader).toContain('shops:write');
    expect(artworkHeader).toContain('shops:publish');
  });
});

describe('Deterministic guided Create Store workflow (fresh & configured tenants)', () => {
  it('enforces name, currency, explicit Skip Logo decision, review, confirm and live publish without a category step', async () => {
    const tenant = await makeTenant({ slug: 'guided-store-skip' });
    const admin = await loginAdmin(tenant);
    const token = await issueOauth(tenant, admin, 'catalog:read shops:write');

    const openedRes = await mcpCall(token, 'tools/call', {
      name: 'shops_open_create_setup',
      arguments: { name: 'Acme Merch' },
    });
    expect(openedRes.status).toBe(200);
    const opened = rpcBody(openedRes).result;
    expect(opened.isError).not.toBe(true);
    expect(opened._meta.storeCreate.prefill).toMatchObject({ name: 'Acme Merch' });

    const cardRes = await mcpCall(token, 'resources/read', { uri: 'ui://shelfmerch/store-create-v1.html' });
    expect(cardRes.status).toBe(200);
    const html = rpcBody(cardRes).result.contents[0].text;
    expect(html).toContain('Upload logo');
    expect(html).toContain('Skip logo');
    expect(html).toContain('Confirm &amp; publish store');

    // Reject review without explicit logoDecision
    const missingDecision = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'shops_create_card_action',
      arguments: { action: 'prepareReview', name: 'Acme Merch', currencyMode: 'points' },
    })).result;
    expect(missingDecision.isError).toBe(true);

    // Reject upload decision without logoTicketId
    const missingTicket = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'shops_create_card_action',
      arguments: { action: 'prepareReview', name: 'Acme Merch', currencyMode: 'points', logoDecision: 'upload' },
    })).result;
    expect(missingTicket.isError).toBe(true);

    // Explicit Skip Logo -> Review (defaults applied, no category step)
    const review = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'shops_create_card_action',
      arguments: { action: 'prepareReview', name: 'Acme Merch', currencyMode: 'inr', logoDecision: 'skip' },
    })).result;
    expect(review.isError).not.toBe(true);
    const reviewData = review._meta.storeCreateResult;
    expect(reviewData.confirmationId).toBeTruthy();
    expect(reviewData.preview).toMatchObject({
      name: 'Acme Merch',
      currencyMode: 'inr',
      hasLogo: false,
      categories: DEFAULT_STORE_BUILDER_CATEGORIES,
    });
    expect(await Shop.countDocuments({ tenantId: tenant._id })).toBe(0);

    // Confirm & publish with idempotency
    const confirmArgs = {
      action: 'confirmCreate',
      name: 'Acme Merch',
      currencyMode: 'inr',
      logoDecision: 'skip',
      confirmationId: reviewData.confirmationId,
      idempotencyKey: 'store-create-skip-1',
    };
    const created = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'shops_create_card_action',
      arguments: confirmArgs,
    })).result;
    expect(created.isError).not.toBe(true);
    expect(created._meta.storeCreateResult).toMatchObject({
      name: 'Acme Merch',
      currencyMode: 'inr',
      status: 'live',
      hasLogo: false,
    });

    // Idempotent replay does not duplicate store
    const replayed = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'shops_create_card_action',
      arguments: confirmArgs,
    })).result;
    expect(replayed.isError).not.toBe(true);
    expect(replayed._meta.storeCreateResult.id).toBe(created._meta.storeCreateResult.id);
    expect(await Shop.countDocuments({ tenantId: tenant._id })).toBe(1);
  });

  it('supports explicit Upload Logo path and blocks entity managers and cross-tenant replay', async () => {
    const tenant = await makeTenant({ slug: 'guided-store-logo' });
    const otherTenant = await makeTenant({ slug: 'guided-store-other' });
    const admin = await loginAdmin(tenant);
    const manager = await loginAdmin(tenant, 'entity_manager');
    const otherAdmin = await loginAdmin(otherTenant);
    const adminToken = await issueOauth(tenant, admin, 'catalog:read shops:write');
    const managerToken = await issueOauth(tenant, manager, 'catalog:read shops:write');
    const otherToken = await issueOauth(otherTenant, otherAdmin, 'catalog:read shops:write');

    // Entity manager cannot open guided store creation
    const deniedManager = rpcBody(await mcpCall(managerToken, 'tools/call', {
      name: 'shops_open_create_setup',
      arguments: {},
    })).result;
    expect(deniedManager.isError).toBe(true);

    // Prepare logo upload ticket from card action
    const prepLogo = rpcBody(await mcpCall(adminToken, 'tools/call', {
      name: 'shops_create_card_action',
      arguments: { action: 'prepareLogo', originalName: 'brand.png' },
    })).result;
    expect(prepLogo.isError).not.toBe(true);
    const ticketId = prepLogo._meta.storeCreateResult.ticketId;
    expect(ticketId).toBeTruthy();

    // Complete upload via real HTTP multipart endpoint using the ticket token
    expect(prepLogo._meta.storeCreateResult.fallbackUrl).toContain('#uploadToken=');
    const uploadToken = new URL(prepLogo._meta.storeCreateResult.fallbackUrl, 'http://localhost:8080').hash.replace(/^#uploadToken=/, '');
    const uploaded = await request(app)
      .post(`/api/v1/mcp/shop-assets/${ticketId}`)
      .set('x-upload-token', uploadToken)
      .attach('asset', makeLogoPng(), { filename: 'brand.png', contentType: 'image/png' });
    expect(uploaded.status).toBe(201);

    // Prepare review with verified logoTicketId
    const review = rpcBody(await mcpCall(adminToken, 'tools/call', {
      name: 'shops_create_card_action',
      arguments: { action: 'prepareReview', name: 'Branded Store', currencyMode: 'points', logoDecision: 'upload', logoTicketId: ticketId },
    })).result;
    expect(review.isError).not.toBe(true);
    expect(review._meta.storeCreateResult.preview.hasLogo).toBe(true);

    // Cross-tenant confirmation replay must fail
    const crossTenant = rpcBody(await mcpCall(otherToken, 'tools/call', {
      name: 'shops_create_card_action',
      arguments: {
        action: 'confirmCreate',
        name: 'Branded Store',
        currencyMode: 'points',
        logoDecision: 'upload',
        logoTicketId: ticketId,
        confirmationId: review._meta.storeCreateResult.confirmationId,
        idempotencyKey: 'cross-tenant-attempt-1',
      },
    })).result;
    expect(crossTenant.isError).toBe(true);
    expect(await Shop.countDocuments({ tenantId: otherTenant._id })).toBe(0);

    // Same-tenant confirmation publishes live store with logo
    const created = rpcBody(await mcpCall(adminToken, 'tools/call', {
      name: 'shops_create_card_action',
      arguments: {
        action: 'confirmCreate',
        name: 'Branded Store',
        currencyMode: 'points',
        logoDecision: 'upload',
        logoTicketId: ticketId,
        confirmationId: review._meta.storeCreateResult.confirmationId,
        idempotencyKey: 'same-tenant-logo-1',
      },
    })).result;
    expect(created.isError).not.toBe(true);
    expect(created._meta.storeCreateResult).toMatchObject({ name: 'Branded Store', status: 'live', hasLogo: true });
  });
});

describe('Wallet missing vs configured vs unavailable handling', () => {
  it('returns not_configured with setup offer on a fresh tenant and unavailable when historical wallet state exists', async () => {
    const freshTenant = await makeTenant({ slug: 'fresh-wallet-tenant' });
    const freshAdmin = await loginAdmin(freshTenant);
    const freshToken = await issueOauth(freshTenant, freshAdmin, 'wallets:read');

    const freshRes = rpcBody(await mcpCall(freshToken, 'tools/call', {
      name: 'wallet_list_balances',
      arguments: {},
    })).result;
    expect(freshRes.isError).not.toBe(true);
    expect(freshRes.structuredContent).toMatchObject({
      items: [],
      availability: 'not_configured',
    });
    expect(freshRes.structuredContent.message).toContain("hasn't been set up yet");
    expect(freshRes._meta.workspaceResultCard.note).toBe(freshRes.structuredContent.message);

    // Historical soft-deleted wallet -> unavailable (not not_configured)
    const deletedWalletTenant = await makeTenant({ slug: 'deleted-wallet-tenant' });
    const deletedAdmin = await loginAdmin(deletedWalletTenant);
    const deletedToken = await issueOauth(deletedWalletTenant, deletedAdmin, 'wallets:read');
    await Wallet.create({
      tenantId: deletedWalletTenant._id,
      name: 'Old Org Wallet',
      currency: 'INR',
      status: 'active',
      balance: 0,
      deletedAt: new Date(),
    });
    const unavailableRes = rpcBody(await mcpCall(deletedToken, 'tools/call', {
      name: 'wallet_list_balances',
      arguments: {},
    })).result;
    expect(unavailableRes.structuredContent.availability).toBe('unavailable');
    expect(unavailableRes.structuredContent.message).toContain('No eligible organization wallet');

    // Configured active wallet -> items returned cleanly
    const configuredTenant = await makeTenant({ slug: 'configured-wallet-tenant' });
    const configuredAdmin = await loginAdmin(configuredTenant);
    const configuredToken = await issueOauth(configuredTenant, configuredAdmin, 'wallets:read');
    await Wallet.create({
      tenantId: configuredTenant._id,
      name: 'Main Budget',
      currency: 'INR',
      status: 'active',
      balance: 15_000,
    });
    const configuredRes = rpcBody(await mcpCall(configuredToken, 'tools/call', {
      name: 'wallet_list_balances',
      arguments: {},
    })).result;
    expect(configuredRes.structuredContent.items).toHaveLength(1);
    expect(configuredRes.structuredContent.availability).toBeUndefined();
    expect(await WalletTransaction.countDocuments({ tenantId: freshTenant._id })).toBe(0);
    expect(await Entity.countDocuments({ tenantId: freshTenant._id })).toBe(0);
  });
});

describe('Swag Collection universal widget RPC & handoff recovery', () => {
  it('uses window.openai.callTool + envelope unwrapping + non-blocking context updates across all Swag widget apps', () => {
    const phase4Html = readSwagPhase4App(SWAG_STORE_URI).contents[0].text;
    expect(phase4Html).toContain('window.openai');
    expect(phase4Html).toContain('callTool');
    expect(phase4Html).toContain('mcp_tool_result');
    expect(phase4Html).toContain('.catch(() => {})');

    const setupHtml = readSwagSetupApp(SWAG_CATEGORIES_URI).contents[0].text;
    expect(setupHtml).not.toContain("if (next.step !== 'categories') throw error;");

    const pickerHtml = readCollectionPickerApp(SWAG_PICKER_URI).contents[0].text;
    expect(pickerHtml).toContain('.catch(() => {})');

    const phase3Html = readSwagPhase3App(SWAG_ARTWORK_URI).contents[0].text;
    expect(phase3Html).toContain('.catch(() => {})');
  });

  it('recovers Swag cards by saved name when model context handoff references are missing', async () => {
    const tenant = await makeTenant({ slug: 'swag-recovery-parity' });
    const admin = await loginAdmin(tenant);
    const token = await issueOauth(tenant, admin, 'catalog:read shops:publish shops:write');
    await Category.create({ name: 'Apparel', slug: 'apparel', status: 'active', depth: 0 });
    const product = await CatalogProduct.create({ sku: 'TEE-1', name: 'Parity Tee', category: 'Apparel', group: 'swag', basePriceInr: 400 });

    // Start setup
    const setup = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'collections_open_swag_setup',
      arguments: { name: 'Parity Swag' },
    })).result._meta.swag;

    // Save name on the same setup card
    const named = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'collections_swag_card_action',
      arguments: { reference: setup.reference, cardId: setup.card.id, revision: setup.card.revision, action: 'setName', input: { name: 'Parity Swag' } },
    })).result._meta.swagResult;

    // Recover setup without reference/cardReference
    const catOpened = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'collections_open_swag_step',
      arguments: { name: 'Parity Swag', reopen: true },
    })).result;
    expect(catOpened.isError).not.toBe(true);
    const catCard = catOpened._meta.swag;
    expect(catCard.card.step).toBe('setup');
    expect(named.card.step).toBe('setup');

    // Save categories -> products
    await mcpCall(token, 'tools/call', {
      name: 'collections_swag_card_action',
      arguments: { reference: catCard.reference, cardId: catCard.card.id, revision: catCard.card.revision, action: 'setCategories', input: { categories: ['Apparel'] } },
    });

    // Recover products without reference/cardReference
    const prodOpened = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'collections_open_swag_products',
      arguments: { name: 'Parity Swag' },
    })).result;
    expect(prodOpened.isError).not.toBe(true);
    const prodCard = prodOpened._meta.swag;

    // Confirm draft -> artwork
    const preparedPicker = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'collections_swag_card_action',
      arguments: { reference: prodCard.reference, cardId: prodCard.card.id, revision: prodCard.card.revision, action: 'preparePicker', input: {} },
    })).result._meta.swagResult;
    const staged = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'collections_swag_card_action',
      arguments: {
        reference: preparedPicker.reference,
        cardId: preparedPicker.card.id,
        revision: preparedPicker.card.revision,
        action: 'stageSelection',
        input: { ticketId: preparedPicker.state.pickerTicketId, catalogProductIds: [String(product._id)] },
      },
    })).result._meta.swagResult;
    await mcpCall(token, 'tools/call', {
      name: 'collections_swag_card_action',
      arguments: {
        reference: staged.reference,
        cardId: staged.card.id,
        revision: staged.card.revision,
        action: 'confirmDraft',
        input: { ticketId: staged.state.pickerTicketId },
      },
    });

    // Recover artwork card WITHOUT reference/cardReference
    const artworkOpened = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'collections_open_swag_artwork',
      arguments: { name: 'Parity Swag' },
    })).result;
    expect(artworkOpened.isError).not.toBe(true);
    expect(artworkOpened._meta.swag.card.step).toBe('artwork');
    expect(await Collection.countDocuments({ tenantId: tenant._id })).toBe(1);
  });
});

describe('Request-path index synchronization removal', () => {
  it('eliminates runtime .syncIndexes() calls from src/modules/mcp and initializes indexes once', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const mcpDir = path.resolve(process.cwd(), 'src/modules/mcp');
    const jsFiles = fs.readdirSync(mcpDir).filter((f) => f.endsWith('.js'));
    const offenders = jsFiles.filter((file) => /\.syncIndexes\s*\(/.test(fs.readFileSync(path.join(mcpDir, file), 'utf8')));
    expect(offenders).toEqual([]);

    const { ensureMcpIndexes } = await import('../src/modules/mcp/mcpIndexes.js');
    const p1 = ensureMcpIndexes();
    const p2 = ensureMcpIndexes();
    expect(p1).toBe(p2);
    await p1;
  });
});
