import { createHash, randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { Window } from 'happy-dom';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { clearTestDb, connectTestDb, disconnectTestDb } from './setup.js';
import { createApp } from '../src/app.js';
import { makeTenant, makeUser } from './helpers.js';
import { clearTenantLimitCache } from '../src/services/tenantGuardrails.service.js';
import {
  LOCAL_OAUTH_CLIENT_ID,
  LOCAL_OAUTH_REDIRECT_URI,
  mcpResourceUrl,
  oauthIssuer,
} from '../src/modules/oauth/oauth.config.js';
import { Shop } from '../src/modules/shops/shop.model.js';
import { STORE_CREATE_URI } from '../src/modules/mcp/storeCreateApp.js';

const PROTOCOL = '2026-07-28';

function s256(verifier) {
  return createHash('sha256').update(verifier).digest('base64url');
}

function rpcBody(res) {
  if (res.body && typeof res.body === 'object' && res.body.jsonrpc) return res.body;
  const line = String(res.text || '').split(/\r?\n/).find((row) => row.startsWith('data: '));
  return line ? JSON.parse(line.slice('data: '.length)) : res.body;
}

function pngChunk(type, data) {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);
  return Buffer.concat([len, body, crcBuf]);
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

async function waitFor(predicate, timeoutMs = 2500) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error('Timed out waiting for widget state');
}

let app;
const windows = [];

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
    state: 'logo-state',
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

async function loginAdmin(tenant) {
  const email = `admin-${tenant.slug}-${randomBytes(3).toString('hex')}@test.io`;
  const password = 'correct-horse-1';
  const made = await makeUser(tenant, 'company_admin', 'tenant', { email, password });
  const login = await request(app).post('/api/v1/auth/login').send({ email, password });
  expect(login.status).toBe(200);
  return { ...made, token: login.body.accessToken };
}

async function mountStoreCreateCard(token, { withChatUpload = true, onStoreChatLogo } = {}) {
  const cardRes = await mcpCall(token, 'resources/read', { uri: STORE_CREATE_URI });
  expect(cardRes.status).toBe(200);
  const html = rpcBody(cardRes).result.contents[0].text;
  const win = new Window({ url: 'https://chatgpt.com/store-create' });
  windows.push(win);
  const toolCalls = [];

  async function callServerTool(name, args) {
    toolCalls.push({ name, args });
    if (name === 'shops_store_chat_logo' && onStoreChatLogo) {
      return onStoreChatLogo(args);
    }
    const res = await mcpCall(token, 'tools/call', { name, arguments: args });
    const parsed = rpcBody(res).result;
    toolCalls[toolCalls.length - 1].result = parsed;
    return parsed;
  }

  win.openai = {
    theme: 'light',
    callTool: (name, args) => callServerTool(name, args),
    ...(withChatUpload ? {
      uploadFile: async (file) => ({ fileId: 'file_' + randomBytes(4).toString('hex'), fileName: file.name }),
      getFileDownloadUrl: async ({ fileId }) => ({ downloadUrl: `https://files.oaiusercontent.com/${fileId}.png` }),
    } : {}),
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
  const byUpload = (key) => by('logo-upload-host')?.querySelector(`[data-upload="${key}"]`);
  return { win, by, byUpload, toolCalls };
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
  while (windows.length) windows.pop().close();
});

