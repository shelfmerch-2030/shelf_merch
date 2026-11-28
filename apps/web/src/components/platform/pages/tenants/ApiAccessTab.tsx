import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/services/api";
import type { ApiKeyRow, WebhookEndpoint } from "@/services/developers-api";
import { PlatformError, PlatformLoading } from "../../platform-ui";

type KeyStats = { requests: number; clientErrors: number; serverErrors: number; errorRate: number; p95Ms: number | null };
type ApiAccess = {
  keys: ApiKeyRow[];
  endpoints: WebhookEndpoint[];
  liveApiOrdersLast30Days: number;
  importedProducts?: number;
  /** Per key, last 24 hours. */
  requestStats?: Record<string, KeyStats>;
};

const when = (v: string | null) => (v ? new Date(v).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—");

/** Platform view of a tenant's public-API keys and webhook endpoints (support / security). */
export function ApiAccessTab({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const [data, setData] = useState<ApiAccess | null>(null);
  const [error, setError] = useState("");
  const [issuing, setIssuing] = useState(false);
  const [issued, setIssued] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ name: string; mode: "test" | "live" }>({ name: "", mode: "test" });

  const load = useCallback(() => {
    apiFetch<ApiAccess>(`/platform/api-access?tenantId=${tenantId}`)
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load"));
  }, [tenantId]);
  useEffect(load, [load]);

  async function run(label: string, path: string) {
    if (!window.confirm(label)) return;
    try {
      await apiFetch(path, { method: "POST" });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    }
  }

  async function issueKey() {
    if (!window.confirm(`Issue a ${draft.mode} key "${draft.name}" for this tenant? It is shown once and recorded in the audit log.`)) return;
    setIssuing(true);
    try {
      const res = await apiFetch<{ token: string }>("/platform/api-access/keys", {
        method: "POST",
        body: JSON.stringify({ tenantId, name: draft.name.trim(), mode: draft.mode }),
      });
      setIssued(res.token);
      setDraft({ name: "", mode: "test" });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setIssuing(false);
    }
  }

  if (error) return <PlatformError message={error} />;
  if (!data) return <PlatformLoading message="Loading API access…" />;

  return (
    <div className="card" style={{ padding: 20 }}>
      <p className="muted" style={{ marginTop: 0 }}>
        Live API orders in the last 30 days: <b>{data.liveApiOrdersLast30Days}</b>. Catalog products imported via the API:{" "}
        <b>{data.importedProducts ?? 0}</b>. Keys and endpoints are managed by the
        tenant's company admins under Settings → Developers.
      </p>

      <h3 style={{ fontSize: 15 }}>API keys</h3>
      {!data.keys.length ? (
        <p className="muted">None.</p>
      ) : (
        <table className="tbl">
          <thead><tr><th>Name</th><th>Key</th><th>Scopes</th><th>Last used</th><th>Last 24h</th><th>Status</th><th /></tr></thead>
          <tbody>
            {data.keys.map((k) => (
              <tr key={k.id}>
                <td>{k.name} <span className="tag">{k.mode}</span></td>
                <td><code>{k.prefix}</code></td>
                <td style={{ fontSize: 12 }}>{k.scopes.join(", ")}</td>
                <td>{when(k.lastUsedAt)}</td>
                <td style={{ fontSize: 12 }}>
                  {(() => {
                    const st = data.requestStats?.[k.id];
                    if (!st) return "No requests";
                    return (
                      <>
                        {st.requests} req ·{" "}
                        <span style={st.serverErrors ? { color: "var(--danger)", fontWeight: 600 } : undefined}>
                          {st.errorRate}% errors ({st.serverErrors} 5xx)
                        </span>{" "}
                        · p95 {st.p95Ms != null ? `${Math.round(st.p95Ms)} ms` : "—"}
                      </>
                    );
                  })()}
                </td>
                <td>{k.revokedAt ? `Revoked ${when(k.revokedAt)}` : "Active"}</td>
                <td style={{ textAlign: "right" }}>
                  {canWrite && !k.revokedAt && (
                    <button type="button" className="btn btn-ghost btn-sm" style={{ color: "var(--danger)" }} onClick={() => run(`Revoke "${k.name}" for this tenant? Their integration stops immediately.`, `/platform/api-access/keys/${k.id}/revoke`)}>
                      Revoke
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {canWrite && (
        <div className="row" style={{ gap: 8, alignItems: "center", marginTop: 12, flexWrap: "wrap" }}>
          <input className="inp" style={{ maxWidth: 240 }} placeholder="Key name, e.g. Onboarding" aria-label="New key name" value={draft.name} maxLength={80} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} />
          <select className="inp" style={{ maxWidth: 120 }} aria-label="New key mode" value={draft.mode} onChange={(e) => setDraft((d) => ({ ...d, mode: e.target.value as "test" | "live" }))}>
            <option value="test">Test</option>
            <option value="live">Live</option>
          </select>
          <button type="button" className="btn btn-soft btn-sm" disabled={issuing || !draft.name.trim()} onClick={issueKey}>
            {issuing ? "Issuing…" : "Issue key"}
          </button>
        </div>
      )}
      {issued && (
        <div className="card" style={{ marginTop: 10, padding: 12 }}>
          <p style={{ margin: "0 0 6px" }}>Send this key to the tenant over a secure channel. It is not shown again.</p>
          <code style={{ wordBreak: "break-all" }}>{issued}</code>{" "}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setIssued(null)}>Done</button>
        </div>
      )}

      <h3 style={{ fontSize: 15, marginTop: 20 }}>Webhook endpoints</h3>
      {!data.endpoints.length ? (
        <p className="muted">None.</p>
      ) : (
        <table className="tbl">
          <thead><tr><th>URL</th><th>Mode</th><th>Health</th><th>Last success</th><th /></tr></thead>
          <tbody>
            {data.endpoints.map((e) => (
              <tr key={e.id}>
                <td style={{ wordBreak: "break-all" }}><code>{e.url}</code></td>
                <td>{e.mode}</td>
                <td>{!e.enabled ? `Disabled — ${e.disabledReason}` : e.consecutiveFailures ? `Failing (${e.consecutiveFailures})` : "Healthy"}</td>
                <td>{when(e.lastSuccessAt)}</td>
                <td style={{ textAlign: "right" }}>
                  {canWrite && e.enabled && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => run(`Disable ${e.url}? The tenant can re-enable it.`, `/platform/api-access/webhooks/${e.id}/disable`)}>
                      Disable
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
