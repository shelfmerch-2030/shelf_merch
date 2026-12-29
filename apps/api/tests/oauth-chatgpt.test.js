import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { exportJWK, importPKCS8, SignJWT } from 'jose';
import { clearTestDb, connectTestDb, disconnectTestDb } from './setup.js';
import { createApp } from '../src/app.js';
import { logger } from '../src/config/logger.js';
import { logTokenRejection } from '../src/modules/oauth/oauthTokenDiagnostics.js';
import { makeTenant, makeUser } from './helpers.js';
import { CatalogProduct } from '../src/modules/catalog/catalogProduct.model.js';
import { mcpResourceUrl, oauthIssuer } from '../src/modules/oauth/oauth.config.js';
import * as metadataFetch from '../src/modules/oauth/oauthMetadataFetch.js';

const PROTOCOL = '2026-07-28';
const JWKS_URL = 'https://chatgpt.com/oauth/jwks.json';
const STABLE_CLIENT = 'https://chatgpt.com/oauth/client.json';
const STABLE_REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';

let app;
let replica;
let privateKey;
let publicJwk;

function s256(verifier) {
  return createHash('sha256').update(verifier).digest('base64url');
}

function redirectTarget(location) {
  return new URL(location, oauthIssuer());
}

function takeTokens(res) {
  const accessToken = res.body?.access_token ?? null;
  const refreshToken = res.body?.refresh_token ?? null;
  if (res.body && typeof res.body === 'object') {
    delete res.body.access_token;
    delete res.body.refresh_token;
    delete res.body.id_token;
  }
  return { status: res.status, error: res.body?.error, description: res.body?.error_description, accessToken, refreshToken };
}

function metadataDocument({ clientId, redirectUris, method, extra = {} }) {
  return {
    client_id: clientId,
    client_name: 'ChatGPT',
    client_uri: 'https://chatgpt.com/',
    redirect_uris: redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: method,
    ...(method === 'private_key_jwt'
      ? { token_endpoint_auth_signing_alg: 'RS256', jwks_uri: JWKS_URL }
      : {}),
    ...extra,
  };
}

function installFetch(routes) {
  const calls = [];
  vi.spyOn(metadataFetch, 'oauthMetadataFetch').mockImplementation(async (url) => {
    const href = String(url);
    calls.push(href);
    const route = routes.get(href);
    if (!route) return new Response('missing', { status: 404 });
    return route.clone();
  });
  return calls;
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'max-age=30', ...headers },
  });
}

async function adminSession(tenant) {
  const email = `admin-${tenant.slug}@test.io`;
  const password = 'correct-horse-1';
  const made = await makeUser(tenant, 'company_admin', 'tenant', { email, password, name: 'Ada Admin' });
  const login = await request(app).post('/api/v1/auth/login').send({ email, password });
  expect(login.status).toBe(200);
  const token = login.body.accessToken;
  delete login.body.accessToken;
  delete login.body.refreshToken;
  return { ...made, token };
}

async function authorizeAndApprove({ clientId, redirectUri, scope = 'catalog:read', omitDefaults = false }) {
  const tenant = await makeTenant({ slug: `cg-${randomBytes(3).toString('hex')}` });
  const session = await adminSession(tenant);
  const agent = request.agent(app);
  const verifier = randomBytes(32).toString('base64url');
  const started = await agent.get('/auth').redirects(0).query({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    ...(omitDefaults ? {} : { scope, resource: mcpResourceUrl() }),
    state: 'chatgpt-state',
    code_challenge: s256(verifier),
    code_challenge_method: 'S256',
  });
  return { tenant, session, agent, verifier, started };
}

async function finishConsent(pending) {
  expect([302, 303]).toContain(pending.started.status);
  expect(pending.started.headers.location).toContain('/oauth/consent');
  const decision = await pending.agent
    .post('/oauth/consent/decision')
    .set('Authorization', `Bearer ${pending.session.token}`)
    .send({ decision: 'allow', tenantId: String(pending.tenant._id) });
  expect(decision.status).toBe(200);
  const resumed = await pending.agent.get(new URL(decision.body.resumeUrl).pathname).redirects(0);
  const redirected = redirectTarget(resumed.headers.location);
  expect(redirected.origin + redirected.pathname).toBe(pending.redirectUri ?? STABLE_REDIRECT);
  expect(redirected.searchParams.get('iss')).toBe(oauthIssuer());
  return { ...pending, code: redirected.searchParams.get('code') };
}

