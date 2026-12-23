import { startAllocation, allocationStyles } from './budgetAllocationApp.js';
import { mcpCardStyles, mcpCardTypographyScript } from './mcpCardStyles.js';

export const MCP_RESULT_CARD_URI = 'ui://shelfmerch/workspace-result-v8.html';
export const MCP_RESULT_CARD_LEGACY_URIS = [
  'ui://shelfmerch/workspace-result-v1.html', 'ui://shelfmerch/workspace-result-v2.html',
  'ui://shelfmerch/workspace-result-v3.html', 'ui://shelfmerch/workspace-result-v4.html', 'ui://shelfmerch/workspace-result-v5.html',
  'ui://shelfmerch/workspace-result-v6.html', 'ui://shelfmerch/workspace-result-v7.html',
];
export const MCP_RESULT_CARD_MIME = 'text/html;profile=mcp-app';

// Checkout, upload, and in-card steps own their presentation and must not open a second card.
const PRESENTED_TOOLS = /^(?:wallet_list_(?:balances|transactions)|wallets_(?:prepare|execute)_setup|points_summary|gifts_search|budget_(?:prepare|execute)_allocation|entities_(?:list|(?:prepare|execute)_(?:setup|assign_manager))|orders_(?:search|get)|employees_(?:search|get|(?:prepare|execute)_(?:create|update))|shops_(?:list|get|get_categories|(?:prepare|execute)_(?:create|update|publish|categories_update|catalog_update|collection_draft|collection_publish))|campaigns_(?:search|get|(?:prepare|execute)_(?:points_draft|credit_allocation|launch|merchandise_draft|merchandise_launch)))$/;

const fields = [
  ['walletName', 'Wallet'], ['campaignName', 'Campaign'], ['shopName', 'Store'],
  ['name', 'Name'], ['title', 'Name'], ['status', 'Status'], ['fundingApprovalStatus', 'Finance approval'],
  ['fundingMethod', 'Payment method'], ['docType', 'Document type'], ['docNumber', 'Reference number'],
  ['fundingPending', 'Funding pending'], ['financeApprovalRequired', 'Finance approval required'],
  ['documentReady', 'Document verified'], ['documentAttached', 'Document attached'],
  ['amount', 'Amount', true], ['requestedAmount', 'Requested amount', true],
  ['totalBudget', 'Total budget', true], ['totalAmount', 'Total amount', true], ['netChange', 'Net change', true],
  ['balance', 'Current wallet balance', true], ['currentBalance', 'Current wallet balance', true],
  ['allocatedAmount', 'Allocated budget', true], ['unallocatedAmount', 'Available budget', true],
  ['availableAfter', 'Available balance', true], ['balanceAfter', 'Balance after transaction', true],
  ['recipientCount', 'Recipients'], ['productCount', 'Products'], ['orderCount', 'Orders'],
  ['categoryCount', 'Categories'], ['currency', 'Currency'], ['departmentName', 'Department'],
  ['managerName', 'Manager'], ['fullName', 'Employee'], ['orderNumber', 'Order number'],
  ['type', 'Type'], ['createdAt', 'Date'], ['before', 'Before'], ['after', 'After'],
  ['beforeAllocated', 'Previously allocated', true], ['afterAllocated', 'New allocation', true],
  ['beforeUnspent', 'Previously available', true], ['afterUnspent', 'New available budget', true],
  ['unspentAmount', 'Unspent budget', true], ['spentAmount', 'Spent budget', true],
  ['remainingAmount', 'Remaining budget', true], ['expectedUsers', 'Expected users'],
  ['quantity', 'Quantity'], ['unitPriceInr', 'Unit price', true],
  ['invoiceNumber', 'Invoice'], ['trackingNumber', 'Tracking number'],
  ['points', 'Points'], ['credits', 'Credits'], ['creditsPerRecipient', 'Credits per recipient'],
];

function displayValue(value, money, currency) {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number' && Number.isFinite(value)) {
    const options = money && /^[A-Z]{3}$/.test(currency)
      ? { style: 'currency', currency, minimumFractionDigits: 0 } : {};
    return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en', options).format(value);
  }
  if (typeof value !== 'string' || !value.trim()) return '';
  if (value === 'po_upload') return 'Purchase Order';
  if (value === 'online') return 'Online Payment';
  return value.slice(0, 180);
}

