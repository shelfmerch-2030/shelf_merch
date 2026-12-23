import { z } from 'zod';
import { ApiError, ForbiddenError, NotFoundError } from '../../utils/errors.js';
import { rolesForTenantArea } from '../../middleware/tenantAccess.middleware.js';
import { Wallet } from '../wallets/wallet.model.js';
import { Payment } from '../payments/payment.model.js';
import { employeeReaderFromContext } from '../mcp/employeesRead.js';
import { executeMcpWrite, prepareMcpWrite } from '../mcp/mcpWriteSafety.js';

const WRITE_ROLES = new Set(rolesForTenantArea('wallets', 'write'));
const objectId = z.string().trim().regex(/^[a-fA-F0-9]{24}$/);

const onlineTopupRequestSchema = z.object({
  walletId: objectId.describe('Existing organization wallet to top up (from wallet_list_balances).'),
  amount: z.coerce.number().positive().describe('Online top-up amount in INR. Collect a fresh amount from the user.'),
  description: z.string().trim().max(500).optional().default('').describe('Optional reference note shown on the funding request.'),
}).strict();

export const COPILOT_WALLETS_PREPARE_TOPUP_DESCRIPTION = [
  'Preview a Purchase Order top-up for an existing organization wallet.',
  'Use this only after the user chooses PO upload. Collect amount, PO number, and the uploaded PO ticket.',
  'For online payment, do not use this tool. Use wallets_prepare_online_topup instead.',
  'Company admins only. Nothing is saved. The confirmation card submits the PO request after the user confirms.',
].join(' ');

export const WALLETS_PREPARE_ONLINE_TOPUP_DESCRIPTION = [
  'Preview an online Razorpay top-up for an existing organization wallet.',
  'Use this after the user chooses online payment and confirms a fresh amount. Do not use for first-time wallet setup.',
  'Nothing is charged by this preview. The Confirm & pay button opens Razorpay checkout.',
  'Do not collect card details. Do not verify payment yourself. Finance approval is required after payment, and the wallet balance stays unchanged until then.',
  'Company admins only.',
].join(' ');

export const WALLETS_EXECUTE_ONLINE_TOPUP_DESCRIPTION = [
  'Record the Copilot online top-up receipt after Razorpay checkout has already been verified.',
  'Confirmation-UI only. Never call this from the model.',
].join(' ');

export const walletsPrepareOnlineTopupInputSchema = onlineTopupRequestSchema;
export const walletsExecuteOnlineTopupInputSchema = onlineTopupRequestSchema.extend({
  confirmationId: z.string().trim().min(20).max(200),
  idempotencyKey: z.string().trim().min(8).max(200),
});

function businessInput(input) {
  if (!input || typeof input !== 'object') return {};
  const { confirmationId: _c, idempotencyKey: _i, ...rest } = input;
  return rest;
}

function parseOnlineTopup(input) {
  const parsed = onlineTopupRequestSchema.safeParse(businessInput(input));
  if (!parsed.success) {
    throw new ApiError(400, 'Online top-up details are not valid', 'VALIDATION');
  }
  if (parsed.data.amount < 1) {
    throw new ApiError(422, 'Top-up amount must be at least ₹1', 'INVALID_AMOUNT');
  }
  return parsed.data;
}

function confirmationPayload(requested) {
  return {
    walletId: String(requested.walletId),
    amount: Number(requested.amount),
    description: String(requested.description || '').trim(),
  };
}

function assertWriter(actor) {
  if (!WRITE_ROLES.has(actor?.user?.role)) {
    throw new ForbiddenError('Organization wallet top-up requires a company admin');
  }
}

function requireCaller(ctx) {
  const caller = employeeReaderFromContext(ctx);
  if (!caller.tenantId || !caller.user.userId) {
    throw new ForbiddenError('Organization wallet top-up is not available for this account');
  }
  return caller;
}

async function loadWallet(tenantId, walletId) {
  const wallet = await Wallet.findOne({ _id: walletId, tenantId });
  if (!wallet) throw new NotFoundError('Wallet not found');
  return wallet;
}

function walletReceipt(wallet, requested) {
  const approval = String(wallet.fundingDocument?.approvalStatus || '');
  const balance = Number(wallet.balance) || 0;
  const allocated = Number(wallet.allocatedAmount) || 0;
  return {
    id: String(wallet._id),
    walletId: String(wallet._id),
    name: wallet.name,
    status: approval === 'pending' ? 'pending_approval' : wallet.status,
    currency: wallet.currency || 'INR',
    amount: requested.amount,
    requestedAmount: Number(wallet.fundingDocument?.requestedAmount) || requested.amount,
    balance,
    allocatedAmount: allocated,
    unallocatedAmount: balance - allocated,
    fundingMethod: 'online',
    fundingApprovalStatus: approval,
    fundingPending: approval === 'pending',
    nextStep: approval === 'pending' ? 'finance_approval' : undefined,
  };
}

