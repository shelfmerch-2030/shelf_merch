// Serialized into the workspace resource. Keep all state inside this card instance.
export function startAllocation({ main, add, walletHeader, walletId, call, back, resize }) {
  const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
  const format = amount => money.format(amount);
  let wallet;
  let panel;
  let status;
  let busy = false;
  let drafts = [];
  let reviewTimer;
  const selected = () => drafts.filter(d => d.selected);
  const completed = [];
  const title = 'Allocate Department Budget';

  function button(parent, label, handler, secondary = false) {
    const control = add(parent, 'button', label, secondary ? 'allocation-back' : 'sm-primary');
    control.type = 'button';
    control.addEventListener('click', handler);
    return control;
  }

  function show(title, funds, phase) {
    main.replaceChildren();
    add(main, 'h1', title, 'sm-title').id = 'result-title';
    panel = add(main, 'section', '', 'result-section sm-section wallet allocation');
    if (funds) {
      const percent = n => funds.balance > 0 ? Math.max(0, Math.min(100, n / funds.balance * 100)) : 0;
      walletHeader(panel, {
        wallet: { name: wallet.walletName, allocated: percent(funds.allocatedAmount), available: percent(funds.unallocatedAmount) },
        hero: { label: 'Available organisation budget', value: format(funds.unallocatedAmount) },
        status: phase, tone: phase === 'Allocated' ? 'funded' : '',
      });
      add(panel, 'div', 'Currently allocated ' + format(funds.allocatedAmount), 'sm-muted');
    }
    if (completed.length) add(panel, 'p', 'Saved · ' + completed.join(' · '), 'sm-muted');
    status = add(main, 'p', '', 'sm-muted');
    status.setAttribute('role', 'status');
  }

  function row(list, label, value) {
    add(list, 'dt', label);
    return add(list, 'dd', value);
  }

  async function request(step, args, done, saving = false) {
    if (busy) return;
    busy = true;
    const controls = [...main.querySelectorAll('input,select,button')].filter(el => !el.disabled);
    controls.forEach(el => { el.disabled = true; });
    status.textContent = saving ? 'Saving…' : 'Loading…';
    resize();
    try {
      const result = await call('budget_card_' + step, { walletId, ...args });
      const failure = result?._meta?.allocationError;
      if (failure?.refresh) {
        show(title);
        add(panel, 'p', failure.message);
        button(panel, 'Refresh budget', load);
        button(panel, 'Cancel', close, true);
      } else if (failure && !saving) {
        status.textContent = failure.message;
      } else if (result?.isError || !result?._meta?.allocation) {
        throw new Error();
      } else {
        done(result._meta.allocation);
      }
    } catch {
      status.textContent = saving
        ? 'Could not verify the result. Retry this confirmation or check the saved changes before starting again.'
        : 'Could not load these details. Check your access and try again.';
      if (saving) panel.querySelectorAll('.allocation-back').forEach(el => el.remove());
    } finally {
      busy = false;
      controls.forEach(el => { el.disabled = false; });
      resize();
    }
  }

  function close() {
    if (!completed.length) return back();
    show('Saved changes', wallet, 'Saved');
    status.textContent = 'No further changes will be made.';
    resize();
  }

  function load() {
    request('open', {}, data => {
      const first = !wallet;
      wallet = data;
      const previous = drafts;
      drafts = data.departments.map(dept => {
        const old = previous.find(d => d.entityId === dept.entityId);
        return { ...old, ...dept, assign: !dept.manager?.assigned && old?.assign };
      });
      if (wallet.canManage) drafts.push(...previous.filter(d => d.fresh));
      if (first && drafts.length === 1 && drafts[0].manager?.assigned) {
        drafts[0].selected = true;
      }
      setup();
    });
  }

  function field(parent, label, object, key, type = 'text', limit = 100) {
    const wrapper = add(parent, 'label', label, 'allocation-field');
    const input = add(wrapper, 'input');
    input.type = type;
    input.maxLength = limit;
    input.value = object[key] ?? '';
    input.addEventListener('input', () => {
      object[key] = input.value;
      scheduleReview();
    });
    return input;
  }

  function toggle(parent, label, object, key, change) {
    const wrapper = add(parent, 'label', '', 'allocation-choice');
    const input = add(wrapper, 'input');
    input.type = 'checkbox';
    input.checked = Boolean(object[key]);
    add(wrapper, 'span', label);
    input.addEventListener('change', () => {
      object[key] = input.checked;
      change?.();
    });
    return wrapper;
  }

  function fail(message) {
    status.textContent = message;
    resize();
  }

  function needsManagers() {
    return wallet.canManage && selected().some(d => !d.manager?.assigned);
  }

  function managersReady() {
    if (!needsManagers()) return true;
    const names = new Set();
    for (const d of selected()) {
      const key = d.name.trim().toLowerCase();
      if (!key || names.has(key)) return false;
      names.add(key);
      if (d.fresh && (!/^\d+$/.test(d.expectedUsers) || Number(d.expectedUsers) > 1000000)) return false;
      if (!d.fresh && !d.assign) continue;
      if (d.manager?.assigned) continue;
      const m = d.contact;
      if (!m?.name?.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m.email?.trim() || '')) return false;
      if (m.mobile && !/^(?:\+?91)?\d{10}$/.test(m.mobile.replace(/[\s()-]/g, ''))) return false;
    }
    return true;
  }

  function amountsReady(lines = selected()) {
    if (!lines.length || lines.some(d => !d.amount)) return false;
    let sum = 0;
    for (const d of lines) {
      const n = Number(d.amount);
      if (!/^\d+(?:\.\d{1,2})?$/.test(d.amount || '') || !(n > 0)) return false;
      if (d.fresh && (!Number.isInteger(n) || n > 100000000)) return false;
      sum += Math.round(n * 100);
    }
    return sum <= Math.round(wallet.unallocatedAmount * 100);
  }

  function setupReady() {
    return selected().length > 0
      && selected().filter(d => d.fresh).length <= 20
      && managersReady()
      && amountsReady();
  }

  function scheduleReview() {
    clearTimeout(reviewTimer);
    if (busy || !setupReady()) return;
    reviewTimer = setTimeout(() => {
      if (!busy && setupReady()) openReview();
    }, 400);
  }

  function openReview() {
    const lines = selected();
    const fresh = lines.filter(d => d.fresh).map(d => ({
      name: d.name.trim(), expectedUsers: Number(d.expectedUsers), description: d.description || '',
      budget: Number(d.amount), manager: d.contact,
    }));
    const allocations = lines.filter(d => !d.fresh).map(d => ({
      entityId: d.entityId, amount: Number(d.amount), ...(d.assign ? { manager: d.contact } : {}),
    }));
    const manage = fresh.length || allocations.some(d => d.manager);
    request(manage ? 'plan' : 'batch', { allocations, ...(fresh.length ? { departments: fresh } : {}) }, preview);
  }

  function setup() {
    clearTimeout(reviewTimer);
    show(title, wallet, 'Departments');
    add(panel, 'h2', 'Select departments', 'wallet-name sm-section');
    if (drafts.length) {
      const search = add(panel, 'input');
      search.type = 'search';
      search.placeholder = 'Search departments';
      search.setAttribute('aria-label', search.placeholder);
      const list = add(panel, 'div', '', 'allocation-list');
      const choices = drafts.map(d => toggle(list,
        d.name + (d.fresh ? ' · New' : ' · ' + format(d.allocatedAmount)), d, 'selected', setup));
      const empty = add(panel, 'p', 'No matching departments', 'sm-muted');
      empty.hidden = true;
      search.addEventListener('input', () => {
        choices.forEach((el, i) => { el.hidden = !drafts[i].name.toLowerCase().includes(search.value.trim().toLowerCase()); });
        empty.hidden = choices.some(el => !el.hidden);
        resize();
      });
    } else {
      add(panel, 'p', wallet.canManage ? 'Add your first department to get started.'
        : 'No eligible departments. Department setup requires additional access.', 'sm-muted');
    }
    if (wallet.canManage) {
      const draft = { name: '' };
      const name = field(panel, 'New department', draft, 'name', 'text', 120);
      name.placeholder = 'Enter a name or choose a suggestion';
      name.addEventListener('input', () => { draft.name = name.value; });
      const options = add(panel, 'datalist');
      options.id = 'suggestions';
      name.setAttribute('list', options.id);
      for (const suggestion of wallet.suggestions || []) add(options, 'option', suggestion.name);
      button(panel, 'Add department', () => {
        const value = draft.name.trim();
        if (!value || drafts.some(d => d.name.toLowerCase() === value.toLowerCase())) {
          return fail('Enter a unique department name or select an existing department.');
        }
        drafts.push({ name: value, selected: true, fresh: true, expectedUsers: '10', assign: true });
        setup();
      }, true);
    }

    const lines = selected();
    if (needsManagers()) {
      add(panel, 'h2', 'Manager details', 'wallet-name sm-section');
      for (const d of lines) {
        const group = add(panel, 'div', '', 'allocation-group sm-section');
        add(group, 'h2', d.name, 'wallet-name');
        if (d.manager?.assigned) {
          add(group, 'p', d.manager.name || 'Manager assigned', 'sm-muted');
          continue;
        }
        if (d.fresh) {
          field(group, 'Department name', d, 'name', 'text', 120);
          field(group, 'Description (optional)', d, 'description', 'text', 2000);
          field(group, 'Expected users', d, 'expectedUsers').inputMode = 'numeric';
        } else toggle(group, 'Assign first manager', d, 'assign', setup);
        if (!d.assign && !d.fresh) continue;
        const m = d.contact ||= { sendInvite: true };
        field(group, 'Manager name', m, 'name');
        field(group, 'Work email', m, 'email', 'email', 254);
        field(group, 'Designation (optional)', m, 'role');
        field(group, 'Mobile (optional)', m, 'mobile', 'tel');
        toggle(group, 'Send invitation if needed', m, 'sendInvite');
      }
    }

    if (lines.length) {
      add(panel, 'h2', 'Allocation amounts', 'wallet-name sm-section');
      const inputs = lines.map(d => {
        const group = add(panel, 'div', '', 'allocation-group sm-section');
        const input = field(group, d.name + (d.fresh ? ' · Initial budget (₹)' : ' · Add budget (₹)'), d, 'amount');
        input.inputMode = 'decimal';
        input.placeholder = '0.00';
        if (!d.fresh) add(group, 'div', 'Current allocation ' + format(d.allocatedAmount), 'sm-muted');
        return input;
      });
      if (lines.length > 1) button(panel, 'Split evenly', () => {
        const share = Math.floor(wallet.unallocatedAmount / lines.length);
        inputs.forEach((input, i) => { lines[i].amount = input.value = String(share); });
        scheduleReview();
      }, true);
      const list = add(panel, 'dl', '', 'sm-rows');
      let sum = 0;
      for (const d of lines) sum += Math.round(Number(d.amount || 0) * 100);
      const over = sum > Math.round(wallet.unallocatedAmount * 100);
      row(list, 'Total allocation', format(sum / 100));
      row(list, 'Remaining available', over ? '—' : format(wallet.unallocatedAmount - sum / 100));
      add(panel, 'p', 'Nothing is saved until you confirm. Review opens when the amounts are valid.', 'allocation-note sm-muted');
      if (over) status.textContent = 'Total exceeds the available budget.';
    }

    button(panel, completed.length ? 'Finish with saved changes' : 'Cancel', close, true);
    resize();
    scheduleReview();
  }

  function preview({ rows, total, before, after, next, steps }) {
    show('Review Allocation', wallet, 'Review');
    for (const item of rows) {
      const group = add(panel, 'div', '', 'allocation-group sm-section');
      const line = add(group, 'div', '', 'wallet-line');
      add(line, 'strong', item.name + (item.fresh ? ' · New' : ''));
      add(line, 'strong', format(item.amount));
      add(group, 'span', item.manager ? 'Manager · ' + item.manager : 'No manager assigned', 'sm-muted');
      if (item.email) add(group, 'span', item.email, 'sm-muted');
      if (item.fresh && item.expectedUsers != null) add(group, 'span', item.expectedUsers + ' expected users', 'sm-muted');
      if (item.invitation) {
        const note = item.invitation === 'link_existing' ? 'Link existing manager'
          : item.invitation === 'assign_without_invite' ? 'Assign without email' : 'Send manager invitation';
        add(group, 'span', note, 'sm-muted');
      }
    }
    const list = add(panel, 'dl', '', 'sm-rows');
    row(list, 'Available before', format(before));
    row(list, 'Total allocation', format(total));
    row(list, 'Remaining available', format(after));
    const { step, input, confirmationId } = next;
    if (steps > 1 && step === 'setup') {
      row(list, 'Saving now', format(input.departments.reduce((sum, d) => sum + d.budget, 0)));
    }
    const label = step === 'setup' ? 'Create and fund new departments'
      : step === 'assign' ? 'Assign manager for ' + next.name : 'Confirm allocation';
    if (steps > 1) add(panel, 'p',
      'Only the action below will be saved now. Review the remaining changes separately. Saved changes cannot be cancelled.',
      'allocation-note sm-muted');
    button(panel, label, () => request(step, { ...input, confirmationId }, result => {
      if (step === 'setup') {
        completed.push(...result.departments.map(d => d.name + ' ' + format(d.allocatedAmount)));
        drafts = drafts.filter(d => !d.fresh || !d.selected);
      } else if (step === 'assign') {
        completed.push(next.name + ' manager assigned');
        const d = drafts.find(d => d.entityId === input.entityId);
        d.assign = false;
        d.manager = { assigned: true, name: result.managerName };
      } else completed.push(...rows.map(row => row.name + ' +' + format(row.amount)));

      if (steps === 1) {
        show('Budget allocated', result, 'Allocated');
        status.textContent = 'Allocation confirmed.';
        void acknowledgeAllocation(result);
        return;
      }
      if (step === 'setup') Object.assign(wallet, result);
      show('Changes saved', wallet, 'Saved');
      button(panel, 'Continue with remaining budgets', load);
      button(panel, 'Finish here', close, true);
    }, true));
    button(panel, 'Edit allocation', setup, true);
    button(panel, 'Cancel', close, true);
    resize();
  }

  async function acknowledgeAllocation(result) {
    const prompt = 'The department budget allocation is confirmed.';
    try {
      const bridge = window.openai;
      const response = typeof bridge?.sendFollowUpMessage === 'function'
        ? await bridge.sendFollowUpMessage({ prompt, scrollToBottom: true })
        : null;
      if (response?.isError) throw new Error('Host rejected follow-up.');
      if (!response) {
        window.parent.postMessage({
          jsonrpc: '2.0',
          method: 'ui/message',
          params: { role: 'user', content: [{ type: 'text', text: prompt }] },
        }, '*');
      }
    } catch {
      // The receipt stays visible even if chat follow-up is unavailable.
    }
    void result;
  }

  show(title);
  button(panel, 'Try again', load);
  button(panel, 'Back to overview', back, true);
  load();
}

