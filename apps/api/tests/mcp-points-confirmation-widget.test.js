import { Window } from 'happy-dom';
import { expect, it, vi } from 'vitest';
import { readPointsSetupApp } from '../src/modules/mcp/pointsSetupApp.js';

const confirmationId = 'test-confirmation';
const verified = { outcome: 'completed', campaignId: 'backend-campaign', campaignName: 'Verified rewards',
  recipientCount: 13, currencyMode: 'inr', creditsPerRecipient: 1000, totalBudget: 13000, fundingName: 'Verified wallet' };

it.each(['inr', 'points'])('keeps rewards, review and sending as separate %s views', async currency => {
  const window = new Window({ url: 'https://widget.example.test' });
  Object.defineProperty(window, 'parent', { value: { postMessage() {} } });
  let finishSend;
  const callTool = vi.fn(async (_tool, { action }) => ({ _meta: { setupResult: await ({
    wallets: () => ({ wallets: [{ id: 'wallet', name: 'Rewards wallet', currency: 'INR' }] }),
    reviewSend: () => ({ confirmationId, preview: { name: 'Corporate gifting', shopName: 'Rewards store',
      currencyMode: currency, fundingName: 'Rewards wallet', creditsPerRecipient: currency === 'points' ? 250 : 500,
      totalBudget: currency === 'points' ? 250 : 500, recipientCount: 1, recipientIdentities: [],
      walletImpact: { unallocatedBefore: 698400, unallocatedAfter: 697900 } } }),
    send: () => new Promise(resolve => { finishSend = resolve; }),
  })[action]() } }));
  window.openai = { callTool, toolResponseMetadata: { setup: {
    setupId: 'setup', name: 'Corporate gifting', shopId: 'store', currency, recipientIds: ['employee'],
    shops: [{ id: 'store', name: 'Rewards store', currencyMode: currency, activeProductCount: 1 }],
    page: { items: [{ id: 'employee', name: 'Employee', department: 'Finance' }], pagination: { page: 1, totalPages: 1, total: 1 } },
  } } };
  try {
    window.document.write(readPointsSetupApp().contents[0].text);
    window.eval(window.document.querySelector('script').textContent);
    const by = id => window.document.getElementById(id);
    const active = () => Array.from(window.document.querySelectorAll('section:not([hidden])'), node => node.id);
    expect(active()).toEqual(['onboarding']);
    by('options').querySelector('button').click();
    await Promise.resolve();
    expect(active()).toEqual(['recipients']);
    expect(by('employees').querySelector('.recipient-department').textContent).toBe('Finance');
    by('allocation-next').click();
    await vi.waitFor(() => expect(active()).toEqual(['allocation']));
    expect(by('review-next').disabled).toBe(true);
    by('wallet').value = 'wallet';
    by('amount').value = '500';
    by('amount').dispatchEvent(new window.Event('input', { bubbles: true }));
    expect(by('review-next').disabled).toBe(false);
    const review = () => by('allocation-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
    review();
    await vi.waitFor(() => expect(active()).toEqual(['review']));
    expect(by('review-title').textContent).toBe('Review campaign');
    const label = currency === 'points' ? 'Points per recipient' : 'INR Credits per recipient';
    expect(by('send-preview').textContent).toContain(label + '500');
    expect(by('send-preview').textContent).toContain('Remaining₹6,97,900');
    expect(callTool.mock.calls.map(([, args]) => args.action)).toEqual(['wallets', 'reviewSend']);

    by('review-back').click();
    await vi.waitFor(() => expect(active()).toEqual(['allocation']));
    expect(by('wallet').value).toBe('wallet');
    expect(by('amount').value).toBe('500');
    review();
    await vi.waitFor(() => expect(active()).toEqual(['review']));
    const confirm = by('send-preview').querySelector('button');
    confirm.click();
    confirm.click();
    expect(by('review-title').textContent).toBe('Sending points');
    expect(by('review-back').hidden).toBe(true);
    expect(by('send-preview').querySelector('details').hidden).toBe(true);
    expect(confirm.textContent).toBe('Sending…');
    expect(confirm.disabled).toBe(true);
    expect(callTool.mock.calls.filter(([, args]) => args.action === 'send')).toHaveLength(1);
    finishSend(verified);
    await vi.waitFor(() => expect(by('send-preview').textContent).toContain('Points sent successfully'));
    expect(active()).toEqual(['review']);
  } finally { await window.happyDOM.abort(); }
});

it.each(['success', 'in progress', 'timeout', 'disconnected', 'expired', 'unverified', 'reopened'])(
  'handles %s without executing the send twice', async scenario => {
    const window = new Window({ url: 'https://widget.example.test' });
    const postMessage = vi.fn();
    Object.defineProperty(window, 'parent', { value: { postMessage } });
    const timer = window.setTimeout.bind(window);
    if (scenario === 'timeout') window.setTimeout = (fn, ms, ...args) => timer(fn, ms === 60000 ? 40 : ms, ...args);
    let resolve, reject;
    const callTool = vi.fn(() => new Promise((yes, no) => { resolve = yes; reject = no; }));
    window.openai = {
      callTool,
      widgetState: scenario === 'reopened' ? { submittedConfirmation: confirmationId } : undefined,
      toolResponseMetadata: { setup: {
        setupId: 'test-setup', shopId: 'store', name: 'Preview rewards', currency: 'inr', recipientIds: [],
        amount: 1000, shops: [{ id: 'store', name: 'Store', currencyMode: 'inr', activeProductCount: 1 }],
        sendReview: { confirmationId, preview: { name: 'Preview rewards', recipientCount: 13, totalBudget: 13000,
          recipientIdentities: [], walletImpact: { unallocatedBefore: 20000, unallocatedAfter: 7000 } } },
      } },
    };
    try {
      window.document.write(readPointsSetupApp().contents[0].text);
      window.eval(window.document.querySelector('script').textContent);
      const panel = window.document.getElementById('send-preview');
      const confirm = panel.querySelector('button');
      confirm.click();
      confirm.click();
      if (scenario === 'reopened') {
        expect(confirm.disabled).toBe(true);
        expect(callTool).not.toHaveBeenCalled();
        expect(panel.textContent).toContain('The request may have completed.');
        return;
      }
      expect(confirm.disabled).toBe(true);
      expect(panel.querySelector('.send-processing').textContent).toBe('Sending points to employees. Please wait...');
      expect(callTool).toHaveBeenCalledExactlyOnceWith('campaigns_points_setup_action', {
        action: 'send', setupId: 'test-setup', confirmationId,
      });
      const failure = (code, message) => resolve({ isError: true, structuredContent: { code }, content: [{ text: message }] });
      if (scenario === 'success') resolve({ _meta: { setupResult: verified } });
      if (scenario === 'in progress') failure('IDEMPOTENT_REPLAY_IN_FLIGHT', 'This operation is already in progress');
      if (scenario === 'expired') failure('CONFIRMATION_EXPIRED', 'private exception');
      if (scenario === 'disconnected') reject(new Error('private connection error'));
      if (scenario === 'unverified') resolve({ _meta: { setupResult: { ...verified, outcome: 'recovery_required' } } });
      const expected = {
        success: 'Points sent successfully',
        'in progress': 'Your campaign is already processing.',
        timeout: 'The request may have completed. Check campaign status before trying again.',
        disconnected: 'The request may have completed. Check campaign status before trying again.',
        unverified: 'The request may have completed. Check campaign status before trying again.',
        expired: 'This confirmation is no longer valid. Open a fresh campaign review.',
      };
      await vi.waitFor(() => expect(panel.textContent).toContain(expected[scenario]));
      confirm.click();
      expect(callTool).toHaveBeenCalledTimes(1);
      if (scenario === 'success') {
        for (const detail of ['Verified rewards', '13 recipients', '1000 INR Credits', '₹13,000', 'Verified wallet', 'backend-campaign']) {
          expect(panel.textContent).toContain(detail);
        }
        expect(panel.querySelector('dl').textContent).toContain('Total allocation₹13,000');
        expect(panel.querySelector('.receipt-reference').textContent).toContain('backend-campaign');
        expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
          method: 'ui/update-model-context', params: { structuredContent: expect.objectContaining({
            outcome: 'completed', campaignId: 'backend-campaign',
          }) },
        }), '*');
      } else {
        expect(confirm.disabled).toBe(true);
        expect(panel.textContent).not.toMatch(/private|Points sent successfully|This operation is already in progress/);
      }
    } finally {
      await window.happyDOM.abort();
    }
  },
);

