import { Window } from 'happy-dom';
import { expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { readPointsSetupApp } from '../src/modules/mcp/pointsSetupApp.js';

const employee = { id: 'employee', name: 'Test employee' };
const directory = { items: [employee], pagination: { page: 1, totalPages: 1, total: 1 } };
const setup = (setupId, recipientIds = []) => ({
  setupId, recipientIds, name: 'Campaign', shopId: 'shop', page: directory,
  shops: [{ id: 'shop', name: 'Shop', currencyMode: 'points', activeProductCount: 1 }],
});
const methods = ['Select Existing Employees', 'Upload Excel / CSV', 'Import from HRMS', 'Add Employees Manually'];

function mount(data, fileBridge = {}) {
  const window = new Window({ url: 'https://widget.example.test' });
  Object.defineProperty(window, 'parent', { value: { postMessage() {} } });
  const callTool = vi.fn(async () => ({ _meta: { setupResult: { providers: [] } } }));
  const uploadFile = vi.fn();
  window.openai = { toolResponseMetadata: { setup: data }, widgetState: { method: 'import' }, callTool, uploadFile, ...fileBridge };
  const resource = readPointsSetupApp().contents[0];
  window.document.write(resource.text);
  window.eval(window.document.querySelector('script').textContent);
  const by = id => window.document.getElementById(id);
  const choose = index => by('options').querySelectorAll('button')[index].click();
  const switchMethod = id => by(id).querySelector('[data-onboarding-back]').click();
  function expectChooser() {
    expect(by('onboarding').hidden).toBe(false);
    const options = [...by('options').querySelectorAll('button')];
    expect(options).toHaveLength(methods.length);
    methods.forEach((name, index) => expect(options[index].textContent).toContain(name));
    for (const panel of ['recipients', 'manual', 'import', 'hrms', 'allocation', 'review']) expect(by(panel).hidden).toBe(true);
  }
  return { window, by, choose, switchMethod, expectChooser, callTool, uploadFile, resource };
}

const directOrigin = 'https://test-private.s3.ap-south-1.amazonaws.com';
const signedUrl = directOrigin + '/temporary?X-Amz-Signature=mock-signature';
const directGrant = { uploadId: 'test-grant', url: signedUrl, headers: { 'content-type': 'text/csv', 'if-none-match': '*' } };
const review = { newContacts: 2, invalid: 1, duplicates: 1, confirmationId: 'review-confirmation',
  errors: [{ row: 3, message: 'Check the work email.' }] };

function mountDirect(callTool, fetch) {
  const config = { APP_ENV: 'staging', MCP_S3_POINTS_IMPORT_ENABLED: 'true',
    MCP_PRIVATE_S3_BUCKET: 'test-private', MCP_PRIVATE_S3_REGION: 'ap-south-1' };
  const original = Object.fromEntries(Object.keys(config).map(key => [key, env[key]]));
  const getFileDownloadUrl = vi.fn(async () => ({ downloadUrl: 'https://files.oaiusercontent.com/test' }));
  const uploadFile = vi.fn(async () => ({ fileId: 'test-file' }));
  Object.assign(env, config);
  let view;
  try { view = mount(setup('direct-setup'), { callTool, uploadFile, getFileDownloadUrl }); }
  finally { Object.assign(env, original); }
  view.window.fetch = fetch;
  view.choose(1);
  const file = new view.window.File(['Name,Email\nSample,sample@example.com'], 'employees.csv');
  Object.defineProperty(view.by('spreadsheet'), 'files', { value: [file] });
  view.by('spreadsheet').dispatchEvent(new view.window.Event('change'));
  const submit = () => view.by('spreadsheet-form').dispatchEvent(new view.window.Event('submit', { cancelable: true }));
  return { ...view, file, submit, uploadFile, getFileDownloadUrl };
}

const result = setupResult => ({ content: [], _meta: { setupResult } });

it('uses the host font for card text and form controls', async () => {
  const view = mount(setup('font-test'));
  try {
    const { window } = view;
    const style = window.document.documentElement.style;
    const emit = (source, data) => window.dispatchEvent(new window.MessageEvent('message', { source,
      data: { jsonrpc: '2.0', ...data } }));
    const context = { styles: { variables: { '--font-sans': '"Host UI", sans-serif' }, css: { fonts: '@font-face{font-family:"Host UI";src:local("Arial")}' } } };
    emit(window, { result: { hostContext: context } });
    expect(style.getPropertyValue('--font-sans')).toBe('');
    emit(window.parent, { result: { hostContext: context } });
    expect(style.getPropertyValue('--font-sans')).toBe('"Host UI", sans-serif');
    expect(window.document.head.textContent).toContain(context.styles.css.fonts);
    emit(window.parent, { method: 'ui/notifications/host-context-changed',
      params: { styles: { variables: { '--font-sans': '"Updated UI", sans-serif' } } } });
    expect(style.getPropertyValue('--font-sans')).toBe('"Updated UI", sans-serif');
    expect(view.resource.text).toContain('font-family: var(--sm-font);');
    expect(view.resource.text).toContain('font-family: inherit;');
    expect(window.document.getElementById('__mcp-host-fonts')?.textContent).toContain(context.styles.css.fonts);
  } finally { await view.window.happyDOM.abort(); }
});

it('uploads the native file to private S3 then displays the verified preview without saving employees', async () => {
  const callTool = vi.fn().mockResolvedValueOnce(result(directGrant)).mockResolvedValueOnce(result(review));
  const fetch = vi.fn(async () => ({ ok: true }));
  const view = mountDirect(callTool, fetch);
  try {
    expect(view.resource.uri).toMatch(/points-setup-v18\.html$/);
    expect(view.resource._meta.ui.csp.connectDomains).toEqual([directOrigin]);
    expect(callTool).not.toHaveBeenCalled();
    await Promise.resolve();
    view.submit();
    view.submit();
    const output = view.by('spreadsheet-review');
    await vi.waitFor(() => expect(output.hidden).toBe(false));
    expect(view.by('spreadsheet-entry').hidden).toBe(true);
    expect(output.querySelector('.import-file strong').textContent).toBe('employees.csv');
    expect(output.querySelector('.sm-status').textContent).toBe('Uploaded');
    expect(output.querySelector('dl').textContent).toBe('Valid employees2Invalid rows1Duplicates1');
    const issues = output.querySelector('details');
    expect(issues.open).toBe(false);
    issues.querySelector('summary').click();
    expect(issues.open).toBe(true);
    expect(issues.textContent).toContain('Row 3 — Check the work email.');
    expect(output.querySelector('button').textContent).toBe('Confirm and add employees');
    expect(view.by('spreadsheet-submit').disabled).toBe(true);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ href: signedUrl }), expect.objectContaining({
      method: 'PUT', body: view.file, headers: directGrant.headers, credentials: 'omit', redirect: 'error',
    }));
    expect(callTool.mock.calls).toEqual([
      ['campaigns_points_setup_begin_upload', { setupId: 'direct-setup', name: 'employees.csv', size: view.file.size }],
      ['campaigns_points_setup_finish_upload', { setupId: 'direct-setup', uploadId: 'test-grant' }],
    ]);
    expect(callTool.mock.invocationCallOrder[0]).toBeLessThan(fetch.mock.invocationCallOrder[0]);
    expect(fetch.mock.invocationCallOrder[0]).toBeLessThan(callTool.mock.invocationCallOrder[1]);
    expect(view.uploadFile).not.toHaveBeenCalled();
    expect(view.window.document.body.textContent).not.toContain(signedUrl);
    output.querySelector('.secondary-actions button').click();
    expect(view.by('spreadsheet-entry').hidden).toBe(false);
    expect(output.hidden).toBe(true);
    expect(output.childElementCount).toBe(0);
    expect(view.by('spreadsheet-submit').disabled).toBe(true);
    view.submit();
    expect(callTool).toHaveBeenCalledTimes(2);
  } finally { await view.window.happyDOM.abort(); }
});

