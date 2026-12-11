import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { toast } from "sonner";
import { tenantPath } from "@/lib/workspaceSlug";
import { PageHeader } from "@/components/tenant/PageHeader";
import { useTenantAccess } from "@/hooks/useTenantAccess";
import {
  getPlaygroundSpec,
  listApiKeys,
  runPlaygroundRequest,
  type ApiKeyRow,
  type PlaygroundResult,
} from "@/services/developers-api";
import {
  curlSnippet,
  fillPath,
  idsIn,
  newIdempotencyKey,
  nodeSnippet,
  parseSpec,
  pythonSnippet,
  queryString,
  type Operation,
  type Param,
  type ParsedSpec,
} from "./playground-spec";
import "./api-playground.css";

const HISTORY_KEY = "shelfmerch.apiPlayground.history.v1";
const HISTORY_MAX = 30;

interface HistoryEntry {
  at: string;
  keyId: string;
  keyLabel: string;
  opId: string;
  url: string;
  pathValues: Record<string, string>;
  queryValues: Record<string, string>;
  bodyText: string;
  idempotencyKey: string;
  status: number | null;
  durationMs: number | null;
}

interface FormState {
  pathValues: Record<string, string>;
  queryValues: Record<string, string>;
  bodyText: string;
  idempotencyKey: string;
  file: File | null;
  /** POST /files: send a file or register a URL (JSON body). */
  fileMode: "file" | "json";
}

const READ = new Set(["GET"]);
const errorText = (e: unknown) => (e instanceof Error ? e.message : "Request failed");
const activeKey = (k: ApiKeyRow) => !k.revokedAt && (!k.expiresAt || new Date(k.expiresAt) > new Date());

function loadHistory(): HistoryEntry[] {
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.slice(0, HISTORY_MAX) : [];
  } catch {
    return [];
  }
}

function emptyForm(op: Operation): FormState {
  const queryValues: Record<string, string> = {};
  for (const p of op.queryParams) queryValues[p.name] = "";
  return {
    pathValues: Object.fromEntries(op.pathParams.map((p) => [p.name, ""])),
    queryValues,
    bodyText: op.jsonBody ? JSON.stringify(op.jsonBody.example ?? {}, null, 2) : "",
    idempotencyKey: op.idempotency || op.method === "POST" ? newIdempotencyKey() : "",
    file: null,
    fileMode: op.acceptsFile ? "file" : "json",
  };
}

function copy(text: string) {
  void navigator.clipboard?.writeText(text).then(
    () => toast.success("Copied"),
    () => toast.error("Copy failed — select and copy manually"),
  );
}

/** Minimal JSON syntax colouring as React nodes (no HTML injection). */
function JsonView({ value }: { value: unknown }) {
  const text = useMemo(() => JSON.stringify(value, null, 2) ?? "", [value]);
  const parts: ReactNode[] = [];
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    if (m[1]) {
      parts.push(<span key={i++} className={m[2] ? "pg-j-key" : "pg-j-str"}>{m[1]}</span>);
      if (m[2]) parts.push(m[2]);
    } else if (m[3]) parts.push(<span key={i++} className="pg-j-lit">{m[3]}</span>);
    else parts.push(<span key={i++} className="pg-j-num">{m[4]}</span>);
    last = re.lastIndex;
  }
  parts.push(text.slice(last));
  return <pre className="pg-code">{parts}</pre>;
}

