// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CopilotConfirmationCard, CopilotWriteSuccess } from "./CopilotConfirmationCard";
import { buildWriteSuccessArtifact } from "./writeSuccess";
import * as api from "./api";

vi.mock("./api", async () => {
  const actual = await vi.importActual<typeof import("./api")>("./api");
  return {
    ...actual,
    executeCopilotWriteApi: vi.fn(),
    cancelCopilotWriteApi: vi.fn(),
    resolveCopilotWriteApi: vi.fn(),
    persistCopilotWriteArtifactApi: vi.fn(),
  };
});
vi.mock("@/lib/workspaceSlug", () => ({
  tenantPath: (path: string) => `/acme${path}`,
}));
vi.mock("@/lib/shopRedeemUrl", () => ({
  shopStorefrontHref: (shop: { id: string; slug?: string }) =>
    shop.slug ? `https://staging.example/s/${shop.slug}` : `https://staging.example/shop/${shop.id}`,
}));

const artifact = {
  kind: "confirmation" as const,
  operation: "shops.create" as const,
  confirmationId: "confirm-store-abcdefghijklmnopqrstuv",
  preview: {
    name: "Copilot E2E Points Store",
    currencyMode: "points",
    status: "live",
    logoUrl: "",
    categories: ["Food & Beverages", "Work Essentials", "Merch"],
  },
  request: { name: "Copilot E2E Points Store", currencyMode: "points" as const },
  status: "pending" as const,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

beforeEach(() => {
  vi.mocked(api.resolveCopilotWriteApi).mockResolvedValue({
    confirmationId: artifact.confirmationId,
    status: "pending",
  });
});

it("shows the ChatGPT store review card instead of the original preview dump", () => {
  render(<CopilotConfirmationCard artifact={artifact} onChange={vi.fn()} />);
  expect(screen.getByRole("heading", { name: "Review & publish store" })).toBeInTheDocument();
  expect(screen.getByText("Default categories and banner are included automatically. Confirm to publish your store live.")).toBeInTheDocument();
  expect(screen.getByText("Copilot E2E Points Store")).toBeInTheDocument();
  expect(screen.getByText("Points (₹1 = 2 Points · locked)")).toBeInTheDocument();
  expect(screen.getByText("Skipped (can add later)")).toBeInTheDocument();
  expect(screen.getByText("Default categories & dark pattern banner")).toBeInTheDocument();
  expect(screen.getByText("Live immediately")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Confirm & publish store" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  expect(screen.queryByText("Review & confirm")).not.toBeInTheDocument();
  expect(screen.queryByText("Original preview · proposed values")).not.toBeInTheDocument();
  expect(screen.queryByText("Review these details before confirming. Cancel dismisses this request.")).not.toBeInTheDocument();
});

it("keeps a cancelled store create on the review card without Confirm", () => {
  render(<CopilotConfirmationCard artifact={{ ...artifact, status: "cancelled" }} onChange={vi.fn()} />);
  expect(screen.getByRole("heading", { name: "Review & publish store" })).toBeInTheDocument();
  expect(screen.getByText("Cancelled")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Confirm & publish store" })).not.toBeInTheDocument();
  expect(screen.queryByText("Original preview · proposed values")).not.toBeInTheDocument();
});

it("shows the published store receipt with Live status and store actions", () => {
  const success = buildWriteSuccessArtifact("shops.create", {
    id: "507f1f77bcf86cd799439011",
    name: "Copilot E2E Points Store",
    status: "live",
    slug: "copilot-e2e-points-store",
    currencyMode: "points",
    logoUrl: "",
  });
  render(<CopilotWriteSuccess artifact={success} />);
  expect(screen.getByRole("heading", { name: "Store published" })).toBeInTheDocument();
  expect(screen.getByText("Published successfully")).toBeInTheDocument();
  expect(screen.getByText("Copilot E2E Points Store is now Live.")).toBeInTheDocument();
  expect(screen.getByText("Live")).toBeInTheDocument();
  expect(screen.getByText("Points (₹1 = 2 Points)")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "View Store" })).toHaveAttribute(
    "href",
    "https://staging.example/s/copilot-e2e-points-store",
  );
  expect(screen.getByRole("link", { name: "Manage Store" })).toHaveAttribute(
    "href",
    "/acme/shops/507f1f77bcf86cd799439011",
  );
  expect(screen.queryByText("Original preview · proposed values")).not.toBeInTheDocument();
});