it('keeps a spreadsheet with no valid employees on review without offering confirmation', async () => {
  const callTool = vi.fn().mockResolvedValueOnce(result(directGrant)).mockResolvedValueOnce(result({
    ...review, valid: 0, newContacts: 0, confirmationId: undefined,
  }));
  const view = mountDirect(callTool, vi.fn(async () => ({ ok: true })));
  try {
    await Promise.resolve();
    view.submit();
    const output = view.by('spreadsheet-review');
    await vi.waitFor(() => expect(output.hidden).toBe(false));
    expect(output.querySelector('dl').textContent).toContain('Valid employees0');
    expect(output.querySelector('.sm-primary')).toBeNull();
    expect(output.querySelector('summary').textContent).toBe('Review row issues');
    expect(callTool).toHaveBeenCalledTimes(2);
  } finally { await view.window.happyDOM.abort(); }
});

it('uses the existing ChatGPT fallback when the S3 PUT fails', async () => {
  const callTool = vi.fn().mockResolvedValueOnce(result(directGrant)).mockResolvedValueOnce(result(review));
  const fetch = vi.fn(async () => ({ ok: false, status: 403 }));
  const view = mountDirect(callTool, fetch);
  try {
    await Promise.resolve();
    view.submit();
    await vi.waitFor(() => expect(view.by('spreadsheet-review').textContent).toContain('Valid employees2'));
    expect(view.uploadFile).toHaveBeenCalledExactlyOnceWith(view.file);
    expect(view.getFileDownloadUrl).toHaveBeenCalledExactlyOnceWith({ fileId: 'test-file' });
    expect(callTool.mock.calls.map(([name]) => name)).toEqual(['campaigns_points_setup_begin_upload', 'campaigns_points_setup_import']);
  } finally { await view.window.happyDOM.abort(); }
});

