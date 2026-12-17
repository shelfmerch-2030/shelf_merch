import { z } from 'zod';
import { ApiError } from '../../utils/errors.js';
import { collectionPickerAppToolMeta } from './collectionPickerApp.js';
import { budgetError, budgetPrepareInputSchema, executeBudgetAllocationForCaller,
  checkAllocationWallet, prepareBudgetAllocationForCaller } from './budgetsWrite.js';
import {
  entitiesPrepareSetupInputSchema, entitiesPrepareAssignInputSchema, entitiesSetupError,
  prepareEntitySetupForCaller, executeEntitySetupForCaller,
  prepareAssignManagerForCaller, executeAssignManagerForCaller,
} from './entitiesWrite.js';

const scopes = ['wallets:read', 'entities:read', 'wallets:allocate'];
const manageScopes = [...scopes, 'entities:write'];
const open = budgetPrepareInputSchema.pick({ walletId: true });
const line = z.object({
  entityId: entitiesPrepareAssignInputSchema.shape.entityId,
  amount: z.number().finite().positive().refine(value =>
    Number.isSafeInteger(Math.round(value * 100)) && Number(value.toFixed(2)) === value),
}).strict();
const entry = open.extend(line.shape);
const token = { confirmationId: z.string().min(20).max(180) };
const batch = open.extend({ allocations: z.array(line).min(1) });
const plan = open.extend({
  departments: entitiesPrepareSetupInputSchema.shape.departments.optional(),
  allocations: z.array(line.extend({ manager: entitiesPrepareAssignInputSchema.shape.manager.optional() })),
});
const assign = open.extend(entitiesPrepareAssignInputSchema.shape);

function reject(code) {
  throw new ApiError(422, 'Cannot review this allocation', code);
}

function findDepartment(wallet, id) {
  const found = wallet.departments.find(item => item.entityId === id);
  if (!found) reject('NOT_FOUND');
  return found;
}

// Existing allocations are positive increments. New departments use absolute initial targets.
// Each independent write receives its own preview. Only the next one can be confirmed in the UI.
async function review(ctx, wallet, { walletId, departments = [], allocations }) {
  const total = [...departments.map(row => row.budget), ...allocations.map(row => row.amount)]
    .reduce((sum, amount) => sum + Math.round(amount * 100), 0) / 100;
  if (!total) reject('VALIDATION');
  if (total > wallet.unallocatedAmount) reject('ALLOCATION_EXCEEDS_BALANCE');

  const rows = [];
  const operations = [];
  if (departments.length) {
    const input = { walletId, departments };
    const { preview, confirmationId } = await prepareEntitySetupForCaller(ctx, input);
    if (preview.fundingPending) reject('FUNDING_PENDING');
    if (preview.before.unallocatedAmount !== wallet.unallocatedAmount) reject('CONFIRMATION_STALE');
    if (preview.departments.some(row => row.action !== 'create')) reject('EXISTING_DEPARTMENT');
    operations.push({ step: 'setup', input, confirmationId });
    for (const [index, row] of preview.departments.entries()) {
      rows.push({ name: row.name, manager: row.managerName, amount: row.budget, invitation: row.invitation,
        email: departments[index].manager.email, expectedUsers: row.expectedUsers, fresh: true });
    }
  }
  if (allocations.length) {
    const input = { walletId, allocations: allocations.map(({ entityId, amount }) => ({ entityId, amount })) };
    const budget = await prepareBudgetAllocationForCaller(ctx, input);
    if (budget.preview.before.unallocatedAmount !== wallet.unallocatedAmount) reject('CONFIRMATION_STALE');
    for (const { entityId, amount, manager } of allocations) {
      const dept = findDepartment(wallet, entityId);
      const row = { name: dept.name, manager: dept.manager.name, amount };
      if (manager) {
        if (dept.manager.assigned) reject('MANAGER_ALREADY_ASSIGNED');
        const prepared = await prepareAssignManagerForCaller(ctx, { entityId, manager });
        row.manager = prepared.preview.managerName;
        row.email = manager.email;
        row.invitation = prepared.preview.invitation;
        operations.push({ step: 'assign', input: { walletId, entityId, manager },
          confirmationId: prepared.confirmationId, name: dept.name });
      }
      rows.push(row);
    }
    operations.push({ step: 'allocate', input, confirmationId: budget.confirmationId });
  }
  return { rows, total, before: wallet.unallocatedAmount, after: wallet.unallocatedAmount - total,
    next: operations[0], steps: operations.length };
}

