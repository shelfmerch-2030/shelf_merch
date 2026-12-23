import { walletOverviewCard } from '../src/modules/mcp/walletsRead.js';
import { Window } from 'happy-dom';
import { expect, it, vi } from 'vitest';
import {
  MCP_RESULT_CARD_LEGACY_URIS,
  MCP_RESULT_CARD_URI,
  entitiesListCard,
  entitiesSetupCard,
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

it('presents departments as a designed list card instead of a flat field dump', async () => {
  expect(MCP_RESULT_CARD_URI).toBe('ui://shelfmerch/workspace-result-v8.html');
  expect(MCP_RESULT_CARD_LEGACY_URIS).toContain('ui://shelfmerch/workspace-result-v7.html');
  const card = entitiesListCard('List departments', { structuredContent: {
    departments: [{
      entityId: '123456789012345678901234',
      name: 'Marketing Dep',
      walletName: 'Microsoft Budget for Merchandise',
      allocatedAmount: 10000,
      spentAmount: 0,
      remainingAmount: 10000,
      expectedUsers: 10,
      manager: { name: 'Riya', assigned: true },
    }],
    suggestedDepartments: [{ name: 'Sales', alreadyExists: false }],
  } });
  expect(card.title).toBe('Departments');
  expect(card.subtitle).toBe('1 department');
  expect(JSON.stringify(card)).not.toContain('123456789012345678901234');
  expect(JSON.stringify(card)).not.toContain('Sales');

  const view = new Window();
  try {
    view.openai = { theme: 'dark', toolResponseMetadata: { workspaceResultCard: card } };
    view.document.write(readWorkspaceResultCard().contents[0].text);
    view.eval(view.document.querySelector('script').textContent);
    expect(view.document.querySelector('h1').textContent).toBe('Departments');
    expect(view.document.getElementById('result-subtitle').textContent).toBe('1 department');
    expect(view.document.querySelector('.department-wallet').textContent).toBe('Microsoft Budget for Merchandise');
    expect(view.document.querySelector('.heading-icon svg')).not.toBeNull();
    expect(view.document.querySelector('.department-name').textContent).toBe('Marketing Dep');
    expect(view.document.body.textContent).toContain('₹10,000');
    expect(view.document.body.textContent).toContain('Riya');
    expect(view.document.body.textContent).not.toContain('Wallet');
    expect(view.document.body.textContent).not.toContain('123456789012345678901234');
  } finally {
    await view.happyDOM.abort();
  }
});

it('presents saved departments as a success receipt instead of a flat field dump', async () => {
  const card = entitiesSetupCard('Set up departments', { structuredContent: {
    walletId: 'abcdef123456789012345678',
    totalAllocation: 50000,
    balance: 169200,
    allocatedAmount: 60000,
    unallocatedAmount: 109200,
    walletActivated: true,
    departments: [{
      entityId: '123456789012345678901234',
      name: 'Sales',
      allocatedAmount: 50000,
      remainingAmount: 50000,
      managerName: 'Mohan Bhagwat',
      invitePending: false,
    }],
  } });
  expect(card.title).toBe('Departments saved');
  expect(card.subtitle).toBe('Saved successfully');
  expect(card.tone).toBe('success');
  expect(JSON.stringify(card)).not.toContain('abcdef123456789012345678');
  expect(JSON.stringify(card)).not.toContain('123456789012345678901234');

  const view = new Window();
  try {
    view.openai = { theme: 'dark', toolResponseMetadata: { workspaceResultCard: card } };
    view.document.write(readWorkspaceResultCard().contents[0].text);
    view.eval(view.document.querySelector('script').textContent);
    expect(view.document.querySelector('h1').textContent).toBe('Departments saved');
    expect(view.document.getElementById('result-subtitle').textContent).toBe('Saved successfully');
    expect(view.document.querySelector('.card-heading').classList.contains('is-success')).toBe(true);
    expect(view.document.querySelector('.sm-value').textContent).toBe('₹1,69,200');
    expect(view.document.querySelector('.department-name').textContent).toBe('Sales');
    expect(view.document.querySelector('main').textContent).toContain('Mohan Bhagwat');
    expect(view.document.querySelector('main').textContent).toContain('₹1,09,200');
    expect([...view.document.querySelectorAll('dt')].map((node) => node.textContent)).not.toContain('Name');
    expect(view.document.querySelector('main').textContent).not.toContain('abcdef123456789012345678');
  } finally {
    await view.happyDOM.abort();
  }
});

it('presents department setup preview as a review card instead of a flat field dump', async () => {
  const card = entitiesSetupCard('Prepare department setup', { structuredContent: {
    confirmationId: 'private-confirmation-id-value',
    preview: {
      walletId: 'abcdef123456789012345678',
      currency: 'INR',
      totalAllocation: 50000,
      before: { balance: 169200, allocatedAmount: 10000, unallocatedAmount: 159200 },
      after: { balance: 169200, allocatedAmount: 60000, unallocatedAmount: 109200 },
      fundingPending: false,
      departments: [{
        name: 'Sales',
        expectedUsers: 10,
        budget: 50000,
        managerName: 'Mohan Bhagwat',
      }],
    },
  } });
  expect(card.title).toBe('Review departments');
  expect(card.subtitle).toContain('Confirm');
  expect(JSON.stringify(card)).not.toContain('private-confirmation-id-value');
  expect(JSON.stringify(card)).not.toContain('abcdef123456789012345678');

  const view = new Window();
  try {
    view.openai = { theme: 'dark', toolResponseMetadata: { workspaceResultCard: card } };
    view.document.write(readWorkspaceResultCard().contents[0].text);
    view.eval(view.document.querySelector('script').textContent);
    expect(view.document.querySelector('h1').textContent).toBe('Review departments');
    expect(view.document.querySelector('.department-name').textContent).toBe('Sales');
    expect(view.document.querySelector('main').textContent).toContain('Mohan Bhagwat');
    expect(view.document.querySelector('main').textContent).toContain('₹50,000');
    expect(view.document.querySelector('main').textContent).toContain('10');
    expect([...view.document.querySelectorAll('dt')].map((node) => node.textContent)).toEqual(expect.arrayContaining(['Budget', 'Manager', 'Expected users']));
    expect([...view.document.querySelectorAll('dt')].map((node) => node.textContent)).not.toContain('Name');
    expect(view.document.querySelector('main').textContent).not.toContain('Funding pending');
    expect(view.document.querySelector('main').textContent).not.toContain('private-confirmation-id-value');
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
  if (!available) expect(JSON.stringify(section)).not.toContain('Allocate department budget');
  if (values.fundingPending) expect(JSON.stringify(section)).not.toContain('Top up budget');
  expect(JSON.stringify(overview(values, false))).not.toContain('Top up budget');
});

it('keeps top-up and history follow-ups natural', async () => {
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
    const buttons = [...view.document.querySelectorAll('button')].slice(1);
    for (const button of buttons) {
      button.click();
      await vi.waitFor(() => expect(button.disabled).toBe(false));
    }
    const prompts = sendFollowUpMessage.mock.calls.map(([message]) => message.prompt);
    expect(prompts).toEqual([
      expect.stringContaining('fresh top-up for my organisation wallet'),
      expect.stringContaining('transaction history'),
    ]);
    expect(prompts[0]).toContain('do not reuse a previous top-up amount');
    expect(prompts[0]).not.toMatch(/wallet[s]?_|[a-f0-9]{24}/);
    expect(prompts.join('')).not.toMatch(/wallet[s]?_|[a-f0-9]{24}|<img>/);
    sendFollowUpMessage.mockResolvedValueOnce({ isError: true });
    buttons[0].click();
    await vi.waitFor(() => expect(buttons[0].disabled).toBe(false));
    expect(view.document.querySelector('[role=status]').textContent).toContain('try again');
  } finally {
    await view.happyDOM.abort();
  }
});

async function withWizard(data, run) {
  const view = new Window();
  try {
    const callTool = vi.fn().mockResolvedValueOnce({ _meta: { allocation: { ...wallet, walletName: 'Test Wallet', ...data } } });
    const sendFollowUpMessage = vi.fn();
    view.openai = { callTool, sendFollowUpMessage, toolResponseMetadata: { workspaceResultCard: overview() } };
    view.document.write(readWorkspaceResultCard().contents[0].text);
    view.eval(view.document.querySelector('script').textContent);
    const find = selector => view.document.querySelector(selector);
    const button = label => [...view.document.querySelectorAll('button')].find(el => el.textContent.includes(label));
    const type = (label, value) => {
      const input = [...view.document.querySelectorAll('label')].find(el => el.textContent.includes(label)).querySelector('input');
      input.value = value;
      input.dispatchEvent(new view.Event('input'));
    };
    button('Allocate department budget').click();
    await vi.waitFor(() => expect(find('.allocation .sm-value')).toBeTruthy());
    expect(callTool).toHaveBeenCalledWith('budget_card_open', { walletId: wallet.id });
    await run({ find, button, type, callTool, view, sendFollowUpMessage });
  } finally {
    await view.happyDOM.abort();
  }
}

const marketing = { entityId: '123456789012345678901234', name: 'Marketing', allocatedAmount: 2000,
  manager: { name: 'Mia', assigned: true } };

it('skips onboarding for a configured department and confirms exactly once', async () => {
  await withWizard({ departments: [marketing] }, async ({ find, type, button, callTool, sendFollowUpMessage }) => {
    for (const invalid of ['-2', '0', '123.456', '37501']) {
      type('Add budget', invalid);
      expect(button('Review allocation')).toBeUndefined();
      expect(find('h1').textContent).toBe('Allocate Department Budget');
    }
    const input = { walletId: wallet.id, allocations: [{ entityId: marketing.entityId, amount: 500 }] };
    const confirmationId = 'private-confirmation-for-review';
    callTool.mockResolvedValueOnce({ _meta: { allocation: {
      rows: [{ name: 'Marketing', amount: 500, manager: 'Mia' }], before: 37500, total: 500, after: 37000,
      steps: 1, next: { step: 'allocate', input, confirmationId },
    } } }).mockResolvedValueOnce({ _meta: { allocation: { balance: 50000, allocatedAmount: 13000, unallocatedAmount: 37000 } } });
    type('Add budget', '500');
    await vi.waitFor(() => expect(find('h1').textContent).toBe('Review Allocation'));
    expect(callTool).toHaveBeenLastCalledWith('budget_card_batch', input);
    expect(find('main').textContent).not.toMatch(/budget_|[a-f0-9]{24}|private-confirmation/);
    const confirm = button('Confirm allocation');
    confirm.click();
    confirm.click();
    await vi.waitFor(() => expect(find('h1').textContent).toBe('Budget allocated'));
    expect(callTool).toHaveBeenCalledTimes(3);
    expect(callTool).toHaveBeenLastCalledWith('budget_card_allocate', { ...input, confirmationId });
    expect(find('.sm-value').textContent).toContain('37,000.00');
    await vi.waitFor(() => expect(sendFollowUpMessage).toHaveBeenCalled());
  });
});


it('keeps new department and manager details across edits and cancels without saving', async () => {
  await withWizard({ departments: [], canManage: true }, async ({ find, type, button, callTool, sendFollowUpMessage }) => {
    for (const name of ['Design', 'Sales']) {
      type('New department', name);
      button('Add department').click();
    }
    expect(button('Continue with 2')).toBeUndefined();
    expect(button('Continue to budget')).toBeUndefined();
    type('Initial budget', '1000');
    expect(find('h1').textContent).toBe('Allocate Department Budget');
    type('Manager name', 'Ada');
    type('Work email', 'ada@example.test');
    expect(find('input[type=email]').value).toBe('ada@example.test');
    button('Cancel').click();
    expect(find('h1').textContent).toBe('Organisation Budget Overview');
    expect(callTool).toHaveBeenCalledTimes(1);
    expect(sendFollowUpMessage).not.toHaveBeenCalled();
  });
});
