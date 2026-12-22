import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { Campaign } from '../src/modules/campaigns/campaign.model.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { env } from '../src/config/env.js';
import { ZohoIntegration } from '../src/modules/integrations/zoho/zohoIntegration.model.js';
import * as zohoSync from '../src/modules/integrations/zoho/zohoSync.service.js';
import { openPointsSetup, openPointsStep, POINTS_STEP_URI, pointsSetupAction, pointsSetupFile } from '../src/modules/mcp/pointsSetup.js';
import { readPointsSetupApp } from '../src/modules/mcp/pointsSetupApp.js';
import { pointsNarration, pointsNarrationInstructions } from '../src/modules/mcp/pointsNarration.js';
import { clearTestDb, connectTestDb, disconnectTestDb } from './setup.js';
import { makeShop, makeTenant, makeUser } from './helpers.js';

beforeAll(connectTestDb);
beforeEach(clearTestDb);
afterAll(disconnectTestDb);

async function fixture() {
  const tenant = await makeTenant();
  const { user } = await makeUser(tenant, 'company_admin');
  const ctx = { authInfo: { scopes: ['campaigns:draft', 'employees:read', 'employees:write', 'wallets:read', 'wallets:allocate', 'campaigns:send'],
    extra: { tenantId: String(tenant._id), userId: String(user._id) } } };
  const shop = await makeShop(tenant, { name: 'Rewards store', currencyMode: 'inr' });
  const employee = await Contact.create({ tenantId: tenant._id, name: 'Ada Doe', email: 'ada@example.test', department: 'Finance' });
  const start = await openPointsSetup(ctx, {}, { fullConversation: true });
  const setupArgs = { name: 'December rewards', shopId: String(shop._id), acknowledgeCredits: true };
  const run = (card, action, args, handlers) => pointsSetupAction(ctx, { setupId: start.setupId, cardId: card.id, action, ...args }, handlers);
  const open = (card, options) => openPointsStep(ctx, { setupId: start.setupId, cardId: card?.id, ...options });
  return { ctx, tenant, employee, start, setupArgs, run, open };
}

it.each(['spreadsheet', 'manual', 'hrms'])('keeps %s operations on their own card and rejects a prior card after recipient review', async method => {
  const f = await fixture();
  const configured = await f.run(f.start.flowCard, 'configure', f.setupArgs);
  const methods = await f.open(configured.nextCard);
  const chosen = await f.run(methods.flowCard, 'chooseMethod', { method });
  const active = await f.open(chosen.nextCard);
  expect(active.flowCard.step).toBe(method);
  expect(active.narration.completed).toEqual({ action: 'method_selected', method });
  if (method !== 'hrms') {
    const preview = method === 'manual'
      ? await f.run(active.flowCard, 'reviewEmployees', { rows: [{ name: 'New employee', email: 'new@example.test' }] })
      : await pointsSetupFile(f.ctx, { setupId: f.start.setupId, cardId: active.flowCard.id, file: {
        file_name: 'staff.csv', mime_type: 'text/csv', download_url: 'https://files.example.test/staff.csv',
      } }, async () => Buffer.from('Name,Email\nNew employee,new@example.test'));
    expect(preview).toMatchObject({ newContacts: 1 });
    const result = await f.run(active.flowCard, 'saveEmployees', { confirmationId: preview.confirmationId });
    expect(result.recipientIds).toEqual([]);
    expect(result.page.items.map(item => item.name)).toContain('New employee');
  } else {
    expect(await f.run(active.flowCard, 'hris')).toHaveProperty('providers');
  }
  await f.run(active.flowCard, 'selection', { ids: [String(f.employee._id)] });
  const completed = await f.run(active.flowCard, 'reviewRecipients');
  const review = await f.open(completed.nextCard);
  expect(review.recipientReview).toEqual([{ name: 'Ada Doe', department: 'Finance' }]);
  expect(review.narration.completed).toMatchObject({ action: 'recipients_selected', method, recipientCount: 1 });
  if (method !== 'hrms') expect(review.narration.completed.employeesAddedInLastBatch).toBe(1);
  else expect(review.narration.completed).not.toHaveProperty('zohoPeopleSyncCompleted');
  expect(JSON.stringify(review.narration)).not.toMatch(/Ada Doe|ada@example|setupId|tenantId|confirmationId/);
  await expect(f.run(active.flowCard, 'selection', { ids: [] })).rejects.toMatchObject({ code: 'STALE_CARD' });
  expect(await f.run(active.flowCard, 'cardStatus')).toMatchObject({ flowCard: { summary: [['Recipients', 1]] } });
});