function tokenForm(fields) {
  return request(app).post('/token').type('form').send(fields).then(takeTokens);
}

async function assertionFor(clientId, { jti, expiresInSec = 120, key = privateKey, audience } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: 'RS256', kid: publicJwk.kid, typ: 'JWT' })
    .setIssuer(clientId)
    .setSubject(clientId)
    .setAudience(audience ?? `${oauthIssuer()}/token`)
    .setJti(jti ?? randomBytes(12).toString('hex'))
    .setIssuedAt(now)
    .setExpirationTime(now + expiresInSec)
    .sign(key);
}

function mcpCall(token, method, params = {}) {
  const req = request(app)
    .post('/mcp')
    .set('Accept', 'application/json, text/event-stream')
    .set('Content-Type', 'application/json')
    .set('MCP-Protocol-Version', PROTOCOL)
    .set('Mcp-Method', method)
    .set('Authorization', 'Bearer ' + token);
  if (typeof params.name === 'string') req.set('Mcp-Name', params.name);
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

beforeAll(async () => {
  await connectTestDb();
  app = createApp();
  replica = createApp();
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  privateKey = await importPKCS8(pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), 'RS256');
  publicJwk = await exportJWK(pair.publicKey);
  publicJwk.kid = 'chatgpt-test';
  publicJwk.alg = 'RS256';
  publicJwk.use = 'sig';
});

afterAll(async () => {
  await disconnectTestDb();
});

