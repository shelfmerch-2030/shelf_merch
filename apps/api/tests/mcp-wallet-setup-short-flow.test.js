import { Window } from 'happy-dom';
import PDFDocument from 'pdfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  WALLET_SETUP_LEGACY_URIS,
  WALLET_SETUP_URI,
  readWalletSetupApp,
} from '../src/modules/mcp/walletSetupApp.js';
import { WALLETS_OPEN_SETUP_DESCRIPTION } from '../src/modules/mcp/walletsSetupWrite.js';

const CONTACT = {
  address: '12 MG Road',
  pinCode: '560001',
  mobileNumber: '9876543210',
  gstin: '29ABCDE1234F1Z5',
};

const COMPLETE_FORM = {
  name: 'Org Budget 2026',
  amount: 50_000,
  fundingMethod: 'online',
  ...CONTACT,
};

const TICKET = 'ab'.repeat(16);
const CONFIRMATION_ID = 'c'.repeat(24);
const windows = [];

async function makePdf() {
  const pdf = new PDFDocument();
  pdf.text('Test purchase order');
  pdf.end();
  const chunks = [];
  for await (const chunk of pdf) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function previewResult(form) {
  return {
    confirmationId: CONFIRMATION_ID,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    preview: {
      name: form.name,
      amount: Number(form.amount),
      currency: 'INR',
      fundingMethod: form.fundingMethod,
      validFrom: null,
      validTo: null,
      address: form.address,
      pinCode: form.pinCode,
      mobileNumber: form.mobileNumber,
      gstin: form.gstin,
      docType: form.docType || '',
      docNumber: form.docNumber || '',
      documentReady: form.fundingMethod !== 'po_upload',
      financeApprovalRequired: true,
    },
  };
}

function createdResult(form) {
  return {
    walletId: 'w'.repeat(24),
    name: form.name,
    status: 'active',
    currency: 'INR',
    balance: 0,
    allocatedAmount: 0,
    unallocatedAmount: 0,
    fundingMethod: form.fundingMethod,
    fundingApprovalStatus: form.fundingMethod === 'po_upload' ? 'pending' : '',
    fundingPending: form.fundingMethod === 'po_upload',
    requestedAmount: Number(form.amount),
    nextStep: form.fundingMethod === 'online' ? 'payment_required' : 'finance_approval',
  };
}

function mountBudgetCard({ form = COMPLETE_FORM, failConfirm = false } = {}) {
  const html = readWalletSetupApp().contents[0].text;
  const win = new Window({ url: 'https://chatgpt.com/wallet-setup' });
  windows.push(win);
  const toolCalls = [];
  const hostCalls = [];
  let documentReady = false;

  async function callServerTool(name, args = {}) {
    toolCalls.push({ name, args });
    if (name === 'wallets_setup_card_action') {
      if (args.action === 'prepareDocument') {
        return {
          _meta: {
            walletSetupResult: {
              ticketId: TICKET,
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
              status: 'pending',
              fallbackUrl: 'https://staging.shelfmerch.io/upload',
              docType: args.docType || 'Agreement',
            },
          },
          content: [],
        };
      }
      if (args.action === 'verifyDocument') {
        return {
          _meta: {
            walletSetupResult: {
              ticketId: args.ticketId,
              status: documentReady ? 'ready' : 'pending',
              verified: documentReady,
              docType: 'Purchase Order',
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            },
          },
          content: [],
        };
      }
      if (args.action === 'preparePreview') {
        return { _meta: { walletSetupResult: previewResult({ ...form, ...args }) }, content: [] };
      }
      if (args.action === 'confirmSetup') {
        if (failConfirm) return { isError: true, content: [{ type: 'text', text: 'Could not create the wallet.' }] };
        return { _meta: { walletSetupResult: createdResult({ ...form, ...args }) }, content: [] };
      }
    }
    if (name === 'wallets_begin_direct_pdf_upload') {
      return {
        _meta: {
          directPdf: {
            uploadId: 'cd'.repeat(16),
            url: 'https://shelfmerch-mcp-private.s3.ap-south-1.amazonaws.com/test.pdf',
            headers: { 'content-type': 'application/pdf', 'if-none-match': '*' },
          },
        },
      };
    }
    if (name === 'wallets_finish_direct_pdf_upload' || name === 'wallets_store_chat_document') {
      documentReady = true;
      return { structuredContent: { ticketId: args.ticketId || TICKET, status: 'ready', originalName: 'po.pdf', docType: 'Purchase Order' } };
    }
    if (name === 'wallets_get_document_upload') {
      return {
        structuredContent: {
          ticketId: args.ticketId || TICKET,
          status: documentReady ? 'ready' : 'pending',
          originalName: 'po.pdf',
          docType: 'Purchase Order',
        },
      };
    }
    return { isError: true, content: [{ type: 'text', text: `Unexpected tool ${name}` }] };
  }

  win.openai = {
    theme: 'light',
    callTool: (name, args) => callServerTool(name, args),
    uploadFile: vi.fn(async () => ({ fileId: 'file-pdf' })),
    getFileDownloadUrl: vi.fn(async () => ({ downloadUrl: 'https://files.oaiusercontent.com/example?signature=private' })),
    sendFollowUpMessage: vi.fn(async ({ prompt }) => {
      hostCalls.push({ method: 'sendFollowUpMessage', prompt });
      return {};
    }),
  };

  Object.defineProperty(win, 'parent', {
    value: {
      postMessage(data) {
        hostCalls.push(data);
        if (!data?.id) return;
        void (async () => {
          let result = {};
          if (data.method === 'ui/initialize') result = { hostContext: { theme: 'light' } };
          else if (data.method === 'tools/call') {
            result = await callServerTool(data.params.name, data.params.arguments || {});
          }
          win.dispatchEvent(new win.MessageEvent('message', {
            source: win.parent,
            data: { jsonrpc: '2.0', id: data.id, result },
          }));
        })();
      },
    },
  });

  win.XMLHttpRequest = class FakeXhr {
    constructor() {
      this.status = 0;
      this.upload = {};
    }
    open() {}
    setRequestHeader() {}
    send() {
      this.status = 200;
      this.onload?.();
    }
  };

  win.document.write(html);
  win.document.close();
  win.eval(win.document.querySelector('script').textContent);
  const by = (id) => win.document.getElementById(id);
  return { win, by, toolCalls, hostCalls };
}

function fillDetails(win, by, form) {
  by('budget-name').value = form.name;
  by('budget-name').dispatchEvent(new win.Event('input', { bubbles: true }));
  by('budget-amount').value = String(form.amount);
  by('budget-amount').dispatchEvent(new win.Event('input', { bubbles: true }));
  by('address').value = form.address;
  by('address').dispatchEvent(new win.Event('input', { bubbles: true }));
  by('pin-code').value = form.pinCode;
  by('pin-code').dispatchEvent(new win.Event('input', { bubbles: true }));
  by('mobile-number').value = form.mobileNumber;
  by('mobile-number').dispatchEvent(new win.Event('input', { bubbles: true }));
  by('gstin').value = form.gstin;
  by('gstin').dispatchEvent(new win.Event('input', { bubbles: true }));
}

async function waitFor(predicate, tries = 40) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

afterEach(() => {
  while (windows.length) windows.pop().close();
});

describe('organisation budget setup short flow', () => {
  it('publishes a new wallet setup URI and keeps the previous URI readable', async () => {
    expect(WALLET_SETUP_URI).toBe('ui://shelfmerch/wallet-setup-v2.html');
    expect(WALLET_SETUP_LEGACY_URIS).toContain('ui://shelfmerch/wallet-setup-v1.html');
    const current = readWalletSetupApp(WALLET_SETUP_URI).contents[0].text;
    const legacy = readWalletSetupApp('ui://shelfmerch/wallet-setup-v1.html').contents[0].text;
    expect(current).toContain('Confirm &amp; create wallet');
    expect(legacy).toContain('Confirm &amp; create wallet');
    expect(legacy).toBe(current);
  });

  it('keeps online setup to Continue, review, and Confirm, then leaves the receipt on screen', async () => {
    const { win, by, toolCalls, hostCalls } = mountBudgetCard();
    fillDetails(win, by, COMPLETE_FORM);
    const online = win.document.querySelector('input[name="fundingMethod"][value="online"]');
    online.checked = true;
    online.dispatchEvent(new win.Event('change', { bubbles: true }));

    expect(by('details-next').disabled).toBe(false);
    expect(by('step-review').hidden).toBe(true);
    expect(by('step-details').checkValidity()).toBe(true);
    by('step-details').dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
    await waitFor(() => by('step-review').hidden === false);

    expect(by('step-review').hidden).toBe(false);
    expect(by('step-done').hidden).toBe(true);
    expect(toolCalls.some((call) => call.args?.action === 'preparePreview')).toBe(true);
    expect(toolCalls.some((call) => call.args?.action === 'confirmSetup')).toBe(false);
    expect(by('review-confirm').disabled).toBe(false);
    expect(by('review-confirm').textContent).toMatch(/Confirm & create wallet/);

    by('review-confirm').click();
    await waitFor(() => by('step-done').hidden === false);

    expect(by('step-done').hidden).toBe(false);
    expect(by('step-review').hidden).toBe(true);
    expect(win.document.body.classList.contains('is-step-complete')).toBe(false);
    expect(by('done-rows').textContent).toContain(COMPLETE_FORM.name);
    expect(toolCalls.filter((call) => call.args?.action === 'confirmSetup')).toHaveLength(1);
    await waitFor(() => hostCalls.some((call) => call.method === 'sendFollowUpMessage' || call.method === 'ui/message'));
    const followUp = hostCalls.find((call) => call.method === 'sendFollowUpMessage' || call.method === 'ui/message');
    const prompt = followUp.prompt || followUp.params?.content?.[0]?.text || '';
    expect(prompt.toLowerCase()).toMatch(/budget|wallet|receipt|created/);
    expect(prompt).not.toMatch(/wallets_|confirmationId|idempotency/i);
  });

  it('shows PO upload on the setup card and opens review after the PDF is verified', async () => {
    const form = { ...COMPLETE_FORM, fundingMethod: 'po_upload', docNumber: 'PO-2026-01' };
    const { win, by, toolCalls } = mountBudgetCard({ form });
    fillDetails(win, by, form);
    const po = win.document.querySelector('input[name="fundingMethod"][value="po_upload"]');
    po.checked = true;
    po.dispatchEvent(new win.Event('change', { bubbles: true }));
    by('doc-number').value = form.docNumber;
    by('doc-number').dispatchEvent(new win.Event('input', { bubbles: true }));

    expect(by('step-details').hidden).toBe(false);
    expect(by('doc-type').hidden).toBe(false);
    expect(by('doc-number').closest('[hidden]')).toBeNull();
    expect(win.document.getElementById('document-continue')).toBeNull();
    await waitFor(() => toolCalls.some((call) => call.args?.action === 'prepareDocument') && by('document-upload-host').hidden === false);
    expect(toolCalls.some((call) => call.args?.action === 'prepareDocument')).toBe(true);
    expect(by('document-upload-host').hidden).toBe(false);

    const bytes = await makePdf();
    const fileInput = by('document-upload-host').querySelector('[data-upload="file"]');
    const submit = by('document-upload-host').querySelector('[data-upload="submit"]');
    const file = new win.File([bytes], 'po.pdf', { type: 'application/pdf' });
    Object.defineProperty(fileInput, 'files', { value: [file] });
    fileInput.dispatchEvent(new win.Event('change'));
    await waitFor(() => submit.disabled === false);
    submit.click();
    await waitFor(() => by('step-review').hidden === false, 80);

    expect(by('step-review').hidden).toBe(false);
    expect(toolCalls.some((call) => call.args?.action === 'preparePreview')).toBe(true);
    expect(toolCalls.some((call) => call.args?.action === 'confirmSetup')).toBe(false);
    expect(by('review-confirm').disabled).toBe(false);

    by('review-confirm').click();
    await waitFor(() => by('step-done').hidden === false);
    expect(by('step-done').hidden).toBe(false);
    expect(by('done-rows').textContent).toContain(form.name);
    expect(win.document.body.classList.contains('is-step-complete')).toBe(false);
  });

  it('does not create the organisation wallet until Confirm is clicked', async () => {
    const { win, by, toolCalls } = mountBudgetCard();
    fillDetails(win, by, COMPLETE_FORM);
    by('step-details').dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
    await waitFor(() => by('step-review').hidden === false);
    expect(toolCalls.some((call) => call.args?.action === 'confirmSetup')).toBe(false);
    expect(by('step-done').hidden).toBe(true);
  });

  it('tells ChatGPT to acknowledge the confirmed budget naturally and never create it from chat', () => {
    expect(WALLETS_OPEN_SETUP_DESCRIPTION).toMatch(/does not create a wallet/i);
    expect(WALLETS_OPEN_SETUP_DESCRIPTION).toMatch(/user'?s language/i);
    expect(WALLETS_OPEN_SETUP_DESCRIPTION).toMatch(/explicit confirmation|Confirm/i);
    expect(WALLETS_OPEN_SETUP_DESCRIPTION).toMatch(/acknowledge/i);
    expect(WALLETS_OPEN_SETUP_DESCRIPTION).not.toMatch(/Collect every required field before calling/i);
  });
});
