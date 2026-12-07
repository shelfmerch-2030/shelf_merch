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
