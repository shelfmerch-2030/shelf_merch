import { walletOverviewCard } from '../src/modules/mcp/walletsRead.js';
import { Window } from 'happy-dom';
import { expect, it, vi } from 'vitest';
import {
  MCP_RESULT_CARD_URI,
  readWorkspaceResultCard,
  registerWorkspaceResultTool,
  workspaceResultCard,
} from '../src/modules/mcp/mcpResultCard.js';

it('renders authorised wallet results as a receipt using only presentation fields', async () => {
  const card = workspaceResultCard('Wallet funding', { structuredContent: {
    walletName: 'Organisation wallet <img>',
    amount: 100000,
    balance: 896500,
    allocatedAmount: 200000,
    fundingApprovalStatus: 'approved',
    confirmationId: 'private-confirmation',
    documentUrl: 'https://example.test/?signature=private',
  } });
  const view = new Window();
  try {
    view.openai = { theme: 'dark', toolResponseMetadata: { workspaceResultCard: card } };
    view.document.write(readWorkspaceResultCard().contents[0].text);
    view.eval(view.document.querySelector('script').textContent);
    expect(view.document.querySelector('h1').textContent).toBe('Wallet funding');
    expect(view.document.querySelector('.sm-value').textContent).toBe('₹1,00,000');
    expect(view.document.querySelector('.sm-status').dataset.tone).toBe('approved');
    expect(view.document.querySelector('.sm-rows').textContent).toContain('₹8,96,500');
    expect(view.document.querySelector('img')).toBeNull();
    expect(view.document.body.textContent).not.toContain('private-confirmation');
    expect(JSON.stringify(card)).not.toContain('signature');
  } finally {
    await view.happyDOM.abort();
  }
});

it('adds a read-only presentation without altering tool results, scope checks, or existing cards', async () => {
  const registerTool = vi.fn();
  const scopeChallenge = vi.fn();
  const handler = vi.fn(async () => ({ structuredContent: { preview: { balance: 100, currency: 'INR' } },
    content: [{ type: 'text', text: 'Original result' }] }));
  registerWorkspaceResultTool({ registerTool }, 'budget_prepare_allocation', { title: 'Review allocation', scopeChallenge }, handler);
  const [, spec, wrapped] = registerTool.mock.calls[0];
  expect(spec.scopeChallenge).toBe(scopeChallenge);
  expect(spec._meta.ui.resourceUri).toBe(MCP_RESULT_CARD_URI);
  const result = await wrapped({});
  expect(result.structuredContent).toEqual({ preview: { balance: 100, currency: 'INR' } });
  expect(result.content).toEqual([{ type: 'text', text: 'Original result' }]);
  expect(result._meta.workspaceResultCard.note).toContain('before confirming');

  registerWorkspaceResultTool({ registerTool }, 'wallets_execute_topup', { title: 'Existing in-card step' }, handler);
  expect(registerTool.mock.calls[1][2]).toBe(handler);
});

const ctx = { authInfo: {
  extra: { role: 'company_admin' },
  scopes: ['wallets:read', 'wallets:allocate', 'entities:read', 'wallets:setup'],
} };
const wallet = {
  id: 'abcdef123456789012345678', name: 'Cash <img>', currency: 'INR',
  balance: 50000, allocatedAmount: 12500, unallocatedAmount: 37500, fundingPending: false,
};

function overview(values = {}, enabled = true) {
  return walletOverviewCard('Organisation Budget Overview', { items: [{ ...wallet, ...values }] }, ctx, enabled);
}

it.each([
  [{}, 25, 75, 3],
  [{ allocatedAmount: 50000, unallocatedAmount: 0 }, 100, 0, 2],
  [{ balance: 0, allocatedAmount: 0, unallocatedAmount: 0 }, 0, 0, 2],
  [{ fundingPending: true }, 25, 75, 2],
])('projects backend percentages and eligible actions for %j', (values, allocated, available, count) => {
  const section = overview(values).sections[0];
  expect(section.wallet).toMatchObject({ allocated, available });
  expect(section.wallet.actions).toHaveLength(count);
  if (!available) expect(JSON.stringify(section)).not.toContain('budget_prepare_allocation');
  if (values.fundingPending) expect(JSON.stringify(section)).not.toContain('wallets_open_topup');
  expect(JSON.stringify(overview(values, false))).not.toContain('wallets_open_topup');
});

it('starts only the selected workflow in chat and keeps confirmation explicit', async () => {
  const view = new Window();
  try {
    const sendFollowUpMessage = vi.fn().mockResolvedValue({});
    view.openai = { theme: 'light', sendFollowUpMessage, toolResponseMetadata: { workspaceResultCard: overview() } };
    view.document.write(readWorkspaceResultCard().contents[0].text);
    view.eval(view.document.querySelector('script').textContent);
    expect(view.document.querySelector('img')).toBeNull();
    expect(view.document.querySelector('.sm-value').textContent).toBe('\u20b937,500.00');
    expect(view.document.querySelector('.available').style.width).toBe('75%');
    expect(sendFollowUpMessage).not.toHaveBeenCalled();
    const buttons = view.document.querySelectorAll('button');
    for (const button of buttons) {
      button.click();
      await vi.waitFor(() => expect(button.disabled).toBe(false));
    }
    const prompts = sendFollowUpMessage.mock.calls.map(([message]) => message.prompt);
    expect(prompts).toEqual([
      expect.stringMatching(/entities_list.*budget_prepare_allocation.*confirmation/),
      expect.stringMatching(/wallets_open_topup.*confirmation/),
      expect.stringContaining('wallet_list_transactions'),
    ]);
    for (const prompt of prompts) expect(prompt).toContain(wallet.id);
    expect(prompts.join('')).not.toMatch(/execute|<img>/);
    sendFollowUpMessage.mockResolvedValueOnce({ isError: true });
    buttons[0].click();
    await vi.waitFor(() => expect(buttons[0].disabled).toBe(false));
    expect(view.document.querySelector('[role=status]').textContent).toContain('try again');
  } finally {
    await view.happyDOM.abort();
  }
});
