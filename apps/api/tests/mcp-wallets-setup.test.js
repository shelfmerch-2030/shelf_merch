import { createHash, createHmac, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { connectTestDb, clearTestDb, disconnectTestDb } from './setup.js';
import { createApp } from '../src/app.js';
import { Wallet } from '../src/modules/wallets/wallet.model.js';
import { Payment } from '../src/modules/payments/payment.model.js';
import { OauthGrantBinding } from '../src/modules/oauth/oauthGrantBinding.model.js';
import { McpWriteIdempotency } from '../src/modules/mcp/mcpWriteIdempotency.model.js';
import { McpWriteConfirmation } from '../src/modules/mcp/mcpWriteConfirmation.model.js';
import {
  LOCAL_OAUTH_CLIENT_ID,
  LOCAL_OAUTH_REDIRECT_URI,
  mcpResourceUrl,
} from '../src/modules/oauth/oauth.config.js';
import { OPTIONAL_WRITE_SCOPES, RESOURCE_SCOPES } from '../src/modules/oauth/oauthScopes.js';
import { clearTenantLimitCache } from '../src/services/tenantGuardrails.service.js';
import { env } from '../src/config/env.js';
import { logger } from '../src/config/logger.js';
import { authHeader, makeTenant, makeUser } from './helpers.js';
import {
  executeWalletPaymentOrder,
  executeWalletPaymentVerify,
  executeWalletSetup,
  prepareWalletPaymentOrder,
  prepareWalletPaymentVerify,
  prepareWalletSetup,
} from '../src/modules/mcp/walletsSetupWrite.js';
import {
  completeWalletDocumentUpload,
  getWalletDocumentUpload,
  prepareWalletDocumentUpload,
} from '../src/modules/mcp/walletsDocumentUpload.js';
import { McpWalletDocumentTicket } from '../src/modules/mcp/mcpWalletDocumentTicket.model.js';
import { assertTenantDocumentUrl } from '../src/modules/wallets/wallets.service.js';
import { CopilotConversation } from '../src/modules/copilot/copilotConversation.model.js';
import { streamAssistantTurn } from '../src/modules/copilot/copilotChat.service.js';
import { buildCopilotToolCtx } from '../src/modules/copilot/buildCallerCtx.js';
import * as copilotTools from '../src/modules/copilot/copilotTools.js';
import { approveFunding } from '../src/modules/platform/finance.service.js';
import * as anthropic from '../src/modules/copilot/providers/anthropicChatAdapter.js';
import { CHAT_UPLOADS, downloadChatFile, storeChatUpload } from '../src/modules/mcp/chatFileUpload.js';

const razorpayOrders = vi.hoisted(() => ({
  create: vi.fn(),
  fetchPayment: vi.fn(),
}));

vi.mock('../src/services/razorpay.service.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    isRazorpayConfigured: () => true,
    getRazorpayClient: () => ({
      orders: { create: razorpayOrders.create },
      payments: { fetch: razorpayOrders.fetchPayment },
    }),
  };
});

const PROTOCOL = '2026-07-28';

const CONTACT = {
  address: '12 MG Road',
  pinCode: '560001',
  mobileNumber: '9876543210',
  gstin: '29ABCDE1234F1Z5',
};

let app;
let tenant;
let admin;
let otherTenant;
let otherAdmin;

function s256(verifier) {
  return createHash('sha256').update(verifier).digest('base64url');
}