function projectSection(record, inheritedCurrency = 'INR') {
  const currency = typeof record.currency === 'string' ? record.currency : inheritedCurrency;
  const heroKey = ['amount', 'requestedAmount', 'totalBudget', 'totalAmount', 'balance', 'currentBalance', 'netChange'].find(key => Number.isFinite(record[key]));
  const hero = heroKey && fields.find(([key]) => key === heroKey);
  const statusKey = record.fundingApprovalStatus ? 'fundingApprovalStatus' : 'status';
  const status = typeof record[statusKey] === 'string' ? record[statusKey] : undefined;
  const rows = [];
  const seen = new Set();
  for (const [key, label, money] of fields) {
    if (key === heroKey || key === statusKey || seen.has(label)) continue;
    const value = displayValue(record[key], money, currency);
    if (value) {
      rows.push({ label, value });
      seen.add(label);
    }
  }
  if (record.amountBreakdown && Number.isFinite(record.amountBreakdown.total)) {
    rows.push({ label: 'Order total', value: displayValue(record.amountBreakdown.total, true, 'INR') });
  }
  return {
    ...(hero ? { hero: { label: hero[1], value: displayValue(record[heroKey], true, currency) } } : {}),
    ...(status ? { status: status.replaceAll('_', ' '), statusLabel: statusKey === 'fundingApprovalStatus' ? 'Finance approval' : 'Status',
      tone: status === 'approved' ? 'approved' : undefined } : {}),
    rows,
  };
}

function departmentMoney(value) {
  return displayValue(Number(value) || 0, true, 'INR');
}

function departmentSection(department) {
  const rows = [
    { label: 'Allocated budget', value: departmentMoney(department.allocatedAmount) },
    { label: 'Spent budget', value: departmentMoney(department.spentAmount) },
    { label: 'Remaining budget', value: departmentMoney(department.remainingAmount) },
    { label: 'Expected users', value: displayValue(Number(department.expectedUsers) || 0, false, 'INR') },
  ];
  const manager = department.manager?.assigned && department.manager?.name
    ? department.manager.name
    : department.manager?.invitePending ? 'Invite pending' : '';
  if (manager) rows.push({ label: 'Manager', value: manager });
  return {
    kind: 'department',
    name: department.name || 'Department',
    walletName: department.walletName || '',
    rows,
  };
}

function previewDepartmentSection(department) {
  const rows = [{ label: 'Budget', value: departmentMoney(department.budget) }];
  if (department.managerName) rows.push({ label: 'Manager', value: department.managerName });
  if (Number.isFinite(Number(department.expectedUsers))) {
    rows.push({ label: 'Expected users', value: displayValue(Number(department.expectedUsers), false, 'INR') });
  }
  return {
    kind: 'department',
    name: department.name || 'Department',
    rows,
  };
}

function setupDepartmentSection(department) {
  const rows = [
    { label: 'Allocated budget', value: departmentMoney(department.allocatedAmount ?? department.budget) },
    { label: 'Remaining budget', value: departmentMoney(department.remainingAmount ?? department.budget) },
  ];
  if (department.managerName) rows.push({ label: 'Manager', value: department.managerName });
  else if (department.invitePending) rows.push({ label: 'Manager', value: 'Invite pending' });
  return {
    kind: 'department',
    name: department.name || 'Department',
    rows,
  };
}

export function entitiesSetupCard(_title, result) {
  const output = result?.structuredContent;
  if (result?.isError || !output) return undefined;
  const preview = output.preview && typeof output.preview === 'object' ? output.preview : null;
  if (preview) {
    const departments = Array.isArray(preview.departments) ? preview.departments : [];
    return {
      title: 'Review departments',
      subtitle: preview.fundingPending
        ? 'Funding is pending. Confirm in chat to save these departments.'
        : 'Confirm in chat to save these departments.',
      icon: 'departments',
      sections: [
        {
          hero: { label: 'Wallet balance after setup', value: departmentMoney(preview.after?.balance) },
          rows: [
            { label: 'Allocated budget', value: departmentMoney(preview.after?.allocatedAmount) },
            { label: 'Available budget', value: departmentMoney(preview.after?.unallocatedAmount) },
          ],
        },
        ...departments.slice(0, 25).map(previewDepartmentSection),
      ],
    };
  }
  const departments = Array.isArray(output.departments) ? output.departments : [];
  return {
    title: 'Departments saved',
    subtitle: 'Saved successfully',
    icon: 'departments',
    tone: 'success',
    sections: [
      {
        hero: { label: 'Current wallet balance', value: departmentMoney(output.balance) },
        rows: [
          { label: 'Allocated budget', value: departmentMoney(output.allocatedAmount) },
          { label: 'Available budget', value: departmentMoney(output.unallocatedAmount) },
        ],
      },
      ...departments.slice(0, 25).map(setupDepartmentSection),
    ],
  };
}

