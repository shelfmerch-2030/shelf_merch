import { rolesForTenantArea } from '../../middleware/tenantAccess.middleware.js';
import { z } from 'zod';
import { ForbiddenError, NotFoundError } from '../../utils/errors.js';
import { getPagination, paginatedResponse } from '../../utils/pagination.js';
import { Entity } from '../entities/entity.model.js';
import { Wallet } from '../wallets/wallet.model.js';
import { TRANSACTION_TYPES, WalletTransaction } from '../wallets/walletTransaction.model.js';
import { listWalletBalancesRead, listWalletTransactionsRead } from '../wallets/wallets.service.js';
import { visibleDepartmentIds } from './entitiesRead.js';
import { hidesOrganizationWallet } from './walletVisibility.js';

export const WALLET_BALANCES_DESCRIPTION = [
  'List ShelfMerch organization wallet balances for a company admin in the signed-in workspace.',
  'When the overview card is shown, keep the reply brief and avoid repeating the figures or actions. A false fundingPending does not imply approval or payment completion.',
  'Company admins see every wallet. balance is organization cash. allocatedAmount is outstanding earmarks (allocations minus department spends), not the sum of department allocatedAmount columns. unallocatedAmount is balance minus allocatedAmount. fundingPending is true while a funding request awaits finance approval.',
  'If availability is not_configured, present the returned setup offer. If the user agrees, call wallets_open_setup immediately with no required arguments so the interactive organisation budget card opens — do not ask for amount or billing fields in chat, and do not call wallets_prepare_setup until that card submits completed values.',
  'Wallet setup requires wallets:setup. Creating or funding a wallet requires explicit confirmation. Only offer initial setup when availability is not_configured.',
  'Entity managers do not receive organization wallet cash, the organization allocated total, or organization unallocated cash. Department allocated, spent, and remaining amounts come from entities_list.',
  'Funding documents, tax ids, contact details, and owner ids are not returned.',
].join(' ');

export const WALLET_TRANSACTIONS_DESCRIPTION = [
  'List ledger activity the caller is allowed to see for one wallet in the signed-in workspace.',
  'Company admins see the organization wallet ledger. availableAfter is the cash balance after the transaction minus allocations still outstanding.',
  'Entity managers see only allocations and spend for their own departments. balanceAfter and availableAfter are that department remaining budget, not organization cash. Organization funding and other departments are omitted. A wallet that is not one of their departments is not found.',
  'The actor, description, and related entity are not returned.',
].join(' ');

const walletBalanceSchema = z.object({
  id: z.string(),
  name: z.string(),
  currency: z.string(),
  status: z.string(),
  balance: z.number(),
  allocatedAmount: z.number(),
  unallocatedAmount: z.number(),
  fundingPending: z.boolean(),
});

export const walletBalancesInputSchema = z.object({});

export const walletBalancesOutputSchema = z.object({
  items: z.array(walletBalanceSchema),
  availability: z.enum(['not_configured', 'unavailable']).optional(),
  message: z.string().optional(),
  scope: z.enum(['organization', 'department']).optional(),
});

export const walletTransactionsInputSchema = z.object({
  walletId: z
    .string()
    .trim()
    .regex(/^[a-fA-F0-9]{24}$/, 'walletId must be a wallet id')
    .describe('Wallet id. Company admins take it from wallet_list_balances. Department managers take it from entities_list. A wallet outside this account is not found.'),
  type: z.enum(TRANSACTION_TYPES).optional().describe('Ledger transaction type. Omitted types are not filtered.'),
  page: z.number().int().min(1).max(10_000).optional().describe('1-based page number. Default 1.'),
  limit: z.number().int().min(1).max(25).optional().describe('Page size. Default 10, maximum 25.'),
});

const walletTransactionSchema = z.object({
  type: z.string(),
  amount: z.number(),
  balanceAfter: z.number(),
  availableAfter: z.number(),
  createdAt: z.string(),
});

export const walletTransactionsOutputSchema = z.object({
  items: z.array(walletTransactionSchema),
  pagination: z.object({
    page: z.number().int(),
    limit: z.number().int(),
    total: z.number().int(),
    totalPages: z.number().int(),
  }),
});

