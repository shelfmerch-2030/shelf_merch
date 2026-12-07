/** @vitest-environment happy-dom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AddFundsDialog } from "./AddFundsDialog";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  verify: vi.fn(),
  fund: vi.fn(),
  checkout: vi.fn(),
  invalidate: vi.fn(),
  persist: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("../model", () => ({
  useCreateRazorpayOrder: () => ({ mutateAsync: mocks.create }),
  useVerifyRazorpayPayment: () => ({ mutateAsync: mocks.verify }),
  useFundWallet: () => ({ mutateAsync: mocks.fund }),
}));
vi.mock("@/hooks/useWorkspace", () => ({ useInvalidateWorkspace: () => mocks.invalidate }));
vi.mock("@/lib/razorpay", () => ({ openRazorpayCheckout: mocks.checkout }));
vi.mock("../fundingSuccess", () => ({ persistFundingSuccess: mocks.persist }));
vi.mock("sonner", () => ({ toast: { success: mocks.success, error: mocks.error, info: mocks.info } }));

const walletId = "ab".repeat(12);
const checkoutReply = {
  razorpay_order_id: "order_test",
  razorpay_payment_id: "payment_test",
  razorpay_signature: "test_signature",
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.create.mockResolvedValue({ orderId: checkoutReply.razorpay_order_id });
});
afterEach(cleanup);

function renderOnlineHandoff() {
  const close = vi.fn();
  render(
    <MemoryRouter initialEntries={[`/dashboard/wallets?wallet=${walletId}&addFunds=1&payment=online&amount=2500`]}>
      <AddFundsDialog open onOpenChange={close} walletId={walletId} walletName="Company Wallet" />
    </MemoryRouter>,
  );
  return { pay: screen.getByRole("button", { name: "Pay with Razorpay" }), close };
}

it("keeps cancellation on the online review without verification or a funding request", async () => {
  mocks.checkout.mockRejectedValue(new Error("Payment cancelled"));
  const { pay, close } = renderOnlineHandoff();
  expect(screen.queryByLabelText("Purchase Order number")).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
  fireEvent.click(pay);
  await waitFor(() => expect(mocks.info).toHaveBeenCalledWith("Payment cancelled"));
  expect(mocks.verify).not.toHaveBeenCalled();
  expect(mocks.persist).not.toHaveBeenCalled();
  expect(mocks.fund).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it("keeps a failed verification separate from a created checkout order", async () => {
  mocks.checkout.mockImplementation(({ onSuccess }) => onSuccess(checkoutReply));
  mocks.verify.mockResolvedValue({ verified: false, walletId });
  const { pay, close } = renderOnlineHandoff();
  fireEvent.click(pay);
  await waitFor(() => expect(mocks.error).toHaveBeenCalledWith("Payment verification failed"));
  expect(mocks.success).not.toHaveBeenCalled();
  expect(mocks.persist).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it("creates one order and verifies once for duplicate confirms and checkout callbacks", async () => {
  mocks.checkout.mockImplementation(({ onSuccess }) => Promise.all([onSuccess(checkoutReply), onSuccess(checkoutReply)]));
  mocks.verify.mockResolvedValue({ verified: true, walletId, amount: 2500, pendingApproval: true });
  const { pay, close } = renderOnlineHandoff();
  act(() => {
    pay.click();
    pay.click();
  });
  await waitFor(() => expect(close).toHaveBeenCalledExactlyOnceWith(false));
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith({ walletId, amount: 2500 });
  expect(mocks.verify).toHaveBeenCalledExactlyOnceWith(checkoutReply);
  expect(mocks.success).toHaveBeenCalledWith("Payment submitted for review", expect.any(Object));
  expect(mocks.fund).not.toHaveBeenCalled();
});