export function entitiesListCard(_title, result) {
  const output = result?.structuredContent;
  if (result?.isError || !output) return undefined;
  const departments = Array.isArray(output.departments) ? output.departments.filter(item => item && typeof item === 'object') : [];
  const count = departments.length;
  return {
    title: 'Departments',
    subtitle: count
      ? `${count} department${count === 1 ? '' : 's'}`
      : 'No departments are visible for this account.',
    icon: 'departments',
    sections: departments.slice(0, 25).map(departmentSection),
  };
}

export function workspaceResultCard(title, result) {
  const output = result?.structuredContent;
  if (result?.isError || !output) return undefined;
  const root = output.preview && typeof output.preview === 'object' ? output.preview : output;
  const collections = ['items', 'departments', 'changes', 'allocations', 'orders', 'campaigns', 'shops', 'employees', 'categories', 'gifts'];
  const details = ['wallet', 'employee', 'order', 'campaign', 'shop', 'department'];
  const sections = [projectSection(root)];
  for (const key of details) {
    if (root[key] && typeof root[key] === 'object') sections.push(projectSection(root[key], root.currency));
  }
  for (const key of collections) {
    if (!Array.isArray(root[key])) continue;
    for (const item of root[key].slice(0, 25)) {
      if (item && typeof item === 'object') sections.push(projectSection(item, root.currency));
    }
  }
  const populated = sections.filter(section => section.hero || section.status || section.rows.length);
  return { title, sections: populated,
    ...(output.preview ? { note: 'Review the details before confirming in chat.' }
      : !populated.length ? { note: output.availability === 'not_configured' && output.message
        ? output.message : 'See the conversation for details.' } : {}) };
}

export function registerWorkspaceResultTool(server, name, spec, handler, project = workspaceResultCard) {
  if (!PRESENTED_TOOLS.test(name) || spec._meta?.ui || spec._meta?.['openai/outputTemplate']) {
    return server.registerTool(name, spec, handler);
  }
  return server.registerTool(name, {
    ...spec,
    _meta: { ...spec._meta, ui: { resourceUri: MCP_RESULT_CARD_URI }, 'openai/outputTemplate': MCP_RESULT_CARD_URI },
  }, async (...args) => {
    const result = await handler(...args);
    if (result?.isError || !result?.structuredContent) return result;
    const card = project(spec.title, result, args[1]);
    return card ? { ...result, _meta: { ...result._meta, workspaceResultCard: card } } : result;
  });
}

