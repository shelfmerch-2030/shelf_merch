import { afterEach, describe, expect, it, vi } from "vitest";
import { executeCopilotWriteApi, persistCopilotWriteArtifactApi } from "./api";
import {
  completeReturnedCopilotOnlineTopup,
  rememberCopilotOnlineTopup,
} from "./copilotOnlineTopupReturn";

vi.mock("./api", () => ({
  executeCopilotWriteApi: vi.fn(),
  persistCopilotWriteArtifactApi: vi.fn(),
}));

const confirmation = {
  kind: "confirmation" as const,
  operation: "wallets.online_topup",
  confirmationId: "confirm-online-abcdefghijklmnopqrstuv",
  preview: { walletId: "ab".repeat(12), amount: 10000, walletName: "Org budget" },
  request: { walletId: "ab".repeat(12), amount: 10000 },
  status: "pending" as const,
};

afterEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
});

describe("Copilot online top-up return", () => {
  it("records the finance-pending receipt after Razorpay returns to Copilot", async () => {
    rememberCopilotOnlineTopup({
      conversationId: "conv-1",
      confirmationId: confirmation.confirmationId,
    });
    vi.mocked(executeCopilotWriteApi).mockResolvedValue({
      name: "Org budget",
      amount: 10000,
      fundingPending: true,
      fundingApprovalStatus: "pending",
      status: "pending_approval",
      nextStep: "finance_approval",
      balance: 50000,
      currency: "INR",
    });

    const result = await completeReturnedCopilotOnlineTopup({
      conversationId: "conv-1",
      messages: [{ artifacts: [confirmation] }],
    });

    expect(executeCopilotWriteApi).toHaveBeenCalledWith("wallets.online_topup", expect.objectContaining({
      walletId: confirmation.request.walletId,
      amount: 10000,
      confirmationId: confirmation.confirmationId,
    }));
    expect(persistCopilotWriteArtifactApi).toHaveBeenCalled();
    expect(result?.artifact).toEqual(expect.objectContaining({
      kind: "success",
      operation: "wallets.online_topup",
    }));
  });
});