it('returns to rewards after an expired confirmation without a tool failure', async () => {
  const window = new Window({ url: 'https://widget.example.test' });
  const parent = { postMessage(message) {
    queueMicrotask(() => window.dispatchEvent(new window.MessageEvent('message', {
      source: parent, data: { id: message.id, jsonrpc: '2.0', result: {} },
    })));
  } };
  Object.defineProperty(window, 'parent', { value: parent });
  const setup = {
    setupId: 'test-setup', shopId: 'store', name: 'Preview rewards', currency: 'points', recipientIds: [],
    amount: 500, flowCard: { id: 'review', step: 'campaignReview' },
    shops: [{ id: 'store', name: 'Store', currencyMode: 'points', activeProductCount: 1 }],
    sendReview: { confirmationId, preview: { name: 'Preview rewards', recipientCount: 1, creditsPerRecipient: 250, totalBudget: 250,
      recipientIdentities: [], walletImpact: { unallocatedBefore: 20000, unallocatedAfter: 19750 } } },
  };
  const callTool = vi.fn(async (_tool, { action }) => {
    if (action === 'cardStatus') return { _meta: { setupResult: { flowCard: setup.flowCard, state: setup, sendStarted: false } } };
    if (action === 'send') {
      return { isError: false, structuredContent: { success: false, recoverable: true, code: 'CONFIRMATION_EXPIRED',
        message: 'This campaign confirmation expired. Review the campaign again before sending.' } };
    }
    if (action === 'backToRewards') {
      return { _meta: { setupResult: { flowCard: { id: 'review', step: 'campaignReview', summary: [['Status', 'Returned to rewards']] },
        nextCard: { id: 'rewards', reference: 'sp_' + 'a'.repeat(32), step: 'rewards' } } } };
    }
    return { _meta: { setupResult: {} } };
  });
  window.openai = {
    callTool,
    sendFollowUpMessage: vi.fn(async () => ({})),
    toolResponseMetadata: { setup },
  };
  try {
    window.document.write(readPointsSetupApp().contents[0].text);
    window.eval(window.document.querySelector('script').textContent);
    const by = id => window.document.getElementById(id);
    await vi.waitFor(() => expect(by('review').hidden, by('status').textContent).toBe(false));
    by('send-preview').querySelector('button').click();
    await vi.waitFor(() => expect(by('send-preview').textContent).toContain('This confirmation is no longer valid'));
    expect(by('review-back').hidden).toBe(false);
    by('review-back').click();
    await vi.waitFor(() => expect(callTool.mock.calls.map(([, args]) => args.action)).toContain('backToRewards'));
    await vi.waitFor(() => expect(window.document.body.classList.contains('is-step-complete')).toBe(true));
    expect(by('card-complete').hidden).toBe(true);
    expect(by('status').textContent).not.toMatch(/already in progress|INVALID_ARGUMENT|RuntimeException/);
  } finally {
    await window.happyDOM.abort();
  }
});