function startWorkspaceResultCard(startAllocation) {
  const main = document.querySelector('main');
  function add(parent, tag, text, className) {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    parent.append(element);
    return element;
  }
  let nextId = 2;
  let allocating = false;
  function resize() {
    const height = Math.ceil(main.getBoundingClientRect().height);
    window.openai?.notifyIntrinsicHeight?.(height);
    window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height } }, '*');
  }
  async function hostRequest(method, params, direct) {
    const id = nextId++;
    let timer;
    let receive;
    try {
      const request = direct ? direct() : new Promise((resolve, reject) => {
        receive = event => {
          if (event.source !== window.parent || event.data?.jsonrpc !== '2.0' || event.data.id !== id || event.data.method) return;
          if (event.data.error) reject(new Error('Message rejected'));
          else resolve(event.data.result);
        };
        window.addEventListener('message', receive);
        window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
      });
      const result = await Promise.race([request, new Promise((_, reject) => {
        timer = setTimeout(reject, method === 'tools/call' ? 45000 : 15000);
      })]);
      return result;
    } finally {
      clearTimeout(timer);
      if (receive) window.removeEventListener('message', receive);
    }
  }
  async function call(name, args) {
    const bridge = window.openai;
    let result = await hostRequest('tools/call', { name, arguments: args },
      bridge?.callTool && (() => bridge.callTool(name, args)));
    while (result && !result._meta && !result.isError && (result.mcp_tool_result || result.call_tool_result || result.result)) {
      result = result.mcp_tool_result ?? result.call_tool_result ?? result.result;
    }
    return result;
  }
  function walletHeader(section, item) {
    const header = add(section, 'div', '', 'wallet-line');
    add(header, 'h2', item.wallet.name, 'wallet-name');
    add(header, 'span', item.status, 'sm-status').dataset.tone = item.tone || '';
    add(section, 'div', item.hero.label, 'sm-muted');
    add(section, 'strong', item.hero.value, 'sm-value');
    const bar = add(section, 'div', '', 'wallet-bar');
    bar.setAttribute('aria-hidden', 'true');
    const { allocated, available } = item.wallet;
    add(bar, 'span', '', 'allocated').style.width = allocated + '%';
    add(bar, 'span', '', 'available').style.width = available + '%';
    const labels = add(section, 'div', '', 'wallet-line sm-muted');
    const percent = n => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n) + '%';
    add(labels, 'span', percent(allocated) + ' allocated');
    add(labels, 'span', percent(available) + ' available');
  }
  function walletActions(section, actions, meta) {
    const group = add(section, 'div', '', 'wallet-actions');
    const feedback = add(section, 'p', '', 'sm-muted');
    feedback.setAttribute('role', 'status');
    for (const action of actions) {
      const button = add(group, 'button', action.label, 'sm-primary');
      button.type = 'button';
      button.addEventListener('click', async () => {
        if (action.kind === 'allocate') {
          allocating = true;
          startAllocation({ main, add, walletHeader, walletId: action.walletId, call, resize,
            back: () => { allocating = false; render(meta); } });
          return;
        }
        for (const control of group.children) control.disabled = true;
        feedback.textContent = 'Opening in chat...';
        try {
          const { prompt } = action;
          const result = await hostRequest('ui/message', { role: 'user', content: [{ type: 'text', text: prompt }] },
            window.openai?.sendFollowUpMessage && (() => window.openai.sendFollowUpMessage({ prompt })));
          if (result?.isError || result === false) throw new Error('Message rejected');
          feedback.textContent = 'Continue in chat.';
        } catch {
          feedback.textContent = 'Could not confirm delivery. Check the chat or try again.';
        } finally {
          for (const control of group.children) control.disabled = false;
          resize();
        }
      });
    }
  }
  function render(meta) {
    const card = meta?.workspaceResultCard;
    if (!card || !Array.isArray(card.sections)) return;
    main.replaceChildren();
    if (card.icon) {
      const success = card.tone === 'success';
      const heading = add(main, 'header', '', success ? 'card-heading is-success' : 'card-heading');
      const icon = add(heading, 'span', '', 'heading-icon');
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = success
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 10.5l3.5 3.5 7.5-8"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2"/><circle cx="9.5" cy="7" r="3"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a3 3 0 0 1 0 5.75"/></svg>';
      const copy = add(heading, 'div', '', 'heading-copy');
      add(copy, 'h1', card.title, 'sm-title').id = 'result-title';
      if (card.subtitle) {
        const subtitle = add(copy, 'p', card.subtitle, success ? 'heading-sub positive' : 'heading-sub');
        subtitle.id = 'result-subtitle';
      }
    } else {
      add(main, 'h1', card.title, 'sm-title').id = 'result-title';
    }
    for (const item of card.sections) {
      const section = add(main, 'section', '', 'result-section sm-section');
      if (item.kind === 'department') {
        section.classList.add('department');
        add(section, 'h2', item.name, 'department-name');
        if (item.walletName) add(section, 'p', item.walletName, 'sm-muted department-wallet');
      } else if (item.wallet) {
        section.classList.add('wallet');
        walletHeader(section, item);
      } else if (item.hero) {
        add(section, 'div', item.hero.label, 'sm-muted');
        add(section, 'strong', item.hero.value, 'sm-value');
      }
      if (!item.wallet && item.status) {
        const badge = add(section, 'span', item.status, 'sm-status');
        badge.dataset.tone = item.tone || '';
        badge.setAttribute('aria-label', item.statusLabel + ': ' + item.status);
      }
      if (item.rows.length) {
        const list = add(section, 'dl', '', 'sm-rows');
        for (const row of item.rows) {
          add(list, 'dt', row.label);
          add(list, 'dd', row.value);
        }
      }
      if (item.wallet?.actions.length) walletActions(section, item.wallet.actions, meta);
    }
    if (card.note) add(main, 'p', card.note, 'sm-muted');
    main.hidden = false;
    resize();
  }
  function applyTheme(theme) {
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  }
  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.data?.jsonrpc !== '2.0') return;
    if (event.data.id === 1) {
      applyTheme(event.data.result?.hostContext?.theme);
      window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized' }, '*');
    }
    if (event.data.method === 'ui/notifications/host-context-changed') applyTheme(event.data.params?.theme);
    if (!allocating && event.data.method === 'ui/notifications/tool-result') render(event.data.params?._meta);
  });
  applyTheme(window.openai?.theme);
  render(window.openai?.toolResponseMetadata);
  window.parent.postMessage({ jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {
    protocolVersion: '2026-01-26', appInfo: { name: 'shelfmerch-workspace-result', version: '1.0.0' },
    appCapabilities: { availableDisplayModes: ['inline'] },
  } }, '*');
}

