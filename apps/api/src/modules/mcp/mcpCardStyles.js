export const mcpCardStyles = `
:root {
  color-scheme: light dark;
  --sm-card: light-dark(#fafafa, #212121);
  --sm-field: light-dark(#fff, #272727);
  --sm-border: light-dark(#d8d8d8, #424242);
  --sm-text: light-dark(#171717, #f0f0f0);
  --sm-muted: light-dark(#555, #c9c9c9);
  --sm-action: light-dark(#202020, #ededed);
  --sm-action-text: light-dark(#fff, #171717);
  --sm-success: light-dark(#08713b, #5ce49a);
  --sm-padding: clamp(14px, 3vw, 20px);
  --sm-font: var(--font-sans, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif);
}
:root[data-theme="light"] { color-scheme: light; }
:root[data-theme="dark"] { color-scheme: dark; }
body.sm-widget {
  margin: 0;
  color: var(--sm-text);
  background: transparent;
  font-family: var(--sm-font);
  font-size: 14px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}
.sm-widget :is(button, input, select, textarea, h1, h2, h3, h4, p, small, strong, label, summary, a, dt, dd, li, span) {
  font-family: inherit;
}
.sm-card, .sm-catalog #cards { box-sizing: border-box; min-width: 0; color: var(--sm-text); background: var(--sm-card); border: 1px solid var(--sm-border); border-radius: 16px; padding: var(--sm-padding); }
.sm-title { margin: 0; font-size: 18px; line-height: 1.3; font-weight: 650; overflow-wrap: anywhere; }
.sm-value { display: block; margin: 0; font-size: clamp(21px, 5vw, 26px); font-weight: 700; line-height: 1.25; font-variant-numeric: tabular-nums; }
.sm-muted { color: var(--sm-muted); font-size: 13px; }
.sm-section { border-block-start: 1px solid var(--sm-border); padding-block-start: 14px; }
.sm-rows { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr); gap: 10px 16px; margin: 0; }
.sm-rows :is(dt,dd) { overflow-wrap: anywhere; }
.sm-rows dt { color: var(--sm-muted); }
.sm-rows dd { margin: 0; text-align: end; font-weight: 600; font-variant-numeric: tabular-nums; }
.sm-card :is(.sm-primary,button.sm-primary,a.sm-primary) { box-sizing: border-box; width: 100%; min-height: 38px; border: 1px solid transparent; border-radius: 999px; padding: 7px 14px; background: var(--sm-action); color: var(--sm-action-text); font: inherit; font-weight: 650; text-align: center; }
.sm-primary:disabled { cursor: default; opacity: .56; }
.sm-card :is(button,a,input,select):focus-visible { outline: 2px solid var(--sm-text); outline-offset: 2px; }
.sm-status { display: inline-block; width: fit-content; border-radius: 999px; padding: 2px 9px; background: var(--sm-field); color: var(--sm-text); font-size: 13px; font-weight: 600; }
.sm-status[data-tone="approved"] { color: var(--sm-success); background: light-dark(#e5f4eb, #19372a); }
`;

function installMcpCardTypography() {
  function applyHostStyles(styles) {
    const variables = styles?.variables;
    if (variables && typeof variables === 'object') {
      for (const [key, value] of Object.entries(variables)) {
        if (typeof key === 'string' && key.startsWith('--') && typeof value === 'string') {
          document.documentElement.style.setProperty(key, value);
        }
      }
    }
    if (typeof styles?.css?.fonts === 'string') {
      let fontStyle = document.getElementById('__mcp-host-fonts');
      if (!fontStyle) {
        fontStyle = document.createElement('style');
        fontStyle.id = '__mcp-host-fonts';
        document.head.append(fontStyle);
      }
      fontStyle.textContent = styles.css.fonts;
    }
  }
  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.data?.jsonrpc !== '2.0') return;
    const { method, params, result } = event.data;
    const context = method === 'ui/notifications/host-context-changed' ? params : result?.hostContext;
    if (context?.styles) applyHostStyles(context.styles);
  });
}

export const mcpCardTypographyScript = `(${installMcpCardTypography.toString()})();`;

export const mcpCatalogLayout = `
.sm-catalog #cards:not([hidden]) { padding: var(--sm-padding); }
.sm-catalog .toolbar { gap: 12px; padding: 0 0 14px; border-block-end: 1px solid var(--sm-border); }
.sm-catalog .detail > .back { margin-block: 0 10px; }
.sm-catalog :is(.row,.kit-product) { padding: 13px 0; border-color: var(--sm-border); }
.sm-catalog :is(.row,.kit-product):last-of-type { border-bottom: 0; }
.sm-catalog :is(.row h2,.kit-product h2,h1) { font-weight: 650; }
.sm-catalog .price { font-size: 16px; font-variant-numeric: tabular-nums; }
.sm-catalog :is(.chip,.more,.back,.search input,.colors button) { border-color: var(--sm-border); background: var(--sm-field); color: var(--sm-text); }
.sm-catalog :is(.chip[aria-pressed="true"],.colors button[aria-pressed="true"]) { background: var(--sm-action); color: var(--sm-action-text); }
.sm-catalog :is(.details,.external,.linkish) { color: var(--sm-text); }
.sm-catalog :is(.meta-line,.stock,.swatches,.hint,.note,.information,.section-title) { color: var(--sm-muted); }
`;