it('requires the dashboard minimum on the rewards card', async () => {
  const window = new Window({ url: 'https://widget.example.test' });
  Object.defineProperty(window, 'parent', { value: { postMessage() {} } });
  window.openai = {
    callTool: vi.fn(async () => ({ _meta: { setupResult: { wallets: [{ id: 'wallet', name: 'Rewards wallet', currency: 'INR' }] } } })),
    toolResponseMetadata: { setup: {
      setupId: 'setup', name: 'Corporate gifting', shopId: 'store', currency: 'points', recipientIds: ['employee'],
      shops: [{ id: 'store', name: 'Rewards store', currencyMode: 'points', activeProductCount: 1 }],
      page: { items: [{ id: 'employee', name: 'Employee', department: 'Finance' }], pagination: { page: 1, totalPages: 1, total: 1 } },
    } },
  };
  try {
    window.document.write(readPointsSetupApp().contents[0].text);
    window.eval(window.document.querySelector('script').textContent);
    const by = id => window.document.getElementById(id);
    by('options').querySelector('button').click();
    await Promise.resolve();
    by('allocation-next').click();
    await vi.waitFor(() => expect(by('allocation').hidden).toBe(false));
    expect(by('amount').min).toBe('500');
    expect(by('allocation').textContent).toMatch(/Minimum 500 points|₹250/);
    by('wallet').value = 'wallet';
    by('amount').value = '200';
    by('amount').dispatchEvent(new window.Event('input', { bubbles: true }));
    expect(by('review-next').disabled).toBe(true);
    by('amount').value = '500';
    by('amount').dispatchEvent(new window.Event('input', { bubbles: true }));
    expect(by('review-next').disabled).toBe(false);
  } finally {
    await window.happyDOM.abort();
  }
});
