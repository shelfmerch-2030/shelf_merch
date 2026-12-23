import { Window } from 'happy-dom';
import PDFDocument from 'pdfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_UPLOADS } from '../src/modules/mcp/chatFileUpload.js';
import { readChatUploadApp, uploadAppResult } from '../src/modules/mcp/chatFileUploadApp.js';
import { WALLETS_OPEN_TOPUP_DESCRIPTION } from '../src/modules/mcp/walletsTopupWrite.js';

const TICKET = 'a'.repeat(32);
const WALLET_ID = 'b'.repeat(24);
const windows = [];

async function makePdf() {
  const pdf = new PDFDocument();
  pdf.text('Test purchase order');
  pdf.end();
  const chunks = [];
  for await (const chunk of pdf) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function mountTopupCard({ chooseMethod = false, status = 'pending', docType = 'Purchase Order' } = {}) {
  const win = new Window({ url: 'https://widget.example.test/topup' });
  windows.push(win);
  const toolCalls = [];
  const hostCalls = [];
  const topup = { walletId: WALLET_ID, walletName: 'Company budget', amount: 5000 };
  let ready = status === 'ready';
  let onlinePaid = false;
  const openExternal = vi.fn();

  async function callTool(name, args = {}) {
    toolCalls.push({ name, args });
    if (name === 'wallets_start_topup_purchase_order') {
      return uploadAppResult({
        ticketId: TICKET,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        status: 'pending',
        docType: 'Purchase Order',
        topup: { ...topup, amount: args.amount },
        uploadPageUrl: 'https://staging.shelfmerch.io/upload',
      }, CHAT_UPLOADS.document);
    }
    if (name === CHAT_UPLOADS.document.tool) {
      ready = true;
      return { structuredContent: { ticketId: TICKET, status: 'ready', originalName: 'po.pdf', docType } };
    }
    if (name === CHAT_UPLOADS.document.statusTool) {
      return { structuredContent: { ticketId: TICKET, status: ready ? 'ready' : 'pending', originalName: 'po.pdf', docType } };
    }
    if (name === 'wallets_prepare_topup') {
      return {
        structuredContent: {
          confirmationId: 'confirmation-from-server',
          preview: { ...args, currency: 'INR', walletName: 'Company budget', documentReady: true },
        },
      };
    }
    if (name === 'wallets_execute_topup') {
      return {
        structuredContent: {
          walletId: WALLET_ID,
          fundingApprovalStatus: 'pending',
          currency: 'INR',
          balance: 50000,
          allocatedAmount: 10000,
          unallocatedAmount: 40000,
        },
      };
    }
    if (name === 'wallets_get_topup_status') {
      return {
        structuredContent: {
          walletId: WALLET_ID,
          walletName: 'Company budget',
          fundingPending: onlinePaid,
          fundingApprovalStatus: onlinePaid ? 'pending' : '',
          fundingMethod: onlinePaid ? 'online' : '',
          requestedAmount: onlinePaid ? 5000 : undefined,
          currency: 'INR',
          balance: 50000,
          allocatedAmount: 10000,
          unallocatedAmount: 40000,
        },
      };
    }
    return { isError: true, content: [{ type: 'text', text: `Unexpected tool ${name}` }] };
  }

  const upload = chooseMethod
    ? { chooseMethod: true, topup }
    : { ticketId: TICKET, status, docType, topup, expiresAt: new Date(Date.now() + 60_000).toISOString() };
  const result = chooseMethod
    ? { _meta: { upload: { kind: CHAT_UPLOADS.document.tool, chooseMethod: true, topup } } }
    : uploadAppResult(upload, CHAT_UPLOADS.document);

  win.openai = {
    theme: 'light',
    callTool: (name, args) => callTool(name, args),
    openExternal,
    uploadFile: vi.fn(async () => ({ fileId: 'file-pdf' })),
    getFileDownloadUrl: vi.fn(async () => ({ downloadUrl: 'https://files.oaiusercontent.com/po.pdf' })),
    sendFollowUpMessage: vi.fn(async ({ prompt }) => {
      hostCalls.push({ method: 'sendFollowUpMessage', prompt });
      return {};
    }),
    toolResponseMetadata: result._meta,
  };

  Object.defineProperty(win, 'parent', {
    value: {
      postMessage(data) {
        hostCalls.push(data);
        if (!data?.id) return;
        void (async () => {
          let payload = {};
          if (data.method === 'ui/initialize') payload = { hostContext: { theme: 'light' } };
          else if (data.method === 'tools/call') payload = await callTool(data.params.name, data.params.arguments || {});
          win.dispatchEvent(new win.MessageEvent('message', {
            source: win.parent,
            data: { jsonrpc: '2.0', id: data.id, result: payload },
          }));
        })();
      },
    },
  });

  win.document.write(readChatUploadApp(CHAT_UPLOADS.document).contents[0].text);
  win.document.close();
  win.eval(win.document.querySelector('script').textContent);
  const by = (id) => win.document.getElementById(id);
  return { win, by, toolCalls, hostCalls, topup, openExternal, markOnlinePaid: () => { onlinePaid = true; } };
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

describe('Wallet top-up short flow', () => {
  it('publishes a new wallet document URI and keeps the previous URI readable', () => {
<<<<<<< HEAD
    expect(CHAT_UPLOADS.document.uri).toBe('ui://shelfmerch/upload-wallet-document-v24.html');
    expect(CHAT_UPLOADS.document.legacyUris).toContain('ui://shelfmerch/upload-wallet-document-v23.html');
    expect(CHAT_UPLOADS.document.legacyUris).toContain('ui://shelfmerch/upload-wallet-document-v22.html');
=======
    expect(CHAT_UPLOADS.document.uri).toBe('ui://shelfmerch/upload-wallet-document-v23.html');
    expect(CHAT_UPLOADS.document.legacyUris).toContain('ui://shelfmerch/upload-wallet-document-v22.html');
    expect(CHAT_UPLOADS.document.legacyUris).toContain('ui://shelfmerch/upload-wallet-document-v21.html');
>>>>>>> staging
    const current = readChatUploadApp(CHAT_UPLOADS.document).contents[0].text;
    const legacy = readChatUploadApp({ ...CHAT_UPLOADS.document, uri: 'ui://shelfmerch/upload-wallet-document-v22.html' }).contents[0].text;
    expect(current).toContain('Confirm top-up request');
    expect(legacy).toBe(current);
  });

  it('opens PDF upload after Purchase Order and review after the verified number, then keeps the receipt', async () => {
    const { win, by, toolCalls, hostCalls } = mountTopupCard({ chooseMethod: true });
    expect(by('payment-methods').hidden).toBe(false);
    by('choose-purchase-order').click();
    await waitFor(() => by('choose').hidden === false);
    expect(by('upload-title').textContent).toBe('Upload Purchase Order');

    const file = new win.File([await makePdf()], 'po.pdf', { type: 'application/pdf' });
    Object.defineProperty(by('file'), 'files', { value: [file] });
    by('file').dispatchEvent(new win.Event('change'));
    await waitFor(() => by('submit').disabled === false);
    by('submit').click();
    await waitFor(() => by('document-details').hidden === false, 80);

    expect(by('next').hidden).toBe(true);
    expect(by('details-continue')?.hidden ?? true).toBe(true);
    expect(toolCalls.some((call) => call.name === 'wallets_prepare_topup')).toBe(false);

    by('document-number').value = 'PO-2026-01';
    by('document-number').dispatchEvent(new win.Event('input', { bubbles: true }));
    await waitFor(() => by('topup-review').hidden === false, 80);

    expect(by('topup-review').hidden).toBe(false);
    expect(toolCalls.some((call) => call.name === 'wallets_prepare_topup')).toBe(true);
    expect(toolCalls.some((call) => call.name === 'wallets_execute_topup')).toBe(false);
    expect(by('confirm-topup').textContent).toBe('Confirm top-up request');

    by('confirm-topup').click();
    await waitFor(() => by('topup-review').classList.contains('is-complete'));
    expect(by('topup-review').hidden).toBe(false);
    expect(by('review-heading').textContent).toMatch(/Top-up request submitted/);
    await waitFor(() => hostCalls.some((call) => call.method === 'sendFollowUpMessage' || call.method === 'ui/message'));
    const followUp = hostCalls.find((call) => call.method === 'sendFollowUpMessage' || call.method === 'ui/message');
    const prompt = followUp.prompt || followUp.params?.content?.[0]?.text || '';
    expect(prompt.toLowerCase()).toMatch(/top-up|top up|submitted|approval/);
    expect(prompt).not.toMatch(/wallets_|confirmationId|idempotency/i);
  });

  it('waits for the online payment finance request, then shows the same submitted receipt as PO', async () => {
    const { win, by, toolCalls, hostCalls, openExternal, markOnlinePaid } = mountTopupCard({ chooseMethod: true });
    const link = by('choose-online-payment');
    link.addEventListener('click', (event) => event.preventDefault());
    link.click();

    expect(openExternal).toHaveBeenCalledOnce();
    expect(openExternal.mock.calls[0][0].href).toContain('/dashboard/wallets?');
    expect(by('status').textContent).toMatch(/Waiting for payment/i);
    expect(by('topup-review').hidden).toBe(true);

    markOnlinePaid();
    win.dispatchEvent(new win.Event('focus'));
    await waitFor(() => by('topup-review').classList.contains('is-complete'));

    expect(toolCalls.some((call) => call.name === 'wallets_get_topup_status')).toBe(true);
    expect(by('review-heading').textContent).toMatch(/Top-up request submitted/);
    expect(by('review-approval').textContent).toBe('pending');
    expect(by('status').textContent).toMatch(/Finance approval: pending/);
    await waitFor(() => hostCalls.some((call) => call.method === 'sendFollowUpMessage' || call.method === 'ui/message'));
    const followUp = hostCalls.find((call) => call.method === 'sendFollowUpMessage' || call.method === 'ui/message');
    const prompt = followUp.prompt || followUp.params?.content?.[0]?.text || '';
    expect(prompt.toLowerCase()).toMatch(/payment|top-up|approval/);
    expect(prompt).not.toMatch(/wallets_|confirmationId/i);
  });

  it('tells ChatGPT to acknowledge a submitted top-up naturally', () => {
    expect(WALLETS_OPEN_TOPUP_DESCRIPTION).toMatch(/user'?s language/i);
    expect(WALLETS_OPEN_TOPUP_DESCRIPTION).toMatch(/acknowledge/i);
    expect(WALLETS_OPEN_TOPUP_DESCRIPTION).toMatch(/Confirm/i);
  });
});
