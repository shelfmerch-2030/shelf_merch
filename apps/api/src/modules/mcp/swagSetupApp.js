import { CATALOG_PRODUCT_CARD_MIME } from './catalogProductCard.js';
import { mcpCardStyles, mcpCardTypographyScript } from './mcpCardStyles.js';

export const SWAG_SETUP_URI = 'ui://shelfmerch/swag-setup-v2.html';
export const SWAG_SETUP_LEGACY_URIS = ['ui://shelfmerch/swag-setup-v1.html'];
export const SWAG_CATEGORIES_URI = 'ui://shelfmerch/swag-categories-v5.html';
export const PREVIOUS_SWAG_CATEGORIES_URI = 'ui://shelfmerch/swag-categories-v3.html';
export const SWAG_CATEGORIES_LEGACY_URIS = [
  'ui://shelfmerch/swag-categories-v4.html',
  'ui://shelfmerch/swag-categories-v3.html',
  'ui://shelfmerch/swag-categories-v2.html',
  'ui://shelfmerch/swag-categories-v1.html',
];

function startSwagSetupCard(step) {
  const by = id => document.getElementById(id);
  const form = by('setup');
  const status = by('status');
  const retry = by('retry');
  const selected = new Set();
  const pending = new Map();
  let current;
  let ordinal = 0;
  let busy = false;
  let uncertain = false;
  let sentReference;
  let handoffFailed = false;
  let handoffJustSent = false;

  function notify(method, params) {
    window.parent.postMessage({ jsonrpc: '2.0', method, params }, '*');
  }

  function withTimeout(promise, timeout) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('ShelfMerch did not respond.')), timeout);
    })]).finally(() => clearTimeout(timer));
  }

  function rpc(method, params, timeout = 15_000) {
    const id = ++ordinal;
    const response = new Promise((resolve, reject) => {
      pending.set(id, data => data.error ? reject(new Error('ChatGPT could not complete the request.')) : resolve(data.result));
      window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
    });
    return withTimeout(response, timeout).finally(() => pending.delete(id));
  }

  function unwrap(result) {
    while (result && !result.content && !result._meta && !result.isError && (result.mcp_tool_result || result.call_tool_result || result.result)) {
      result = result.mcp_tool_result ?? result.call_tool_result ?? result.result;
    }
    return result;
  }

  async function action(name, input) {
    const args = { reference: current.reference, cardId: current.card.id, revision: current.card.revision, action: name, input };
    const bridge = window.openai;
    const result = unwrap(await (typeof bridge?.callTool === 'function'
      ? withTimeout(bridge.callTool('collections_swag_card_action', args), 15_000)
      : rpc('tools/call', { name: 'collections_swag_card_action', arguments: args })));
    if (result?.isError || !result?._meta?.swagResult) {
      throw new Error(result?._meta?.swagError?.message || result?.content?.[0]?.text || 'ShelfMerch could not verify this step.');
    }
    return result._meta.swagResult;
  }

  function renderControls() {
    const complete = Boolean(current?.card.completed);
    form.hidden = !current || complete;
    const allowed = current?.card.allowedActions.includes(step === 'name' ? 'setName' : 'setCategories');
    by('fields').disabled = busy || uncertain || !allowed;
    by('continue').disabled = by('fields').disabled || (step === 'name' ? !by('name').value.trim() : !selected.size);
    const next = current?.nextCard;
    if (step === 'categories' && complete) {
      const showRecovery = uncertain || handoffFailed || (Boolean(next) && !handoffJustSent);
      retry.hidden = !showRecovery;
      retry.textContent = uncertain ? 'Check status' : 'Open next step';
    } else {
      retry.hidden = !uncertain && (!complete || !next);
      retry.textContent = uncertain ? 'Check status' : sentReference && next?.reference === sentReference ? 'Check next step' : 'Open next step';
    }
    retry.disabled = busy;
  }

  function show(state, initialize = false) {
    current = state;
    const complete = state.card.completed;
    const cardRoot = document.querySelector('.sm-card');
    if (complete && step === 'categories' && !state.card.superseded) {
      cardRoot?.classList.add('sm-compact');
      by('title').textContent = '✓ Categories selected';
      by('summary').replaceChildren();
      by('summary').hidden = true;
    } else if (complete) {
      cardRoot?.classList.remove('sm-compact');
      by('title').textContent = state.card.superseded
        ? (step === 'name' ? 'Setup continued in another card' : 'Category selection continued in another card')
        : 'Collection setup complete';
      const rows = Object.entries(state.card.summary).flatMap(([label, value]) => {
        const term = document.createElement('dt');
        const detail = document.createElement('dd');
        term.textContent = label;
        detail.textContent = value;
        return [term, detail];
      });
      by('summary').replaceChildren(...rows);
      by('summary').hidden = false;
    } else if (initialize && step === 'name') {
      by('name').value = state.state.name || '';
    } else if (initialize) {
      by('collection').textContent = state.state.name;
      const categories = by('categories');
      if (!categories.children.length) renderCategories(categories, state.state.catalogCategoryTree || []);
      if (!categories.children.length) status.textContent = 'No catalog categories are available.';
      else if (status.textContent === 'No catalog categories are available.') status.textContent = '';
    }
    renderControls();
  }

  function unwrapDepartmentChildren(node) {
    const children = Array.isArray(node.children) ? node.children : [];
    if (children.length === 1
      && String(children[0].name || '').trim().toLowerCase() === String(node.name || '').trim().toLowerCase()) {
      return Array.isArray(children[0].children) ? children[0].children : [];
    }
    return children;
  }

  function categoryCheckbox(id, name) {
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = id;
    checkbox.checked = selected.has(id);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked && selected.size === 8) {
        checkbox.checked = false;
        status.textContent = 'Choose up to 8 categories.';
        return;
      }
      if (checkbox.checked) selected.add(id);
      else selected.delete(id);
      status.textContent = '';
      by('count').textContent = selected.size + ' selected';
      renderControls();
    });
    label.append(checkbox, document.createTextNode(name));
    return label;
  }

  function renderCategoryItem(node, nested = false) {
    const { id, name, children = [] } = node;
    const branch = document.createElement('div');
    branch.className = nested ? 'category-branch' : 'category-card';
    const row = document.createElement('div');
    row.className = 'category-row';
    row.append(categoryCheckbox(id, name));
    branch.append(row);
    if (children.length) {
      const expand = document.createElement('button');
      expand.type = 'button';
      expand.className = 'category-expand';
      const childList = document.createElement('div');
      childList.className = 'category-children';
      childList.id = 'category-children-' + id;
      childList.hidden = true;
      expand.setAttribute('aria-controls', childList.id);
      expand.setAttribute('aria-expanded', 'false');
      expand.setAttribute('aria-label', 'Expand ' + name);
      expand.addEventListener('click', () => {
        const opening = childList.hidden;
        if (opening && !childList.children.length) {
          for (const child of children) childList.append(renderCategoryItem(child, true));
        }
        childList.hidden = !opening;
        expand.setAttribute('aria-expanded', String(opening));
        expand.setAttribute('aria-label', (opening ? 'Collapse ' : 'Expand ') + name);
      });
      row.append(expand);
      branch.append(childList);
    }
    return branch;
  }

  function renderCategories(container, nodes) {
    const list = Array.isArray(nodes) ? nodes : [];
    const grouped = list.filter(node => unwrapDepartmentChildren(node).length > 0);
    const leaves = list.filter(node => unwrapDepartmentChildren(node).length === 0);
    for (const root of grouped) {
      const section = document.createElement('section');
      section.className = 'category-department';
      section.setAttribute('aria-label', root.name);
      const heading = document.createElement('div');
      heading.className = 'department-header';
      heading.append(categoryCheckbox(root.id, root.name));
      const grid = document.createElement('div');
      grid.className = 'category-grid';
      for (const child of unwrapDepartmentChildren(root)) {
        grid.append(renderCategoryItem(child, false));
      }
      section.append(heading, grid);
      container.append(section);
    }
    if (leaves.length) {
      const grid = document.createElement('div');
      grid.className = 'category-grid';
      for (const leaf of leaves) grid.append(renderCategoryItem(leaf, false));
      container.append(grid);
    }
  }

  async function followUp() {
    const next = current.nextCard;
    if (!next || !['categories', 'products'].includes(next.step) || next.reference === sentReference && sentReference) return;
    if (!next.reference) throw new Error('The next step needs a fresh link. Select Open next step.');
    const prompt = next.step === 'categories' ? 'Continue to category selection.' : 'Show products for my selected categories.';
    try {
      const context = await rpc('ui/update-model-context', { structuredContent: { swagCollection: {
        reference: current.reference, cardReference: next.reference, step: next.step,
        collectionName: current.state.name, setupSaved: current.state.setupSaved,
      } } }, 5000);
      if (context?.isError) throw new Error('ChatGPT could not receive the saved step.');
    } catch (error) {
      if (next.step !== 'categories') throw error;
      // Category selection can recover the authenticated user's saved workflow.
    }
    const bridge = window.openai;
    const result = typeof bridge?.sendFollowUpMessage === 'function'
      ? await withTimeout(bridge.sendFollowUpMessage({ prompt, scrollToBottom: true }), 8000)
      : await rpc('ui/message', { role: 'user', content: [{ type: 'text', text: prompt }] }, 8000);
    if (result?.isError) throw new Error('ChatGPT could not open the next step.');
    sentReference = next.reference;
    handoffFailed = false;
    handoffJustSent = true;
    try { bridge?.setWidgetState?.({ ...bridge.widgetState, swagHandoff: { cardId: current.card.id, reference: sentReference } }); } catch { /* The server claims each next card once. */ }
    status.textContent = step === 'categories' ? '' : 'Next step requested.';
  }

  async function handoff() {
    try { await followUp(); }
    catch {
      handoffFailed = true;
      handoffJustSent = false;
      status.textContent = step === 'categories'
        ? 'Categories saved. Select Open next step to try again.'
        : 'This step is saved. Select Open next step to try again.';
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || uncertain || by('continue').disabled) return;
    busy = true;
    renderControls();
    status.textContent = 'Saving…';
    try {
      const saved = step === 'name' ? await action('setName', { name: by('name').value.trim() })
        : await action('setCategories', { categories: [...selected] });
      show(saved);
      status.textContent = saved.state.lastError || '';
      if (saved.card.completed) await handoff();
    } catch (error) {
      try {
        show(await action('status'));
        status.textContent = current.card.completed ? '' : error.message;
        if (current.card.completed) await handoff();
      } catch {
        uncertain = true;
        status.textContent = 'ShelfMerch could not check whether this step was saved.';
      }
    } finally {
      busy = false;
      renderControls();
    }
  });

  retry.addEventListener('click', async () => {
    if (busy || !current) return;
    busy = true;
    renderControls();
    try {
      const checkingSent = !uncertain && sentReference && current.nextCard?.reference === sentReference;
      const saved = await action(uncertain || checkingSent ? 'status' : 'renewHandoff');
      uncertain = false;
      show(saved, true);
      status.textContent = '';
      if (checkingSent && saved.nextCard) {
        sentReference = undefined;
        status.textContent = 'ChatGPT has not opened the next card yet. You can request it again.';
      } else if (saved.card.completed && saved.nextCard) await handoff();
      else if (saved.card.completed) status.textContent = step === 'name' && !saved.card.superseded
        ? 'If the category picker is missing, ask ChatGPT to reopen it.' : 'Use the latest card in this conversation.';
    } catch { status.textContent = 'ShelfMerch could not check the saved step. Try again.'; }
    finally { busy = false; renderControls(); }
  });

  async function boot(result) {
    const data = unwrap(result);
    const swag = data?._meta?.swag || data?.swag;
    if (!swag || swag.card.step !== step || current) return;
    current = swag;
    busy = true;
    const cached = window.openai?.widgetState?.swagHandoff;
    if (cached?.cardId === swag.card.id) sentReference = cached.reference;
    try { show(await action('status'), true); }
    catch {
      uncertain = true;
      show(swag, true);
      status.textContent = 'Check the saved step before continuing.';
    }
    finally { busy = false; renderControls(); }
  }

  function theme(context) {
    const value = context?.theme || window.openai?.theme;
    if (value === 'light' || value === 'dark') document.documentElement.dataset.theme = value;
  }

  by('name')?.addEventListener('input', renderControls);
  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.data?.jsonrpc !== '2.0') return;
    const { id, method, params } = event.data;
    if (pending.has(id)) pending.get(id)(event.data);
    else if (method === 'ui/notifications/tool-result') void boot(params);
    else if (method === 'ui/notifications/host-context-changed') theme(params);
  });
  window.addEventListener('openai:set_globals', event => void boot(event.detail?.globals?.toolResponseMetadata));
  rpc('ui/initialize', { protocolVersion: '2026-01-26', appInfo: { name: 'shelfmerch-swag-' + step, version: '1.0.0' }, appCapabilities: {} })
    .then(result => { theme(result?.hostContext); notify('ui/notifications/initialized'); }).catch(() => {});
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => notify('ui/notifications/size-changed', {
    height: Math.ceil(document.body.getBoundingClientRect().height), width: document.documentElement.clientWidth,
  })).observe(document.body);
  theme();
  void boot(window.openai?.toolResponseMetadata);
}

