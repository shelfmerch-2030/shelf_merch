import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { AuthLayout } from "@/features/auth/views/AuthLayout";
import { clearSession, getAccessToken, isAuthenticated } from "@/services/auth-store";
import { requestedPermissions } from "./consentPermissions";
import { isSafeResumeUrl } from "./safeOauthReturn";
import { Link2 } from "lucide-react";
import "./oauth-consent.css";

type ConsentSession = {
  client: { name: string };
  account: { name: string; email: string };
  workspaces: { id: string; name: string }[];
  scope: string;
};

type ApiErrorBody = { error?: { code?: string; message?: string } };

const SESSION_CHECK_MS = 15_000;

async function consentRequest(path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
  const headers = new Headers();
  const token = getAccessToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers,
    credentials: "include",
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
}

export function OauthConsentPage() {
  const navigate = useNavigate();
  const [session, setSession] = useState<ConsentSession | null>(null);
  const [workspaceId, setWorkspaceId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isAuthenticated()) {
      navigate("/login?return=/oauth/consent", { replace: true });
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), SESSION_CHECK_MS);
    consentRequest("/oauth/consent/session", undefined, controller.signal)
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as ConsentSession & ApiErrorBody | null;
        if (cancelled) return;
        if (res.status === 401 && body?.error?.code !== "INTERACTION_EXPIRED") {
          if (body?.error?.code === "SESSION_EXPIRED") clearSession();
          const expired = body?.error?.code === "SESSION_EXPIRED" ? "session=expired&" : "";
          navigate(`/login?${expired}return=/oauth/consent`, { replace: true });
          return;
        }
        if (!res.ok) {
          setError(body?.error?.message || "This authorization request could not be opened.");
          return;
        }
        const next = body as ConsentSession;
        setSession(next);
        if (next.workspaces?.length === 1) setWorkspaceId(next.workspaces[0].id);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err?.name === "AbortError"
          ? "This connection check timed out. Close this tab and reconnect from ChatGPT to try again."
          : "This authorization request could not be opened.");
      })
      .finally(() => {
        window.clearTimeout(timer);
      });
    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [navigate]);

  async function decide(decision: "allow" | "deny") {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await consentRequest("/oauth/consent/decision", {
        decision,
        ...(decision === "allow" ? { tenantId: workspaceId } : {}),
      });
      const body = (await res.json().catch(() => null)) as { resumeUrl?: string } & ApiErrorBody | null;
      if (!res.ok || !body?.resumeUrl || !isSafeResumeUrl(body.resumeUrl, window.location.origin)) {
        setError(body?.error?.message || "The decision could not be completed.");
        setBusy(false);
        return;
      }
      window.location.assign(body.resumeUrl);
    } catch {
      setError("The decision could not be completed.");
      setBusy(false);
    }
  }

  const canAllow = Boolean(session && workspaceId && session.workspaces.some((workspace) => workspace.id === workspaceId));
  const permissions = session ? requestedPermissions(session.scope) : [];

  return (
    <AuthLayout
      variant="welcome"
      className="oauth-consent"
      showDivider={false}
      title={session ? `${session.client.name} would like to access ShelfMerch` : "Connect to ShelfMerch"}
      cardIcon={<span className="oauth-consent-icon" aria-hidden="true"><Link2 size={24} /></span>}
    >
      {!session && !error ? <p className="auth-simple-subtitle">Checking your ShelfMerch session…</p> : null}
      {session ? (
        <div className="oauth-consent-form">
          <div className="oauth-consent-context">
            {session.workspaces.length > 1 ? (
              <div className="oauth-consent-workspace">
                <label htmlFor="oauth-workspace">Workspace</label>
                <select id="oauth-workspace" value={workspaceId} disabled={busy} onChange={(event) => setWorkspaceId(event.target.value)}>
                  <option value="" disabled>Choose a workspace</option>
                  {session.workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
                </select>
              </div>
            ) : session.workspaces.length === 1 ? (
              <p><strong>Workspace:</strong> {session.workspaces[0].name}</p>
            ) : null}
            <p className="oauth-consent-account">Signed in as {session.account.name} ({session.account.email})</p>
          </div>
          {!session.workspaces.length ? (
            <p className="auth-simple-error" role="status">
              This account has no company workspace you can connect. An admin or entity manager role is required.
            </p>
          ) : null}
          {permissions.length ? (
            <ul className="oauth-consent-permissions" aria-label="Requested permissions">
              {permissions.map(({ label, description }) => <li key={label}><strong>{label}</strong> {description}</li>)}
            </ul>
          ) : <p>No workspace permissions were requested.</p>}
          {error ? (
            <p className="auth-simple-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="oauth-consent-actions" aria-busy={busy}>
            <button type="button" className="auth-simple-submit oauth-consent-deny" disabled={busy} onClick={() => decide("deny")}>
              Cancel
            </button>
            <button type="button" className="auth-simple-submit" disabled={!canAllow || busy} onClick={() => decide("allow")}>
              {busy ? "Processing…" : "Allow"}
            </button>
          </div>
        </div>
      ) : null}
      {!session && error ? (
        <p className="auth-simple-error" role="alert">
          {error}
        </p>
      ) : null}
    </AuthLayout>
  );
}
