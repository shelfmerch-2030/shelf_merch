/** @vitest-environment happy-dom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter, useLocation } from "react-router";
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
  mocks.create.mockResolvedValue({
    orderId: checkoutReply.razorpay_order_id,
    callbackUrl: "https://api.example.test/api/v1/payments/razorpay/callback",
  });
});
afterEach(cleanup);

function Harness({ close }: { close: (open: boolean) => void }) {
  const [open, setOpen] = useState(true);
  const { pathname, search, hash } = useLocation();
  return (
    <>
      <output data-testid="location">{pathname}{search}{hash}</output>
      <AddFundsDialog open={open} onOpenChange={value => {
        close(value);
        setOpen(value);
      }} walletId={walletId} walletName="Company Wallet" />
    </>
  );
}

function renderTopup(deepLink = true) {
  const close = vi.fn();
  const entry = deepLink
    ? `/dashboard/wallets?wallet=${walletId}&addFunds=1&payment=online&amount=2500&redirectUrl=https%3A%2F%2Fexample.invalid%2F#budget`
    : "/dashboard/wallets";
  render(<MemoryRouter initialEntries={[entry]}><Harness close={close} /></MemoryRouter>);
  if (!deepLink) {
    fireEvent.click(screen.getByRole("button", { name: "₹10,000" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: /Online Payment/ }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
  }
  return { pay: screen.getByRole("button", { name: "Pay with Razorpay" }), close };
}

it.each([true, false])("releases the parent dialog before checkout opens (deep link %s)", async deepLink => {
  let pointerEventsAtOpen: string | undefined;
  mocks.checkout.mockImplementation(async () => {
    pointerEventsAtOpen = document.body.style.pointerEvents;
    throw new Error("Payment cancelled");
  });
  const { pay } = renderTopup(deepLink);
  expect(document.body.style.pointerEvents).toBe("none");
  fireEvent.click(pay);
  await waitFor(() => expect(mocks.info).toHaveBeenCalledWith("Payment cancelled"));
  expect(pointerEventsAtOpen).not.toBe("none");
  expect(mocks.checkout).toHaveBeenCalledWith(expect.objectContaining({ confirmClose: true }));
});

it("returns a ChatGPT online handoff through the ShelfMerch payment callback", async () => {
  mocks.checkout.mockRejectedValue(new Error("Payment cancelled"));
  const { pay } = renderTopup();
  fireEvent.click(pay);
  await waitFor(() => expect(mocks.checkout).toHaveBeenCalledOnce());
  expect(mocks.checkout).toHaveBeenCalledWith(expect.objectContaining({
    callbackUrl: "https://api.example.test/api/v1/payments/razorpay/callback",
    redirect: true,
  }));
});

it("exits a deep link to the same wallet without following redirectUrl or reopening checkout", async () => {
  mocks.checkout.mockRejectedValue(new Error("Payment cancelled"));
  const { pay, close } = renderTopup();
  expect(screen.queryByLabelText("Purchase Order number")).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
  fireEvent.click(pay);
  await waitFor(() => expect(mocks.info).toHaveBeenCalledWith("Payment cancelled"));
  expect(mocks.verify).not.toHaveBeenCalled();
  expect(mocks.persist).not.toHaveBeenCalled();
  expect(mocks.fund).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledExactlyOnceWith(false);
  expect(screen.getByTestId("location").textContent).toBe(`/dashboard/wallets?wallet=${walletId}#budget`);
  expect(screen.queryByRole("button", { name: "Pay with Razorpay" })).toBeNull();
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith({ walletId, amount: 2500 });
  expect(mocks.checkout).toHaveBeenCalledOnce();
});

it("returns to the manual review after exit and opens again only on another Pay click", async () => {
  mocks.checkout.mockRejectedValue(new Error("Payment cancelled"));
  const { pay, close } = renderTopup(false);
  fireEvent.click(pay);
  await waitFor(() => expect(mocks.info).toHaveBeenCalledOnce());
  expect(mocks.checkout).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Pay with Razorpay" }));
  await waitFor(() => expect(mocks.info).toHaveBeenCalledTimes(2));
  expect(mocks.checkout).toHaveBeenCalledTimes(2);
  expect(mocks.verify).not.toHaveBeenCalled();
  expect(mocks.persist).not.toHaveBeenCalled();
});

it("keeps a failed verification separate from a created checkout order", async () => {
  mocks.checkout.mockImplementation(({ onSuccess }) => onSuccess(checkoutReply));
  mocks.verify.mockResolvedValue({ verified: false, walletId });
  const { pay, close } = renderTopup();
  fireEvent.click(pay);
  await waitFor(() => expect(mocks.error).toHaveBeenCalledWith("Payment verification failed"));
  expect(mocks.success).not.toHaveBeenCalled();
  expect(mocks.persist).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it("creates one order and verifies once for duplicate confirms and checkout callbacks", async () => {
  mocks.checkout.mockImplementation(({ onSuccess }) => Promise.all([onSuccess(checkoutReply), onSuccess(checkoutReply)]));
  mocks.verify.mockResolvedValue({ verified: true, walletId, amount: 2500, pendingApproval: true });
  const { pay, close } = renderTopup();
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
