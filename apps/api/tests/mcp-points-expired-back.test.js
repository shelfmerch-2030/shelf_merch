import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { McpPointsSetup } from '../src/modules/mcp/mcpPointsSetup.model.js';
import { McpWriteConfirmation } from '../src/modules/mcp/mcpWriteConfirmation.model.js';
import { openPointsSetup, openPointsStep, pointsSetupAction } from '../src/modules/mcp/pointsSetup.js';
import { pointsSetupErrorPayload } from '../src/modules/mcp/pointsSetupErrors.js';
import { clearTestDb, connectTestDb, disconnectTestDb } from './setup.js';
import { makeFundedWallet, makeShop, makeTenant, makeUser } from './helpers.js';

beforeAll(connectTestDb);
beforeEach(clearTestDb);
afterAll(disconnectTestDb);

async function walkToReview({ currencyMode = 'inr', amount = 300 } = {}) {
  const tenant = await makeTenant();
  const { user } = await makeUser(tenant, 'company_admin');
  const ctx = { authInfo: { scopes: ['campaigns:draft', 'employees:read', 'employees:write', 'wallets:read', 'wallets:allocate', 'campaigns:send'],
    extra: { tenantId: String(tenant._id), userId: String(user._id) } } };
  const wallet = await makeFundedWallet(tenant, { amount: 5000 });
  const shop = await makeShop(tenant, { name: 'Rewards store', currencyMode });
  const employee = await Contact.create({ tenantId: tenant._id, name: 'Ada Doe', email: 'ada@example.test' });
  const start = await openPointsSetup(ctx, {}, { fullConversation: true });
  const run = (card, action, args = {}) => pointsSetupAction(ctx, { setupId: start.setupId, cardId: card.id, action, ...args });
  const open = card => openPointsStep(ctx, { setupId: start.setupId, cardId: card.id });
  const configured = await run(start.flowCard, 'configure', {
    name: 'Christmas Rewards', shopId: String(shop._id), acknowledgeCredits: currencyMode === 'inr',
  });
  const methods = await open(configured.nextCard);
  const chosen = await run(methods.flowCard, 'chooseMethod', { method: 'existing' });
  const directory = await open(chosen.nextCard);
  await run(directory.flowCard, 'selection', { ids: [String(employee._id)] });
  const recipients = await run(directory.flowCard, 'reviewRecipients');
  const recipientReview = await open(recipients.nextCard);
  const rewardsAdvance = await run(recipientReview.flowCard, 'setRewards');
  const rewards = await open(rewardsAdvance.nextCard);
  const reviewAdvance = await run(rewards.flowCard, 'reviewSend', { walletId: String(wallet._id), amount });
  const review = await open(reviewAdvance.nextCard);
  const row = await McpPointsSetup.findOne({ _id: start.setupId, tenantId: tenant._id });
  return { ctx, tenant, start, run, review, rewards, row, wallet };
}

it('lets Back to rewards start a fresh review after an expired confirmation', async () => {
  const f = await walkToReview();
  const confirmationId = f.row.sendReview.confirmationId;
  await McpPointsSetup.updateOne({ _id: f.start.setupId, tenantId: f.tenant._id }, { $set: { 'sendReview.expiresAt': new Date(0).toISOString() } });
  await McpWriteConfirmation.updateOne({ tenantId: f.tenant._id, confirmationId }, { $set: { expiresAt: new Date(0) } });
  await expect(f.run(f.review.flowCard, 'send', { confirmationId })).rejects.toMatchObject({ code: 'CONFIRMATION_EXPIRED' });
  const back = await f.run(f.review.flowCard, 'backToRewards');
  expect(back.nextCard.step).toBe('rewards');
  const after = await McpPointsSetup.findOne({ _id: f.start.setupId, tenantId: f.tenant._id });
  expect(after.sendStarted).toBe(false);
});

it('does not lock Back to rewards when confirm expires before the send begins', async () => {
  const f = await walkToReview();
  const confirmationId = f.row.sendReview.confirmationId;
  await McpWriteConfirmation.updateOne({ tenantId: f.tenant._id, confirmationId }, { $set: { expiresAt: new Date(0) } });
  let sendError;
  try {
    await f.run(f.review.flowCard, 'send', { confirmationId });
  } catch (error) {
    sendError = error;
  }
  expect(sendError?.code).toBe('CONFIRMATION_EXPIRED');
  const afterSend = await McpPointsSetup.findOne({ _id: f.start.setupId, tenantId: f.tenant._id });
  expect(afterSend.sendStarted).toBe(false);
  const back = await f.run(f.review.flowCard, 'backToRewards');
  expect(back.nextCard.step).toBe('rewards');
  expect(pointsSetupErrorPayload(sendError).isError).not.toBe(true);
});

it('still blocks Back to rewards after a send has actually started', async () => {
  const f = await walkToReview();
  const confirmationId = f.row.sendReview.confirmationId;
  const sent = await pointsSetupAction(f.ctx, {
    setupId: f.start.setupId, cardId: f.review.flowCard.id, action: 'send', confirmationId,
  }, { executeSend: async () => ({ outcome: 'in_progress' }) });
  expect(sent.outcome).toBe('in_progress');
  await expect(f.run(f.review.flowCard, 'backToRewards')).rejects.toMatchObject({ code: 'SEND_POINTS_IN_PROGRESS' });
});

it('rejects rewards below the dashboard minimum of ₹250 per recipient', async () => {
  await expect(walkToReview({ currencyMode: 'points', amount: 200 })).rejects.toMatchObject({ code: 'BUDGET_TOO_LOW' });
  await expect(walkToReview({ currencyMode: 'inr', amount: 200 })).rejects.toMatchObject({ code: 'BUDGET_TOO_LOW' });
  await expect(walkToReview({ currencyMode: 'points', amount: 499 })).rejects.toMatchObject({ code: 'BUDGET_TOO_LOW' });
  const accepted = await walkToReview({ currencyMode: 'points', amount: 500 });
  expect(accepted.row.sendReview.preview.creditsPerRecipient).toBe(250);
});