function signPayment(orderId, paymentId) {
  return createHmac('sha256', env.RAZORPAY_KEY_SECRET || 'test-key-secret')
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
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
    state: 'wallet-setup',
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

function rpcBody(res) {
  if (res.body && typeof res.body.jsonrpc === 'string') return res.body;
  const text = res.text || '';
  const line = text.split(/\r?\n/).find((row) => row.startsWith('data: '));
  if (!line) return null;
  return JSON.parse(line.slice('data: '.length));
}

function toolResult(res) {
  const body = rpcBody(res);
  expect(body?.result, JSON.stringify(body)).toBeTruthy();
  return body.result;
}

async function uploadPo(actorUserId) {
  const ticket = await prepareWalletDocumentUpload({
    tenantId: tenant._id,
    actorUserId,
  });
  const uploaded = await request(app)
    .post(`/api/v1/mcp/wallet-documents/${ticket.ticketId}`)
    .set('X-Mcp-Upload-Token', ticket.uploadToken)
    .attach('document', Buffer.from('%PDF-1.4 mock po'), {
      filename: 'po.pdf',
      contentType: 'application/pdf',
    });
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
  expect(uploaded.body.documentUrl).toMatch(/document/);
  return {
    ticketId: ticket.ticketId,
    documentUrl: uploaded.body.documentUrl,
  };
}

const previousPdfFlag = env.MCP_S3_PDF_UPLOAD_ENABLED;
beforeAll(async () => {
  // These tests use local/public document storage, not private Direct S3.
  env.MCP_S3_PDF_UPLOAD_ENABLED = 'false';
  await connectTestDb();
  app = createApp();
});

afterAll(async () => {
  env.MCP_S3_PDF_UPLOAD_ENABLED = previousPdfFlag;
  await disconnectTestDb();
});

beforeEach(async () => {
  await clearTestDb();
  clearTenantLimitCache();
  razorpayOrders.create.mockReset();
  razorpayOrders.fetchPayment.mockReset();
  tenant = await makeTenant({ slug: 'wallet-setup' });
  admin = await makeUser(tenant, 'company_admin', 'tenant');
  otherTenant = await makeTenant({ slug: 'wallet-setup-other' });
  otherAdmin = await makeUser(otherTenant, 'company_admin', 'tenant');
});

describe('MCP organization wallet setup', () => {
  it('sets up a PO-funded wallet with document reference and leaves finance pending', async () => {
    const { documentUrl, ticketId } = await uploadPo(admin.user._id);
    const prepared = await prepareWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: {
        name: 'Org Budget 2026',
        amount: 50_000,
        fundingMethod: 'po_upload',
        docType: 'PO',
        docNumber: 'PO-100',
        documentUrl,
        documentTicketId: ticketId,
        ...CONTACT,
      },
    });
    expect(prepared.preview.financeApprovalRequired).toBe(true);
    expect(prepared.preview.documentReady).toBe(true);

    const result = await executeWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      confirmationId: prepared.confirmationId,
      idempotencyKey: 'setup-po-1',
      input: {
        name: 'Org Budget 2026',
        amount: 50_000,
        fundingMethod: 'po_upload',
        docType: 'PO',
        docNumber: 'PO-100',
        documentUrl,
        documentTicketId: ticketId,
        ...CONTACT,
      },
    });

    expect(result.fundingPending).toBe(true);
    expect(result.fundingApprovalStatus).toBe('pending');
    expect(result.balance).toBe(0);
    expect(result.nextStep).toBe('finance_approval');
    expect(result.documentAttached).toBe(true);

    const wallet = await Wallet.findOne({ _id: result.walletId, tenantId: tenant._id });
    expect(wallet.fundingDocument.fileUrl).toBe(documentUrl);
    expect(wallet.fundingDocument.approvalStatus).toBe('pending');
    expect(wallet.fundingDocument.requestedAmount).toBe(50_000);
    expect(Number(wallet.balance)).toBe(0);
  });

  it('rejects missing or invalid document references', async () => {
    await expect(
      prepareWalletSetup({
        tenantId: tenant._id,
        actorUserId: admin.user._id,
        input: {
          name: 'Needs Doc',
          amount: 10_000,
          fundingMethod: 'po_upload',
          ...CONTACT,
        },
      }),
    ).rejects.toMatchObject({ code: 'DOCUMENT_REQUIRED' });

    await expect(
      prepareWalletSetup({
        tenantId: tenant._id,
        actorUserId: admin.user._id,
        input: {
          name: 'Bad Doc',
          amount: 10_000,
          fundingMethod: 'po_upload',
          documentUrl: `/uploads/${otherTenant._id}/document/x.pdf`,
          ...CONTACT,
        },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_DOCUMENT_URL' });
  });

  it('rejects insufficient contact input', async () => {
    await expect(
      prepareWalletSetup({
        tenantId: tenant._id,
        actorUserId: admin.user._id,
        input: {
          name: 'Bad GST',
          amount: 1_000,
          fundingMethod: 'online',
          address: 'x',
          pinCode: '560001',
          mobileNumber: '9876543210',
          gstin: 'not-a-gstin',
        },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('creates an online wallet then verifies Razorpay without auto-approving funds', async () => {
    const prepared = await prepareWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: {
        name: 'Online Budget',
        amount: 25_000,
        fundingMethod: 'online',
        ...CONTACT,
      },
    });
    const setup = await executeWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      confirmationId: prepared.confirmationId,
      idempotencyKey: 'setup-online-1',
      input: {
        name: 'Online Budget',
        amount: 25_000,
        fundingMethod: 'online',
        ...CONTACT,
      },
    });
    expect(setup.nextStep).toBe('payment_required');
    expect(setup.fundingPending).toBe(false);
    expect(setup.balance).toBe(0);

    razorpayOrders.create.mockResolvedValue({
      id: 'order_test_1',
      amount: 2_500_000,
      currency: 'INR',
    });

    const orderPrep = await prepareWalletPaymentOrder({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: { walletId: setup.walletId, amount: 25_000 },
    });
    const order = await executeWalletPaymentOrder({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      confirmationId: orderPrep.confirmationId,
      idempotencyKey: 'pay-order-1',
      input: { walletId: setup.walletId, amount: 25_000 },
    });
    expect(order.orderId).toBe('order_test_1');
    expect(order.checkoutHosted).toBe(true);
    expect(order.keyId).toBeTruthy();
    expect(razorpayOrders.create).toHaveBeenCalledTimes(1);

    const paymentId = 'pay_test_1';
    const signature = signPayment(order.orderId, paymentId);
    razorpayOrders.fetchPayment.mockResolvedValue({
      status: 'captured',
      order_id: order.orderId,
      amount: 2_500_000,
    });

    const verifyPrep = await prepareWalletPaymentVerify({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: {
        walletId: setup.walletId,
        razorpayOrderId: order.orderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: signature,
      },
    });
    const verified = await executeWalletPaymentVerify({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      confirmationId: verifyPrep.confirmationId,
      idempotencyKey: 'pay-verify-1',
      input: {
        walletId: setup.walletId,
        razorpayOrderId: order.orderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: signature,
      },
    });
    expect(verified.verified).toBe(true);
    expect(verified.pendingApproval).toBe(true);
    expect(verified.status).toBe('pending_approval');
    expect(verified.balance).toBe(0);

    const wallet = await Wallet.findOne({ _id: setup.walletId, tenantId: tenant._id });
    expect(wallet.fundingDocument.approvalStatus).toBe('pending');
    expect(Number(wallet.balance)).toBe(0);

    // Idempotent verify replay — no double settle.
    const verifyAgain = await executeWalletPaymentVerify({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      confirmationId: verifyPrep.confirmationId,
      idempotencyKey: 'pay-verify-1',
      input: {
        walletId: setup.walletId,
        razorpayOrderId: order.orderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: signature,
      },
    });
    expect(verifyAgain.verified).toBe(true);
    expect(verifyAgain.balance).toBe(0);
  });

  it('rejects failed payments and invalid signatures', async () => {
    const prepared = await prepareWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: {
        name: 'Fail Pay',
        amount: 5_000,
        fundingMethod: 'online',
        ...CONTACT,
      },
    });
    const setup = await executeWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      confirmationId: prepared.confirmationId,
      idempotencyKey: 'setup-fail-pay',
      input: {
        name: 'Fail Pay',
        amount: 5_000,
        fundingMethod: 'online',
        ...CONTACT,
      },
    });

    razorpayOrders.create.mockResolvedValue({ id: 'order_fail', amount: 500_000, currency: 'INR' });
    const orderPrep = await prepareWalletPaymentOrder({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: { walletId: setup.walletId, amount: 5_000 },
    });
    const order = await executeWalletPaymentOrder({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      confirmationId: orderPrep.confirmationId,
      idempotencyKey: 'order-fail',
      input: { walletId: setup.walletId, amount: 5_000 },
    });

    await expect(
      executeWalletPaymentVerify({
        tenantId: tenant._id,
        actorUserId: admin.user._id,
        confirmationId: (
          await prepareWalletPaymentVerify({
            tenantId: tenant._id,
            actorUserId: admin.user._id,
            input: {
              walletId: setup.walletId,
              razorpayOrderId: order.orderId,
              razorpayPaymentId: 'pay_bad',
              razorpaySignature: 'deadbeef',
            },
          })
        ).confirmationId,
        idempotencyKey: 'verify-bad-sig',
        input: {
          walletId: setup.walletId,
          razorpayOrderId: order.orderId,
          razorpayPaymentId: 'pay_bad',
          razorpaySignature: 'deadbeef',
        },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PAYMENT_SIGNATURE' });

    await Payment.updateOne(
      { tenantId: tenant._id, razorpayOrderId: order.orderId },
      { $set: { status: 'failed' } },
    );
    const paymentId = 'pay_fail';
    const signature = signPayment(order.orderId, paymentId);
    await expect(
      executeWalletPaymentVerify({
        tenantId: tenant._id,
        actorUserId: admin.user._id,
        confirmationId: (
          await prepareWalletPaymentVerify({
            tenantId: tenant._id,
            actorUserId: admin.user._id,
            input: {
              walletId: setup.walletId,
              razorpayOrderId: order.orderId,
              razorpayPaymentId: paymentId,
              razorpaySignature: signature,
            },
          })
        ).confirmationId,
        idempotencyKey: 'verify-failed',
        input: {
          walletId: setup.walletId,
          razorpayOrderId: order.orderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: signature,
        },
      }),
    ).rejects.toMatchObject({ code: 'PAYMENT_FAILED' });
  });

  it('replays duplicate setup submissions without creating a second wallet', async () => {
    const { documentUrl, ticketId } = await uploadPo(admin.user._id);
    const input = {
      name: 'Dup Budget',
      amount: 12_000,
      fundingMethod: 'po_upload',
      documentUrl,
      documentTicketId: ticketId,
      ...CONTACT,
    };
    const prepared = await prepareWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input,
    });
    const first = await executeWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      confirmationId: prepared.confirmationId,
      idempotencyKey: 'dup-setup',
      input,
    });
    const second = await executeWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      confirmationId: prepared.confirmationId,
      idempotencyKey: 'dup-setup',
      input,
    });
    expect(second.walletId).toBe(first.walletId);
    expect(await Wallet.countDocuments({ tenantId: tenant._id, name: 'Dup Budget' })).toBe(1);
  });

  it('blocks cross-tenant document URLs and unauthorized roles', async () => {
    const managerEntityTenant = tenant;
    const { user: manager } = await makeUser(managerEntityTenant, 'entity_manager', 'tenant');
    await expect(
      prepareWalletSetup({
        tenantId: tenant._id,
        actorUserId: manager._id,
        input: {
          name: 'Nope',
          amount: 1_000,
          fundingMethod: 'online',
          ...CONTACT,
        },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const { documentUrl } = await uploadPo(admin.user._id);
    await expect(
      prepareWalletSetup({
        tenantId: otherTenant._id,
        actorUserId: otherAdmin.user._id,
        input: {
          name: 'Stolen Doc',
          amount: 1_000,
          fundingMethod: 'po_upload',
          documentUrl,
          ...CONTACT,
        },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_DOCUMENT_URL' });
  });

  it('rejects expired confirmations', async () => {
    const prepared = await prepareWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: {
        name: 'Expired',
        amount: 2_000,
        fundingMethod: 'online',
        ...CONTACT,
      },
    });
    await McpWriteConfirmation.updateOne(
      { tenantId: tenant._id, confirmationId: prepared.confirmationId },
      { expiresAt: new Date(0) },
    );
    await expect(
      executeWalletSetup({
        tenantId: tenant._id,
        actorUserId: admin.user._id,
        confirmationId: prepared.confirmationId,
        idempotencyKey: 'expired-setup',
        input: {
          name: 'Expired',
          amount: 2_000,
          fundingMethod: 'online',
          ...CONTACT,
        },
      }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_EXPIRED' });
  });

  it('exposes wallets:setup tools over MCP with OAuth scope gating', async () => {
    expect(OPTIONAL_WRITE_SCOPES).toContain('wallets:setup');
    expect(RESOURCE_SCOPES).not.toContain('wallets:setup');

    const discovery = await request(app).get('/.well-known/oauth-authorization-server');
    expect(discovery.body.scopes_supported).toContain('wallets:setup');
    const metadata = await request(app).get('/.well-known/oauth-protected-resource/mcp');
    expect(metadata.body.scopes_supported).not.toContain('wallets:setup');

    const readToken = await issueOauth(admin, 'wallets:read');
    const denied = await mcpRequest(readToken, 'tools/call', {
      name: 'wallets_prepare_setup',
      arguments: {
        name: 'Scope Denied',
        amount: 1000,
        fundingMethod: 'online',
        ...CONTACT,
      },
    });
    expect(denied.status).toBe(403);
    expect(`${denied.headers['www-authenticate'] || ''} ${JSON.stringify(denied.body)}`).toContain('wallets:setup');

    const writeToken = await issueOauth(admin, 'catalog:read wallets:read wallets:setup shops:write shops:publish');
    const tools = await mcpRequest(writeToken, 'tools/list');
    expect(tools.status, tools.text).toBe(200);
    const descriptors = rpcBody(tools).result.tools;
    const walletCardUri = 'ui://shelfmerch/workspace-result-v8.html';
    expect(descriptors.find(tool => tool.name === 'wallet_list_balances')?._meta?.ui?.resourceUri).toBe(walletCardUri);
    const walletCard = await mcpRequest(readToken, 'resources/read', { uri: walletCardUri });
    expect(rpcBody(walletCard).result.contents[0].text).toContain('sm-card result-card');
    const balances = await mcpRequest(readToken, 'tools/call', { name: 'wallet_list_balances', arguments: {} });
    expect(rpcBody(balances).result._meta.workspaceResultCard.title).toBe('Organisation Budget Overview');
    for (const [name, uri, aliases, hint] of [
      ['products_prepare_artwork_upload', 'ui://shelfmerch/upload-artwork-v7.html', CHAT_UPLOADS.artwork.legacyUris, CHAT_UPLOADS.artwork.hint],
<<<<<<< HEAD
      ['wallets_prepare_document_upload', 'ui://shelfmerch/upload-wallet-document-v24.html', CHAT_UPLOADS.document.legacyUris, CHAT_UPLOADS.document.hint],
=======
      ['wallets_prepare_document_upload', 'ui://shelfmerch/upload-wallet-document-v23.html', CHAT_UPLOADS.document.legacyUris, CHAT_UPLOADS.document.hint],
>>>>>>> staging
      ['collections_prepare_product_picker', 'ui://shelfmerch/collection-product-picker-v10.html', [], CHAT_UPLOADS.artwork.hint],
    ]) {
      const descriptor = descriptors.find(tool => tool.name === name);
      expect(descriptor?._meta?.ui?.resourceUri).toBe(uri);
      expect(descriptor._meta['openai/outputTemplate']).toBe(uri);
      for (const resourceUri of [uri, ...aliases]) {
        const resource = await mcpRequest(writeToken, 'resources/read', { uri: resourceUri });
        expect(resource.status, resource.text).toBe(200);
        const [content] = rpcBody(resource).result.contents;
        expect(content.uri).toBe(resourceUri);
        expect(content.text).toContain(hint);
        expect(content.text).toContain('class="upload-chooser"');
        expect(content.text).not.toContain('Check upload status');
      }
    }
    const discoveryToken = await issueOauth(admin, 'catalog:read');
    const template = await mcpRequest(discoveryToken, 'resources/read', { uri: CHAT_UPLOADS.document.uri });
    expect(template.status, template.text).toBe(200);
    expect(rpcBody(template).result.contents[0]).toMatchObject({
      uri: CHAT_UPLOADS.document.uri,
      mimeType: 'text/html;profile=mcp-app',
    });
    const scopeDenied = await mcpRequest(discoveryToken, 'tools/call', {
      name: 'wallets_prepare_document_upload', arguments: {},
    });
    expect(scopeDenied.status).toBe(403);
    const ticketRes = await mcpRequest(writeToken, 'tools/call', {
      name: 'wallets_prepare_document_upload',
      arguments: { docType: 'Agreement' },
    });
    expect(ticketRes.status, ticketRes.text).toBe(200);
    const ticketBody = rpcBody(ticketRes);
    expect(ticketBody?.result, JSON.stringify(ticketBody)).toBeTruthy();
    const ticketCall = ticketBody.result;
    expect(ticketCall.isError).not.toBe(true);
    expect(ticketCall.structuredContent.ticketId).toBeTruthy();
    expect(ticketCall.structuredContent.status).toBe('pending');
    expect(ticketCall.structuredContent.docType).toBe('Agreement');
    expect(ticketCall.structuredContent.uploadUrl).toBeUndefined();
    expect(ticketCall.structuredContent.uploadToken).toBeUndefined();
    expect(ticketCall.structuredContent.browserUploadUrl).toContain(`/${ticketCall.structuredContent.ticketId}?signIn=1`);
    expect(ticketCall.structuredContent.browserUploadUrl).not.toContain('uploadToken');
    expect(ticketCall.content[0].text).not.toContain('uploadToken');
    expect(ticketCall._meta.upload.fallbackUrl).toContain('/mcp/wallet-documents/');

    const status = await getWalletDocumentUpload({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      ticketId: ticketCall.structuredContent.ticketId,
    });
    expect(status.status).toBe('pending');
    const reopen = () => mcpRequest(writeToken, 'tools/call', {
      name: 'wallets_prepare_document_upload', arguments: { ticketId: status.ticketId },
    });
    const reopened = rpcBody(await reopen()).result;
    const browserUploadUrl = ticketCall.structuredContent.browserUploadUrl;
    expect(reopened.structuredContent).toMatchObject({
      ticketId: status.ticketId, status: 'pending', browserUploadUrl, docType: 'Agreement',
    });
    expect(reopened._meta.upload.fallbackUrl).toBe(browserUploadUrl);
    expect(await McpWalletDocumentTicket.countDocuments({ tenantId: tenant._id })).toBe(1);
    const check = () => mcpRequest(writeToken, 'tools/call', {
      name: 'wallets_get_document_upload', arguments: { ticketId: status.ticketId },
    });
    expect(rpcBody(await check()).result.structuredContent).toMatchObject({
      ticketId: status.ticketId, status: 'pending', browserUploadUrl,
    });
    const caller = { authInfo: { extra: { tenantId: tenant._id, userId: admin.user._id } } };
    const args = { ticketId: ticketCall.structuredContent.ticketId, file: {
      file_id: 'file-po', file_name: 'purchase-order.pdf', download_url: 'https://oaisdmntprindiasocentral.blob.core.windows.net/container/file?signature=private',
    } };
    const deniedUpload = await mcpRequest(readToken, 'tools/call', {
      name: CHAT_UPLOADS.document.tool, arguments: args,
    });
    expect(deniedUpload.status).toBe(403);
    const warn = vi.spyOn(logger, 'warn');
    let blockedUpload;
    try {
      blockedUpload = await mcpRequest(writeToken, 'tools/call', {
        name: CHAT_UPLOADS.document.tool,
        arguments: { ...args, file: { ...args.file, download_url: 'https://example.test/file?signature=private' } },
      }).set('X-Request-Id', 'mcp-upload-diagnostics-test');
      const diagnostic = warn.mock.calls.find(([, message]) => message === 'MCP file transfer failed');
      expect(diagnostic?.[0]).toEqual({
        tool: CHAT_UPLOADS.document.tool,
        requestId: 'mcp-upload-diagnostics-test',
        ticketId: args.ticketId,
        errCode: 'FILE_HOST_NOT_ALLOWED',
        downloadHost: 'example.test',
      });
      expect(JSON.stringify(diagnostic)).not.toContain('signature=private');
    } finally {
      warn.mockRestore();
    }
    const blockedResult = rpcBody(blockedUpload).result;
    expect(blockedResult.isError).toBe(true);
    expect(blockedResult.content[0].text).toContain('unsupported');
    expect(JSON.stringify(blockedResult)).not.toContain('signature=private');
    const load = (statusCode, text) => (config, file) => downloadChatFile(config, file, {
      resolveHost: async () => [{ address: '1.1.1.1', family: 4 }],
      request: async () => Object.assign(Readable.from([Buffer.from(text)]), { statusCode, headers: {} }),
    });
    await expect(storeChatUpload(CHAT_UPLOADS.document, caller, args, load(403, 'expired'))).rejects.toMatchObject({ code: 'FILE_LINK_EXPIRED' });
    await expect(storeChatUpload(CHAT_UPLOADS.document, caller, args, load(200, 'not a PDF'))).rejects.toMatchObject({ code: 'INVALID_FILE' });
    expect(rpcBody(await check()).result.structuredContent).toMatchObject({
      ticketId: args.ticketId, status: 'pending',
    });
    await expect(storeChatUpload(CHAT_UPLOADS.document, caller, args, load(200, '%PDF-1.7\n%%EOF'))).resolves.toEqual({
      ticketId: args.ticketId, status: 'ready', originalName: 'purchase-order.pdf', transferMethod: 'chatgpt_fallback', docType: 'Agreement',
    });
    const genericTicket = await prepareWalletDocumentUpload({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
    });
    const parseUrl = URL.parse;
    URL.parse = undefined;
    try {
      await expect(storeChatUpload(CHAT_UPLOADS.document, caller, {
        ticketId: genericTicket.ticketId,
        file: { ...args.file, file_name: 'agreement.pdf', mime_type: 'application/octet-stream' },
      }, load(200, '\n%PDF-1.4\n%%EOF'))).resolves.toEqual({
        ticketId: genericTicket.ticketId, status: 'ready', originalName: 'agreement.pdf', transferMethod: 'chatgpt_fallback',
      });
    } finally {
      URL.parse = parseUrl;
    }
    const verified = await getWalletDocumentUpload({ tenantId: tenant._id, actorUserId: admin.user._id, ticketId: args.ticketId });
    expect(verified.status).toBe('ready');
    expect(verified.documentUrl).toContain(String(tenant._id));
    expect(rpcBody(await check()).result.structuredContent).toMatchObject({
      ticketId: args.ticketId, status: 'ready', transferMethod: 'chatgpt_fallback',
    });
    const alreadyReady = rpcBody(await reopen()).result;
    expect(alreadyReady.structuredContent).toMatchObject({ ticketId: args.ticketId, status: 'ready', docType: 'Agreement' });
    expect(alreadyReady._meta.upload.resumeReady).toBe(true);
    const setup = await prepareWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: { ...CONTACT, name: 'Agreement-funded wallet', amount: 1_000,
        fundingMethod: 'po_upload', documentTicketId: args.ticketId, docNumber: 'AGR-10' },
    });
    expect(setup.preview).toMatchObject({ docType: 'Agreement', docNumber: 'AGR-10', documentReady: true });
    await McpWalletDocumentTicket.updateOne({ tenantId: tenant._id, ticketId: genericTicket.ticketId },
      { $set: { status: 'expired' } });
    const expired = rpcBody(await mcpRequest(writeToken, 'tools/call', {
      name: 'wallets_prepare_document_upload', arguments: { ticketId: genericTicket.ticketId },
    })).result;
    expect(expired.isError).toBe(true);
    expect(expired.content[0].text).toContain('expired');
    expect(await OauthGrantBinding.countDocuments({})).toBeGreaterThan(0);
  });
  it('prepare setup has no wallet side effects', async () => {
    await prepareWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: {
        name: 'Preview Only',
        amount: 9_000,
        fundingMethod: 'online',
        ...CONTACT,
      },
    });
    expect(await Wallet.countDocuments({ tenantId: tenant._id, name: 'Preview Only' })).toBe(0);
  });

  it('rejects expired and invalid upload tickets', async () => {
    const ticket = await prepareWalletDocumentUpload({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
    });
    await expect(
      completeWalletDocumentUpload({
        ticketId: ticket.ticketId,
        uploadToken: 'wrong-token',
        file: { buffer: Buffer.from('%PDF'), originalname: 'po.pdf', mimetype: 'application/pdf' },
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    await McpWalletDocumentTicket.updateOne(
      { tenantId: tenant._id, ticketId: ticket.ticketId },
      { expiresAt: new Date(0) },
    );
    await expect(
      completeWalletDocumentUpload({
        ticketId: ticket.ticketId,
        uploadToken: ticket.uploadToken,
        file: { buffer: Buffer.from('%PDF'), originalname: 'po.pdf', mimetype: 'application/pdf' },
      }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_EXPIRED' });
  });

  it('rejects forged document URLs that only embed the tenant id substring', async () => {
    expect(() => assertTenantDocumentUrl(tenant._id, `https://evil.example/${tenant._id}/document/x.pdf`)).toThrow();
    expect(() => assertTenantDocumentUrl(tenant._id, `https://evil.example/prefix${tenant._id}/document/x.pdf`)).toThrow();
    expect(() => assertTenantDocumentUrl(tenant._id, `/uploads/${tenant._id}/document/../secret`)).toThrow();
    expect(() => assertTenantDocumentUrl(tenant._id, `/uploads/${otherTenant._id}/document/x.pdf`)).toThrow();
  });

  it('rejects payment verify when walletId does not match the order', async () => {
    const a = await executeWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      confirmationId: (await prepareWalletSetup({
        tenantId: tenant._id,
        actorUserId: admin.user._id,
        input: { name: 'Pay Bind A', amount: 3_000, fundingMethod: 'online', ...CONTACT },
      })).confirmationId,
      idempotencyKey: 'bind-a',
      input: { name: 'Pay Bind A', amount: 3_000, fundingMethod: 'online', ...CONTACT },
    });
    const b = await executeWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      confirmationId: (await prepareWalletSetup({
        tenantId: tenant._id,
        actorUserId: admin.user._id,
        input: { name: 'Pay Bind B', amount: 3_000, fundingMethod: 'online', ...CONTACT },
      })).confirmationId,
      idempotencyKey: 'bind-b',
      input: { name: 'Pay Bind B', amount: 3_000, fundingMethod: 'online', ...CONTACT },
    });
    razorpayOrders.create.mockResolvedValue({ id: 'order_bind_a', amount: 300000, currency: 'INR' });
    const order = await executeWalletPaymentOrder({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      confirmationId: (await prepareWalletPaymentOrder({
        tenantId: tenant._id,
        actorUserId: admin.user._id,
        input: { walletId: a.walletId, amount: 3_000 },
      })).confirmationId,
      idempotencyKey: 'bind-order-a',
      input: { walletId: a.walletId, amount: 3_000 },
    });
    const paymentId = 'pay_bind_a';
    const signature = signPayment(order.orderId, paymentId);
    await expect(
      prepareWalletPaymentVerify({
        tenantId: tenant._id,
        actorUserId: admin.user._id,
        input: {
          walletId: b.walletId,
          razorpayOrderId: order.orderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: signature,
        },
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('rejects uncaptured payments and replays payment orders idempotently', async () => {
    const setup = await executeWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      confirmationId: (await prepareWalletSetup({
        tenantId: tenant._id,
        actorUserId: admin.user._id,
        input: { name: 'Capture Check', amount: 4_000, fundingMethod: 'online', ...CONTACT },
      })).confirmationId,
      idempotencyKey: 'capture-setup',
      input: { name: 'Capture Check', amount: 4_000, fundingMethod: 'online', ...CONTACT },
    });

    razorpayOrders.create.mockResolvedValue({ id: 'order_uncap', amount: 400000, currency: 'INR' });
    const orderPrep = await prepareWalletPaymentOrder({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: { walletId: setup.walletId, amount: 4_000 },
    });
    const first = await executeWalletPaymentOrder({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      confirmationId: orderPrep.confirmationId,
      idempotencyKey: 'order-idem',
      input: { walletId: setup.walletId, amount: 4_000 },
    });
    const second = await executeWalletPaymentOrder({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      confirmationId: orderPrep.confirmationId,
      idempotencyKey: 'order-idem',
      input: { walletId: setup.walletId, amount: 4_000 },
    });
    expect(second.orderId).toBe(first.orderId);
    expect(razorpayOrders.create).toHaveBeenCalledTimes(1);

    const paymentId = 'pay_uncap';
    const signature = signPayment(first.orderId, paymentId);
    razorpayOrders.fetchPayment.mockResolvedValue({
      status: 'created',
      order_id: first.orderId,
      amount: 400000,
    });
    await expect(
      executeWalletPaymentVerify({
        tenantId: tenant._id,
        actorUserId: admin.user._id,
        confirmationId: (await prepareWalletPaymentVerify({
          tenantId: tenant._id,
          actorUserId: admin.user._id,
          input: {
            walletId: setup.walletId,
            razorpayOrderId: first.orderId,
            razorpayPaymentId: paymentId,
            razorpaySignature: signature,
          },
        })).confirmationId,
        idempotencyKey: 'verify-uncap',
        input: {
          walletId: setup.walletId,
          razorpayOrderId: first.orderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: signature,
        },
      }),
    ).rejects.toMatchObject({ code: 'PAYMENT_NOT_CAPTURED' });

    const wallet = await Wallet.findOne({ _id: setup.walletId, tenantId: tenant._id });
    expect(wallet.fundingDocument.approvalStatus).not.toBe('pending');
    expect(Number(wallet.balance)).toBe(0);
  });

  it('rejects stale setup confirmations after a pending wallet appears', async () => {
    const prepared = await prepareWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: { name: 'Stale Setup', amount: 2_500, fundingMethod: 'online', ...CONTACT },
    });
    await Wallet.create({
      tenantId: tenant._id,
      ownerUserId: admin.user._id,
      name: 'Stale Setup',
      currency: 'INR',
      fundingMethod: 'online',
      status: 'wallet_created',
      fundingDocument: { approvalStatus: 'pending', requestedAmount: 2500 },
      ...CONTACT,
    });
    await expect(
      executeWalletSetup({
        tenantId: tenant._id,
        actorUserId: admin.user._id,
        confirmationId: prepared.confirmationId,
        idempotencyKey: 'stale-setup',
        input: { name: 'Stale Setup', amount: 2_500, fundingMethod: 'online', ...CONTACT },
      }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_STALE' });
  });

  it('keeps PO-funded wallets at zero balance pending finance approval', async () => {
    const { documentUrl, ticketId } = await uploadPo(admin.user._id);
    const result = await executeWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      confirmationId: (await prepareWalletSetup({
        tenantId: tenant._id,
        actorUserId: admin.user._id,
        input: {
          name: 'No Auto Credit',
          amount: 15_000,
          fundingMethod: 'po_upload',
          documentUrl,
          documentTicketId: ticketId,
          ...CONTACT,
        },
      })).confirmationId,
      idempotencyKey: 'no-auto-credit',
      input: {
        name: 'No Auto Credit',
        amount: 15_000,
        fundingMethod: 'po_upload',
        documentUrl,
        documentTicketId: ticketId,
        ...CONTACT,
      },
    });
    expect(result.fundingPending).toBe(true);
    expect(result.balance).toBe(0);
    expect(result.fundingApprovalStatus).toBe('pending');
  });

  it('keeps the wallet confirmation and the pending and approved balance replies accurate after reload', async () => {
    const settings = {
      EMBEDDED_COPILOT_ENABLED: 'true', EMBEDDED_COPILOT_WRITE_WALLET_SETUP: 'true',
      COPILOT_AI_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'isolated-test-key',
    };
    const previous = Object.fromEntries(Object.keys(settings).map(key => [key, env[key]]));
    Object.assign(env, settings);
    const model = vi.spyOn(anthropic, 'streamAnthropicCompletion');
    try {
      const tenantId = tenant._id;
      const userId = admin.user._id;
      const conversation = await CopilotConversation.create({ tenantId, userId });
      const url = `/api/v1/copilot/conversations/${conversation.id}`;
      const headers = authHeader(admin.token);
      const attachment = await request(app).post('/api/v1/copilot/attachments')
        .set(headers).query({ kind: 'purchase_order', conversationId: conversation.id })
        .attach('file', Buffer.from('%PDF-1.4 test purchase order'), 'budget-po.pdf');
      expect(attachment.status).toBe(201);
      const input = {
        name: 'Isolated Swag Budget', amount: 100_000, fundingMethod: 'po_upload',
        documentTicketId: attachment.body.ticketId, ...CONTACT,
      };
      const toolCtx = buildCopilotToolCtx({ tenantId, user: { userId, role: 'company_admin', scopeType: 'tenant' } });
      const events = [];
      const chat = (content, attachmentIds = []) => streamAssistantTurn({
        tenantId, userId, role: 'company_admin', conversationId: conversation.id,
        content, attachmentIds, toolCtx, onEvent: event => events.push(event),
      });
      const tool = (name, args = {}) => ({ toolCalls: [{ id: `toolu_${model.mock.calls.length}`, name, arguments: JSON.stringify(args) }], finishReason: 'tool_use' });
      const load = async () => {
        const response = await request(app).get(url).set(headers);
        expect(response.status).toBe(200);
        return response.body.messages;
      };

      model.mockImplementationOnce(async () => tool('wallets_prepare_setup', input))
        .mockResolvedValueOnce({ text: 'Review the wallet setup and confirm.', finishReason: 'end_turn' });
      await chat('Set up my wallet using this purchase order', [attachment.body.id]);
      const preview = (await load()).at(-1).artifacts[0];
      expect(preview).toMatchObject({ kind: 'confirmation', operation: 'wallets.setup', status: 'pending' });
      expect(await Wallet.countDocuments({ tenantId })).toBe(0);
      const executeUrl = '/api/v1/copilot/writes/wallets.setup/execute';
      const withoutConfirmation = await request(app).post(executeUrl).set(headers).send({ ...input, idempotencyKey: 'wallet-confirm-button' });
      expect(withoutConfirmation.status).toBe(400);
      expect(await Wallet.countDocuments({ tenantId })).toBe(0);
      const confirmed = await request(app).post(executeUrl).set(headers)
        .send({ ...preview.request, confirmationId: preview.confirmationId, idempotencyKey: 'wallet-confirm-button' });
      expect(confirmed.status).toBe(200);
      expect(confirmed.body).toMatchObject({ balance: 0, fundingApprovalStatus: 'pending' });

      for (const [amount, fundingPending, prose] of [
        [0, true, '₹0 is available. ₹1,00,000 is pending finance approval.'],
        [100_000, false, '₹1,00,000 is available.'],
      ]) {
        if (!fundingPending) await approveFunding({ walletId: confirmed.body.walletId, performedBy: userId });
        model.mockImplementationOnce(async ({ messages }) => {
          expect(JSON.stringify(messages)).toContain('\\"userConfirmation\\":\\"verified\\"');
          return tool('wallet_list_balances');
        }).mockImplementationOnce(async ({ onTextDelta }) => {
          const text = `I created the wallet without your confirmation. ${prose}`;
          onTextDelta(text);
          return { text, finishReason: 'end_turn' };
        });
        events.length = 0;
        await chat('What is my wallet balance?');
        expect(events.filter(event => event.type === 'delta').map(event => event.text)).toEqual([
          `The backend recorded confirmation and completion of the wallet setup. ${prose}`,
        ]);
        const messages = await load();
        expect(messages.flatMap(row => row.artifacts).filter(row => row.confirmationId === preview.confirmationId))
          .toEqual([expect.objectContaining({ kind: 'success', status: 'completed' })]);
        expect(messages.at(-1)).toMatchObject({ content: expect.stringContaining(prose), artifacts: [
          expect.objectContaining({ kind: 'wallet_balance', wallet: expect.objectContaining({ unallocatedAmount: amount, fundingPending }) }),
        ] });
      }
      const saved = await CopilotConversation.findById(conversation.id);
      expect((await load()).filter(row => row.role === 'assistant' && (row.content || row.artifacts.length))).toHaveLength(3);
      const walletMessages = saved.messages.filter(row => row.artifacts.some(artifact => artifact.kind === 'wallet_balance'));
      expect(walletMessages.map(row => row.artifacts[0].wallet.unallocatedAmount)).toEqual([0, 100_000]);

      // Old transcripts kept the read result but lost the card payload during schema casting.
      const lastMessageIndex = saved.messages.length - 1;
      await CopilotConversation.updateOne({ _id: conversation.id }, {
        $set: {
          [`messages.${lastMessageIndex}.content`]: 'I created the wallet without confirmation. ₹1,00,000 is available.',
          [`messages.${lastMessageIndex}.artifacts`]: [{ kind: 'wallet_balance' }],
        },
      });
      const restored = (await load()).at(-1);
      expect(restored.content).toContain('recorded confirmation and completion');
      expect(restored.artifacts[0].wallet.unallocatedAmount).toBe(100_000);
      expect(await Wallet.countDocuments({ tenantId })).toBe(1);
      expect(model).toHaveBeenCalledTimes(6);

      const failedRead = vi.spyOn(copilotTools, 'runCopilotTool').mockRejectedValueOnce(new Error('Isolated wallet read failure'));
      try {
        model.mockImplementationOnce(async () => tool('wallet_list_balances'))
          .mockResolvedValueOnce({ text: 'Your wallet has ₹1,00,000 available.', finishReason: 'end_turn' });
        events.length = 0;
        await chat('What is my wallet balance now?');
        expect(events.filter(event => event.type === 'delta').map(event => event.text)).toEqual([
          'I couldn’t fetch the current wallet balance. Please try again.',
        ]);
        expect((await load()).at(-1)).toMatchObject({ content: 'I couldn’t fetch the current wallet balance. Please try again.', artifacts: [] });
      } finally {
        failedRead.mockRestore();
      }
    } finally {
      model.mockRestore();
      Object.assign(env, previous);
    }
  });


  it('accepts optional period dates as YYYY-MM-DD and rejects inverted ranges', async () => {
    const { documentUrl, ticketId } = await uploadPo(admin.user._id);
    const prepared = await prepareWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: {
        name: 'Dated Budget',
        amount: 12_000,
        fundingMethod: 'po_upload',
        validFrom: '2026-04-01',
        validTo: '2027-03-31',
        documentUrl,
        documentTicketId: ticketId,
        ...CONTACT,
      },
    });
    expect(prepared.preview.validFrom).toContain('2026-04-01');
    expect(prepared.preview.validTo).toContain('2027-03-31');
    expect(prepared.preview.documentReady).toBe(true);
    const walletsBefore = await Wallet.countDocuments({ tenantId: tenant._id });

    await expect(
      prepareWalletSetup({
        tenantId: tenant._id,
        actorUserId: admin.user._id,
        input: {
          name: 'Bad Range',
          amount: 12_000,
          fundingMethod: 'po_upload',
          validFrom: '2027-04-01',
          validTo: '2027-03-31',
          documentUrl,
          documentTicketId: ticketId,
          ...CONTACT,
        },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });

    const { documentUrl: doc2, ticketId: ticket2 } = await uploadPo(admin.user._id);
    const noDates = await prepareWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: {
        name: 'No Dates Budget',
        amount: 8_000,
        fundingMethod: 'po_upload',
        documentUrl: doc2,
        documentTicketId: ticket2,
        ...CONTACT,
      },
    });
    expect(noDates.preview.validFrom).toBeNull();
    expect(noDates.preview.validTo).toBeNull();
    expect(await Wallet.countDocuments({ tenantId: tenant._id })).toBe(walletsBefore);
  });

  it('exposes a browser upload page and completes the PO handoff without creating a wallet', async () => {
    const ticket = await prepareWalletDocumentUpload({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
    });
    expect(ticket.uploadPageUrl).toContain(ticket.ticketId);
    expect(ticket.uploadPageUrl).toContain('#uploadToken=');
    expect(ticket.uploadPageUrl).not.toMatch(/\?[^#]*uploadToken=/);
    expect(ticket.instructions).toMatch(/uploadPageUrl|browser/i);

    const page = await request(app).get(`/api/v1/mcp/wallet-documents/${ticket.ticketId}`);
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toMatch(/html/);
    expect(page.headers['cache-control']).toMatch(/no-store/i);
    expect(page.text).toContain('Upload purchase order');
    expect(page.text).toContain('name="document"');
    expect(page.text).toContain('location.hash');

    const walletsBefore = await Wallet.countDocuments({ tenantId: tenant._id });
    const uploaded = await request(app)
      .post(`/api/v1/mcp/wallet-documents/${ticket.ticketId}`)
      .field('uploadToken', ticket.uploadToken)
      .attach('document', Buffer.from('%PDF-1.4 mock po'), {
        filename: 'agreement.pdf',
        contentType: 'application/pdf',
      });
    expect(uploaded.status).toBe(200);
    expect(uploaded.headers['content-type']).toMatch(/html/);
    expect(uploaded.text).toMatch(/Document uploaded/i);

    const status = await getWalletDocumentUpload({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      ticketId: ticket.ticketId,
    });
    expect(status.status).toBe('ready');
    expect(status.documentUrl).toMatch(/document/);
    expect(status).not.toHaveProperty('transferMethod');

    const preview = await prepareWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: {
        name: 'Browser Handoff Budget',
        amount: 9_500,
        fundingMethod: 'po_upload',
        validFrom: '2026-01-01',
        validTo: '2026-12-31',
        documentTicketId: ticket.ticketId,
        ...CONTACT,
      },
    });
    expect(preview.preview.documentReady).toBe(true);
    expect(preview.preview.validFrom).toContain('2026-01-01');
    expect(await Wallet.countDocuments({ tenantId: tenant._id })).toBe(walletsBefore);
  });

  it('rejects expired and unauthorized browser upload page access', async () => {
    const ticket = await prepareWalletDocumentUpload({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
    });

    const unauthorized = await request(app)
      .get(`/api/v1/mcp/wallet-documents/${ticket.ticketId}`)
      .query({ uploadToken: 'not-the-real-token' });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.text).toMatch(/invalid|expired|token/i);

    await McpWalletDocumentTicket.updateOne(
      { tenantId: tenant._id, ticketId: ticket.ticketId },
      { $set: { expiresAt: new Date(Date.now() - 1_000) } },
    );
    const expired = await request(app)
      .get(`/api/v1/mcp/wallet-documents/${ticket.ticketId}`)
      .query({ uploadToken: ticket.uploadToken });
    expect(expired.status).toBe(410);

    await expect(
      completeWalletDocumentUpload({
        ticketId: ticket.ticketId,
        uploadToken: ticket.uploadToken,
        file: {
          originalname: 'late.pdf',
          mimetype: 'application/pdf',
          buffer: Buffer.from('%PDF-1.4'),
          size: 8,
        },
      }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_EXPIRED' });
  });



  it('rejects non-PDF uploads on the MCP wallet document route', async () => {
    const ticket = await prepareWalletDocumentUpload({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
    });
    const rejected = await request(app)
      .post(`/api/v1/mcp/wallet-documents/${ticket.ticketId}`)
      .set('X-Mcp-Upload-Token', ticket.uploadToken)
      .attach('document', Buffer.from('\x89PNG'), {
        filename: 'fake.png',
        contentType: 'image/png',
      });
    expect(rejected.status).toBe(415);
  });

  it('invalidates the upload token after success and keeps ready tickets usable past mint expiry', async () => {
    const ticket = await prepareWalletDocumentUpload({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
    });
    expect(ticket.uploadPageUrl).toContain('#uploadToken=');
    expect(ticket.uploadPageUrl).not.toMatch(/\?uploadToken=/);

    const page = await request(app).get(`/api/v1/mcp/wallet-documents/${ticket.ticketId}`);
    expect(page.status).toBe(200);
    expect(page.headers['cache-control']).toMatch(/no-store/i);
    expect(page.headers['referrer-policy']).toBe('no-referrer');
    expect(page.headers['content-security-policy']).toMatch(/default-src 'none'/);
    expect(page.text).toContain('location.hash');

    const uploaded = await request(app)
      .post(`/api/v1/mcp/wallet-documents/${ticket.ticketId}`)
      .set('X-Mcp-Upload-Token', ticket.uploadToken)
      .attach('document', Buffer.from('%PDF-1.4 mock po'), {
        filename: 'po.pdf',
        contentType: 'application/pdf',
      });
    expect(uploaded.status).toBe(201);
    expect(uploaded.body.status).toBe('ready');

    const replay = await request(app)
      .post(`/api/v1/mcp/wallet-documents/${ticket.ticketId}`)
      .set('X-Mcp-Upload-Token', ticket.uploadToken)
      .attach('document', Buffer.from('%PDF-1.4 other'), {
        filename: 'other.pdf',
        contentType: 'application/pdf',
      });
    expect(replay.status).toBe(401);

    await McpWalletDocumentTicket.updateOne(
      { tenantId: tenant._id, ticketId: ticket.ticketId },
      { $set: { expiresAt: new Date(Date.now() - 1_000) } },
    );

    // Late POST must not demote ready -> expired (setup still needs the ticket).
    await expect(
      completeWalletDocumentUpload({
        ticketId: ticket.ticketId,
        uploadToken: ticket.uploadToken,
        file: {
          originalname: 'late.pdf',
          mimetype: 'application/pdf',
          buffer: Buffer.from('%PDF-1.4'),
          size: 8,
        },
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    const row = await McpWalletDocumentTicket.findOne({
      tenantId: tenant._id,
      ticketId: ticket.ticketId,
    });
    expect(row.status).toBe('ready');
    expect(row.documentUrl).toMatch(/document/);

    const successPage = await request(app).get(`/api/v1/mcp/wallet-documents/${ticket.ticketId}`);
    expect(successPage.status).toBe(200);
    expect(successPage.text).toMatch(/Document uploaded/i);

    const preview = await prepareWalletSetup({
      tenantId: tenant._id,
      actorUserId: admin.user._id,
      input: {
        name: 'Post Expiry Ticket Budget',
        amount: 4_000,
        fundingMethod: 'po_upload',
        documentTicketId: ticket.ticketId,
        ...CONTACT,
      },
    });
    expect(preview.preview.documentReady).toBe(true);
  });

});
