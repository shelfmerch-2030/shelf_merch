import { mcpCardStyles, mcpCardTypographyScript } from './mcpCardStyles.js';

export const MCP_RESULT_CARD_URI = 'ui://shelfmerch/workspace-result-v3.html';
export const MCP_RESULT_CARD_LEGACY_URIS = [
  'ui://shelfmerch/workspace-result-v1.html', 'ui://shelfmerch/workspace-result-v2.html',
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

export function registerWorkspaceResultTool(server, name, spec, handler) {
  if (!PRESENTED_TOOLS.test(name) || spec._meta?.ui || spec._meta?.['openai/outputTemplate']) {
    return server.registerTool(name, spec, handler);
  }
  return server.registerTool(name, {
    ...spec,
    _meta: { ...spec._meta, ui: { resourceUri: MCP_RESULT_CARD_URI }, 'openai/outputTemplate': MCP_RESULT_CARD_URI },
  }, async (...args) => {
    const result = await handler(...args);
    const card = workspaceResultCard(spec.title, result);
    return card ? { ...result, _meta: { ...result._meta, workspaceResultCard: card } } : result;
  });
}

function startWorkspaceResultCard() {
  const main = document.querySelector('main');
  function add(parent, tag, text, className) {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    parent.append(element);
    return element;
  }
  function render(meta) {
    const card = meta?.workspaceResultCard;
    if (!card || !Array.isArray(card.sections)) return;
    main.replaceChildren();
    add(main, 'h1', card.title, 'sm-title').id = 'result-title';
    for (const item of card.sections) {
      const section = add(main, 'section', '', 'result-section sm-section');
      if (item.hero) {
        add(section, 'div', item.hero.label, 'sm-muted');
        add(section, 'strong', item.hero.value, 'sm-value');
      }
      if (item.status) {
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
    }
    if (card.note) add(main, 'p', card.note, 'sm-muted');
    main.hidden = false;
    window.openai?.notifyIntrinsicHeight?.(Math.ceil(main.getBoundingClientRect().height));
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
    if (event.data.method === 'ui/notifications/tool-result') render(event.data.params?._meta);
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
.result-section .sm-status{text-transform:capitalize}
.result-card p{margin:0}
</style><body class="sm-widget"><main class="sm-card result-card" aria-labelledby="result-title" hidden></main>
<script>${mcpCardTypographyScript}(${startWorkspaceResultCard.toString()})();</script></body></html>`,
  }] };
}
