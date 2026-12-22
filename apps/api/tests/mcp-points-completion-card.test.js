import { Window } from 'happy-dom';
import { expect, it, vi } from 'vitest';
import { readPointsSetupApp } from '../src/modules/mcp/pointsSetupApp.js';
import { POINTS_STEP_URI } from '../src/modules/mcp/pointsSetup.js';

function mount(setup) {
  const window = new Window({ url: 'https://widget.example.test' });
  const heights = [];
  const requestClose = vi.fn(async () => ({}));
  const notifyIntrinsicHeight = vi.fn(height => heights.push(height));
  Object.defineProperty(window, 'parent', { value: { postMessage(message) {
    if (message.method === 'ui/notifications/size-changed') heights.push(message.params.height);
  } } });
  window.openai = {
    toolResponseMetadata: { setup },
    callTool: async () => ({ structuredContent: {}, content: [] }),
    notifyIntrinsicHeight,
    requestClose,
  };
  window.document.write(readPointsSetupApp(POINTS_STEP_URI).contents[0].text);
  window.eval(window.document.querySelector('script').textContent);
  return { window, by: id => window.document.getElementById(id), heights, requestClose, notifyIntrinsicHeight };
}

function visibleSections(window) {
  return [...window.document.querySelectorAll('section')].filter(section => !section.hidden).map(section => section.id);
}

it.each([
  ['setup', [['Campaign', 'hey emp'], ['Store', 'Shelf Swag Store'], ['Rewards', 'Points']]],
  ['methods', [['Method', 'Select existing employees']]],
  ['existing', [['Recipients', 1]]],
  ['recipientReview', [['Recipients', 1]]],
  ['rewards', [['Wallet', 'Microsoft Budget for Merchandise'], ['Points per recipient', 500]]],
  ['campaignReview', [['Campaign', 'hey emp']]],
])('collapses the completed %s card instead of showing a summary card', async (step, summary) => {
  const view = mount({ setupId: 'setup', flowCard: { id: 'card', step, summary } });
  try {
    await vi.waitFor(() => expect(view.window.document.body.classList.contains('is-step-complete')).toBe(true));
    expect(visibleSections(view.window)).toEqual([]);
    expect(view.by('card-complete').hidden).toBe(true);
    expect(view.window.document.body.textContent).not.toMatch(/setup complete|method selected|selection complete|Rewards step complete|Campaign review complete/i);
    await vi.waitFor(() => expect(view.heights.at(-1)).toBeLessThanOrEqual(8));
    await vi.waitFor(() => expect(view.requestClose).toHaveBeenCalledOnce());
  } finally {
    await view.window.happyDOM.abort();
  }
});

it('keeps the send receipt card after a successful campaign send', async () => {
  const view = mount({
    setupId: 'setup',
    flowCard: { id: 'success', step: 'success' },
    receipt: {
      outcome: 'completed', campaignName: 'hey emp', campaignId: '6b2a11d45d8ca405e56ed287',
      recipientCount: 1, currencyMode: 'points', creditsPerRecipient: 250, totalBudget: 250,
      fundingName: 'Microsoft Budget for Merchandise',
    },
  });
  try {
    await vi.waitFor(() => expect(view.by('review').hidden).toBe(false));
    expect(view.by('review-title').textContent).toBe('Send complete');
    expect(view.by('send-preview').textContent).toContain('Points sent successfully');
    expect(view.window.document.body.classList.contains('is-step-complete')).toBe(false);
  } finally {
    await view.window.happyDOM.abort();
  }
});