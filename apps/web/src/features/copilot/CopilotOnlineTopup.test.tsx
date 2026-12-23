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
    await waitFor(() => expect(api.resolveCopilotWriteApi).toHaveBeenCalled());
    expect(createRazorpayOrderApi).not.toHaveBeenCalled();
    expect(api.executeCopilotWriteApi).not.toHaveBeenCalled();
  });

  it("opens the dashboard Razorpay checkout, verifies payment, then records the Copilot receipt", async () => {
    vi.mocked(createRazorpayOrderApi).mockResolvedValue(order);
    vi.mocked(openRazorpayCheckout).mockImplementation(async ({ onSuccess }) => {
      await onSuccess({
        razorpay_order_id: "order_test",
        razorpay_payment_id: "payment_test",
        razorpay_signature: "sig_test",
      });
    });
    vi.mocked(verifyRazorpayPaymentApi).mockResolvedValue({
      verified: true,
      paymentId: "pay_local",
      walletId,
      amount: 10000,
      status: "pending_approval",
      pendingApproval: true,
    });
    vi.mocked(api.executeCopilotWriteApi).mockResolvedValue({
      name: "Org budget",
      amount: 10000,
      fundingPending: true,
      fundingApprovalStatus: "pending",
      status: "pending_approval",
      nextStep: "finance_approval",
      balance: 50000,
      currency: "INR",
    });
    const onChange = vi.fn();
    render(<CopilotConfirmationCard artifact={artifact} conversationId="conv-1" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Confirm & pay" }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({
      kind: "success",
      operation: "wallets.online_topup",
    })));
    expect(createRazorpayOrderApi).toHaveBeenCalledWith(walletId, 10000, "wallet_funding");
    expect(verifyRazorpayPaymentApi).toHaveBeenCalledWith({
      razorpay_order_id: "order_test",
      razorpay_payment_id: "payment_test",
      razorpay_signature: "sig_test",
    });
    expect(api.executeCopilotWriteApi).toHaveBeenCalledWith("wallets.online_topup", expect.objectContaining({
      walletId,
      amount: 10000,
      confirmationId: artifact.confirmationId,
    }));
    expect(vi.mocked(api.executeCopilotWriteApi).mock.calls[0][1]).not.toHaveProperty("razorpay_signature");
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
            currency: "INR",
          },
        }}
      />,
    );
    expect(screen.getByText(/Finance approval is pending/)).toBeInTheDocument();
    expect(screen.getAllByText(/Payment received/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/wallet balance stays unchanged until finance approval/i)).toBeInTheDocument();
    expect(screen.queryByText("Funds credited")).not.toBeInTheDocument();
  });
});