export function swagSetupAppHtml(step) {
  const setup = step === 'name';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>${mcpCardStyles}
.sm-card{display:grid;gap:14px} [hidden]{display:none!important} form,fieldset{display:grid;gap:12px;margin:0} fieldset{border:0;padding:0;min-width:0}
label{display:flex;align-items:center;gap:8px} input[type=text]{box-sizing:border-box;width:100%;border:1px solid var(--sm-border);border-radius:12px;background:var(--sm-field);color:var(--sm-text);font:inherit;padding:8px 12px}
#categories{display:grid;gap:12px} .category-department{display:grid;gap:8px}
.department-header{display:flex;align-items:center} .department-header label{font-size:13px;font-weight:650;color:var(--sm-text);padding:2px 0;cursor:pointer}
.category-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr));gap:8px;align-items:start}
.category-card{display:grid;border:1px solid var(--sm-border);border-radius:10px;background:var(--sm-field)}
.category-row{display:flex;align-items:center;justify-content:space-between;gap:4px;min-width:0}
.category-row label{flex:1;min-width:0;padding:7px 9px;font-size:13px;overflow-wrap:anywhere;cursor:pointer}
.category-expand{flex:none;width:30px;height:30px;margin-inline-end:3px;border:0;border-radius:6px;background:transparent;color:var(--sm-muted);cursor:pointer}
.category-expand:hover{color:var(--sm-text)} .category-expand::before{content:'›';display:inline-block;font-size:18px;line-height:1} .category-expand[aria-expanded=true]::before{transform:rotate(90deg)}
.category-children{display:grid;gap:4px;margin:0 8px 8px 12px;padding:6px 0 0 8px;border-top:1px solid var(--sm-border);border-inline-start:1px solid var(--sm-border)}
.category-branch .category-row label{padding:4px 6px;font-size:12.5px}
input[type=checkbox]{accent-color:var(--sm-text);margin:0} p{margin:0} #status:empty{display:none} #retry{justify-self:start;border:1px solid var(--sm-border);background:var(--sm-field);color:var(--sm-text);border-radius:999px;padding:5px 12px}
.sm-card.sm-compact{gap:6px;padding:10px 14px} .sm-card.sm-compact .sm-title{font-size:14px;font-weight:600}
</style></head><body class="sm-widget"><main class="sm-card"><h1 id="title" class="sm-title">${setup ? 'Set up a swag collection' : 'Select categories'}</h1>
<form id="setup" class="sm-section" hidden><fieldset id="fields" disabled>${setup
    ? '<label for="name">Collection name</label><input id="name" type="text" maxlength="160" required>'
    : '<p id="collection" class="sm-muted"></p><p class="sm-muted">Selecting a category includes its subcategories.</p><div id="categories" role="group" aria-label="Product categories"></div><p id="count" class="sm-muted" aria-live="polite">0 selected</p>'}
<button id="continue" class="sm-primary" type="submit" disabled>Continue</button></fieldset></form>
<dl id="summary" class="sm-rows sm-section" hidden></dl><p id="status" class="sm-muted" role="status"></p><button id="retry" type="button" hidden>Open next step</button>
</main><script>${mcpCardTypographyScript}(${startSwagSetupCard.toString()})(${JSON.stringify(step)});</script></body></html>`;
}

export function readSwagSetupApp(uri) {
  const setup = uri === SWAG_SETUP_URI || SWAG_SETUP_LEGACY_URIS.includes(uri);
  return { contents: [{ uri, mimeType: CATALOG_PRODUCT_CARD_MIME, text: swagSetupAppHtml(setup ? 'name' : 'categories'),
    _meta: { ui: { prefersBorder: false }, 'openai/ui': { availableDisplayModes: ['inline'], preferredDisplayMode: 'inline' } },
  }] };
}
