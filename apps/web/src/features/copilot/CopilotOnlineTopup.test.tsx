// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CopilotConfirmationCard, CopilotWriteSuccess } from "./CopilotConfirmationCard";
import * as api from "./api";
import { createRazorpayOrderApi, verifyRazorpayPaymentApi } from "@/services/mutations-api";
import { openRazorpayCheckout } from "@/lib/razorpay";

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
vi.mock("@/services/mutations-api", () => ({
  createRazorpayOrderApi: vi.fn(),
  verifyRazorpayPaymentApi: vi.fn(),
}));
vi.mock("@/lib/razorpay", () => ({ openRazorpayCheckout: vi.fn() }));

const walletId = "ab".repeat(12);
const artifact = {
  kind: "confirmation" as const,
  operation: "wallets.online_topup",
  confirmationId: "confirm-online-abcdefghijklmnopqrstuv",
  preview: {
    walletId,
    walletName: "Org budget",
    amount: 10000,
    currency: "INR",
    fundingMethod: "online",
    currentBalance: 50000,
    unallocatedAmount: 30000,
    allocatedAmount: 20000,
    financeApprovalRequired: true,
    balanceUnchangedUntilFinanceApproval: true,
  },
  request: { walletId, amount: 10000 },
  status: "pending" as const,
};

const order = {
  orderId: "order_test",
  amount: 10000,
  amountPaise: 1_000_000,
  currency: "INR",
  keyId: "rzp_test",
  paymentId: "pay_local",
  walletId,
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

describe("Copilot online top-up confirmation", () => {
  it("shows Confirm & pay and does not start checkout until the user confirms", async () => {
    render(<CopilotConfirmationCard artifact={artifact} onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Confirm & pay" })).toBeInTheDocument();
    expect(screen.getByText("Org budget")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Review top-up request" })).toBeInTheDocument();
    expect(screen.getByText("Top-up amount")).toBeInTheDocument();
    expect(screen.getByText("₹10,000")).toHaveClass("sm-copilot-wallet-receipt__amount");
    expect(screen.getByText("Current wallet balance")).toBeInTheDocument();
    expect(screen.getByText("₹50,000")).toBeInTheDocument();
    expect(screen.getByText("Available budget")).toBeInTheDocument();
    expect(screen.getByText("₹30,000")).toBeInTheDocument();
    expect(screen.getByText("Online payment")).toBeInTheDocument();
    expect(screen.getByText("Finance approval required")).toBeInTheDocument();
    expect(screen.queryByText("Currency")).not.toBeInTheDocument();
    expect(screen.queryByText("Original preview · proposed values")).not.toBeInTheDocument();
    expect(screen.queryByText("Yes")).not.toBeInTheDocument();
    await waitFor(() => expect(api.resolveCopilotWriteApi).toHaveBeenCalled());
    expect(createRazorpayOrderApi).not.toHaveBeenCalled();
    expect(api.executeCopilotWriteApi).not.toHaveBeenCalled();
  });

  it("opens Razorpay as a redirect checkout so Copilot does not depend on a payment popup", async () => {
    vi.mocked(createRazorpayOrderApi).mockResolvedValue({
      ...order,
      callbackUrl: "https://api.example.test/api/v1/payments/razorpay/callback",
    });
    vi.mocked(openRazorpayCheckout).mockResolvedValue(undefined);
    const onChange = vi.fn();
    render(<CopilotConfirmationCard artifact={artifact} conversationId="conv-1" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Confirm & pay" }));
    await waitFor(() => expect(openRazorpayCheckout).toHaveBeenCalled());
    expect(createRazorpayOrderApi).toHaveBeenCalledWith(walletId, 10000, "wallet_funding", { checkoutReturn: "copilot" });
    expect(openRazorpayCheckout).toHaveBeenCalledWith(expect.objectContaining({
      order: expect.objectContaining({ orderId: "order_test" }),
      callbackUrl: "https://api.example.test/api/v1/payments/razorpay/callback",
      redirect: true,
    }));
    expect(verifyRazorpayPaymentApi).not.toHaveBeenCalled();
    expect(api.executeCopilotWriteApi).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ kind: "success" }));
  });

  it("keeps the confirmation pending when Razorpay checkout is cancelled", async () => {
    vi.mocked(createRazorpayOrderApi).mockResolvedValue(order);
    vi.mocked(openRazorpayCheckout).mockRejectedValue(new Error("Payment cancelled"));
    const onChange = vi.fn();
    render(<CopilotConfirmationCard artifact={artifact} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Confirm & pay" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Payment cancelled"));
    expect(api.executeCopilotWriteApi).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ status: "failed" }));
  });

  it("shows the ChatGPT-style receipt after an expired online top-up confirmation", () => {
    render(
      <CopilotConfirmationCard
        artifact={{ ...artifact, status: "expired", message: "This confirmation expired. Ask Copilot to prepare it again." }}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("heading", { name: "Review top-up request" })).toBeInTheDocument();
    expect(screen.getByText("Expired")).toBeInTheDocument();
    expect(screen.getByText("₹10,000")).toHaveClass("sm-copilot-wallet-receipt__amount");
    expect(screen.getByText("This confirmation expired. Ask Copilot to prepare it again.")).toBeInTheDocument();
    expect(screen.queryByText("Original preview · proposed values")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirm & pay" })).not.toBeInTheDocument();
  });

  it("shows a finance-pending receipt after online payment", () => {
    render(
      <CopilotWriteSuccess
        artifact={{
          kind: "success",
          operation: "wallets.online_topup",
          message: "",
          result: {
            name: "Org budget",
            amount: 10000,
            fundingPending: true,
            fundingApprovalStatus: "pending",
            status: "pending_approval",
            nextStep: "finance_approval",
            balance: 50000,
            allocatedAmount: 20000,
            unallocatedAmount: 30000,
            currency: "INR",
          },
        }}
      />,
    );
    expect(screen.getByRole("heading", { name: "Payment received" })).toBeInTheDocument();
    expect(screen.getByText("Org budget")).toBeInTheDocument();
    expect(screen.getByText("pending")).toBeInTheDocument();
    expect(screen.getByText("₹10,000")).toHaveClass("sm-copilot-wallet-receipt__amount");
    expect(screen.getByText("Current wallet balance")).toBeInTheDocument();
    expect(screen.getByText("₹50,000")).toBeInTheDocument();
    expect(screen.getByText(/Finance approval is pending/)).toBeInTheDocument();
    expect(screen.getByText(/wallet balance stays unchanged until finance approval/i)).toBeInTheDocument();
    expect(screen.queryByText("Funds credited")).not.toBeInTheDocument();
    expect(screen.getByRole("status").querySelector(".sm-copilot-wallet-receipt")).toBeTruthy();
  });
});
