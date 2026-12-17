// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { OauthConsentPage } from "./OauthConsentPage";

vi.mock("@/services/auth-store", () => ({
  isAuthenticated: () => true,
  getAccessToken: () => "test-token",
  clearSession: vi.fn(),
}));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const session = {
  client: { name: "Test application" },
  account: { name: "Test user", email: "user@example.test" },
  workspaces: [{ id: "workspace-a", name: "Team A" }, { id: "workspace-b", name: "Team B" }],
  scope: "catalog:read employees:write",
};
function setup(workspaces = session.workspaces, scope = session.scope) {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ ...session, scope, workspaces })))
    .mockResolvedValue(new Response(JSON.stringify({ error: { message: "Test decision failure" } }), { status: 400 }));
  vi.stubGlobal("fetch", fetchMock);
  render(<MemoryRouter><OauthConsentPage /></MemoryRouter>);
  return fetchMock;
}
describe("OAuth consent", () => {
  it("shows current auth branding, all permissions and requires a workspace before allowing", async () => {
    const fetchMock = setup();
    expect(await screen.findByRole("heading", { name: "Test application would like to access ShelfMerch" })).toBeTruthy();
    expect(document.querySelector(".oauth-consent.auth-login-reference")).not.toBeNull();
    expect(document.querySelector(".auth-reference-kit")?.getAttribute("src")).toBe("/images/landing/auth-people-gifting-v4.webp");
    expect(screen.getByText("View workspace information")).toBeTruthy();
    expect(screen.getByText(/create and update employee records/)).toBeTruthy();
    const allow = screen.getByRole("button", { name: "Allow" }) as HTMLButtonElement;
    expect(allow.disabled).toBe(true);
    fireEvent.change(screen.getByRole("combobox", { name: "Workspace" }), { target: { value: "workspace-b" } });
    expect(allow.disabled).toBe(false);
    fireEvent.click(allow);
    await screen.findByRole("alert");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ decision: "allow", tenantId: "workspace-b" });
  });
  it("can deny without selecting a workspace and sends no tenant grant", async () => {
    const fetchMock = setup();
    await screen.findByRole("heading", { name: "Test application would like to access ShelfMerch" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ decision: "deny" });
    await screen.findByRole("alert");
  });
  it("keeps allow disabled for accounts without an eligible workspace", async () => {
    setup([]);
    await screen.findByRole("heading", { name: "Test application would like to access ShelfMerch" });
    expect((screen.getByRole("button", { name: "Allow" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("no company workspace");
  });
  it("shows only read access and preselects the only eligible workspace", async () => {
    const fetchMock = setup([session.workspaces[0]], "catalog:read orders:read offline_access");
    await screen.findByText("View workspace information");
    expect(screen.getByRole("list", { name: "Requested permissions" }).textContent).toContain("your product catalog and orders");
    expect(screen.queryByText("Take actions on your behalf")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    await screen.findByRole("alert");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ decision: "allow", tenantId: "workspace-a" });
  });
  it("stops the checking spinner when the session request times out", async () => {
    const fetchMock = vi.fn((_url, init) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const err = new Error("Aborted");
      err.name = "AbortError";
      return Promise.reject(err);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<MemoryRouter><OauthConsentPage /></MemoryRouter>);
    expect((await screen.findByRole("alert")).textContent).toMatch(/timed out/i);
    expect(screen.queryByText(/Checking your ShelfMerch session/)).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith("/oauth/consent/session", expect.objectContaining({
      method: "GET",
      credentials: "include",
      signal: expect.any(AbortSignal),
    }));
  });
});
