import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { connectTestDb, clearTestDb, disconnectTestDb } from './setup.js';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { authHeader, makeFundedWallet, makeTenant, makeUser } from './helpers.js';
import { Wallet } from '../src/modules/wallets/wallet.model.js';
import { Payment } from '../src/modules/payments/payment.model.js';
import { McpWriteConfirmation } from '../src/modules/mcp/mcpWriteConfirmation.model.js';
import { listOpenAiToolsForRole, registeredToolNames, runCopilotTool } from '../src/modules/copilot/copilotTools.js';
import { SYSTEM_PROMPT } from '../src/modules/copilot/copilotChat.service.js';
import { buildCopilotToolCtx } from '../src/modules/copilot/buildCallerCtx.js';
import { prepareWalletTopup } from '../src/modules/mcp/walletsTopupWrite.js';

let app;
const previous = {
  enabled: env.EMBEDDED_COPILOT_ENABLED,
  walletTopup: env.EMBEDDED_COPILOT_WRITE_WALLET_TOPUP,
  payments: env.EMBEDDED_COPILOT_WRITE_PAYMENTS,
};

beforeAll(async () => {
  env.EMBEDDED_COPILOT_ENABLED = 'true';
  await connectTestDb();
  app = createApp();
});

beforeEach(async () => {
  await clearTestDb();
  env.EMBEDDED_COPILOT_WRITE_WALLET_TOPUP = 'true';
  env.EMBEDDED_COPILOT_WRITE_PAYMENTS = 'false';
});

afterAll(async () => {
  env.EMBEDDED_COPILOT_ENABLED = previous.enabled;
  env.EMBEDDED_COPILOT_WRITE_WALLET_TOPUP = previous.walletTopup;
  env.EMBEDDED_COPILOT_WRITE_PAYMENTS = previous.payments;
  await disconnectTestDb();
});

async function adminSession(tenant) {
  const { user, assignment, token } = await makeUser(tenant, 'company_admin');
  return {
    token,
    user,
    ctx: buildCopilotToolCtx({
      user: {
        userId: user._id,
        role: assignment.role,
        scopeType: assignment.scopeType,
        scopeId: assignment.scopeId,
        assignedEntityIds: [],
      },
      tenantId: tenant._id,
    }),
  };
}

async function settleOnlinePayment({ tenant, wallet, user, amount }) {
  const payment = await Payment.create({
    tenantId: tenant._id,
    relatedType: 'wallet_funding',
    relatedId: wallet._id,
    userId: user._id,
    provider: 'razorpay',
    providerRefId: `pay_${amount}`,
    razorpayOrderId: `order_${amount}`,
    razorpayPaymentId: `pay_${amount}`,
    amount,
    currency: 'INR',
    status: 'succeeded',
  });
  wallet.fundingMethod = 'online';
  wallet.fundingDocument.approvalStatus = 'pending';
  wallet.fundingDocument.requestedAmount = amount;
  wallet.fundingDocument.docType = 'Online Payment';
  wallet.fundingDocument.docNumber = payment.razorpayPaymentId;
  await wallet.save();
  return payment;
}

