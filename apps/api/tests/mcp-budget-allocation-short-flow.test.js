import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MCP_RESULT_CARD_LEGACY_URIS,
  MCP_RESULT_CARD_URI,
  readWorkspaceResultCard,
} from '../src/modules/mcp/mcpResultCard.js';
import { walletOverviewCard } from '../src/modules/mcp/walletsRead.js';
import { BUDGET_PREPARE_DESCRIPTION } from '../src/modules/mcp/budgetsWrite.js';

const windows = [];
const wallet = {
  id: 'abcdef123456789012345678',
  name: 'Cash wallet',
  currency: 'INR',
  balance: 50000,
  allocatedAmount: 12500,
  unallocatedAmount: 37500,
  fundingPending: false,
};
const ctx = { authInfo: { extra: { role: 'company_admin' }, scopes: ['wallets:read', 'wallets:allocate', 'entities:read', 'wallets:setup'] } };
const marketing = {
  entityId: '123456789012345678901234',
  name: 'Marketing',
  allocatedAmount: 2000,
  manager: { name: 'Mia', assigned: true },
};

function overview() {
  return walletOverviewCard('Organisation Budget Overview', { items: [wallet] }, ctx, true);
}

function mountAllocationCard(openData) {
  const win = new Window({ url: 'https://widget.example.test/allocation' });
  windows.push(win);
  const toolCalls = [];
  const hostCalls = [];
  const callTool = vi.fn(async (name, args = {}) => {
    toolCalls.push({ name, args });
    if (name === 'budget_card_open') {
      return { _meta: { allocation: { ...wallet, walletName: 'Test Wallet', canManage: true, departments: [], ...openData } } };
    }
    if (name === 'budget_card_batch' || name === 'budget_card_plan') {
      const amount = args.allocations?.[0]?.amount || args.departments?.[0]?.budget || 500;
      return {
        _meta: {
          allocation: {
            rows: [{ name: args.departments?.[0]?.name || 'Marketing', amount, manager: 'Mia' }],
            before: 37500,
            total: amount,
            after: 37500 - amount,
            steps: 1,
            next: {
              step: 'allocate',
              input: args,
              confirmationId: 'private-confirmation-for-review',
            },
          },
        },
      };
    }
    if (name === 'budget_card_allocate' || name === 'budget_card_setup' || name === 'budget_card_assign') {
      return { _meta: { allocation: { balance: 50000, allocatedAmount: 13000, unallocatedAmount: 37000 } } };
    }
    return { isError: true };
  });

  win.openai = {
    theme: 'light',
    callTool,
    sendFollowUpMessage: vi.fn(async ({ prompt }) => {
      hostCalls.push({ method: 'sendFollowUpMessage', prompt });
      return {};
    }),
    toolResponseMetadata: { workspaceResultCard: overview() },
  };

  win.document.write(readWorkspaceResultCard().contents[0].text);
  win.document.close();
  win.eval(win.document.querySelector('script').textContent);
  const button = (label) => [...win.document.querySelectorAll('button')].find((el) => el.textContent.includes(label));
  const type = (label, value) => {
    const input = [...win.document.querySelectorAll('label')].find((el) => el.textContent.includes(label))?.querySelector('input');
    if (!input) throw new Error(`Missing field ${label}`);
    input.value = value;
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
  };
  return { win, button, type, toolCalls, hostCalls };
}

async function waitFor(predicate, tries = 60) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

afterEach(() => {
  while (windows.length) windows.pop().close();
});

describe('Department budget allocation short flow', () => {
  it('publishes a new workspace result URI and keeps the previous URI readable', () => {
    expect(MCP_RESULT_CARD_URI).toBe('ui://shelfmerch/workspace-result-v7.html');
    expect(MCP_RESULT_CARD_LEGACY_URIS).toContain('ui://shelfmerch/workspace-result-v6.html');
    const current = readWorkspaceResultCard(MCP_RESULT_CARD_URI).contents[0].text;
    expect(readWorkspaceResultCard('ui://shelfmerch/workspace-result-v6.html').contents[0].text).toBe(current);
  });

  it('opens review after a valid amount and keeps the receipt after Confirm allocation', async () => {
    const { win, button, type, toolCalls, hostCalls } = mountAllocationCard({ departments: [marketing] });
    button('Allocate department budget').click();
    await waitFor(() => Boolean(win.document.querySelector('label')?.textContent.includes('Add budget')));

    expect(button('Review allocation')).toBeUndefined();
    type('Add budget', '500');
    await waitFor(() => win.document.querySelector('h1')?.textContent === 'Review Allocation', 80);

    expect(win.document.querySelector('h1').textContent).toBe('Review Allocation');
    expect(toolCalls.some((call) => call.name === 'budget_card_batch')).toBe(true);
    expect(toolCalls.some((call) => call.name === 'budget_card_allocate')).toBe(false);

    button('Confirm allocation').click();
    await waitFor(() => win.document.querySelector('h1')?.textContent === 'Budget allocated');
    expect(win.document.querySelector('h1').textContent).toBe('Budget allocated');
    await waitFor(() => hostCalls.some((call) => call.method === 'sendFollowUpMessage' || call.method === 'ui/message'));
    const followUp = hostCalls.find((call) => call.method === 'sendFollowUpMessage' || call.method === 'ui/message');
    const prompt = followUp.prompt || followUp.params?.content?.[0]?.text || '';
    expect(prompt.toLowerCase()).toMatch(/allocat|budget|department/);
    expect(prompt).not.toMatch(/budget_|confirmationId|idempotency/i);
  });

  it('keeps new department manager fields on the setup card and reviews without Continue clicks', async () => {
    const { win, button, type, toolCalls } = mountAllocationCard({ departments: [], canManage: true });
    button('Allocate department budget').click();
    await waitFor(() => Boolean(button('Add department')));
    type('New department', 'Design');
    button('Add department').click();

    expect(button('Continue with 1')).toBeUndefined();
    expect(button('Continue to budget')).toBeUndefined();
    type('Manager name', 'Ada');
    type('Work email', 'ada@example.test');
    type('Expected users', '10');
    type('Initial budget', '1000');
    await waitFor(() => win.document.querySelector('h1')?.textContent === 'Review Allocation', 80);

    expect(win.document.querySelector('h1').textContent).toBe('Review Allocation');
    expect(toolCalls.some((call) => call.name === 'budget_card_plan')).toBe(true);
    expect(toolCalls.some((call) => call.name === 'budget_card_setup')).toBe(false);
  });

  it('tells ChatGPT to acknowledge a confirmed allocation naturally', () => {
    expect(BUDGET_PREPARE_DESCRIPTION).toMatch(/user'?s language/i);
    expect(BUDGET_PREPARE_DESCRIPTION).toMatch(/acknowledge/i);
    expect(BUDGET_PREPARE_DESCRIPTION).toMatch(/Confirm/i);
  });
});
