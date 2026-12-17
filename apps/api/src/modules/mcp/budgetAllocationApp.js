// Serialized into the workspace resource. Keep all state inside this card instance.
export function startAllocation({ main, add, walletHeader, walletId, call, back, resize }) {
  const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
  const format = amount => money.format(amount);
  let wallet;
  let panel;
  let status;
  let busy = false;
  let draft;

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
    status = add(main, 'p', '', 'sm-muted');
    status.setAttribute('role', 'status');
  }

  function row(list, label, value) {
    add(list, 'dt', label);
    return add(list, 'dd', value);
  }

  async function request(step, args, done) {
    if (busy) return;
    busy = true;
    const controls = [...main.querySelectorAll('input,select,button')].filter(el => !el.disabled);
    controls.forEach(el => { el.disabled = true; });
    status.textContent = step === 'confirm' ? 'Confirming allocation…' : 'Loading…';
    resize();
    try {
      const result = await call('budget_card_' + step, { walletId, ...args });
      const failure = result?._meta?.allocationError;
      if (failure?.refresh) {
        show('Allocate Department Budget');
        add(panel, 'p', failure.message);
        button(panel, 'Refresh budget', load);
        button(panel, 'Back to overview', back, true);
      } else if (result?.isError || !result?._meta?.allocation) {
        throw new Error();
      } else {
        done(result._meta.allocation);
      }
    } catch {
      status.textContent = step === 'confirm'
        ? 'Could not verify this allocation. Retry this same confirmation or check transaction history before starting another.'
        : 'Could not load these details. Check your access and try again.';
      if (step === 'confirm') panel.querySelector('.allocation-back')?.remove();
    } finally {
      busy = false;
      controls.forEach(el => { el.disabled = false; });
      resize();
    }
  }

  function load() {
    request('open', {}, data => {
      wallet = data;
      form();
    });
  }

  function form() {
    show('Allocate Department Budget', wallet, 'Preview');
    const { departments, unallocatedAmount } = wallet;
    if (!departments.length || unallocatedAmount <= 0) {
      add(panel, 'p', departments.length ? 'No budget is available to allocate.' : 'No eligible departments for this wallet. Create a department separately to allocate budget.');
      button(panel, 'Back to overview', back, true);
      return;
    }

    add(panel, 'label', 'Select department', 'sm-section').htmlFor = 'department';
    const search = add(panel, 'input');
    search.type = 'search';
    search.placeholder = 'Search departments';
    search.setAttribute('aria-label', search.placeholder);
    const select = add(panel, 'select');
    select.id = 'department';
    const current = add(panel, 'div', '', 'sm-muted');
    add(panel, 'label', 'Allocation amount (₹)').htmlFor = 'amount';
    const input = add(panel, 'input');
    input.id = 'amount';
    input.inputMode = 'decimal';
    input.placeholder = '0.00';
    const list = add(panel, 'dl', '', 'sm-rows');
    const remaining = row(list, 'Remaining available', format(unallocatedAmount));
    add(panel, 'p', 'No funds are allocated until you confirm.', 'allocation-note sm-muted');
    const review = button(panel, 'Review allocation', () => {
      const department = departments[select.value];
      if (!department || !validate()) return;
      const args = { entityId: department.entityId, amount: Number(input.value) };
      draft = args;
      request('review', args, data => preview(data, args));
    });
    button(panel, 'Back to overview', back, true);

    function validate() {
      const department = departments[select.value];
      current.textContent = department ? 'Current department allocation ' + format(department.allocatedAmount) : '';
      const amount = Number(input.value);
      const valid = /^\d+(?:\.\d{1,2})?$/.test(input.value) && amount > 0 && amount <= unallocatedAmount;
      status.textContent = !input.value || valid ? '' : amount > unallocatedAmount
        ? 'Amount exceeds the available budget.' : 'Enter a positive amount with up to two decimal places.';
      input.setAttribute('aria-invalid', String(Boolean(status.textContent)));
      remaining.textContent = valid ? format(unallocatedAmount - amount) : input.value ? '—' : format(unallocatedAmount);
      review.disabled = !valid || !department;
      resize();
      return valid;
    }
    function filter() {
      select.replaceChildren();
      const placeholder = add(select, 'option', 'Choose a department');
      placeholder.value = '';
      departments.forEach((department, index) => {
        if (department.name.toLowerCase().includes(search.value.trim().toLowerCase())) {
          add(select, 'option', department.name).value = String(index);
        }
      });
      if (select.options.length === 1) placeholder.textContent = 'No matching departments';
      select.value = '';
      validate();
    }
    search.addEventListener('input', filter);
    select.addEventListener('change', validate);
    input.addEventListener('input', validate);
    filter();
    if (draft) {
      const index = departments.findIndex(item => item.entityId === draft.entityId);
      if (index >= 0) {
        select.value = String(index);
        input.value = String(draft.amount);
        validate();
      }
    }
  }

  function preview({ preview, confirmationId }, args) {
    const department = preview.departments[0];
    if (preview.walletId !== walletId || department.entityId !== args.entityId ||
        department.amount !== args.amount || !confirmationId) throw new Error();
    wallet.walletName = preview.walletName;
    show('Review Allocation', preview.before, 'Review');
    const list = add(panel, 'dl', '', 'sm-rows');
    row(list, 'Department', department.name);
    row(list, 'Requested allocation', format(department.amount));
    row(list, 'Available before', format(preview.before.unallocatedAmount));
    row(list, 'Remaining available', format(preview.after.unallocatedAmount));
    if (preview.notifications?.length) add(panel, 'p', 'The department manager will be notified.', 'sm-muted');
    button(panel, 'Confirm allocation', () => request('confirm', { ...args, confirmationId }, success));
    button(panel, 'Edit allocation', load, true);
  }

  function success(result) {
    show('Budget allocated', result, 'Allocated');
    const list = add(panel, 'dl', '', 'sm-rows');
    row(list, 'Department', result.departments[0].name);
    row(list, 'Amount added', format(result.netChange));
    row(list, 'Department allocation', format(result.departments[0].allocatedAmount));
    status.textContent = 'Allocation confirmed.';
  }

  show('Allocate Department Budget');
  button(panel, 'Try again', load);
  button(panel, 'Back to overview', back, true);
  load();
}

export const allocationStyles = `
.allocation{grid-template-columns:minmax(0,1fr)}
.allocation :is(select,input,button){width:100%;box-sizing:border-box;min-height:44px;font:inherit;color:var(--sm-text)}
.allocation :is(select,input),.allocation-note{border-radius:12px;border:1px solid var(--sm-border);padding:10px 12px;background:var(--sm-field)}
.allocation input#amount,.allocation label{font-weight:600}
.allocation .sm-rows dd:last-child{color:var(--sm-success)}
.allocation button{cursor:pointer}
.allocation-back{background:transparent;border:0}
.allocation input[aria-invalid=true]{border-color:light-dark(#a53326,#ff9387)}
.allocation :empty.sm-muted,.allocation + p:empty{display:none}
`;
