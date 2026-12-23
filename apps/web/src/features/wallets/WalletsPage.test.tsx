/** @vitest-environment happy-dom */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WalletsPage } from "./WalletsPage";
import type { WorkspaceSnapshot } from "@/services/workspace-api";

const walletId = "ab".repeat(12);
const workspace = {
  account: "Acme",
  slug: "acme",
  wallets: [{ id: walletId }],
  walletViews: {},
  primaryWalletId: walletId,
  userPatch: { name: "Admin", initials: "A", email: "admin@acme.test", role: "company_admin" },
  org: {
    active: true,
    done: true,
    inWizard: false,
    wallet: {
      id: walletId,
      name: "Company budget",
      amount: 50000,
      start: "",
      end: "",
      funding: "pay",
      docType: "Online Payment",
      docNumber: "pay_1",
      uploaded: false,
      uploadFile: null,
      pay: "card",
      fundingApproval: "pending",
      requestedAmount: 2500,
    },
    departments: [],
  },
} as unknown as WorkspaceSnapshot;

vi.mock("@/hooks/useWorkspace", () => ({
  WORKSPACE_QUERY_KEY: ["workspace"],
  useWorkspace: () => ({ data: workspace, isLoading: false, isError: false }),
  useInvalidateWorkspace: () => vi.fn(),
}));

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(cleanup);

it("shows the funding submitted screen after an online payment returns", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/dashboard/wallets?wallet=${walletId}&payment=received`]}>
        <WalletsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  await waitFor(() => expect(screen.getByText("Request received")).toBeTruthy());
  expect(screen.getByText(/Funding request/)).toBeTruthy();
  expect(screen.getByText(/Company budget/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Go to budget dashboard" })).toBeTruthy();
});