async function findSettledPayment({ tenantId, walletId, amount }) {
  return Payment.findOne({
    tenantId,
    relatedType: 'wallet_funding',
    relatedId: walletId,
    provider: 'razorpay',
    amount,
    status: 'succeeded',
  }).sort({ updatedAt: -1 });
}

async function settledReceipt({ tenantId, requested }) {
  const wallet = await loadWallet(tenantId, requested.walletId);
  const payment = await findSettledPayment({
    tenantId,
    walletId: requested.walletId,
    amount: requested.amount,
  });
  if (
    payment
    && wallet.fundingDocument?.approvalStatus === 'pending'
    && Number(wallet.fundingDocument?.requestedAmount) === Number(requested.amount)
  ) {
    return walletReceipt(wallet, requested);
  }
  return null;
}

export async function prepareWalletOnlineTopup({ tenantId, actorUserId, input, now }) {
  const requested = parseOnlineTopup(input);
  const planned = {};
  const prepared = await prepareMcpWrite({
    tenantId,
    actorUserId,
    operation: 'wallets.online_topup',
    payload: confirmationPayload(requested),
    now,
    authorize: async (actor) => {
      assertWriter(actor);
      planned.wallet = await loadWallet(tenantId, requested.walletId);
      if (planned.wallet.fundingDocument?.approvalStatus === 'pending') {
        throw new ApiError(422, 'A funding request is already pending finance approval', 'FUNDING_PENDING');
      }
    },
    validate: async () => confirmationPayload(requested),
    resourceState: async () => ({ walletId: String(planned.wallet._id) }),
    summary: async () => ({ action: 'preview', walletId: requested.walletId, amount: requested.amount }),
  });
  const balance = Number(planned.wallet.balance) || 0;
  const allocated = Number(planned.wallet.allocatedAmount) || 0;
  return {
    confirmationId: prepared.confirmationId,
    expiresAt: prepared.expiresAt,
    preview: {
      walletId: String(planned.wallet._id),
      walletName: planned.wallet.name,
      amount: requested.amount,
      currency: planned.wallet.currency || 'INR',
      fundingMethod: 'online',
      description: String(requested.description || '').trim(),
      currentBalance: balance,
      unallocatedAmount: balance - allocated,
      financeApprovalRequired: true,
      balanceUnchangedUntilFinanceApproval: true,
    },
  };
}

export async function executeWalletOnlineTopup({
  tenantId,
  actorUserId,
  input,
  confirmationId,
  idempotencyKey,
  now,
}) {
  const requested = parseOnlineTopup(input);
  const receipt = await settledReceipt({ tenantId, requested });
  if (!receipt) {
    throw new ApiError(422, 'Complete Razorpay checkout before recording this top-up', 'PAYMENT_REQUIRED');
  }
  const payload = confirmationPayload(requested);
  return executeMcpWrite({
    tenantId,
    actorUserId,
    operation: 'wallets.online_topup',
    payload,
    confirmationId,
    idempotencyKey,
    now,
    authorize: async (actor) => {
      assertWriter(actor);
      await loadWallet(tenantId, requested.walletId);
    },
    validate: async () => payload,
    resourceState: async () => ({ walletId: String(requested.walletId) }),
    reconcile: async () => {
      const settled = await settledReceipt({ tenantId, requested });
      return settled ? { outcome: 'completed', result: settled } : { outcome: 'absent' };
    },
    execute: async () => settledReceipt({ tenantId, requested }),
  });
}

export async function prepareWalletOnlineTopupForCaller(ctx, args) {
  const caller = requireCaller(ctx);
  return prepareWalletOnlineTopup({
    tenantId: caller.tenantId,
    actorUserId: caller.user.userId,
    input: args,
  });
}

export async function executeWalletOnlineTopupForCaller(ctx, args) {
  const caller = requireCaller(ctx);
  return executeWalletOnlineTopup({
    tenantId: caller.tenantId,
    actorUserId: caller.user.userId,
    input: args,
    confirmationId: args?.confirmationId,
    idempotencyKey: args?.idempotencyKey,
  });
}