function ParamInput({ param, value, onChange }: { param: Param; value: string; onChange: (v: string) => void }) {
  const id = `pg-${param.in}-${param.name}`;
  const hint = [param.schema.type, param.schema.format].filter(Boolean).join(" · ");
  const placeholder = param.schema.example != null ? String(param.schema.example) : param.schema.default != null ? `default ${String(param.schema.default)}` : "";
  return (
    <div className="pg-param">
      <label htmlFor={id} className="pg-param__label">
        <code>{param.name}</code>
        {param.required && <span className="pg-req">required</span>}
        {param.deprecated && <span className="pg-dep">deprecated</span>}
        {hint && <span className="pg-param__type">{hint}</span>}
      </label>
      {param.schema.enum ? (
        <select id={id} className="inp" value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{param.required ? "Choose…" : "(not set)"}</option>
          {param.schema.enum.map((v) => (
            <option key={v} value={v}>{v}</option>
          ))}
        </select>
      ) : (
        <input
          id={id}
          className="inp"
          value={value}
          placeholder={placeholder}
          type={param.schema.type === "integer" || param.schema.type === "number" ? "number" : "text"}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {param.description && <p className="pg-param__desc">{param.description}</p>}
    </div>
  );
}

/**
 * Settings → Developers → API playground. Calls the real public API with one of the workspace's keys —
 * the server signs each call, so no key secret ever reaches the browser. Test keys can do anything
 * (test orders are never produced or shipped); live keys are read-only here.
 */
export function ApiPlaygroundPage() {
  const { canWrite } = useTenantAccess();
  const allowed = canWrite("settings");
  const [searchParams, setSearchParams] = useSearchParams();

  const [spec, setSpec] = useState<ParsedSpec | null>(null);
  const [keys, setKeys] = useState<ApiKeyRow[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [keyId, setKeyId] = useState("");
  const [filter, setFilter] = useState("");
  const [opId, setOpId] = useState(searchParams.get("op") ?? "");
  const [forms, setForms] = useState<Record<string, FormState>>({});
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<PlaygroundResult | null>(null);
  const [resultOp, setResultOp] = useState<string>("");
  const [callError, setCallError] = useState("");
  const [tab, setTab] = useState<"body" | "headers">("body");
  const [snippetLang, setSnippetLang] = useState<"curl" | "node" | "python">("curl");
  const [history, setHistory] = useState<HistoryEntry[]>(loadHistory);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!allowed) return;
    Promise.all([getPlaygroundSpec(), listApiKeys()])
      .then(([rawSpec, keyRows]) => {
        const parsed = parseSpec(rawSpec);
        setSpec(parsed);
        const usable = keyRows.filter(activeKey);
        setKeys(usable);
        setKeyId((cur) => cur || (usable.find((k) => k.mode === "test") ?? usable[0])?.id || "");
        setOpId((cur) => (parsed.operations.some((o) => o.id === cur) ? cur : parsed.operations.find((o) => o.id === "GET /orders")?.id ?? parsed.operations[0]?.id ?? ""));
      })
      .catch((e) => setLoadError(errorText(e)));
  }, [allowed]);

  const op = spec?.operations.find((o) => o.id === opId) ?? null;
  const key = keys?.find((k) => k.id === keyId) ?? null;
  const form = op ? forms[op.id] ?? emptyForm(op) : null;

  useEffect(() => {
    if (op && !forms[op.id]) setForms((f) => ({ ...f, [op.id]: emptyForm(op) }));
  }, [op, forms]);

  const update = useCallback(
    (patch: Partial<FormState>) => {
      if (!op) return;
      setForms((f) => ({ ...f, [op.id]: { ...(f[op.id] ?? emptyForm(op)), ...patch } }));
    },
    [op],
  );

  const selectOp = (id: string) => {
    setOpId(id);
    setCallError("");
    const next = new URLSearchParams(searchParams);
    next.set("op", id);
    setSearchParams(next, { replace: true });
  };

  const groups = useMemo(() => {
    if (!spec) return [];
    const q = filter.trim().toLowerCase();
    return spec.tags
      .map((tag) => ({
        tag,
        ops: spec.operations.filter(
          (o) => o.tag === tag && (!q || `${o.method} ${o.path} ${o.summary}`.toLowerCase().includes(q)),
        ),
      }))
      .filter((g) => g.ops.length);
  }, [spec, filter]);

  // Derived request
  const filled = op && form ? fillPath(op.path, form.pathValues) : { path: "", missing: [] as string[] };
  const qs = op && form ? queryString(form.queryValues) : "";
  const sendsFile = Boolean(op?.acceptsFile && form?.fileMode === "file");
  const sendsJson = Boolean(op?.jsonBody && !READ.has(op.method) && !sendsFile);
  let parsedBody: unknown;
  let bodyError = "";
  if (sendsJson && form) {
    if (form.bodyText.trim()) {
      try {
        parsedBody = JSON.parse(form.bodyText);
      } catch (e) {
        bodyError = e instanceof Error ? e.message : "Invalid JSON";
      }
    } else if (op?.jsonBody?.required) bodyError = "This endpoint needs a JSON body";
  }
  const liveWrite = Boolean(key?.mode === "live" && op && !READ.has(op.method));
  const missingRequired = op && form ? op.queryParams.filter((p) => p.required && !form.queryValues[p.name]?.trim()).map((p) => p.name) : [];
  const blockers = [
    !key && !op?.isPublic ? "Choose an API key" : "",
    liveWrite ? "Live keys are read-only in the playground. Switch to a test key to create or change data." : "",
    filled.missing.length ? `Fill in ${filled.missing.join(", ")}` : "",
    missingRequired.length ? `Fill in ${missingRequired.join(", ")}` : "",
    bodyError ? `Body: ${bodyError}` : "",
    sendsFile && !form?.file ? "Choose a file to upload" : "",
    op?.idempotency === "required" && !form?.idempotencyKey.trim() ? "Idempotency-Key is required" : "",
  ].filter(Boolean);

  const fullUrl = spec && op ? `${spec.baseUrl}${filled.path}${qs}` : "";
  const snippetInput = op && form
    ? {
        method: op.method,
        url: fullUrl,
        body: sendsJson ? parsedBody : undefined,
        idempotencyKey: form.idempotencyKey.trim() || undefined,
        fileName: sendsFile ? form.file?.name ?? "artwork.png" : undefined,
        isPublic: op.isPublic,
      }
    : null;
  const snippet = snippetInput
    ? snippetLang === "curl"
      ? curlSnippet(snippetInput)
      : snippetLang === "node"
        ? nodeSnippet(snippetInput)
        : pythonSnippet(snippetInput)
    : "";

  const send = async () => {
    if (!op || !form || blockers.length || sending) return;
    // GET /status needs no key; any active key works for it, otherwise call it with the first one.
    const useKey = key ?? keys?.[0];
    if (!useKey) return;
    setSending(true);
    setCallError("");
    try {
      const res = await runPlaygroundRequest({
        apiKeyId: useKey.id,
        method: op.method,
        path: filled.path,
        query: Object.fromEntries(Object.entries(form.queryValues).filter(([, v]) => v.trim() !== "")),
        body: sendsJson ? parsedBody : undefined,
        idempotencyKey: op.method === "GET" ? undefined : form.idempotencyKey.trim() || undefined,
        file: sendsFile ? form.file ?? undefined : undefined,
      });
      setResult(res);
      setResultOp(op.id);
      setTab("body");
      const entry: HistoryEntry = {
        at: new Date().toISOString(),
        keyId: useKey.id,
        keyLabel: `${useKey.name} (${useKey.mode})`,
        opId: op.id,
        url: `${filled.path}${qs}`,
        pathValues: form.pathValues,
        queryValues: form.queryValues,
        bodyText: sendsJson ? form.bodyText : "",
        idempotencyKey: form.idempotencyKey,
        status: res.status,
        durationMs: res.durationMs,
      };
      setHistory((h) => {
        const next = [entry, ...h].slice(0, HISTORY_MAX);
        try {
          localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
        } catch {
          /* storage full or disabled — history is a convenience */
        }
        return next;
      });
    } catch (e) {
      setCallError(errorText(e));
    } finally {
      setSending(false);
    }
  };

  const restore = (h: HistoryEntry) => {
    const target = spec?.operations.find((o) => o.id === h.opId);
    if (!target) return;
    if (keys?.some((k) => k.id === h.keyId)) setKeyId(h.keyId);
    setForms((f) => ({
      ...f,
      [target.id]: {
        ...emptyForm(target),
        pathValues: h.pathValues,
        queryValues: { ...emptyForm(target).queryValues, ...h.queryValues },
        ...(h.bodyText ? { bodyText: h.bodyText } : {}),
        idempotencyKey: h.idempotencyKey,
      },
    }));
    selectOp(target.id);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void send();
    }
  };

  const onBodyKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      const el = e.currentTarget;
      const { selectionStart: s, selectionEnd: end, value } = el;
      update({ bodyText: `${value.slice(0, s)}  ${value.slice(end)}` });
      requestAnimationFrame(() => el.setSelectionRange(s + 2, s + 2));
    }
  };

  /** Fill the current operation's first empty path param with an id from the response. */
  const applyId = (id: string) => {
    if (!op || !form) return;
    const target = op.pathParams.find((p) => !form.pathValues[p.name]?.trim()) ?? op.pathParams[0];
    if (!target) {
      copy(id);
      return;
    }
    update({ pathValues: { ...form.pathValues, [target.name]: id } });
  };

  if (!allowed) {
    return (
      <div className="pg-page">
        <PageHeader title="API playground" />
        <p className="muted">Only workspace admins can use the API playground.</p>
      </div>
    );
  }

  const responseError = (result?.body as { error?: { code?: string; message?: string; param?: string; type?: string } } | undefined)?.error;
  const ids = result ? idsIn(result.body) : [];

  return (
    <div className="pg-page" onKeyDown={onKeyDown}>
      <PageHeader
        title="API playground"
        subtitle="Try every public API endpoint with your own keys. Calls are real: they go through authentication, scopes, validation, idempotency and rate limits, and appear in your request log."
        actions={
          <div className="row" style={{ gap: 8 }}>
            <Link className="btn btn-ghost btn-sm" to={tenantPath("/settings?tab=developers")}>Keys & webhooks</Link>
            <a className="btn btn-ghost btn-sm" href="/docs/api" target="_blank" rel="noreferrer">API docs</a>
          </div>
        }
      />

      {loadError && <p className="pg-alert pg-alert--error">{loadError}</p>}

      {keys && !keys.length ? (
        <div className="pg-empty">
          <p><b>You need an API key first.</b> Create a <b>test</b> key in Settings → Developers. Test orders are never printed, shipped or charged.</p>
          <Link className="btn btn-primary btn-sm" to={tenantPath("/settings?tab=developers")}>Create a test key</Link>
        </div>
      ) : !spec || !keys ? (
        !loadError && <p className="muted">Loading the API reference…</p>
      ) : (
        <div className="pg-layout">
          {/* Endpoint catalog */}
          <aside className="pg-nav" aria-label="Endpoints">
            <input className="inp pg-nav__search" placeholder="Search endpoints" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Search endpoints" />
            {groups.map((g) => (
              <div key={g.tag} className="pg-nav__group">
                <div className="pg-nav__tag">{g.tag}</div>
                {g.ops.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    className={`pg-nav__op${o.id === opId ? " on" : ""}`}
                    onClick={() => selectOp(o.id)}
                    title={o.summary}
                  >
                    <span className={`pg-method pg-method--${o.method.toLowerCase()}`}>{o.method}</span>
                    <span className="pg-nav__path">{o.path}</span>
                  </button>
                ))}
              </div>
            ))}
            {!groups.length && <p className="muted" style={{ padding: 8 }}>No endpoint matches.</p>}
            <div className="pg-nav__meta">API version {spec.version}</div>
          </aside>

          {/* Request builder */}
          <section className="pg-panel pg-request" aria-label="Request">
            <div className="pg-keybar">
              <label htmlFor="pg-key" className="pg-keybar__label">API key</label>
              <select id="pg-key" className="inp" value={keyId} onChange={(e) => setKeyId(e.target.value)}>
                {keys.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.name} — {k.mode} ({k.prefix}…)
                  </option>
                ))}
              </select>
              {key && (
                <span className={`pg-mode pg-mode--${key.mode}`}>
                  {key.mode === "test" ? "Test mode · safe to create data" : "Live mode · read-only here"}
                </span>
              )}
            </div>
            {key && (
              <p className="pg-scopes">
                Scopes: {key.scopes.map((s) => <code key={s}>{s}</code>)}
              </p>
            )}

            {op && form && (
              <>
                <div className="pg-op-head">
                  <h2>
                    {op.summary}
                    {op.deprecated && <span className="pg-dep">deprecated</span>}
                    {op.isPublic && <span className="pg-pub">no key needed</span>}
                  </h2>
                  <div className="pg-urlbar">
                    <span className={`pg-method pg-method--${op.method.toLowerCase()}`}>{op.method}</span>
                    <code className="pg-urlbar__url">{fullUrl}</code>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => copy(fullUrl)}>Copy URL</button>
                  </div>
                  {op.description && <p className="pg-op-desc">{op.description}</p>}
                </div>

                {op.pathParams.length > 0 && (
                  <fieldset className="pg-fieldset">
                    <legend>Path parameters</legend>
                    {op.pathParams.map((p) => (
                      <ParamInput key={p.name} param={p} value={form.pathValues[p.name] ?? ""} onChange={(v) => update({ pathValues: { ...form.pathValues, [p.name]: v } })} />
                    ))}
                  </fieldset>
                )}

                {op.queryParams.length > 0 && (
                  <fieldset className="pg-fieldset">
                    <legend>Query parameters</legend>
                    <div className="pg-grid">
                      {op.queryParams.map((p) => (
                        <ParamInput key={p.name} param={p} value={form.queryValues[p.name] ?? ""} onChange={(v) => update({ queryValues: { ...form.queryValues, [p.name]: v } })} />
                      ))}
                    </div>
                  </fieldset>
                )}

                {op.method !== "GET" && (op.idempotency || op.method === "POST") && (
                  <fieldset className="pg-fieldset">
                    <legend>
                      Idempotency-Key {op.idempotency === "required" ? <span className="pg-req">required</span> : <span className="pg-param__type">optional</span>}
                    </legend>
                    <div className="row" style={{ gap: 8 }}>
                      <input className="inp" style={{ flex: 1, fontFamily: "var(--font-mono, monospace)" }} value={form.idempotencyKey} onChange={(e) => update({ idempotencyKey: e.target.value })} aria-label="Idempotency-Key" />
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => update({ idempotencyKey: newIdempotencyKey() })}>New key</button>
                    </div>
                    <p className="pg-param__desc">Send again with the same key to see a replay (<code>Idempotent-Replay: true</code>) instead of a duplicate.</p>
                  </fieldset>
                )}

                {op.acceptsFile && (
                  <div className="pg-seg" role="radiogroup" aria-label="Upload type">
                    <button type="button" role="radio" aria-checked={form.fileMode === "file"} className={form.fileMode === "file" ? "on" : ""} onClick={() => update({ fileMode: "file" })}>Upload a file</button>
                    <button type="button" role="radio" aria-checked={form.fileMode === "json"} className={form.fileMode === "json" ? "on" : ""} onClick={() => update({ fileMode: "json" })}>Register a URL (JSON)</button>
                  </div>
                )}

                {sendsFile && (
                  <fieldset className="pg-fieldset">
                    <legend>File <span className="pg-param__type">PNG, JPEG, WebP or PDF · up to 25 MB</span></legend>
                    <input ref={fileInput} type="file" accept=".png,.jpg,.jpeg,.webp,.pdf" onChange={(e) => update({ file: e.target.files?.[0] ?? null })} />
                    {form.file && <p className="pg-param__desc">{form.file.name} · {(form.file.size / 1024).toFixed(0)} KB</p>}
                  </fieldset>
                )}

                {sendsJson && (
                  <fieldset className="pg-fieldset">
                    <legend>
                      Body <span className="pg-param__type">application/json{op.jsonBody?.required ? "" : " · optional"}</span>
                    </legend>
                    <textarea
                      className={`pg-editor${bodyError ? " pg-editor--bad" : ""}`}
                      spellCheck={false}
                      value={form.bodyText}
                      onChange={(e) => update({ bodyText: e.target.value })}
                      onKeyDown={onBodyKeyDown}
                      rows={Math.min(24, Math.max(8, form.bodyText.split("\n").length + 1))}
                      aria-label="Request body"
                    />
                    <div className="row" style={{ gap: 8, justifyContent: "space-between", alignItems: "center" }}>
                      <span className={bodyError ? "pg-bad" : "pg-param__desc"}>{bodyError || "Valid JSON"}</span>
                      <div className="row" style={{ gap: 8 }}>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={Boolean(bodyError) || !form.bodyText.trim()} onClick={() => update({ bodyText: JSON.stringify(parsedBody, null, 2) })}>Format</button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => update({ bodyText: JSON.stringify(op.jsonBody?.example ?? {}, null, 2) })}>Reset to example</button>
                      </div>
                    </div>
                  </fieldset>
                )}

                <div className="pg-send">
                  <button type="button" className="btn btn-primary" disabled={Boolean(blockers.length) || sending} onClick={() => void send()}>
                    {sending ? "Sending…" : `Send ${op.method}`}
                  </button>
                  <span className="pg-param__desc">Ctrl / ⌘ + Enter</span>
                  {blockers[0] && <span className="pg-bad">{blockers[0]}</span>}
                </div>

                <div className="pg-snippets">
                  <div className="pg-tabs" role="tablist" aria-label="Code sample language">
                    {(["curl", "node", "python"] as const).map((l) => (
                      <button key={l} type="button" role="tab" aria-selected={snippetLang === l} className={snippetLang === l ? "on" : ""} onClick={() => setSnippetLang(l)}>
                        {l === "curl" ? "cURL" : l === "node" ? "Node.js" : "Python"}
                      </button>
                    ))}
                    <button type="button" className="btn btn-ghost btn-sm" style={{ marginLeft: "auto" }} onClick={() => copy(snippet)}>Copy</button>
                  </div>
                  <pre className="pg-code">{snippet}</pre>
                  <p className="pg-param__desc">Your key is shown as <code>$SHELFMERCH_API_KEY</code>. Keep keys on your server; never put them in a browser or app.</p>
                </div>
              </>
            )}
          </section>

          {/* Response */}
          <section className="pg-panel pg-response" aria-label="Response" aria-live="polite">
            <h2 className="pg-panel__title">Response</h2>
            {callError ? (
              <p className="pg-alert pg-alert--error">{callError}</p>
            ) : !result ? (
              <p className="muted">Send a request to see the response here.</p>
            ) : (
              <>
                <div className="pg-status">
                  <span className={`pg-code-badge pg-code-badge--${Math.floor(result.status / 100)}xx`}>{result.status} {result.statusText}</span>
                  <span>{Math.round(result.durationMs)} ms</span>
                  {result.headers["x-request-id"] && (
                    <button type="button" className="pg-chip" title="Copy request id" onClick={() => copy(result.headers["x-request-id"])}>
                      {result.headers["x-request-id"]}
                    </button>
                  )}
                  {result.headers["idempotent-replay"] === "true" && <span className="pg-pub">idempotent replay</span>}
                </div>
                <p className="pg-param__desc">
                  {result.request.method} {result.request.url} · {result.request.mode} key
                  {resultOp !== opId ? " · from another endpoint" : ""}
                  {result.headers["x-ratelimit-remaining"] ? ` · ${result.headers["x-ratelimit-remaining"]}/${result.headers["x-ratelimit-limit"]} requests left this minute` : ""}
                </p>

                {responseError && (
                  <div className="pg-alert pg-alert--error">
                    <b>{responseError.code}</b>{responseError.param ? <> on <code>{responseError.param}</code></> : null}: {responseError.message}
                    <div><a href="/docs/api#errors" target="_blank" rel="noreferrer">What this error means</a></div>
                  </div>
                )}

                {ids.length > 0 && op?.pathParams.length ? (
                  <div className="pg-ids">
                    <span className="pg-param__desc">Use in the request:</span>
                    {ids.map((id) => (
                      <button key={id} type="button" className="pg-chip" onClick={() => applyId(id)}>{id}</button>
                    ))}
                  </div>
                ) : null}

                <div className="pg-tabs" role="tablist" aria-label="Response view">
                  <button type="button" role="tab" aria-selected={tab === "body"} className={tab === "body" ? "on" : ""} onClick={() => setTab("body")}>Body</button>
                  <button type="button" role="tab" aria-selected={tab === "headers"} className={tab === "headers" ? "on" : ""} onClick={() => setTab("headers")}>
                    Headers ({Object.keys(result.headers).length})
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ marginLeft: "auto" }}
                    onClick={() => copy(result.body !== undefined ? JSON.stringify(result.body, null, 2) : result.text ?? "")}
                  >
                    Copy
                  </button>
                </div>
                {tab === "body" ? (
                  result.body !== undefined ? (
                    <JsonView value={result.body} />
                  ) : (
                    <pre className="pg-code">{result.text || "(empty body)"}</pre>
                  )
                ) : (
                  <table className="tbl pg-headers">
                    <tbody>
                      {Object.entries(result.headers).map(([k, v]) => (
                        <tr key={k}><td><code>{k}</code></td><td style={{ wordBreak: "break-all" }}>{v}</td></tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {result.truncated && <p className="pg-bad">Response larger than 2 MB — truncated.</p>}
              </>
            )}

            <div className="pg-history">
              <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
                <h3 className="pg-panel__title">History</h3>
                {history.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setHistory([]);
                      localStorage.removeItem(HISTORY_KEY);
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
              {!history.length ? (
                <p className="pg-param__desc">Requests you send are kept in this browser only.</p>
              ) : (
                <ul>
                  {history.map((h) => (
                    <li key={`${h.at}-${h.url}`}>
                      <button type="button" className="pg-history__item" onClick={() => restore(h)} title={`${h.keyLabel} · ${new Date(h.at).toLocaleString("en-IN")}`}>
                        <span className={`pg-method pg-method--${h.opId.split(" ")[0].toLowerCase()}`}>{h.opId.split(" ")[0]}</span>
                        <span className="pg-nav__path">{h.url}</span>
                        <span className={`pg-code-badge pg-code-badge--${Math.floor((h.status ?? 0) / 100)}xx`}>{h.status ?? "—"}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