async function handle(ctx, step, args) {
  const { walletId, entityId, amount, confirmationId, ...rest } = args;
  const wallet = await checkAllocationWallet(ctx, walletId, ['open', 'plan', 'batch', 'assign'].includes(step));
  if (step === 'open') return wallet;
  if (step === 'plan' || step === 'batch') return review(ctx, wallet, args);
  const proof = { confirmationId, idempotencyKey: 'card-' + confirmationId };
  if (step === 'setup') return executeEntitySetupForCaller(ctx, { ...args, ...proof });
  if (step === 'assign') {
    findDepartment(wallet, entityId);
    return executeAssignManagerForCaller(ctx, { entityId, manager: rest.manager, ...proof });
  }
  // Keep the single-line actions for previously opened overview resources.
  const request = { walletId, allocations: rest.allocations ?? [{ entityId, amount }] };
  if (step === 'review') return prepareBudgetAllocationForCaller(ctx, request);
  return executeBudgetAllocationForCaller(ctx, { ...request, ...proof });
}

const messages = {
  EXISTING_DEPARTMENT: 'A department with that name already exists. Select it from the list.',
  FUNDING_PENDING: 'Wait for finance approval before setting up new departments.',
  WALLET_UNAVAILABLE: 'This wallet is unavailable.',
};

export function registerBudgetCardTools(server, requireScopes) {
  for (const [step, title, inputSchema, required = scopes] of [
    ['open', 'Select departments', open],
    ['review', 'Review department allocation', entry],
    ['confirm', 'Confirm department allocation', entry.extend(token)],
    ['batch', 'Review department budgets', batch],
    ['plan', 'Review department setup and budgets', plan, manageScopes],
    ['setup', 'Create departments and allocate initial budgets', entitiesPrepareSetupInputSchema.extend(token), manageScopes],
    ['assign', 'Assign department manager', assign.extend(token), manageScopes],
    ['allocate', 'Confirm department budgets', batch.extend(token)],
  ]) {
    const write = ['confirm', 'setup', 'assign', 'allocate'].includes(step);
    server.registerTool('budget_card_' + step, {
      title, description: title + ' in the organisation budget card.', inputSchema,
      scopeChallenge: requireScopes(...required),
      annotations: { readOnlyHint: step === 'open', destructiveHint: write,
        idempotentHint: write || step === 'open', openWorldHint: false },
      _meta: { ...collectionPickerAppToolMeta(), securitySchemes: [{ type: 'oauth2', scopes: required }] },
    }, async (args, ctx) => {
      try {
        return { content: [], _meta: { allocation: await handle(ctx, step, args) } };
      } catch (err) {
        const refresh = ['CONFIRMATION_EXPIRED', 'CONFIRMATION_STALE', 'NOT_FOUND', 'EXISTING_DEPARTMENT',
          'ALLOCATION_EXCEEDS_BALANCE', 'INSUFFICIENT_FUNDS', 'WALLET_UNAVAILABLE'].includes(err?.code);
        const fallback = 'Check your access and department details and try again.';
        const message = messages[err?.code] || (String(err?.code).startsWith('IDEMPOTEN') ? fallback
          : entitiesSetupError(err, budgetError(err, fallback)));
        return { isError: true, content: [{ type: 'text', text: message }],
          _meta: { allocationError: { refresh, message } } };
      }
    });
  }
}
