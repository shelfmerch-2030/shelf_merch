import { Window } from 'happy-dom';
import { expect, it, vi } from 'vitest';
import { readPointsSetupApp } from '../src/modules/mcp/pointsSetupApp.js';

const confirmationId = 'test-confirmation';
const verified = { outcome: 'completed', campaignId: 'backend-campaign', campaignName: 'Verified rewards',
  recipientCount: 13, currencyMode: 'inr', creditsPerRecipient: 1000, totalBudget: 13000, fundingName: 'Verified wallet' };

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