it('retries spreadsheet verification without uploading again and hides raw tool errors', async () => {
  const callTool = vi.fn().mockResolvedValueOnce(result(directGrant)).mockResolvedValueOnce({ isError: true,
    structuredContent: { code: 'STORAGE_READ_FAILED' }, content: [{ text: JSON.stringify({ signedUrl }) }],
  }).mockResolvedValueOnce(result(review));
  const fetch = vi.fn(async () => ({ ok: true }));
  const view = mountDirect(callTool, fetch);
  try {
    await Promise.resolve();
    view.submit();
    await vi.waitFor(() => expect(view.by('spreadsheet-submit').textContent).toBe('Verify upload'));
    expect(view.by('status').textContent).toContain('could not check the uploaded spreadsheet');
    expect(view.window.document.body.textContent).not.toContain(signedUrl);
    view.submit();
    await vi.waitFor(() => expect(view.by('spreadsheet-review').textContent).toContain('Uploaded'));
    expect(fetch).toHaveBeenCalledOnce();
    expect(view.uploadFile).not.toHaveBeenCalled();
    expect(callTool.mock.calls[2]).toEqual(callTool.mock.calls[1]);
  } finally { await view.window.happyDOM.abort(); }
});

it('requests the spreadsheet URL immediately before import and requires reselection on a known download failure', async () => {
  const bridge = {
    uploadFile: vi.fn(async () => ({ fileId: 'selected-file' })),
    getFileDownloadUrl: vi.fn(async () => ({ downloadUrl: 'https://files.oaiusercontent.com/fresh' })),
    callTool: vi.fn(async () => ({ isError: true, structuredContent: { code: 'FILE_LINK_EXPIRED' } })),
  };
  const view = mount(setup('current', [employee.id]), bridge);
  try {
    view.choose(1);
    await Promise.resolve();
    const file = new view.window.File(['fake XLSX bytes'], 'employees.xlsx');
    Object.defineProperty(view.by('spreadsheet'), 'files', { value: [file] });
    view.by('spreadsheet').dispatchEvent(new view.window.Event('change'));
    view.by('spreadsheet-form').dispatchEvent(new view.window.Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(view.by('status').textContent).toContain('Choose it again for a fresh link'));
    expect(bridge.uploadFile).toHaveBeenCalledExactlyOnceWith(file);
    expect(bridge.getFileDownloadUrl).toHaveBeenCalledExactlyOnceWith({ fileId: 'selected-file' });
    expect(bridge.callTool).toHaveBeenCalledExactlyOnceWith('campaigns_points_setup_import', expect.objectContaining({
      setupId: 'current', file: expect.objectContaining({ download_url: 'https://files.oaiusercontent.com/fresh' }),
    }));
    expect(bridge.uploadFile.mock.invocationCallOrder[0]).toBeLessThan(bridge.getFileDownloadUrl.mock.invocationCallOrder[0]);
    expect(bridge.getFileDownloadUrl.mock.invocationCallOrder[0]).toBeLessThan(bridge.callTool.mock.invocationCallOrder[0]);
    expect(view.by('spreadsheet-submit').disabled).toBe(true);
    expect(view.by('contacts-link').hidden).toBe(false);
    view.switchMethod('import');
    expect(view.by('method-selection-count').textContent).toBe('1 selected');
  } finally { await view.window.happyDOM.abort(); }
});