it('acknowledges Zoho sync only after the local sync stub succeeds on retry', async () => {
  const f = await fixture();
  const settings = { ZOHO_CLIENT_ID: 'test', ZOHO_CLIENT_SECRET: 'test', ZOHO_REDIRECT_URI: 'https://widget.example.test',
    TOKEN_ENCRYPTION_KEY: 'test', MERGE_API_KEY: '' };
  const before = Object.fromEntries(Object.keys(settings).map(key => [key, env[key]]));
  Object.assign(env, settings);
  const sync = vi.spyOn(zohoSync, 'syncZohoEmployees').mockRejectedValueOnce(new Error('Sync unavailable')).mockResolvedValueOnce({});
  try {
    await ZohoIntegration.create({ tenantId: f.tenant._id, connectedByUserId: f.ctx.authInfo.extra.userId,
      status: 'connected', zohoOrganizationId: 'test-org', encryptedAccessToken: 'mock', encryptedRefreshToken: 'mock' });
    const methods = await f.open((await f.run(f.start.flowCard, 'configure', f.setupArgs)).nextCard);
    const hrms = await f.open((await f.run(methods.flowCard, 'chooseMethod', { method: 'hrms' })).nextCard);
    await expect(f.run(hrms.flowCard, 'syncHris', { provider: 'zoho-people' })).rejects.toThrow('Sync unavailable');
    expect(await f.run(hrms.flowCard, 'cardStatus')).toMatchObject({ flowCard: { step: 'hrms', summary: undefined } });
    await f.run(hrms.flowCard, 'syncHris', { provider: 'zoho-people' });
    await f.run(hrms.flowCard, 'selection', { ids: [String(f.employee._id)] });
    const review = await f.open((await f.run(hrms.flowCard, 'reviewRecipients')).nextCard);
    expect(review.narration.completed).toEqual({ action: 'recipients_selected', method: 'hrms', recipientCount: 1,
      zohoPeopleSyncCompleted: true });
    expect(sync).toHaveBeenCalledTimes(2);
  } finally {
    sync.mockRestore();
    Object.assign(env, before);
  }
});

it('uses current-card reply guidance without inventing completion facts', () => {
  expect(pointsNarration('setup')).toEqual({
    step: 'setup',
    nextAction: 'choose_a_swag_store_and_name_the_campaign',
    reply: 'Choose your swag store and give your campaign a name to get started.',
  });
  expect(pointsNarration('methods')).toMatchObject({
    reply: 'You can select employees from your directory, upload Excel, add them manually, or connect HRMS.',
  });
  expect(pointsNarration('methods', {
    previous: { step: 'setup', summary: [['Campaign', 'hey emp'], ['Store', 'Shelf Swag Store'], ['Rewards', 'Points']] },
  })).toMatchObject({
    completed: { action: 'setup_saved', campaign: 'hey emp', store: 'Shelf Swag Store' },
    reply: 'You selected Shelf Swag Store and saved campaign hey emp. Choose how to add recipients: from your directory, Excel, manual entry, or HRMS.',
  });
  expect(pointsNarration('existing', {
    previous: { step: 'methods', summary: [['Method', 'Existing employees']] },
  }).reply).toBe('Existing employees is the selected method. Choose who should receive this campaign.');
  expect(pointsNarration('campaignReview')).not.toHaveProperty('completed');
  expect(pointsNarration('campaignReview').reply)
    .toBe('Everything is ready. Review the allocation and confirm when you\'re satisfied.');
  expect(pointsNarration('campaignReview', { previous: { step: 'rewards', summary: [['Points per recipient', 500]] } }))
    .toMatchObject({
      completed: { action: 'rewards_prepared', rewardPerRecipient: 500, rewardUnit: 'points' },
      reply: '500 points per recipient are set. Review the allocation and confirm when you\'re satisfied.',
    });
  expect(pointsNarration('rewards', {
    previous: { step: 'recipientReview', summary: [['Recipients', 2]] }, currency: 'inr',
  })).toMatchObject({
    completed: { action: 'recipients_reviewed', recipientCount: 2 },
    reply: "You've selected 2 employees. Set the credits you'd like to send each person.",
  });
  expect(pointsNarration('rewards', { previous: { step: 'campaignReview', summary: [['Status', 'Returned to rewards']] } }))
    .not.toHaveProperty('completed');
  expect(pointsNarration('success', { receipt: { outcome: 'in_progress' } })).not.toHaveProperty('completed');
  expect(pointsNarration('success', { receipt: { outcome: 'completed', recipientCount: 2 } })).toEqual({
    step: 'success',
    nextAction: 'none',
    reply: 'Your campaign was sent successfully to 2 recipients.',
    completed: { action: 'send_completed', recipientCount: 2 },
  });
  expect(pointsNarration('setupComplete')).toMatchObject({
    nextAction: 'none',
    completed: { action: 'setup_saved' },
    reply: 'Your campaign setup is saved.',
  });
  expect(pointsNarrationInstructions).toMatch(/user.?s language/i);
  expect(pointsNarrationInstructions).toMatch(/acknowledge/i);
  expect(pointsNarrationInstructions).not.toMatch(/Prefer the reply field wording/);
  expect(readPointsSetupApp(POINTS_STEP_URI).contents[0]._meta['openai/widgetDescription'])
    .toMatch(/acknowledge the confirmed completed choice/i);
});