export function readWorkspaceResultCard(uri = MCP_RESULT_CARD_URI) {
  return { contents: [{
    uri,
    mimeType: MCP_RESULT_CARD_MIME,
    _meta: { ui: { prefersBorder: false } },
    text: `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>${mcpCardStyles}
.result-card,.result-section{display:grid;gap:12px}
.card-heading{display:grid;grid-template-columns:44px minmax(0,1fr);gap:12px;align-items:center;margin:0;padding-bottom:14px;border-bottom:1px solid var(--sm-border)}
.card-heading.is-success{padding-bottom:0;border-bottom:0}
.card-heading .heading-icon{display:grid;place-items:center;width:44px;height:44px;border-radius:12px;background:var(--sm-field);border:1px solid var(--sm-border);color:var(--sm-text)}
.card-heading.is-success .heading-icon{border-radius:999px;border:0;background:#16c656;color:#0b0b0b}
.card-heading svg{display:block;width:20px;height:20px}
.card-heading .heading-copy{min-width:0}
.card-heading .sm-title{font-size:17px;font-weight:700;letter-spacing:-.015em}
.card-heading .heading-sub{margin:2px 0 0;font-size:13.5px;line-height:1.4;color:var(--sm-muted)}
.card-heading .heading-sub.positive{color:var(--sm-success);font-weight:650}
.department{gap:8px}
.department-name{margin:0;font-size:16px;font-weight:700;letter-spacing:-.015em}
.department-wallet{margin:0}
.department .sm-rows{margin-top:4px}
.result-section .sm-status{text-transform:capitalize}
.result-card p{margin:0}
.result-card[hidden],.wallet p:empty{display:none}
.wallet{gap:8px;min-width:0;overflow-wrap:anywhere}
.wallet-line,.wallet-actions{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}
.wallet .sm-status[data-tone="funded"]{color:var(--sm-success);background:light-dark(#e5f4eb,#19372a)}
.wallet .sm-status[data-tone="pending"]{color:light-dark(#794500,#ffda8b);background:light-dark(#fff0cf,#493414)}
.wallet-name{margin:0;font-size:16px}
.wallet .sm-value{color:var(--sm-success);font-size:clamp(28px,6vw,44px);letter-spacing:-.03em}
.wallet-bar{display:flex;height:10px;background:var(--sm-border);border-radius:99px;overflow:hidden}
.wallet-bar .allocated{background:light-dark(#526689,#a8bbdf)}
.wallet-bar .available{background:light-dark(#11864b,#37c57b)}
.wallet .sm-rows{grid-template-columns:minmax(0,1.5fr) minmax(0,1fr);margin-top:6px;border-top:1px solid var(--sm-border);padding-block:12px}
.wallet-actions button.sm-primary{cursor:pointer;flex:1 1 auto;width:auto;font-size:13px;min-height:42px}
.wallet-actions button.sm-primary:not(:first-child){background:var(--sm-field);border-color:var(--sm-border);color:var(--sm-text)}
.wallet-actions button:enabled:hover{filter:brightness(.9)}
@media(max-width:520px){.wallet-actions button.sm-primary{flex-basis:100%}}
${allocationStyles}
</style><body class="sm-widget"><main class="sm-card result-card" aria-labelledby="result-title" hidden></main>
<script>${mcpCardTypographyScript}(${startWorkspaceResultCard.toString()})(${startAllocation.toString()});</script></body></html>`,
  }] };
}