const DEPARTMENT_TXN_TYPES = ['allocation_to_entity', 'campaign_spend', 'order_payment', 'refund'];
const DEPARTMENT_PAGE = { defaultLimit: 10, maxLimit: 25 };

export function walletReaderFromContext(ctx) {
  const authInfo = ctx?.http?.authInfo ?? ctx?.authInfo;
  const extra = authInfo?.extra ?? {};
  return {
    tenantId: extra.tenantId || null,
    user: {
      userId: extra.userId || null,
      role: extra.role,
      scopeType: extra.scopeType ?? null,
      scopeId: extra.scopeId ?? null,
      assignedEntityIds: Array.isArray(extra.assignedEntityIds) ? extra.assignedEntityIds.map(String) : [],
    },
  };
}

function readerOrThrow(ctx) {
  const reader = walletReaderFromContext(ctx);
  if (!reader.tenantId) throw new ForbiddenError('Wallets are not available for this account');
  return reader;
}

export async function listBalancesForCaller(ctx) {
  const reader = readerOrThrow(ctx);
  if (hidesOrganizationWallet(reader.user)) return { items: [], scope: 'department' };
  const result = await listWalletBalancesRead({ tenantId: reader.tenantId });
  if (result.availability === 'not_configured') {
    return {
      ...result,
      message: "Your organization budget hasn't been set up yet. Would you like me to help you set it up?",
    };
  }
  return result.items.length ? result : {
    ...result,
    availability: result.availability || 'unavailable',
    message: 'No eligible organization wallet is available. This is not a verified zero balance. Historical department allocations are not spendable without their parent wallet.',
  };
}