beforeEach(async () => {
  await clearTestDb();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ChatGPT OAuth client compatibility', () => {
  it('advertises CIMD, PKCE S256, issuer identification, and no dynamic registration', async () => {
    const discovery = await request(app).get('/.well-known/oauth-authorization-server');
    expect(discovery.status).toBe(200);
    expect(discovery.body.client_id_metadata_document_supported).toBe(true);
    expect(discovery.body.authorization_response_iss_parameter_supported).toBe(true);
    expect(discovery.body.registration_endpoint).toBeUndefined();
    expect(discovery.body.code_challenge_methods_supported).toEqual(['S256']);
    expect(discovery.body.token_endpoint_auth_methods_supported).toEqual(['none', 'private_key_jwt']);
    expect(discovery.body.grant_types_supported).toEqual(['authorization_code', 'refresh_token']);
    expect(discovery.body.scopes_supported).toEqual(expect.arrayContaining(['catalog:read', 'openid']));
    expect(discovery.body.scopes_supported).not.toEqual(expect.arrayContaining(['email', 'profile']));
    expect(discovery.body.userinfo_endpoint).toBeUndefined();
  });

  it('accepts a public ChatGPT metadata document and searches the catalog', async () => {
    const clientId = 'https://chatgpt.com/oauth/public-client/client.json';
    installFetch(new Map([
      [clientId, jsonResponse(metadataDocument({
        clientId,
        redirectUris: ['https://chatgpt.com/connector/oauth/public-client'],
        method: 'none',
      }))],
    ]));
    await CatalogProduct.create({
      sku: 'MUG-1',
      name: 'Ceramic Mug',
      category: 'Drinkware',
      basePriceInr: 118,
      status: 'active',
      source: { provider: 'manual' },
    });
    const pending = await authorizeAndApprove({
      clientId,
      redirectUri: 'https://chatgpt.com/connector/oauth/public-client',
    });
    const approved = await finishConsent({
      ...pending,
      redirectUri: 'https://chatgpt.com/connector/oauth/public-client',
    });
    const issued = await tokenForm({
      grant_type: 'authorization_code',
      code: approved.code,
      redirect_uri: 'https://chatgpt.com/connector/oauth/public-client',
      client_id: clientId,
      code_verifier: pending.verifier,
      resource: mcpResourceUrl(),
    });
    expect(issued.status).toBe(200);
    const found = await mcpCall(issued.accessToken, 'tools/call', {
      name: 'catalog_search',
      arguments: { query: 'MUG-1', tenantId: 'forged' },
    });
    expect(found.status).toBe(200);
    expect(JSON.stringify(found.body)).toContain('MUG-1');
    const listed = await mcpCall(issued.accessToken, 'tools/list');
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).toContain('catalog:read');
  });

  it('allows the advertised openid scope and rejects email', async () => {
    const clientId = STABLE_CLIENT;
    installFetch(new Map([
      [clientId, jsonResponse(metadataDocument({
        clientId,
        redirectUris: [STABLE_REDIRECT],
        method: 'none',
      }))],
    ]));
    const pending = await authorizeAndApprove({ clientId, redirectUri: STABLE_REDIRECT, scope: 'openid catalog:read' });
    const approved = await finishConsent({ ...pending, redirectUri: STABLE_REDIRECT });
    const issued = await tokenForm({
      grant_type: 'authorization_code',
      code: approved.code,
      redirect_uri: STABLE_REDIRECT,
      client_id: clientId,
      code_verifier: pending.verifier,
      resource: mcpResourceUrl(),
    });
    expect(issued.status).toBe(200);
    const claims = JSON.parse(Buffer.from(issued.accessToken.split('.')[1], 'base64url').toString('utf8'));
    expect(claims.scope.split(' ').sort()).toEqual(['catalog:read']);
    expect(claims).not.toHaveProperty('email');

    const email = await request(app).get('/auth').redirects(0).query({
      client_id: clientId,
      redirect_uri: STABLE_REDIRECT,
      response_type: 'code',
      scope: 'openid email catalog:read',
      resource: mcpResourceUrl(),
      state: 'email-state',
      code_challenge: s256(randomBytes(32).toString('base64url')),
      code_challenge_method: 'S256',
    });
    const location = redirectTarget(email.headers.location || oauthIssuer());
    expect(email.status === 400 || location.searchParams.get('error') === 'invalid_scope').toBe(true);
    expect(String(email.headers.location || '')).not.toContain('evil.example');
  });

  it('rejects an invalid metadata document, an untrusted redirect, and a secret client', async () => {
    const mismatch = 'https://chatgpt.com/oauth/mismatch/client.json';
    const untrusted = 'https://chatgpt.com/oauth/untrusted/client.json';
    const secret = 'https://chatgpt.com/oauth/secret/client.json';
    const foreign = 'https://evil.example/oauth/client.json';
    const calls = installFetch(new Map([
      [mismatch, jsonResponse(metadataDocument({
        clientId: 'https://chatgpt.com/oauth/other/client.json',
        redirectUris: ['https://chatgpt.com/connector/oauth/mismatch'],
        method: 'none',
      }))],
      [untrusted, jsonResponse(metadataDocument({
        clientId: untrusted,
        redirectUris: ['https://evil.example/callback'],
        method: 'none',
      }))],
      [secret, jsonResponse(metadataDocument({
        clientId: secret,
        redirectUris: ['https://chatgpt.com/connector/oauth/secret'],
        method: 'client_secret_basic',
      }))],
    ]));

    for (const clientId of [mismatch, untrusted, secret, foreign, 'https://127.0.0.1/oauth/client.json']) {
      const res = await request(app).get('/auth').redirects(0).query({
        client_id: clientId,
        redirect_uri: 'https://chatgpt.com/connector/oauth/mismatch',
        response_type: 'code',
        scope: 'catalog:read',
        resource: mcpResourceUrl(),
        state: 'bad',
        code_challenge: s256('verifier'),
        code_challenge_method: 'S256',
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(String(res.headers.location || '')).not.toContain('evil.example');
      expect(String(res.headers.location || '')).not.toContain('127.0.0.1');
    }
    expect(calls.some((href) => href.includes('127.0.0.1') || href.includes('evil.example'))).toBe(false);
  });

  it('does not follow a metadata redirect onto a private address', async () => {
    const clientId = 'https://chatgpt.com/oauth/redirected/client.json';
    const calls = installFetch(new Map([
      [clientId, new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/latest/meta-data' } })],
    ]));
    const res = await request(app).get('/auth').redirects(0).query({
      client_id: clientId,
      redirect_uri: 'https://chatgpt.com/connector/oauth/redirected',
      response_type: 'code',
      scope: 'catalog:read',
      resource: mcpResourceUrl(),
      state: 'redir',
      code_challenge: s256('verifier'),
      code_challenge_method: 'S256',
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((href) => href === clientId)).toBe(true);
  });

  it('rejects ambiguous targets, explicit invalid scopes and invalid callbacks before consent', async () => {
    const clientId = 'https://chatgpt.com/oauth/dashboard_test-1/client.json';
    const redirect = 'https://chatgpt.com/connector/oauth/dashboard_test-1';
    const other = 'https://chatgpt.com/connector/oauth/other';
    installFetch(new Map([[clientId, jsonResponse(metadataDocument({
      clientId, redirectUris: [redirect, other], method: 'none',
    }))]]));
    const start = overrides => request(app).get('/auth').redirects(0).query({
      client_id: clientId, redirect_uri: redirect, response_type: 'code',
      code_challenge: s256('verifier'), code_challenge_method: 'S256', ...overrides,
    });
    const canonical = mcpResourceUrl();
    for (const resource of ['', ' ', canonical + '#fragment', canonical + '/', 'https://evil.example/mcp',
      [canonical, canonical], [canonical, 'https://evil.example/mcp'], ['', canonical]]) {
      const res = await start({ resource });
      expect(redirectTarget(res.headers.location).searchParams.get('error')).toBe('invalid_target');
    }
    for (const scope of ['', 'offline_access', '*']) {
      const res = await start({ scope });
      expect(redirectTarget(res.headers.location).searchParams.get('error')).toBe('invalid_scope');
    }
    for (const overrides of [{ code_challenge: undefined }, { code_challenge_method: 'plain' }]) {
      const res = await start(overrides);
      expect(redirectTarget(res.headers.location).searchParams.get('error')).toBe('invalid_request');
    }
    expect((await start({ redirect_uri: redirect + 'other' })).status).toBe(400);
    const mismatch = await start({ redirect_uri: other });
    expect(redirectTarget(mismatch.headers.location).searchParams.get('error')).toBe('invalid_target');
    expect((await start({ client_id: 'unknown' })).status).toBe(400);
    const silent = await start({ prompt: 'none' });
    expect(redirectTarget(silent.headers.location).searchParams.get('error')).toBe('login_required');
    expect((await start({ resource: canonical })).headers.location).toContain('/oauth/consent');
    expect((await start({ scope: 'employees:write' })).headers.location).toContain('/oauth/consent');
  });

  it('limits omitted scopes to initial reads allowed by the CIMD', async () => {
    const clientId = 'https://chatgpt.com/oauth/limited/client.json';
    const redirect = 'https://chatgpt.com/connector/oauth/limited';
    installFetch(new Map([[clientId, jsonResponse(metadataDocument({
      clientId, redirectUris: [redirect], method: 'none',
      extra: { scope: 'orders:read employees:write' },
    }))]]));
    const agent = request.agent(app);
    const session = await adminSession(await makeTenant({ slug: 'limited' }));
    const authorize = overrides => agent.get('/auth').query({
      client_id: clientId, redirect_uri: redirect, response_type: 'code',
      code_challenge: s256('verifier'), code_challenge_method: 'S256', ...overrides,
    });
    await authorize({});
    const consent = await agent.get('/oauth/consent/session').set('Authorization', `Bearer ${session.token}`);
    expect(consent.body.scope).toBe('orders:read');
    await authorize({ scope: 'employees:write' });
    const incremental = await agent.get('/oauth/consent/session').set('Authorization', `Bearer ${session.token}`);
    expect(incremental.body.scope).toBe('employees:write');
  });

  it('requires PKCE S256 and the canonical resource for a ChatGPT client', async () => {
    const clientId = STABLE_CLIENT;
    installFetch(new Map([
      [clientId, jsonResponse(metadataDocument({
        clientId,
        redirectUris: [STABLE_REDIRECT],
        method: 'none',
      }))],
    ]));
    const missingPkce = await request(app).get('/auth').redirects(0).query({
      client_id: clientId,
      redirect_uri: STABLE_REDIRECT,
      response_type: 'code',
      scope: 'catalog:read',
      resource: mcpResourceUrl(),
      state: 'pkce',
    });
    expect([302, 303, 400]).toContain(missingPkce.status);
    const pkceError = missingPkce.headers.location
      ? redirectTarget(missingPkce.headers.location).searchParams.get('error')
      : missingPkce.body?.error;
    expect(pkceError).toBe('invalid_request');

    const verifier = randomBytes(32).toString('base64url');
    const wrongResource = await request(app).get('/auth').redirects(0).query({
      client_id: clientId,
      redirect_uri: STABLE_REDIRECT,
      response_type: 'code',
      scope: 'catalog:read',
      resource: 'https://evil.example/mcp',
      state: 'resource',
      code_challenge: s256(verifier),
      code_challenge_method: 'S256',
    });
    const resourceError = wrongResource.headers.location
      ? redirectTarget(wrongResource.headers.location).searchParams.get('error')
      : wrongResource.body?.error;
    expect(resourceError).toBe('invalid_target');
    const legacy = await request(app).get('/auth').query({
      client_id: clientId, redirect_uri: STABLE_REDIRECT, response_type: 'code',
      code_challenge: s256(verifier), code_challenge_method: 'S256',
    });
    expect(redirectTarget(legacy.headers.location).searchParams.get('error')).toBe('invalid_target');
  });

  it('negotiates public S256 only for the matching dual-method callback and pins rotated refresh tokens', async () => {
    const clientId = 'https://chatgpt.com/oauth/dashboard/client.json';
    const redirectUri = 'https://chatgpt.com/connector/oauth/dashboard';
    const other = 'https://chatgpt.com/oauth/another/client.json';
    const otherRedirect = 'https://chatgpt.com/connector/oauth/another';
    const routes = new Map([[JWKS_URL, jsonResponse({ keys: [publicJwk] })]]);
    for (const [id, uri] of [[clientId, redirectUri], [other, otherRedirect]]) {
      routes.set(id, jsonResponse(metadataDocument({
        clientId: id, redirectUris: [uri], method: 'private_key_jwt',
        extra: { token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'] },
      })));
    }
    installFetch(routes);
    for (const pkce of [{}, { code_challenge: s256('verifier'), code_challenge_method: 'plain' }]) {
      const rejected = await request(app).get('/auth').query({
        client_id: clientId, redirect_uri: redirectUri, response_type: 'code', ...pkce,
      });
      expect(redirectTarget(rejected.headers.location).searchParams.get('error')).toBe('invalid_request');
    }
    const pending = await authorizeAndApprove({ clientId, redirectUri, omitDefaults: true });
    const { code, verifier } = await finishConsent({ ...pending, redirectUri });
    const form = {
      grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirectUri,
      code, code_verifier: verifier,
    };
    for (const invalid of [
      { code_verifier: undefined }, { code_verifier: randomBytes(32).toString('base64url') },
      { redirect_uri: otherRedirect }, { client_id: other, redirect_uri: otherRedirect },
      { client_assertion: '' }, { client_assertion_type: 'unexpected' },
      { client_assertion: 'malformed' }, { client_secret: 'invalid' },
    ]) {
      const denied = await tokenForm({ ...form, ...invalid });
      expect([400, 401]).toContain(denied.status);
      expect(denied.accessToken).toBeNull();
    }
    const issued = await tokenForm(form);
    expect(issued.status).toBe(200);
    expect((await mcpCall(issued.accessToken, 'tools/list')).status).toBe(200);
    const refresh = { grant_type: 'refresh_token', client_id: clientId, refresh_token: issued.refreshToken };
    expect((await tokenForm({ ...refresh, client_id: other })).error).toBe('invalid_grant');
    const signed = await tokenForm({
      ...refresh, client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: await assertionFor(clientId),
    });
    expect(signed.error).toBe('invalid_grant');
    const renewed = await tokenForm(refresh);
    expect(renewed.status).toBe(200);
    expect(Boolean(renewed.refreshToken) && renewed.refreshToken !== issued.refreshToken).toBe(true);
    expect((await mcpCall(renewed.accessToken, 'tools/list')).status).toBe(200);
    expect((await tokenForm(refresh)).error).toBe('invalid_grant');
    expect((await tokenForm({ ...refresh, refresh_token: renewed.refreshToken })).error).toBe('invalid_grant');
  });

  it('rejects inconsistent or unsafe method declarations and untrusted signing keys', async () => {
    const routes = new Map();
    installFetch(routes);
    for (const [index, extra] of [
      { token_endpoint_auth_methods_supported: ['none'] },
      { token_endpoint_auth_methods_supported: 'none' },
      { token_endpoint_auth_methods_supported: ['private_key_jwt', 'client_secret_post'] },
      { token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], jwks_uri: 'https://evil.example/jwks' },
    ].entries()) {
      const clientId = `https://chatgpt.com/oauth/methods-${index}/client.json`;
      const redirectUri = `https://chatgpt.com/connector/oauth/methods-${index}`;
      routes.set(clientId, jsonResponse(metadataDocument({
        clientId, redirectUris: [redirectUri], method: 'private_key_jwt', extra,
      })));
      const res = await request(app).get('/auth').query({
        client_id: clientId, redirect_uri: redirectUri, response_type: 'code',
        code_challenge: s256('verifier'), code_challenge_method: 'S256',
      });
      expect(res.status).toBe(400);
    }
  });

  it('records only allowlisted diagnostics when the registered method requires an assertion', async () => {
    const clientId = 'https://chatgpt.com/oauth/diagnostic/client.json';
    const redirect = 'https://chatgpt.com/connector/oauth/diagnostic';
    installFetch(new Map([[clientId, jsonResponse(metadataDocument({
      clientId, redirectUris: [redirect], method: 'private_key_jwt',
    }))]]));
    const warn = vi.spyOn(logger, 'warn');
    const res = await request(app).post('/token').type('form').set('Cookie', 'sm=secret-cookie').send({
      client_id: clientId, grant_type: 'authorization_code', code: 'secret-code',
      redirect_uri: redirect, code_verifier: 'secret-verifier', state: 'secret-state',
      refresh_token: 'secret-refresh', access_token: 'secret-access', client_secret: 'secret-password',
    });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('invalid_client');
    expect(warn.mock.calls).toEqual([[{
      requestId: res.headers['x-request-id'],
      oauthError: 'invalid_client', description: 'Client authentication method mismatch',
      grantType: 'authorization_code', clientAuthMethod: 'private_key_jwt',
      hasClientId: true, hasClientAssertion: false, hasClientAssertionType: false,
      hasAuthorizationHeader: false, hasCodeVerifier: true, hasResource: false, hasRedirectUri: true,
      clientMetadata: 'validated', jwtFailure: 'not_observed',
      jwksRetrieval: 'not_observed', jwksValidation: 'not_observed',
    }, 'OAuth token request rejected']]);
    const spoofed = await tokenForm({
      grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirect,
      code: 'invalid', code_verifier: randomBytes(32).toString('base64url'),
      token_endpoint_auth_method: 'none', token_endpoint_auth_methods_supported: ['none'],
    });
    expect(spoofed.status).toBe(401);
  });

  it('does not forward headers, unknown error text, causes, IDs or arbitrary form values', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const res = await request(app).post('/token').type('form')
      .set('Authorization', 'Bearer secret-header').set('X-Request-Id', 'secret-id')
      .send({ grant_type: 'secret-grant', client_assertion: 'secret-jwt', client_assertion_type: 'secret-type' });
    expect(res.status).toBe(400);
    expect(warn.mock.calls[0][0]).toMatchObject({
      hasAuthorizationHeader: true, hasClientAssertion: true, hasClientAssertionType: true, grantType: 'unknown',
    });
    const ctx = { oidc: { route: 'token' }, req: {}, headers: {} };
    const error = { error: 'secret-error', error_description: 'secret-description', error_detail: 'secret-detail',
      cause: new Error('secret-cause') };
    logTokenRejection(ctx, error);
    expect(warn.mock.calls[1][0]).toMatchObject({ oauthError: 'unknown', description: 'Token request rejected' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-');
  });

  it('distinguishes CIMD rejection, JWT audience, JWKS retrieval and key validation failures', async () => {
    const clientId = 'https://chatgpt.com/oauth/keys/client.json';
    const routes = new Map([[clientId, jsonResponse(metadataDocument({
      clientId, redirectUris: ['https://chatgpt.com/connector/oauth/keys'], method: 'private_key_jwt',
    }))]]);
    installFetch(routes);
    const warn = vi.spyOn(logger, 'warn');
    const submit = async (options = {}) => {
      const result = await tokenForm({
        grant_type: 'refresh_token', refresh_token: 'secret-refresh', client_id: clientId,
        client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: await assertionFor(clientId, options),
      });
      expect(result.status).toBe(401);
      return warn.mock.calls.at(-1)[0];
    };
    expect(await submit({ audience: 'secret-audience' })).toMatchObject({
      jwtFailure: 'audience', jwksRetrieval: 'not_observed', grantType: 'refresh_token',
    });
    expect(await submit()).toMatchObject({ jwtFailure: 'jwks', jwksRetrieval: 'http_error', jwksValidation: 'unavailable' });
    routes.set(JWKS_URL, jsonResponse({ keys: 'secret-jwks' }));
    expect(await submit()).toMatchObject({ jwtFailure: 'jwks', jwksRetrieval: 'http_200', jwksValidation: 'read_or_validation_failed' });
    routes.set(JWKS_URL, jsonResponse({ keys: [] }));
    expect(await submit()).toMatchObject({ jwtFailure: 'no_matching_key', jwksValidation: 'no_matching_key' });
    await tokenForm({ client_id: 'https://evil.example/oauth/client.json', grant_type: 'authorization_code' });
    expect(warn.mock.calls.at(-1)[0]).toMatchObject({ clientMetadata: 'fetch_denied', jwksRetrieval: 'not_observed' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-');
  });

  it('accepts a signed client assertion and rejects a bad, expired, or replayed one', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const clientId = 'https://chatgpt.com/oauth/signed/client.json';
    const redirectUri = 'https://chatgpt.com/connector/oauth/signed';
    installFetch(new Map([
      [clientId, jsonResponse(metadataDocument({
        clientId,
        redirectUris: [redirectUri],
        method: 'private_key_jwt',
        extra: {
          token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
          grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'],
        },
      }))],
      [JWKS_URL, jsonResponse({ keys: [publicJwk] })],
    ]));

    async function codeFor() {
      const pending = await authorizeAndApprove({ clientId, redirectUri });
      const approved = await finishConsent({ ...pending, redirectUri });
      return { verifier: pending.verifier, code: approved.code, session: pending.session, tenant: pending.tenant };
    }

    const first = await codeFor();
    const jti = randomBytes(12).toString('hex');
    const clientAssertion = await assertionFor(clientId, { jti });
    const issued = await tokenForm({
      grant_type: 'authorization_code',
      code: first.code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: first.verifier,
      resource: mcpResourceUrl(),
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: clientAssertion,
    });
    expect(issued.status).toBe(200);
    expect(warn.mock.calls.some(([, message]) => message === 'OAuth token request rejected')).toBe(false);
    const listed = await mcpCall(issued.accessToken, 'tools/list');
    expect(listed.status).toBe(200);

    const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const otherPrivate = await importPKCS8(otherKey.privateKey.export({ type: 'pkcs8', format: 'pem' }), 'RS256');
    const second = await codeFor();
    const badSignature = await tokenForm({
      grant_type: 'authorization_code',
      code: second.code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: second.verifier,
      resource: mcpResourceUrl(),
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: await assertionFor(clientId, { key: otherPrivate }),
    });
    expect(badSignature.status).toBe(401);
    expect(badSignature.error).toBe('invalid_client');
    expect(warn.mock.calls.at(-1)[0]).toMatchObject({ jwtFailure: 'signature', jwksValidation: 'loaded' });

    const third = await codeFor();
    const expired = await tokenForm({
      grant_type: 'authorization_code',
      code: third.code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: third.verifier,
      resource: mcpResourceUrl(),
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: await assertionFor(clientId, { expiresInSec: -120 }),
    });
    expect(expired.status).toBe(401);
    expect(warn.mock.calls.at(-1)[0].jwtFailure).toBe('expired');

    const fourth = await codeFor();
    const replay = await request(replica).post('/token').type('form').send({
      grant_type: 'authorization_code',
      code: fourth.code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: fourth.verifier,
      resource: mcpResourceUrl(),
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: clientAssertion,
    });
    expect(replay.status).toBe(401);
    expect(replay.body.error).toBe('invalid_client');
    expect(warn.mock.calls.at(-1)[0].jwtFailure).toBe('replay');
    const logs = JSON.stringify(warn.mock.calls);
    for (const value of [clientAssertion, first.code, first.verifier, issued.accessToken, issued.refreshToken, clientId]) {
      expect(logs.includes(value)).toBe(false);
    }
    delete replay.body.access_token;

    const disconnected = await request(app)
      .post('/api/v1/oauth/grants/disconnect')
      .set('Authorization', `Bearer ${first.session.token}`)
      .send({});
    expect(disconnected.status).toBe(200);
    const after = await mcpCall(issued.accessToken, 'tools/list');
    expect(after.status).toBe(401);
    const refreshed = await tokenForm({
      grant_type: 'refresh_token',
      refresh_token: issued.refreshToken,
      client_id: clientId,
      resource: mcpResourceUrl(),
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: await assertionFor(clientId),
    });
    expect(refreshed.status).toBe(400);
    expect(refreshed.error).toBe('invalid_grant');
  });
});
