import { z } from 'zod';
import { collectionPickerAppToolMeta } from './collectionPickerApp.js';
import { budgetError, budgetPrepareInputSchema, executeBudgetAllocationForCaller,
  checkAllocationWallet, prepareBudgetAllocationForCaller } from './budgetsWrite.js';

const scopes = ['wallets:read', 'entities:read', 'wallets:allocate'];
const open = budgetPrepareInputSchema.pick({ walletId: true });
const entry = open.extend({
  entityId: z.string().regex(/^[a-f0-9]{24}$/i),
  amount: z.number().finite().positive().refine(value =>
    Number.isSafeInteger(Math.round(value * 100)) && Number(value.toFixed(2)) === value),
});
const confirmation = entry.extend({ confirmationId: z.string().min(20).max(180) });

export function registerBudgetCardTools(server, requireScopes) {
  for (const [step, title, inputSchema] of [
    ['open', 'Select a department', open],
    ['review', 'Review department allocation', entry],
    ['confirm', 'Confirm department allocation', confirmation],
  ]) {
    server.registerTool('budget_card_' + step, {
      title, description: title + ' in the organisation budget card.', inputSchema,
      scopeChallenge: requireScopes(...scopes),
      annotations: { readOnlyHint: step === 'open', destructiveHint: step === 'confirm',
        idempotentHint: step !== 'review', openWorldHint: false },
      _meta: { ...collectionPickerAppToolMeta(), securitySchemes: [{ type: 'oauth2', scopes }] },
    }, async (args, ctx) => {
      try {
        const { walletId, entityId, amount, confirmationId } = args;
        const data = await checkAllocationWallet(ctx, walletId, step === 'open');
        const request = { walletId, allocations: [{ entityId, amount }] };
        let allocation = data;
        if (step === 'review') allocation = await prepareBudgetAllocationForCaller(ctx, request);
        if (step === 'confirm') {
          allocation = await executeBudgetAllocationForCaller(ctx, {
            ...request, confirmationId, idempotencyKey: 'card-' + confirmationId,
          });
        }
        return { content: [], _meta: { allocation } };
      } catch (err) {
        const refresh = ['CONFIRMATION_EXPIRED', 'CONFIRMATION_STALE', 'NOT_FOUND',
          'ALLOCATION_EXCEEDS_BALANCE', 'INSUFFICIENT_FUNDS', 'WALLET_UNAVAILABLE'].includes(err?.code);
        const message = refresh ? budgetError(err, 'This wallet is unavailable.')
          : 'Unable to complete this request. Check your permissions and try again.';
        return { isError: true, content: [{ type: 'text', text: message }],
          _meta: { allocationError: { refresh, message } } };
      }
    });
  }
}
