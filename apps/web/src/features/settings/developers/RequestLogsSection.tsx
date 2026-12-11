import { useCallback, useEffect, useState } from "react";
import { listRequestLogs, type ApiKeyRow, type RequestLogRow } from "@/services/developers-api";

const when = (v: string) => new Date(v).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "medium" });

/**
 * Public API request log (last 30 days): what each key called and what it got back. Bodies are never
 * stored — use the request id with ShelfMerch support to trace a specific call.
 */
export function RequestLogsSection({ keys }: { keys: ApiKeyRow[] | null }) {
  const [status, setStatus] = useState<"all" | "errors">("all");
  const [apiKeyId, setApiKeyId] = useState("");
  const [rows, setRows] = useState<RequestLogRow[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    (after?: string) => {
      setBusy(true);
      setError("");
      listRequestLogs({ status, apiKeyId: apiKeyId || undefined, cursor: after })
        .then((r) => {
          setRows((cur) => (after && cur ? [...cur, ...r.items] : r.items));
          setCursor(r.nextCursor);
        })
        .catch((e) => setError(e instanceof Error ? e.message : "Failed to load"))
        .finally(() => setBusy(false));
    },
    [status, apiKeyId],
  );
  useEffect(() => load(), [load]);

  const keyName = (id: string) => keys?.find((k) => k.id === id)?.name ?? "Deleted key";

  return (
    <section className="settings-section">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: 12, gap: 8, flexWrap: "wrap" }}>
        <div>
          <span className="settings-section__label">Request logs</span>
          <p className="settings-section__hint" style={{ margin: 0 }}>
            Every API call from the last 30 days: status, time taken and error code. Request bodies are never stored.
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <select className="inp" aria-label="Key" value={apiKeyId} onChange={(e) => setApiKeyId(e.target.value)}>
            <option value="">All keys</option>
            {(keys ?? []).map((k) => (
              <option key={k.id} value={k.id}>{k.name} ({k.mode})</option>
            ))}
          </select>
          <select className="inp" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as "all" | "errors")}>
            <option value="all">All requests</option>
            <option value="errors">Errors only</option>
          </select>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => load()}>Refresh</button>
        </div>
      </div>
      {error ? (
        <p style={{ color: "var(--danger)", margin: 0 }}>{error}</p>
      ) : !rows ? (
        <p className="muted">Loading…</p>
      ) : !rows.length ? (
        <p className="muted">No requests yet.</p>
      ) : (
        <>
          <table className="tbl">
            <thead>
              <tr><th>When</th><th>Key</th><th>Request</th><th>Status</th><th>Time</th><th>Request ID</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td style={{ whiteSpace: "nowrap" }}>{when(r.createdAt)}</td>
                  <td>{keyName(r.apiKeyId)}{r.source === "playground" ? <span className="muted" style={{ fontSize: 11 }}> · playground</span> : null}</td>
                  <td><code style={{ fontSize: 12 }}>{r.method} {r.path.replace(/^\/api\/public\/v1/, "")}</code></td>
                  <td style={r.status >= 400 ? { color: "var(--danger)" } : undefined}>
                    {r.status}{r.errorCode ? ` · ${r.errorCode}` : ""}
                  </td>
                  <td>{Math.round(r.durationMs)} ms</td>
                  <td><code style={{ fontSize: 11 }}>{r.requestId ?? "—"}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
          {cursor && (
            <button type="button" className="btn btn-ghost btn-sm" style={{ marginTop: 8 }} disabled={busy} onClick={() => load(cursor)}>
              Load more
            </button>
          )}
        </>
      )}
    </section>
  );
}