describe('Guided Create Store logo upload state machine', () => {
  it('clicking Upload logo without selecting a file never shows "Store logo uploaded" and keeps upload unverified', async () => {
    const tenant = await makeTenant({ name: 'Logo Guard Co' });
    const admin = await loginAdmin(tenant);
    const token = await issueOauth(tenant, admin, 'catalog:read shops:write');

    const { win, by, byUpload, toolCalls } = await mountStoreCreateCard(token);

    // Step 1: only details step is visible
    expect(by('step-details').hidden).toBe(false);
    expect(by('step-logo').hidden).toBe(true);
    expect(by('step-review').hidden).toBe(true);
    expect(by('step-done').hidden).toBe(true);

    // Fill store name and currency -> go to logo step
    by('store-name').value = 'Logo Guard Store';
    by('store-name').dispatchEvent(new win.Event('input', { bubbles: true }));
    const pointsRadio = win.document.querySelector('input[name="currencyMode"][value="points"]');
    pointsRadio.checked = true;
    pointsRadio.dispatchEvent(new win.Event('change', { bubbles: true }));
    by('step-details').dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));

    expect(by('step-details').hidden).toBe(true);
    expect(by('step-logo').hidden).toBe(false);
    expect(by('logo-upload-host').hidden).toBe(true);
    expect(by('logo-upload-btn').hidden).toBe(false);
    expect(by('logo-skip-btn').hidden).toBe(false);

    // Click "Upload logo" WITHOUT selecting any file
    by('logo-upload-btn').click();
    await waitFor(() => !by('logo-upload-host').hidden && by('step-logo').dataset.logoState === 'awaiting_file');

    // Critical regression assertions:
    // 1. Upload host has upload-card class and uses data-upload controls
    expect(by('logo-upload-host').classList.contains('upload-card')).toBe(true);
    expect(byUpload('summary')).toBeTruthy();
    expect(byUpload('summary').hidden).toBe(true);
    expect(by('logo-upload-host').classList.contains('has-upload')).toBe(false);

    // 2. Choose PNG is visible, submit is disabled until a file is chosen, and initial Upload logo choice button is hidden
    expect(byUpload('choose').hidden).toBe(false);
    expect(byUpload('submit').hidden).toBe(false);
    expect(byUpload('submit').disabled).toBe(true);
    expect(by('logo-upload-btn').hidden).toBe(true);

    // 3. Skip logo remains available as an explicit alternative; review was NOT called
    expect(by('logo-skip-btn').hidden).toBe(false);
    expect(by('step-review').hidden).toBe(true);
    expect(toolCalls.filter((c) => c.args?.action === 'prepareReview')).toHaveLength(0);
    expect(await Shop.countDocuments({ tenantId: tenant._id })).toBe(0);

    // 4. Selecting a file moves state to file_selected and enables submit, while still NOT showing uploaded summary
    const fileInput = byUpload('file');
    const mockFile = new win.File([makeLogoPng()], 'acme-logo.png', { type: 'image/png' });
    Object.defineProperty(fileInput, 'files', { value: [mockFile], configurable: true });
    fileInput.dispatchEvent(new win.Event('change', { bubbles: true }));

    await waitFor(() => by('step-logo').dataset.logoState === 'file_selected');
    expect(byUpload('submit').disabled).toBe(false);
    expect(byUpload('summary').hidden).toBe(true);
    expect(by('step-review').hidden).toBe(true);
  });

  it('blocks Upload Logo review and publish on the backend until the logo ticket is actually verified, and allows Skip Logo', async () => {
    const tenant = await makeTenant({ name: 'Verify Backend Co' });
    const admin = await loginAdmin(tenant);
    const token = await issueOauth(tenant, admin, 'catalog:read shops:write');

    // Prepare a pending ticket (no file uploaded)
    const prepared = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'shops_create_card_action',
      arguments: { action: 'prepareLogo', originalName: 'brand.png' },
    })).result;
    expect(prepared.isError).not.toBe(true);
    const { ticketId, status, fallbackUrl } = prepared._meta.storeCreateResult;
    expect(ticketId).toBeTruthy();
    expect(status).toBe('pending');

    // Backend verifyLogo must report unverified for a pending ticket
    const pendingCheck = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'shops_create_card_action',
      arguments: { action: 'verifyLogo', ticketId },
    })).result;
    expect(pendingCheck.isError).not.toBe(true);
    expect(pendingCheck._meta.storeCreateResult).toMatchObject({
      ticketId,
      status: 'pending',
      verified: false,
    });

    // Attempting prepareReview with an unuploaded ticket MUST fail
    const blockedReview = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'shops_create_card_action',
      arguments: {
        action: 'prepareReview',
        name: 'Unverified Logo Store',
        currencyMode: 'points',
        logoDecision: 'upload',
        logoTicketId: ticketId,
      },
    })).result;
    expect(blockedReview.isError).toBe(true);
    expect(await Shop.countDocuments({ tenantId: tenant._id })).toBe(0);

    // Upload a real valid PNG logo to the ticket
    const uploadToken = new URL(fallbackUrl, 'http://localhost:8080').hash.replace(/^#uploadToken=/, '');
    const uploaded = await request(app)
      .post(`/api/v1/mcp/shop-assets/${ticketId}`)
      .set('x-upload-token', uploadToken)
      .attach('asset', makeLogoPng(), { filename: 'brand.png', contentType: 'image/png' });
    expect(uploaded.status).toBe(201);

    // Backend verifyLogo now reports verified: true
    const readyCheck = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'shops_create_card_action',
      arguments: { action: 'verifyLogo', ticketId },
    })).result;
    expect(readyCheck.isError).not.toBe(true);
    expect(readyCheck._meta.storeCreateResult).toMatchObject({
      ticketId,
      status: 'ready',
      verified: true,
    });

    // Review & publish now succeed with hasLogo: true
    const review = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'shops_create_card_action',
      arguments: {
        action: 'prepareReview',
        name: 'Verified Logo Store',
        currencyMode: 'points',
        logoDecision: 'upload',
        logoTicketId: ticketId,
      },
    })).result;
    expect(review.isError).not.toBe(true);
    expect(review._meta.storeCreateResult.preview.hasLogo).toBe(true);

    const published = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'shops_create_card_action',
      arguments: {
        action: 'confirmCreate',
        name: 'Verified Logo Store',
        currencyMode: 'points',
        logoDecision: 'upload',
        logoTicketId: ticketId,
        confirmationId: review._meta.storeCreateResult.confirmationId,
        idempotencyKey: 'verified-logo-publish-1',
      },
    })).result;
    expect(published.isError).not.toBe(true);
    expect(published._meta.storeCreateResult.hasLogo).toBe(true);
    expect(published._meta.storeCreateResult.status).toBe('live');

    // Skip Logo still works cleanly as an explicit alternative for another store
    const skipReview = rpcBody(await mcpCall(token, 'tools/call', {
      name: 'shops_create_card_action',
      arguments: {
        action: 'prepareReview',
        name: 'Skipped Logo Store',
        currencyMode: 'inr',
        logoDecision: 'skip',
      },
    })).result;
    expect(skipReview.isError).not.toBe(true);
    expect(skipReview._meta.storeCreateResult.preview.hasLogo).toBe(false);
  });

  it('shows "Store logo uploaded" only after backend verification succeeds, advances to review, and serves fixed markup on v1 legacy URI', async () => {
    const tenant = await makeTenant({ name: 'Verified Flow Co' });
    const admin = await loginAdmin(tenant);
    const token = await issueOauth(tenant, admin, 'catalog:read shops:write');

    // Legacy v1 URI must serve the same fixed upload-card + data-upload markup
    const legacyRes = await mcpCall(token, 'resources/read', { uri: 'ui://shelfmerch/store-create-v1.html' });
    expect(legacyRes.status).toBe(200);
    const legacyHtml = rpcBody(legacyRes).result.contents[0].text;
    expect(legacyHtml).toContain('class="upload-card"');
    expect(legacyHtml).toContain('data-upload="summary"');

    let latestFallbackUrl = '';
    const { win, by, byUpload, toolCalls } = await mountStoreCreateCard(token, {
      onStoreChatLogo: async ({ ticketId }) => {
        const uploadToken = new URL(latestFallbackUrl, 'http://localhost:8080').hash.replace(/^#uploadToken=/, '');
        const uploaded = await request(app)
          .post(`/api/v1/mcp/shop-assets/${ticketId}`)
          .set('x-upload-token', uploadToken)
          .attach('asset', makeLogoPng(), { filename: 'verified-brand.png', contentType: 'image/png' });
        expect(uploaded.status).toBe(201);
        return {
          structuredContent: { ticketId, status: 'ready', originalName: 'verified-brand.png' },
          _meta: { upload: { ticketId, status: 'ready' } },
          content: [],
        };
      },
    });

    // Step 1 -> Step 2
    by('store-name').value = 'Verified Widget Store';
    by('store-name').dispatchEvent(new win.Event('input', { bubbles: true }));
    const inrRadio = win.document.querySelector('input[name="currencyMode"][value="inr"]');
    inrRadio.checked = true;
    inrRadio.dispatchEvent(new win.Event('change', { bubbles: true }));
    by('step-details').dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));

    // Intercept prepareLogo fallbackUrl via a second check after clicking Upload logo
    by('logo-upload-btn').click();
    await waitFor(() => by('step-logo').dataset.logoState === 'awaiting_file');
    const prepareCall = toolCalls.find((c) => c.args?.action === 'prepareLogo');
    expect(prepareCall).toBeTruthy();
    latestFallbackUrl = prepareCall.result?._meta?.storeCreateResult?.fallbackUrl || '';
    expect(latestFallbackUrl).toContain('#uploadToken=');

    // Choose PNG file -> file_selected, summary STILL hidden
    const fileInput = byUpload('file');
    const mockFile = new win.File([makeLogoPng()], 'verified-brand.png', { type: 'image/png' });
    Object.defineProperty(fileInput, 'files', { value: [mockFile], configurable: true });
    fileInput.dispatchEvent(new win.Event('change', { bubbles: true }));
    await waitFor(() => by('step-logo').dataset.logoState === 'file_selected');
    expect(byUpload('summary').hidden).toBe(true);

    // Click Upload logo submit -> backend stores + verifies -> advances to review
    byUpload('submit').click();
    await waitFor(() => !by('step-review').hidden);

    expect(by('step-logo').dataset.logoState).toBe('verified');
    expect(byUpload('summary').hidden).toBe(false);
    expect(toolCalls.some((c) => c.args?.action === 'verifyLogo')).toBe(true);
    expect(by('review-rows').textContent).toContain('verified-brand.png');

    // Confirm & publish live
    by('review-confirm').click();
    await waitFor(() => !by('step-done').hidden);
    expect(by('done-rows').textContent).toContain('Verified Widget Store');
    expect(await Shop.countDocuments({ tenantId: tenant._id, status: 'live' })).toBe(1);
  });
});
