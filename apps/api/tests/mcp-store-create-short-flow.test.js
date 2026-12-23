import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  STORE_CREATE_LEGACY_URIS,
  STORE_CREATE_URI,
  readStoreCreateApp,
} from '../src/modules/mcp/storeCreateApp.js';
import { SHOPS_OPEN_CREATE_SETUP_DESCRIPTION } from '../src/modules/mcp/storeCreateTools.js';

const TICKET = 'ab'.repeat(16);
const CONFIRMATION_ID = 'c'.repeat(24);
const windows = [];

function previewResult({ name, currencyMode, hasLogo }) {
  return {
    confirmationId: CONFIRMATION_ID,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    preview: {
      name,
      currencyMode,
      hasLogo,
      logoUrl: hasLogo ? 'https://cdn.example.test/logo.png' : '',
    },
  };
}

function createdResult({ name, currencyMode, hasLogo }) {
  return {
    shopId: 's'.repeat(24),
    name,
    status: 'live',
    currencyMode,
    hasLogo,
    storefrontUrl: 'https://app.shelfmerch.io/s/acme',
  };
}

function mountStoreCard() {
  const html = readStoreCreateApp().contents[0].text;
  const win = new Window({ url: 'https://chatgpt.com/store-create' });
  windows.push(win);
  const toolCalls = [];
  const hostCalls = [];
  let logoReady = false;

  async function callServerTool(name, args = {}) {
    toolCalls.push({ name, args });
    if (name === 'shops_create_card_action') {
      if (args.action === 'prepareLogo') {
        return {
          _meta: {
            storeCreateResult: {
              ticketId: TICKET,
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
              status: 'pending',
              fallbackUrl: 'https://staging.shelfmerch.io/upload',
            },
          },
          content: [],
        };
      }
      if (args.action === 'verifyLogo') {
        return {
          _meta: {
            storeCreateResult: {
              ticketId: args.ticketId,
              status: logoReady ? 'ready' : 'pending',
              verified: logoReady,
              originalName: 'acme-logo.png',
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            },
          },
          content: [],
        };
      }
      if (args.action === 'prepareReview') {
        return {
          _meta: {
            storeCreateResult: previewResult({
              name: args.name,
              currencyMode: args.currencyMode,
              hasLogo: args.logoDecision === 'upload',
            }),
          },
          content: [],
        };
      }
      if (args.action === 'confirmCreate') {
        return {
          _meta: {
            storeCreateResult: createdResult({
              name: args.name,
              currencyMode: args.currencyMode,
              hasLogo: args.logoDecision === 'upload',
            }),
          },
          content: [],
        };
      }
    }
    if (name === 'shops_store_chat_logo') {
      logoReady = true;
      return { structuredContent: { ticketId: args.ticketId || TICKET, status: 'ready', originalName: args.file?.file_name || 'acme-logo.png' } };
    }
    if (name === 'shops_get_asset_upload') {
      return { structuredContent: { ticketId: args.ticketId || TICKET, status: logoReady ? 'ready' : 'pending', originalName: 'acme-logo.png' } };
    }
    return { isError: true, content: [{ type: 'text', text: `Unexpected tool ${name}` }] };
  }

  win.openai = {
    theme: 'light',
    callTool: (name, args) => callServerTool(name, args),
    uploadFile: vi.fn(async () => ({ fileId: 'file-logo' })),
    getFileDownloadUrl: vi.fn(async () => ({ downloadUrl: 'https://files.oaiusercontent.com/logo.png' })),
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

  win.document.write(html);
  win.document.close();
  win.eval(win.document.querySelector('script').textContent);
  const by = (id) => win.document.getElementById(id);
  const byUpload = (key) => by('logo-upload-host')?.querySelector(`[data-upload="${key}"]`);
  return { win, by, byUpload, toolCalls, hostCalls };
}

function fillDetails(win, by, { name = 'Acme Company Store', currencyMode = 'points' } = {}) {
  by('store-name').value = name;
  by('store-name').dispatchEvent(new win.Event('input', { bubbles: true }));
  const radio = win.document.querySelector(`input[name="currencyMode"][value="${currencyMode}"]`);
  radio.checked = true;
  radio.dispatchEvent(new win.Event('change', { bubbles: true }));
}

async function waitFor(predicate, tries = 50) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

afterEach(() => {
  while (windows.length) windows.pop().close();
});

describe('Create Store short flow', () => {
  it('publishes a new store create URI and keeps previous URIs readable', () => {
    expect(STORE_CREATE_URI).toBe('ui://shelfmerch/store-create-v5.html');
    expect(STORE_CREATE_LEGACY_URIS).toEqual(expect.arrayContaining([
      'ui://shelfmerch/store-create-v4.html',
      'ui://shelfmerch/store-create-v3.html',
      'ui://shelfmerch/store-create-v2.html',
      'ui://shelfmerch/store-create-v1.html',
    ]));
    const current = readStoreCreateApp(STORE_CREATE_URI).contents[0].text;
    expect(readStoreCreateApp('ui://shelfmerch/store-create-v4.html').contents[0].text).toBe(current);
    expect(readStoreCreateApp('ui://shelfmerch/store-create-v3.html').contents[0].text).toBe(current);
    expect(readStoreCreateApp('ui://shelfmerch/store-create-v2.html').contents[0].text).toBe(current);
    expect(readStoreCreateApp('ui://shelfmerch/store-create-v1.html').contents[0].text).toBe(current);
    expect(current).toContain('Confirm &amp; publish store');
    expect(current).toContain('card-heading');
    expect(current).toContain('Published successfully');
    expect(current).toContain('main.sm-card');
    expect(current).not.toContain('document.documentElement.scrollHeight');
  });

  it('keeps name, currency, and logo choice on one setup card', async () => {
    const { win, by, toolCalls } = mountStoreCard();
    fillDetails(win, by);
    await waitFor(() => by('logo-skip-btn') && by('logo-skip-btn').closest('[hidden]') == null);

    expect(by('step-details').hidden).toBe(false);
    expect(by('store-name').closest('[hidden]')).toBeNull();
    expect(by('logo-skip-btn').hidden).toBe(false);
    expect(by('details-next')?.hidden ?? true).toBe(true);
    expect(by('step-details').checkValidity()).toBe(true);
    expect(toolCalls.some((call) => call.args?.action === 'prepareReview')).toBe(false);
    expect(toolCalls.some((call) => call.args?.action === 'confirmCreate')).toBe(false);
  });

  it('opens review after Skip logo, then keeps the receipt after Confirm & publish', async () => {
    const { win, by, toolCalls, hostCalls } = mountStoreCard();
    fillDetails(win, by, { currencyMode: 'inr' });
    await waitFor(() => by('logo-skip-btn')?.hidden === false);
    by('logo-skip-btn').click();
    await waitFor(() => by('step-review').hidden === false);

    expect(by('step-review').hidden).toBe(false);
    expect(by('title').textContent).toBe('Review & publish store');
    expect(by('heading-icon').hidden).toBe(false);
    expect(by('heading-icon').querySelector('svg')).not.toBeNull();
    expect(by('heading').classList.contains('is-success')).toBe(false);
    expect(toolCalls.some((call) => call.args?.action === 'prepareReview' && call.args.logoDecision === 'skip')).toBe(true);
    expect(toolCalls.some((call) => call.args?.action === 'confirmCreate')).toBe(false);
    expect(by('review-confirm').textContent).toMatch(/Confirm & publish store/);

    by('review-confirm').click();
    await waitFor(() => by('step-done').hidden === false);
    expect(by('step-done').hidden).toBe(false);
    expect(by('title').textContent).toBe('Store published');
    expect(by('subtitle').textContent).toBe('Published successfully');
    expect(by('heading').classList.contains('is-success')).toBe(true);
    expect(by('done-rows').textContent).toContain('Acme Company Store');
    expect(by('done-rows').querySelector('.sm-status')?.textContent).toBe('Live');
    expect(by('done-rows').querySelector('a')?.href).toBe('https://app.shelfmerch.io/s/acme');
    expect(by('status').textContent).toBe('');
    expect(win.document.body.classList.contains('is-step-complete')).toBe(false);
    await waitFor(() => hostCalls.some((call) => call.method === 'sendFollowUpMessage' || call.method === 'ui/message'));
    const followUp = hostCalls.find((call) => call.method === 'sendFollowUpMessage' || call.method === 'ui/message');
    const prompt = followUp.prompt || followUp.params?.content?.[0]?.text || '';
    expect(prompt.toLowerCase()).toMatch(/store|published|live/);
    expect(prompt).not.toMatch(/shops_|confirmationId|idempotency/i);
  });

  it('opens review after a verified logo upload without a Continue to review click', async () => {
    const { win, by, byUpload, toolCalls } = mountStoreCard();
    fillDetails(win, by);
    await waitFor(() => toolCalls.some((call) => call.args?.action === 'prepareLogo') && by('logo-upload-host').hidden === false);

    const fileInput = byUpload('file');
    const submit = byUpload('submit');
    const file = new win.File([Buffer.from('png')], 'acme-logo.png', { type: 'image/png' });
    Object.defineProperty(fileInput, 'files', { value: [file] });
    fileInput.dispatchEvent(new win.Event('change'));
    await waitFor(() => submit.disabled === false);
    submit.click();
    await waitFor(() => by('step-review').hidden === false, 80);

    expect(by('step-review').hidden).toBe(false);
    expect(win.document.getElementById('logo-continue-btn')).toBeNull();
    expect(toolCalls.some((call) => call.args?.action === 'prepareReview' && call.args.logoDecision === 'upload')).toBe(true);
    expect(toolCalls.some((call) => call.args?.action === 'confirmCreate')).toBe(false);
  });

  it('tells ChatGPT to acknowledge the published store naturally and never publish from chat', () => {
    expect(SHOPS_OPEN_CREATE_SETUP_DESCRIPTION).toMatch(/never create or publish from chat/i);
    expect(SHOPS_OPEN_CREATE_SETUP_DESCRIPTION).toMatch(/user'?s language/i);
    expect(SHOPS_OPEN_CREATE_SETUP_DESCRIPTION).toMatch(/acknowledge/i);
    expect(SHOPS_OPEN_CREATE_SETUP_DESCRIPTION).toMatch(/Confirm/i);
  });
});