export const allocationStyles = `
.allocation{grid-template-columns:minmax(0,1fr)}
.allocation :is(select,input,button){width:100%;box-sizing:border-box;min-height:44px;font:inherit;color:var(--sm-text)}
.allocation :is(select,input),.allocation-note{border-radius:12px;border:1px solid var(--sm-border);padding:10px 12px;background:var(--sm-field)}
.allocation-group,.allocation-field,.allocation-list{display:grid;gap:8px;min-width:0}
.allocation-choice:not([hidden]){display:flex;align-items:center;gap:10px;cursor:pointer}
.allocation .allocation-choice input{width:18px;min-height:18px;height:18px;flex:none;accent-color:var(--sm-success)}
.allocation-list{max-height:215px;overflow:auto}
.allocation-list .allocation-choice{background:var(--sm-field);border:1px solid var(--sm-border);border-radius:12px;padding:10px}
.allocation-choice:has(:checked){color:var(--sm-success)}
.allocation input,.allocation label{font-weight:600}
.allocation .sm-rows dd:last-child{color:var(--sm-success)}
.allocation button{cursor:pointer}
.allocation-back{background:transparent;border:0}
.allocation input[aria-invalid=true]{border-color:light-dark(#a53326,#ff9387)}
.allocation :empty.sm-muted,.allocation + p:empty{display:none}
`;