function stamp(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

/** Running department budget, matching the entity-manager budget history column. */
function departmentRemainingById(rows) {
  const chronological = [...rows].sort((a, b) => {
    const time = new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime();
    if (time) return time;
    return String(a._id).localeCompare(String(b._id));
  });
  let allocated = 0;
  let spent = 0;
  const remaining = new Map();
  for (const row of chronological) {
    if (row.type === 'allocation_to_entity') allocated += Number(row.amount) || 0;
    else if (row.type === 'campaign_spend' || row.type === 'order_payment') spent += Math.abs(Number(row.amount) || 0);
    remaining.set(String(row._id), allocated - spent);
  }
  return remaining;
}

async function listDepartmentTransactions({ tenantId, user, walletId, query }) {
  const visible = await visibleDepartmentIds(tenantId, user);
  const wallet = await Wallet.findOne({ _id: walletId, tenantId }).select('_id').lean();
  if (!wallet || !visible?.length) throw new NotFoundError('Wallet not found');
  const departments = await Entity.find({
    tenantId,
    _id: { $in: visible },
    walletId: wallet._id,
  }).select('_id').lean();
  if (!departments.length) throw new NotFoundError('Wallet not found');

  const rows = await WalletTransaction.find({
    tenantId,
    walletId: wallet._id,
    relatedEntityId: { $in: departments.map((department) => department._id) },
    type: { $in: DEPARTMENT_TXN_TYPES },
  }).select('type amount createdAt').lean();
  const remaining = departmentRemainingById(rows);
  const filtered = query?.type ? rows.filter((row) => row.type === query.type) : rows;
  filtered.sort((a, b) => {
    const time = new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime();
    if (time) return time;
    return String(b._id).localeCompare(String(a._id));
  });
  const { page, limit, skip } = getPagination(query ?? {}, DEPARTMENT_PAGE);
  const pageRows = filtered.slice(skip, skip + limit).map((row) => {
    const departmentRemaining = remaining.get(String(row._id)) ?? 0;
    return {
      type: String(row.type ?? ''),
      amount: Number(row.amount),
      balanceAfter: departmentRemaining,
      availableAfter: departmentRemaining,
      createdAt: stamp(row.createdAt),
    };
  });
  return paginatedResponse(pageRows, filtered.length, { page, limit });
}

export async function listTransactionsForCaller(ctx, args) {
  const reader = readerOrThrow(ctx);
  if (hidesOrganizationWallet(reader.user)) {
    return listDepartmentTransactions({
      tenantId: reader.tenantId,
      user: reader.user,
      walletId: args.walletId,
      query: args ?? {},
    });
  }
  return listWalletTransactionsRead({
    tenantId: reader.tenantId,
    walletId: args.walletId,
    query: args ?? {},
  });
}

export function walletBalancesText(output) {
  if (output.scope === 'department') {
    return 'Wallets.\nOrganization wallet balances are not available for this account. Department allocated, spent, and remaining amounts are on entities_list.';
  }
  if (output.availability === 'not_configured') return output.message;
  if (!output.items.length) return `Wallets.\n${output.message || 'No eligible wallet is available. This is not a verified zero balance.'}`;
  return output.items.some(wallet => wallet.fundingPending)
    ? 'A funding request is pending finance approval.'
    : 'Organisation budget overview ready.';
}

export function walletOverviewCard(title, output, ctx, topupEnabled) {
  if (output.scope === 'department') {
    return { title: 'Department budget', sections: [], note: 'Ask to see the budgets for your assigned departments.' };
  }
  if (!output.items.length) return { title, sections: [], note: output.message };

  const auth = ctx?.http?.authInfo ?? ctx?.authInfo;
  const scopes = new Set(auth?.scopes ?? []);
  const writer = rolesForTenantArea('wallets', 'write').includes(auth?.extra?.role)
    && !hidesOrganizationWallet(auth?.extra);
  const sections = output.items.map((wallet, index) => {
    const { id, currency, balance, allocatedAmount, unallocatedAmount, fundingPending } = wallet;
    const format = new Intl.NumberFormat('en-IN', { style: 'currency', currency });
    const target = output.items.length === 1 ? 'my organisation wallet' : 'wallet number ' + (index + 1) + ' in this overview';
    const actions = [];
    if (scopes.has('wallets:read')) {
      if (writer && currency === 'INR' && unallocatedAmount > 0 && scopes.has('wallets:allocate') && scopes.has('entities:read')) {
        actions.push({ label: 'Allocate department budget',
          walletId: id, kind: 'allocate' });
      }
      if (writer && currency === 'INR' && topupEnabled && !fundingPending && scopes.has('wallets:setup')) {
        actions.push({ label: 'Top up budget',
          prompt: 'Help me start a fresh top-up for ' + target
            + '. Ask me for a new amount every time — do not reuse a previous top-up amount from this chat.'
            + ' After I confirm the amount, open the payment method card so I can choose how to pay.' });
      }
      actions.push({ label: 'View transaction history',
        prompt: 'Show the transaction history for ' + target + '.' });
    }
    const percent = amount => balance > 0 ? Math.min(100, Math.max(0, amount / balance * 100)) : 0;
    return {
      wallet: { name: wallet.name, allocated: percent(allocatedAmount), available: percent(unallocatedAmount), actions },
      tone: fundingPending ? 'pending' : balance > 0 ? 'funded' : '',
      status: fundingPending ? 'Funding pending finance approval' : balance > 0 ? 'Funded' : 'No funds',
      hero: { label: 'Available budget', value: format.format(unallocatedAmount) },
      rows: [
        { label: 'Total wallet balance', value: format.format(balance) },
        { label: 'Allocated to departments', value: format.format(allocatedAmount) },
        { label: 'Unallocated budget', value: format.format(unallocatedAmount) },
      ],
    };
  });
  return { title, sections };
}

export function walletTransactionsText(output) {
  const { items, pagination } = output;
  const header = `Wallet transactions. Page ${pagination.page} of ${pagination.totalPages} (${pagination.total} total).`;
  if (!items.length) return `${header}\nNo matching transactions.`;
  const lines = items.map(
    (row) => `${row.type} ${row.amount} balance ${row.balanceAfter} available ${row.availableAfter}`,
  );
  return [header, ...lines].join('\n');
}

export function walletToolError(err, fallback) {
  if (err instanceof NotFoundError) return 'Wallet not found.';
  if (err instanceof ForbiddenError) return err.message;
  return fallback;
}