describe('Copilot existing-wallet online top-up', () => {
  it('exposes the online prepare tool only when wallet top-up is on and keeps Razorpay tools hidden', () => {
    const names = listOpenAiToolsForRole('company_admin').map((tool) => tool.function.name);
    expect(names).toContain('wallets_prepare_online_topup');
    expect(names).toContain('wallets_prepare_topup');
    expect(names).not.toContain('wallets_execute_online_topup');
    expect(names).not.toContain('wallets_prepare_payment_order');
    expect(names).not.toContain('wallets_prepare_payment_verify');
    expect(registeredToolNames()).toContain('wallets_execute_online_topup');
  });

  it('tells Copilot to collect amount, then use Confirm and pay instead of payment tools', () => {
    expect(SYSTEM_PROMPT).toMatch(/online/i);
    expect(SYSTEM_PROMPT).toMatch(/Confirm & pay/);
    expect(SYSTEM_PROMPT).toMatch(/Razorpay/);
    expect(SYSTEM_PROMPT).not.toMatch(/wallets_prepare_payment_order/);
    expect(SYSTEM_PROMPT).not.toMatch(/wallets_execute_payment_verify/);
  });

  it('prepares an existing-wallet online top-up without creating a payment or changing the balance', async () => {
    const tenant = await makeTenant();
    const { token } = await adminSession(tenant);
    const wallet = await makeFundedWallet(tenant, { name: 'Org budget', amount: 50_000 });

    const prepared = await request(app)
      .post('/api/v1/copilot/writes/wallets.online_topup/prepare')
      .set(authHeader(token))
      .send({ walletId: String(wallet._id), amount: 10_000 });

    expect(prepared.status).toBe(200);
    expect(prepared.body.confirmationId).toBeTruthy();
    expect(prepared.body.preview).toMatchObject({
      walletName: 'Org budget',
      amount: 10_000,
      fundingMethod: 'online',
      financeApprovalRequired: true,
      balanceUnchangedUntilFinanceApproval: true,
      currentBalance: 50_000,
    });
    expect(await Payment.countDocuments({ tenantId: tenant._id })).toBe(0);
    expect((await Wallet.findOne({ _id: wallet._id, tenantId: tenant._id })).balance).toBe(50_000);
  });

  it('keeps the confirmation pending when checkout has not settled', async () => {
    const tenant = await makeTenant();
    const { token } = await adminSession(tenant);
    const wallet = await makeFundedWallet(tenant, { amount: 20_000 });
    const prepared = await request(app)
      .post('/api/v1/copilot/writes/wallets.online_topup/prepare')
      .set(authHeader(token))
      .send({ walletId: String(wallet._id), amount: 5_000 });

    const executed = await request(app)
      .post('/api/v1/copilot/writes/wallets.online_topup/execute')
      .set(authHeader(token))
      .send({
        walletId: String(wallet._id),
        amount: 5_000,
        confirmationId: prepared.body.confirmationId,
        idempotencyKey: 'online-topup-unpaid',
      });

    expect(executed.status).toBe(422);
    expect(executed.body.error.code).toBe('PAYMENT_REQUIRED');
    const confirmation = await McpWriteConfirmation.findOne({
      confirmationId: prepared.body.confirmationId,
      tenantId: tenant._id,
    });
    expect(confirmation.status).toBe('pending');
    expect(confirmation.copilotOutcome).toBeFalsy();
  });

  it('records a finance-pending receipt after Razorpay settlement and does not credit the wallet', async () => {
    const tenant = await makeTenant();
    const { token, user } = await adminSession(tenant);
    const wallet = await makeFundedWallet(tenant, { name: 'Org budget', amount: 20_000 });
    const prepared = await request(app)
      .post('/api/v1/copilot/writes/wallets.online_topup/prepare')
      .set(authHeader(token))
      .send({ walletId: String(wallet._id), amount: 5_000, description: 'Q4 merch' });

    await settleOnlinePayment({ tenant, wallet, user, amount: 5_000 });

    const executed = await request(app)
      .post('/api/v1/copilot/writes/wallets.online_topup/execute')
      .set(authHeader(token))
      .send({
        walletId: String(wallet._id),
        amount: 5_000,
        description: 'Q4 merch',
        confirmationId: prepared.body.confirmationId,
        idempotencyKey: 'online-topup-paid',
      });

    expect(executed.status).toBe(200);
    expect(executed.body).toMatchObject({
      name: 'Org budget',
      amount: 5_000,
      fundingPending: true,
      fundingApprovalStatus: 'pending',
      nextStep: 'finance_approval',
      status: 'pending_approval',
      balance: 20_000,
    });
    expect((await Wallet.findOne({ _id: wallet._id, tenantId: tenant._id })).balance).toBe(20_000);
  });

  it('rejects prepare when a funding request is already pending finance approval', async () => {
    const tenant = await makeTenant();
    const { token, user } = await adminSession(tenant);
    const wallet = await makeFundedWallet(tenant, { amount: 20_000 });
    await settleOnlinePayment({ tenant, wallet, user, amount: 5_000 });

    const prepared = await request(app)
      .post('/api/v1/copilot/writes/wallets.online_topup/prepare')
      .set(authHeader(token))
      .send({ walletId: String(wallet._id), amount: 8_000 });

    expect(prepared.status).toBe(422);
    expect(prepared.body.error.code).toBe('FUNDING_PENDING');
  });

  it('does not let the model execute the online top-up or use Razorpay verify tools', async () => {
    const tenant = await makeTenant();
    const { ctx } = await adminSession(tenant);
    await expect(
      runCopilotTool(
        'wallets_execute_online_topup',
        ctx,
        { confirmationId: 'x'.repeat(24), idempotencyKey: 'nope' },
        'company_admin',
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      runCopilotTool('wallets_prepare_payment_verify', ctx, {}, 'company_admin'),
    ).rejects.toMatchObject({ status: expect.any(Number) });
  });

  it('keeps PO top-up rejecting online funding and keeps payments routes disabled', async () => {
    const tenant = await makeTenant();
    const { token, user } = await adminSession(tenant);
    const wallet = await makeFundedWallet(tenant);
    await expect(
      prepareWalletTopup({
        tenantId: tenant._id,
        actorUserId: user._id,
        input: { walletId: String(wallet._id), amount: 2_000, fundingMethod: 'online' },
      }),
    ).rejects.toMatchObject({ code: 'USE_RAZORPAY' });

    const paymentPrepare = await request(app)
      .post('/api/v1/copilot/writes/wallets.payment_order/prepare')
      .set(authHeader(token))
      .send({ walletId: String(wallet._id), amount: 2_000 });
    expect(paymentPrepare.status).toBe(404);
  });

  it('hides the online prepare tool when wallet top-up writes are off', async () => {
    env.EMBEDDED_COPILOT_WRITE_WALLET_TOPUP = 'false';
    const tenant = await makeTenant();
    const { token } = await adminSession(tenant);
    expect(listOpenAiToolsForRole('company_admin').map((tool) => tool.function.name))
      .not.toContain('wallets_prepare_online_topup');
    const prepared = await request(app)
      .post('/api/v1/copilot/writes/wallets.online_topup/prepare')
      .set(authHeader(token))
      .send({});
    expect(prepared.status).toBe(404);
  });
});