it('claims one new card, supports explicit reopen, and locks the replaced instance', async () => {
  const f = await fixture();
  const { nextCard } = await f.run(f.start.flowCard, 'configure', f.setupArgs);
  const results = await Promise.allSettled([f.open(nextCard), f.open(nextCard)]);
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.find(result => result.status === 'rejected').reason.code).toMatch(/STALE_CARD|CARD_ALREADY_OPEN/);
  const reopened = await openPointsStep(f.ctx, { campaignName: f.setupArgs.name, resume: true });
  expect(reopened.narration).not.toHaveProperty('completed');
  expect(reopened.flowCard.id).not.toBe(nextCard.id);
  await expect(f.run(nextCard, 'chooseMethod', { method: 'existing' })).rejects.toMatchObject({ code: 'STALE_CARD' });
  expect(await f.run(nextCard, 'cardStatus')).toMatchObject({ flowCard: { summary: [['Status', 'Continued in a newer card']] } });
  await expect(f.open(nextCard)).rejects.toMatchObject({ code: 'STALE_CARD' });
});

it('routes an opaque reference to its exact setup and requires an unambiguous name for recovery', async () => {
  const f = await fixture();
  const otherTenant = await fixture();
  const otherUser = await makeUser(f.tenant, 'company_admin');
  const anotherAdmin = { authInfo: { ...f.ctx.authInfo, extra: { ...f.ctx.authInfo.extra, userId: String(otherUser.user._id) } } };
  const start = () => openPointsSetup(f.ctx, {}, { fullConversation: true });
  const configure = async (name) => {
    const draft = await start();
    const { nextCard } = await pointsSetupAction(f.ctx, { setupId: draft.setupId, cardId: draft.flowCard.id,
      action: 'configure', ...f.setupArgs, name });
    return { draft, nextCard };
  };
  const first = await configure('First campaign');
  const second = await configure('Second campaign');
  const reference = first.nextCard.reference;
  expect(reference).not.toContain(first.draft.setupId);
  expect(reference).not.toContain(first.nextCard.id);
  await expect(openPointsStep(f.ctx, {})).rejects.toMatchObject({ code: 'CAMPAIGN_NAME_REQUIRED' });
  await expect(openPointsStep(f.ctx, { setupId: second.draft.setupId, resume: true }))
    .rejects.toMatchObject({ code: 'CAMPAIGN_NAME_REQUIRED' });
  for (const outsider of [otherTenant.ctx, anotherAdmin]) {
    await expect(openPointsStep(outsider, { reference })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }
  const opened = await openPointsStep(f.ctx, { reference });
  expect(opened.setupId).toBe(first.draft.setupId);
  await expect(openPointsStep(f.ctx, { reference, resume: true })).rejects.toMatchObject({ code: 'CARD_ALREADY_OPEN' });
  const selected = await pointsSetupAction(f.ctx, { setupId: opened.setupId, cardId: opened.flowCard.id,
    action: 'chooseMethod', method: 'existing' });
  await expect(openPointsStep(f.ctx, { reference })).rejects.toMatchObject({ code: 'STALE_CARD' });
  expect((await openPointsStep(f.ctx, { reference: selected.nextCard.reference })).flowCard.step).toBe('existing');
  const recovered = await openPointsStep(f.ctx, { campaignName: 'Second campaign', resume: true });
  expect(recovered.setupId).toBe(second.draft.setupId);
  await configure('Second campaign');
  await expect(openPointsStep(f.ctx, { campaignName: 'Second campaign', resume: true })).rejects.toMatchObject({ code: 'AMBIGUOUS_SETUP' });
});

it('accepts a legacy setup handoff once using the same reference lookup', async () => {
  const f = await fixture();
  const draft = await openPointsSetup(f.ctx, {}, { conversational: true });
  const result = await pointsSetupAction(f.ctx, { setupId: draft.setupId, action: 'configure', ...f.setupArgs });
  expect(await openPointsStep(f.ctx, { reference: result.reference })).toMatchObject({ setupId: draft.setupId, card: 'recipients' });
  await expect(openPointsStep(f.ctx, { reference: result.reference })).rejects.toMatchObject({ code: 'CARD_ALREADY_OPEN' });
});

it.each(['ChatGPT bridge', 'MCP bridge'])('uses the %s for separate cards and recovers an explicit send with the same confirmation', async transport => {
  const f = await fixture();
  const windows = [];
  const followUp = vi.fn(async () => ({}));
  const walletId = 'a'.repeat(24);
  const approval = { confirmationId: 'send-confirmation', expiresAt: new Date(Date.now() + 60000), preview: {
    name: 'December rewards', currencyMode: 'inr', shopName: 'Rewards store', fundingName: 'Rewards wallet',
    recipientCount: 1, creditsPerRecipient: 300, totalBudget: 300, recipientIdentities: [{ name: 'Ada Doe', email: 'ada@example.test' }],
    walletImpact: { unallocatedBefore: 2000, unallocatedAfter: 1700 },
  } };
  const prepareSend = vi.fn(async () => approval);
  const executeSend = vi.fn().mockResolvedValueOnce({ outcome: 'in_progress' }).mockResolvedValueOnce({
    ...approval.preview, outcome: 'completed', campaignId: 'example-campaign',
  });
  const steps = [];
  function mount(data) {
    const window = new Window({ url: 'https://widget.example.test' });
    windows.push(window);
    const parent = { postMessage(message) {
      if (message.params?.structuredContent?.sendPoints) steps.push(message.params.structuredContent.sendPoints);
      if (message.method === 'ui/message') void followUp({ prompt: message.params.content[0].text });
      queueMicrotask(() => window.dispatchEvent(new window.MessageEvent('message', {
        source: parent, data: { id: message.id, jsonrpc: '2.0', result: {} },
      })));
    } };
    Object.defineProperty(window, 'parent', { value: parent });
    window.openai = { toolResponseMetadata: { setup: data }, ...(transport === 'ChatGPT bridge' && { sendFollowUpMessage: followUp }),
      callTool: async (_name, args) => {
        try {
          const result = args.action === 'wallets' ? { wallets: [{ id: walletId, name: 'Rewards wallet', currency: 'INR' }] }
            : await f.run({ id: args.cardId }, args.action, args, { prepareSend, executeSend });
          return { structuredContent: result, _meta: { setupResult: result }, content: [] };
        } catch (error) {
          return { isError: true, structuredContent: { code: error.code }, content: [{ text: error.message }] };
        }
      },
    };
    window.document.write(readPointsSetupApp(POINTS_STEP_URI).contents[0].text);
    window.eval(window.document.querySelector('script').textContent);
    return { by: id => window.document.getElementById(id), window, data };
  }
  async function next(previous, section, step) {
    await vi.waitFor(() => expect(previous.window.document.body.classList.contains('is-step-complete')).toBe(true));
    expect([...previous.window.document.querySelectorAll('section')].every(section => section.hidden)).toBe(true);
    await vi.waitFor(() => expect(followUp).toHaveBeenCalledTimes(steps.length));
    const request = steps.at(-1);
    expect(request).toEqual({ reference: expect.stringMatching(/^sp_[a-f0-9]{32}$/), step });
    expect(followUp.mock.calls.at(-1)[0].prompt).not.toMatch(/campaigns_|[a-f0-9]{24}/);
    expect([...previous.window.document.querySelectorAll('button')].every(button => button.disabled)).toBe(true);
    const view = mount(await openPointsStep(f.ctx, { reference: request.reference }));
    await vi.waitFor(() => expect(view.by(section).hidden, view.by('status').textContent).toBe(false));
    return view;
  }
  try {
    const setup = mount(f.start);
    await vi.waitFor(() => expect(setup.by('setup-form').hidden).toBe(false));
    setup.by('store').querySelector('input').checked = true;
    setup.by('store').dispatchEvent(new setup.window.Event('change'));
    setup.by('acknowledge').checked = true;
    setup.by('name').value = f.setupArgs.name;
    setup.by('configure-continue').click();
    setup.by('configure-continue').click();
    const methods = await next(setup, 'onboarding', 'methods');
    expect(methods.data.narration).toMatchObject({
      completed: { action: 'setup_saved' },
      nextAction: 'choose_how_to_add_recipients',
      reply: 'You selected Rewards store and saved campaign December rewards. Choose how to add recipients: from your directory, Excel, manual entry, or HRMS.',
      completed: { action: 'setup_saved', campaign: 'December rewards', store: 'Rewards store' },
    });
    methods.by('options').querySelector('button').click();
    const selection = await next(methods, 'recipients', 'existing');
    const checkbox = selection.by('employees').querySelector('input');
    checkbox.checked = true;
    checkbox.dispatchEvent(new selection.window.Event('change'));
    await vi.waitFor(() => expect(selection.by('count').textContent).toBe('1 selected'));
    const refreshed = mount(selection.data);
    await vi.waitFor(() => expect(refreshed.by('employees').querySelector('input')?.checked).toBe(true));
    expect(followUp).toHaveBeenCalledTimes(2);
    selection.by('allocation-next').click();
    const selected = await next(selection, 'recipient-review', 'recipientReview');
    expect(selected.data.narration.completed).toMatchObject({ action: 'recipients_selected', method: 'existing', recipientCount: 1 });
    const stale = mount(selection.data);
    await vi.waitFor(() => expect(stale.window.document.body.classList.contains('is-step-complete')).toBe(true));
    stale.by('allocation-next').click();
    expect(followUp).toHaveBeenCalledTimes(3);
    expect(selected.by('recipient-review-list').textContent).toContain('Ada Doe');
    selected.by('recipient-review-continue').click();
    const rewards = await next(selected, 'allocation', 'rewards');
    expect(rewards.data.narration).toMatchObject({
      completed: { action: 'recipients_reviewed', recipientCount: 1 },
      nextAction: 'choose_the_budget_and_reward_per_recipient',
      reply: "You've selected 1 employee. Set the credits you'd like to send each person.",
    });
    rewards.by('wallet').value = walletId;
    rewards.by('amount').value = '300';
    rewards.by('amount').dispatchEvent(new rewards.window.Event('input', { bubbles: true }));
    rewards.by('review-next').click();
    const review = await next(rewards, 'review', 'campaignReview');
    expect(review.data.narration).toMatchObject({
      completed: { action: 'rewards_prepared', rewardPerRecipient: 300, rewardUnit: 'INR Credits' },
      nextAction: 'review_the_campaign_and_confirm_only_if_ready',
      reply: '300 INR Credits per recipient are set. Review the allocation and confirm when you\'re satisfied.',
    });
    expect(prepareSend).toHaveBeenCalledOnce();
    expect(executeSend).not.toHaveBeenCalled();
    const confirm = review.by('send-preview').querySelector('.sm-primary');
    confirm.click();
    confirm.click();
    await vi.waitFor(() => expect(review.by('send-preview').querySelector('.send-recovery')).toBeTruthy());
    expect(executeSend).toHaveBeenCalledOnce();
    expect(followUp).toHaveBeenCalledTimes(5);
    review.by('send-preview').querySelector('.send-recovery').click();
    const success = await next(review, 'review', 'success');
    expect(success.data.narration).toEqual({
      step: 'success',
      nextAction: 'none',
      reply: 'Your campaign was sent successfully to 1 recipient.',
      completed: { action: 'send_completed', recipientCount: 1 },
    });
    expect(success.by('send-preview').textContent).toContain('Points sent successfully');
    expect(success.by('send-preview').textContent).toContain('example-campaign');
    expect(executeSend).toHaveBeenCalledTimes(2);
    expect(executeSend.mock.calls[0][0].idempotencyKey).toBe(executeSend.mock.calls[1][0].idempotencyKey);
    await expect(f.run(review.data.flowCard, 'send', { confirmationId: approval.confirmationId }, { executeSend })).rejects.toMatchObject({ code: 'STALE_CARD' });
    expect(followUp).toHaveBeenCalledTimes(6);
    expect(await Campaign.countDocuments({ tenantId: f.tenant._id })).toBe(0);
  } finally { await Promise.all(windows.map(window => window.happyDOM.abort())); }
});
