/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "@/services/developers-api";
import { ApiPlaygroundPage } from "./ApiPlaygroundPage";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/useTenantAccess", () => ({ useTenantAccess: () => ({ canWrite: () => true }) }));
vi.mock("@/services/developers-api", () => ({
  getPlaygroundSpec: vi.fn(),
  listApiKeys: vi.fn(),
  runPlaygroundRequest: vi.fn(),
}));

const SPEC = {
  info: { version: "2026-11-28" },
  servers: [{ url: "https://shelfmerch.test/api/public/v1" }],
  tags: [{ name: "Orders" }],
  paths: {
    "/orders": {
      get: { tags: ["Orders"], summary: "List orders", parameters: [{ name: "limit", in: "query", schema: { type: "integer" } }] },
      post: {
        tags: ["Orders"],
        summary: "Create order",
        parameters: [{ name: "Idempotency-Key", in: "header", required: true, schema: { type: "string" } }],
        requestBody: { required: true, content: { "application/json": { example: { items: [{ sku: "MUG-1", quantity: 1 }] } } } },
      },
    },
  },
};

const key = (over: Partial<api.ApiKeyRow>): api.ApiKeyRow => ({
  id: "k1",
  name: "Sandbox",
  mode: "test",
  prefix: "smk_test_0123",
  scopes: ["orders:write", "orders:read"],
  lastUsedAt: null,
  expiresAt: null,
  revokedAt: null,
  createdAt: "2026-11-24T00:00:00Z",
  ...over,
});

const view = (path = "/developers/playground") =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <ApiPlaygroundPage />
    </MemoryRouter>,
  );

beforeEach(() => {
  localStorage.clear();
  vi.mocked(api.getPlaygroundSpec).mockResolvedValue(SPEC);
  vi.mocked(api.listApiKeys).mockResolvedValue([
    key({ id: "live1", name: "Website", mode: "live" }),
    key({ id: "test1", name: "Sandbox", mode: "test" }),
    key({ id: "old", name: "Old", revokedAt: "2026-11-01T00:00:00Z" }),
  ]);
  vi.mocked(api.runPlaygroundRequest).mockResolvedValue({
    status: 201,
    statusText: "Created",
    durationMs: 84.2,
    headers: { "x-request-id": "req_abc", "content-type": "application/json" },
    body: { object: "order", id: "SM-1", error: undefined },
    truncated: false,
    request: { method: "POST", url: "/api/public/v1/orders", mode: "test", idempotencyKey: "pg_x" },
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ApiPlaygroundPage", () => {
  it("defaults to a test key, hides revoked keys, and sends the request through the proxy", async () => {
    view("/developers/playground?op=POST%20/orders");
    const select = (await screen.findByLabelText("API key")) as HTMLSelectElement;
    expect(select.value).toBe("test1");
    expect(screen.queryByText(/Old —/)).toBeNull();
    expect(screen.getByText("Test mode · safe to create data")).toBeTruthy();
    expect((screen.getByLabelText("Request body") as HTMLTextAreaElement).value).toContain('"MUG-1"');

    fireEvent.click(screen.getByRole("button", { name: "Send POST" }));
    await waitFor(() => expect(api.runPlaygroundRequest).toHaveBeenCalled());
    const call = vi.mocked(api.runPlaygroundRequest).mock.calls[0][0];
    expect(call).toMatchObject({ apiKeyId: "test1", method: "POST", path: "/orders", body: { items: [{ sku: "MUG-1", quantity: 1 }] } });
    expect(call.idempotencyKey).toMatch(/^pg_/);
    expect(await screen.findByText("201 Created")).toBeTruthy();
    expect(screen.getByText("req_abc")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("shelfmerch.apiPlayground.history.v1") ?? "[]")).toHaveLength(1);
  });

  it("blocks writes with a live key and invalid JSON bodies", async () => {
    view("/developers/playground?op=POST%20/orders");
    const select = await screen.findByLabelText("API key");
    fireEvent.change(select, { target: { value: "live1" } });
    expect(screen.getByText(/Live keys are read-only/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send POST" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(select, { target: { value: "test1" } });
    fireEvent.change(screen.getByLabelText("Request body"), { target: { value: "{ nope" } });
    expect(screen.getByText(/^Body:/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send POST" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows an empty state when the workspace has no usable keys", async () => {
    vi.mocked(api.listApiKeys).mockResolvedValue([]);
    view();
    expect(await screen.findByText("Create a test key")).toBeTruthy();
  });

  it("generates code samples with a placeholder key", async () => {
    view("/developers/playground?op=GET%20/orders");
    await screen.findByLabelText("API key");
    fireEvent.change(screen.getByLabelText(/limit/), { target: { value: "5" } });
    expect(screen.getByText(/curl -X GET 'https:\/\/shelfmerch.test\/api\/public\/v1\/orders\?limit=5'/)).toBeTruthy();
    expect(screen.getByText(/\$SHELFMERCH_API_KEY"/)).toBeTruthy();
  });
});
