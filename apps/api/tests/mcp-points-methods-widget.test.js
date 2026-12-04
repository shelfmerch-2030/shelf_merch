import { Window } from 'happy-dom';
import { expect, it, vi } from 'vitest';
import { readPointsSetupApp } from '../src/modules/mcp/pointsSetupApp.js';

const employee = { id: 'employee', name: 'Test employee' };
const directory = { items: [employee], pagination: { page: 1, totalPages: 1, total: 1 } };
const setup = (setupId, recipientIds = []) => ({
  setupId, recipientIds, name: 'Campaign', shopId: 'shop', page: directory,
  shops: [{ id: 'shop', name: 'Shop', currencyMode: 'points', activeProductCount: 1 }],
});
const methods = ['Select Existing Employees', 'Upload Excel / CSV', 'Import from HRMS', 'Add Employees Manually'];

function mount(data) {
  const window = new Window({ url: 'https://widget.example.test' });
  Object.defineProperty(window, 'parent', { value: { postMessage() {} } });
  const callTool = vi.fn(async () => ({ _meta: { setupResult: { providers: [] } } }));
  const uploadFile = vi.fn();
  window.openai = { toolResponseMetadata: { setup: data }, widgetState: { method: 'import' }, callTool, uploadFile };
  window.document.write(readPointsSetupApp().contents[0].text);
  window.eval(window.document.querySelector('script').textContent);
  const by = id => window.document.getElementById(id);
  const choose = index => by('options').querySelectorAll('button')[index].click();
  const switchMethod = id => by(id).querySelector('[data-onboarding-back]').click();
  function expectChooser() {
    expect(by('onboarding').hidden).toBe(false);
    const options = [...by('options').querySelectorAll('button')];
    expect(options).toHaveLength(methods.length);
    methods.forEach((name, index) => expect(options[index].textContent).toContain(name));
    for (const panel of ['recipients', 'manual', 'import', 'hrms']) expect(by(panel).hidden).toBe(true);
  }
  return { window, by, choose, switchMethod, expectChooser, callTool, uploadFile };
}

it('opens all methods on a new card even if the host supplies old spreadsheet UI state', async () => {
  const view = mount(setup('fresh'));
  try {
    view.expectChooser();
    view.choose(1);
    expect(view.by('import').hidden).toBe(false);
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
    expect(view.by('allocation').hidden).toBe(false);
    const fresh = setup('new');
    view.window.dispatchEvent(new view.window.CustomEvent('openai:set_globals', {
      detail: { globals: { toolOutput: { setupId: fresh.setupId }, toolResponseMetadata: { setup: fresh } } },
    }));
    view.expectChooser();
    expect(view.by('allocation').hidden).toBe(true);
    expect(view.by('send-preview').textContent).toBe('');
    view.choose(0);
    expect(view.by('employees').querySelector('input').checked).toBe(false);
    expect(view.callTool).not.toHaveBeenCalled();
  } finally { await view.window.happyDOM.abort(); }
});
