import { beforeAll, afterAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { Campaign } from '../src/modules/campaigns/campaign.model.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { openPointsSetup, pointsSetupAction } from '../src/modules/mcp/pointsSetup.js';
import {
  campaignAlreadyExistsMessage,
  canContinueExistingCampaignFromSetup,
  pointsSetupError,
  pointsSetupErrorPayload,
} from '../src/modules/mcp/pointsSetupErrors.js';
import { readPointsSetupApp } from '../src/modules/mcp/pointsSetupApp.js';
import { prepareSendPoints } from '../src/modules/copilot/sendPointsWorkflow.js';
import { ApiError } from '../src/utils/errors.js';
import { connectTestDb, disconnectTestDb, clearTestDb } from './setup.js';
import { makeTenant, makeUser, makeFundedWallet, makeShop, makeEntity } from './helpers.js';
import { env } from '../src/config/env.js';
import * as ledger from '../src/services/ledger.service.js';

const scopes = ['campaigns:draft', 'employees:read', 'employees:write', 'wallets:read', 'wallets:allocate', 'campaigns:send'];

async function company() {
  const tenant = await makeTenant();
  const { user } = await makeUser(tenant, 'company_admin');
  const wallet = await makeFundedWallet(tenant, { amount: 100000 });
  const entity = await makeEntity(tenant, wallet, 'Org department');
  await ledger.allocateToEntities({
    tenantId: tenant._id, walletId: wallet._id, allocations: [{ entityId: entity._id, amount: 50000 }],
  });
  const shop = await makeShop(tenant, { name: 'Rewards store', currencyMode: 'inr' });
  const contact = await Contact.create({ tenantId: tenant._id, name: 'Ada Doe', email: 'ada@example.com' });
  return {
    tenant, entity, shop, contact, wallet,
    ctx: { authInfo: { scopes, extra: { tenantId: String(tenant._id), userId: String(user._id) } } },
    actor: { tenantId: tenant._id, actorUserId: user._id, user },
  };
}

describe('Send Points duplicate campaign handling', () => {
  const previousFlag = env.EMBEDDED_COPILOT_WRITE_SEND_POINTS;
  beforeAll(connectTestDb);
  beforeEach(async () => {
    await clearTestDb();
    env.EMBEDDED_COPILOT_WRITE_SEND_POINTS = 'true';
  });
  afterEach(() => { env.EMBEDDED_COPILOT_WRITE_SEND_POINTS = previousFlag; });
  afterAll(disconnectTestDb);

  it('turns CAMPAIGN_ALREADY_EXISTS into a recoverable MCP outcome without isError', () => {
    const error = new ApiError(409, 'legacy', 'CAMPAIGN_ALREADY_EXISTS', {
      campaignName: 'nnnewww yyeeeaaar 2027',
      campaignStatus: 'redemption_open',
      canContinue: false,
      recoveryActions: ['choose_different_name'],
    });
    const payload = pointsSetupErrorPayload(error);
    expect(payload.isError).not.toBe(true);
    expect(payload.content[0].text).toBe(
      'A campaign with this name already exists and is open for redemption. Choose a different name to continue this setup.',
    );
    expect(payload.content[0].text).not.toMatch(/INVALID_ARGUMENT|RuntimeException/);
    expect(payload.structuredContent).toMatchObject({
      success: false,
      recoverable: true,
      message: payload.content[0].text,
      code: 'CAMPAIGN_ALREADY_EXISTS',
      campaignName: 'nnnewww yyeeeaaar 2027',
      campaignStatus: 'redemption_open',
      canContinue: false,
      recoveryActions: ['choose_different_name'],
    });
    expect(payload._meta.setupResult).toEqual(payload.structuredContent);
    expect(canContinueExistingCampaignFromSetup('redemption_open')).toBe(false);
    expect(campaignAlreadyExistsMessage({ name: 'Holiday', status: 'approved' }, { canContinue: true }))
      .toContain('You can continue with the existing campaign or choose a different name.');
  });

  it('maps other expected Send Points errors to friendly copy and keeps unexpected failures as MCP errors', () => {
    expect(pointsSetupError(new ApiError(422, 'raw', 'INSUFFICIENT_FUNDS')))
      .toBe('The selected wallet does not have enough available budget for this send.');
    expect(pointsSetupError(new ApiError(422, 'Select at least one recipient.', 'VALIDATION')))
      .toBe('Select at least one recipient.');
    expect(pointsSetupError(new ApiError(409, 'expired', 'CONFIRMATION_EXPIRED')))
      .toBe('This campaign confirmation expired. Review the campaign again before sending.');
    expect(pointsSetupError(new ApiError(410, 'gone', 'UPLOAD_EXPIRED')))
      .toBe('The spreadsheet upload expired. Upload the file again.');
    expect(pointsSetupError(new Error('boom'))).toMatch(/could not complete this step/i);
    const validation = pointsSetupErrorPayload(new ApiError(422, 'Enter a campaign name.', 'VALIDATION'));
    expect(validation.isError).not.toBe(true);
    expect(validation.structuredContent).toMatchObject({
      success: false, recoverable: true, code: 'VALIDATION', message: 'Enter a campaign name.',
    });
    const unexpected = pointsSetupErrorPayload(new Error('database exploded'));
    expect(unexpected.isError).toBe(true);
    expect(unexpected.structuredContent).toMatchObject({ code: 'POINTS_SETUP_ACTION_FAILED' });
    expect(unexpected.content[0].text).toMatch(/could not complete this step/i);
    const stale = pointsSetupErrorPayload(new ApiError(409, 'stale', 'STALE_CARD'));
    expect(stale.isError).toBe(true);
    expect(stale.structuredContent).toMatchObject({ code: 'STALE_CARD' });
  });

  it.each(['redemption_open', 'approved', 'draft', 'launched'])(
    'rejects configure for an existing %s campaign without creating another',
    async status => {
      const f = await company();
      await Campaign.create({
        tenantId: f.tenant._id, entityId: f.entity._id, shopId: f.shop._id,
        name: 'Year End 2027', type: 'points', status,
      });
      const { setupId } = await openPointsSetup(f.ctx, {}, { conversational: true });
      await expect(pointsSetupAction(f.ctx, {
        setupId, action: 'configure', name: 'year end 2027', shopId: String(f.shop._id), acknowledgeCredits: true,
      })).rejects.toMatchObject({
        code: 'CAMPAIGN_ALREADY_EXISTS',
        message: expect.stringContaining(campaignAlreadyExistsMessage({ name: 'Year End 2027', status }).slice(0, 40)),
        details: expect.objectContaining({
          campaignName: 'Year End 2027',
          campaignStatus: status,
          canContinue: false,
          recoveryActions: ['choose_different_name'],
        }),
      });
      expect(await Campaign.countDocuments({ tenantId: f.tenant._id })).toBe(1);
    },
  );

  it('allows renaming after a duplicate review failure and retrying safely', async () => {
    const f = await company();
    await Campaign.create({
      tenantId: f.tenant._id, entityId: f.entity._id, shopId: f.shop._id,
      name: 'Duplicate Fest', type: 'points', status: 'redemption_open',
    });
    const { setupId } = await openPointsSetup(f.ctx, {});
    await pointsSetupAction(f.ctx, {
      setupId, action: 'configure', name: 'Unique Draft', shopId: String(f.shop._id), acknowledgeCredits: true,
    });
    await pointsSetupAction(f.ctx, { setupId, action: 'selection', ids: [String(f.contact._id)] });
    const { McpPointsSetup } = await import('../src/modules/mcp/mcpPointsSetup.model.js');
    const row = await McpPointsSetup.findOne({ _id: setupId, tenantId: f.tenant._id });
    row.name = 'Duplicate Fest';
    await row.save();
    await expect(pointsSetupAction(f.ctx, {
      setupId, action: 'reviewSend', walletId: String(f.wallet._id), amount: 500,
    })).rejects.toMatchObject({ code: 'CAMPAIGN_ALREADY_EXISTS' });
    expect(await pointsSetupAction(f.ctx, { setupId, action: 'renameCampaign', name: 'Duplicate Fest 2' }))
      .toMatchObject({ name: 'Duplicate Fest 2', recipientIds: [String(f.contact._id)] });
    const review = await pointsSetupAction(f.ctx, {
      setupId, action: 'reviewSend', walletId: String(f.wallet._id), amount: 500,
    });
    expect(review.preview).toMatchObject({ campaignName: 'Duplicate Fest 2', recipientCount: 1 });
    expect(await Campaign.countDocuments({ tenantId: f.tenant._id })).toBe(1);
  });

  it('keeps prepareSendPoints on the structured duplicate code for already-used names', async () => {
    const f = await company();
    await Campaign.create({
      tenantId: f.tenant._id, entityId: f.entity._id, shopId: f.shop._id,
      name: 'Already Sent', type: 'points', status: 'redemption_open',
    });
    await expect(prepareSendPoints({
      tenantId: f.tenant._id,
      actorUserId: f.actor.actorUserId,
      input: {
        name: 'Already Sent',
        shopId: String(f.shop._id),
        walletId: String(f.wallet._id),
        creditsPerRecipient: 500,
        recipients: [{ contactId: String(f.contact._id) }],
      },
    })).rejects.toMatchObject({
      code: 'CAMPAIGN_ALREADY_EXISTS',
      message: expect.stringContaining('open for redemption'),
      details: expect.objectContaining({ canContinue: false, recoveryActions: ['choose_different_name'] }),
    });
  });

  it('shows the friendly duplicate message and rename recovery in the widget', async () => {
    const window = new Window({ url: 'https://widget.example.test' });
    Object.defineProperty(window, 'parent', { value: { postMessage() {} } });
    const callTool = vi.fn(async (_tool, { action }) => {
      if (action === 'wallets') return { _meta: { setupResult: { wallets: [{ id: 'wallet', name: 'Org', currency: 'INR' }] } } };
      if (action === 'reviewSend') {
        const outcome = {
          success: false,
          recoverable: true,
          message: 'A campaign with this name already exists and is open for redemption. Choose a different name to continue this setup.',
          code: 'CAMPAIGN_ALREADY_EXISTS',
          campaignName: 'nnnewww yyeeeaaar 2027',
          campaignStatus: 'redemption_open',
          canContinue: false,
          recoveryActions: ['choose_different_name'],
        };
        return {
          structuredContent: outcome,
          _meta: { setupResult: outcome },
          content: [{ type: 'text', text: outcome.message }],
        };
      }
      if (action === 'renameCampaign') {
        return { _meta: { setupResult: { setupId: 'setup', name: 'Fresh Year 2027', shopId: 'store', currency: 'inr', recipientIds: ['employee'] } } };
      }
      throw new Error(`unexpected ${action}`);
    });
    window.openai = {
      callTool,
      toolResponseMetadata: {
        setup: {
          setupId: 'setup', name: 'nnnewww yyeeeaaar 2027', shopId: 'store', currency: 'inr', recipientIds: ['employee'],
          shops: [{ id: 'store', name: 'Rewards store', currencyMode: 'inr', activeProductCount: 1 }],
          page: { items: [{ id: 'employee', name: 'Employee', department: 'Finance' }], pagination: { page: 1, totalPages: 1, total: 1 } },
        },
      },
    };
    try {
      window.document.write(readPointsSetupApp().contents[0].text);
      window.eval(window.document.querySelector('script').textContent);
      const by = id => window.document.getElementById(id);
      by('options').querySelector('button').click();
      await Promise.resolve();
      by('allocation-next').click();
      await vi.waitFor(() => expect(by('allocation').hidden).toBe(false));
      by('wallet').value = 'wallet';
      by('amount').value = '500';
      by('amount').dispatchEvent(new window.Event('input', { bubbles: true }));
      by('allocation-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
      await vi.waitFor(() => expect(by('status').textContent).toContain('open for redemption'));
      expect(by('status').textContent).not.toMatch(/INVALID_ARGUMENT|RuntimeException|isError/);
      expect(by('name-recovery').hidden).toBe(false);
      expect(by('allocation').hidden).toBe(false);
      expect(by('review').hidden).toBe(true);
      expect(callTool.mock.calls.filter(([, args]) => args.action === 'reviewSend')).toHaveLength(1);
      expect(callTool.mock.calls.some(([, args]) => args.action === 'send')).toBe(false);
      const input = by('name-recovery').querySelector('input');
      input.value = 'Fresh Year 2027';
      by('name-recovery').querySelector('button').click();
      await vi.waitFor(() => expect(by('status').textContent).toContain('Campaign name updated'));
      expect(callTool.mock.calls.some(([, args]) => args.action === 'renameCampaign' && args.name === 'Fresh Year 2027')).toBe(true);
      expect(by('name-recovery').hidden).toBe(true);
      expect(by('allocation').hidden).toBe(false);
      expect(by('review').hidden).toBe(true);
    } finally {
      await window.happyDOM.abort();
    }
  });
});