it('groups connected HRMS providers above available integrations and preserves connect and sync actions', async () => {
  const providers = [
    { provider: 'bamboohr', name: 'bamboohr', status: 'not_connected' },
    { provider: 'zoho-people', name: 'Zoho People', status: 'connected', lastSync: '2026-12-07T12:48:00Z' },
    { provider: 'gusto', name: 'gusto', status: 'disconnected' },
  ];
  const url = 'https://shelfmerch.example.test/app/integrations?provider=bamboohr';
  const callTool = vi.fn(async (_name, { action }) => result({ providers,
    ...(action === 'connectHris' && { handoff: { provider: 'bamboohr' }, url }),
    ...(action === 'syncHris' && { page: directory }),
  }));
  const view = mount(setup('hrms-setup'), { callTool });
  try {
    view.choose(2);
    const content = view.by('hris-content');
    await vi.waitFor(() => expect(content.firstElementChild?.className).toBe('hris-connected'));
    expect(content.firstElementChild.textContent).toMatch(/Zoho PeopleConnectedLast sync/);
    expect(content.querySelector('.hris-available h3').textContent).toBe('Available integrations');
    const rows = content.querySelectorAll('.hris-available li');
    expect(rows[0].textContent).toBe('BambooHRConnect');
    expect(rows[1].textContent).toContain('disconnected');
    rows[0].querySelector('button').click();
    await vi.waitFor(() => expect(content.querySelector('.hris-handoff a')?.href).toBe(url));
    const [verify] = content.querySelectorAll('.hris-handoff button');
    verify.click();
    await vi.waitFor(() => expect(content.querySelector('.hris-handoff')).toBeNull());
    content.querySelector('.hris-sync').click();
    await vi.waitFor(() => expect(view.by('recipients').hidden).toBe(false));
    expect(callTool.mock.calls.map(([, args]) => [args.action, args.provider])).toEqual([
      ['hris', undefined], ['connectHris', 'bamboohr'], ['checkHris', undefined], ['syncHris', 'zoho-people'],
    ]);
  } finally { await view.window.happyDOM.abort(); }
});

it('opens all methods on a new card even if the host supplies old spreadsheet UI state', async () => {
  const view = mount(setup('fresh'));
  try {
    view.expectChooser();
    view.choose(1);
    expect(view.by('import').hidden).toBe(false);
    expect(view.by('spreadsheet-entry').hidden).toBe(false);
    expect(view.by('spreadsheet-review').hidden).toBe(true);
    expect(view.by('spreadsheet-submit').disabled).toBe(true);
    view.switchMethod('import');
    view.expectChooser();
    const reopened = mount(setup('another-conversation'));
    try { reopened.expectChooser(); }
    finally { await reopened.window.happyDOM.abort(); }
    expect(view.callTool).not.toHaveBeenCalled();
    expect(view.uploadFile).not.toHaveBeenCalled();
  } finally { await view.window.happyDOM.abort(); }
});

it('preserves resumed recipients across methods and only reads HRMS status when requested', async () => {
  const view = mount(setup('resumed', [employee.id]));
  try {
    view.expectChooser();
    expect(view.by('method-selection-count').textContent).toBe('1 selected');
    view.choose(1);
    await Promise.resolve();
    view.switchMethod('import');
    view.choose(2);
    await vi.waitFor(() => expect(view.by('hris-content').textContent).toContain('No HRMS providers'));
    view.switchMethod('hrms');
    view.choose(3);
    await Promise.resolve();
    view.switchMethod('manual');
    view.choose(0);
    expect(view.by('employees').querySelector('input').checked).toBe(true);
    expect(view.by('count').textContent).toBe('1 selected');
    expect(view.callTool).toHaveBeenCalledExactlyOnceWith('campaigns_points_setup_action', {
      setupId: 'resumed', action: 'hris',
    });
    expect(view.uploadFile).not.toHaveBeenCalled();
  } finally { await view.window.happyDOM.abort(); }
});

it('clears the old panels and selection when a new setup replaces an older sent campaign', async () => {
  const view = mount({ ...setup('old', [employee.id]), sendStarted: true, sendReview: {
    confirmationId: 'old-confirmation', preview: { name: 'Old campaign', recipientCount: 1, totalBudget: 500,
      recipientIdentities: [], walletImpact: { unallocatedBefore: 1000, unallocatedAfter: 500 } },
  } });
  try {
    expect(view.by('review').hidden).toBe(false);
    const fresh = setup('new');
    view.window.dispatchEvent(new view.window.CustomEvent('openai:set_globals', {
      detail: { globals: { toolOutput: { setupId: fresh.setupId }, toolResponseMetadata: { setup: fresh } } },
    }));
    view.expectChooser();
    expect(view.by('send-preview').textContent).toBe('');
    view.choose(0);
    expect(view.by('employees').querySelector('input').checked).toBe(false);
    expect(view.callTool).not.toHaveBeenCalled();
  } finally { await view.window.happyDOM.abort(); }
});
