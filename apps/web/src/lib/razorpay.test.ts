/** @vitest-environment happy-dom */
import { afterEach, expect, it, vi } from "vitest";
import { openRazorpayCheckout } from "./razorpay";

type Options = ConstructorParameters<NonNullable<Window["Razorpay"]>>[0];
const order = { orderId: "test_order", paymentId: "test", amount: 2500, amountPaise: 250000, currency: "INR", keyId: "test_key" };
const response = { razorpay_order_id: order.orderId, razorpay_payment_id: "test_payment", razorpay_signature: "test_signature" };

function mockCheckout() {
  const open = vi.fn();
  let options: Options;
  vi.stubGlobal("Razorpay", class {
    constructor(config: Options) {
      options = config;
    }
    open = open;
  });
  return { open, options: () => options };
}

afterEach(() => vi.unstubAllGlobals());

it("requests Razorpay's exit prompt and cancels only after native dismissal", async () => {
  const checkout = mockCheckout();
  const onDismiss = vi.fn();
  const onSuccess = vi.fn();
  const pending = openRazorpayCheckout({ order, confirmClose: true, onDismiss, onSuccess });
  const cancelled = expect(pending).rejects.toThrow("Payment cancelled");
  await vi.waitFor(() => expect(checkout.open).toHaveBeenCalledOnce());
  const options = checkout.options();
  expect(options.modal?.confirm_close).toBe(true);

  // Razorpay owns the exit prompt. Continuing payment does not call ondismiss.
  expect(onDismiss).not.toHaveBeenCalled();
  options.modal?.ondismiss?.();
  await cancelled;
  options.modal?.ondismiss?.();
  options.handler(response);
  expect(onDismiss).toHaveBeenCalledOnce();
  expect(onSuccess).not.toHaveBeenCalled();
});

it("sends Razorpay back to ShelfMerch when checkout uses a callback URL", async () => {
  const checkout = mockCheckout();
  const pending = openRazorpayCheckout({
    order,
    callbackUrl: "https://api.example.test/api/v1/payments/razorpay/callback",
    redirect: true,
    onSuccess: vi.fn(),
  });
  await vi.waitFor(() => expect(checkout.open).toHaveBeenCalledOnce());
  expect(checkout.options()).toMatchObject({
    callback_url: "https://api.example.test/api/v1/payments/razorpay/callback",
    redirect: true,
  });
  checkout.options().handler(response);
  await pending;
});

it("lets a successful checkout callback finish verification even if dismissal follows it", async () => {
  const checkout = mockCheckout();
  const onDismiss = vi.fn();
  const onSuccess = vi.fn(async () => {});
  const pending = openRazorpayCheckout({ order, onDismiss, onSuccess });
  await vi.waitFor(() => expect(checkout.open).toHaveBeenCalledOnce());
  const options = checkout.options();
  expect(options.modal?.confirm_close).toBeUndefined();
  options.handler(response);
  options.modal?.ondismiss?.();
  options.handler(response);
  await pending;
  expect(onSuccess).toHaveBeenCalledExactlyOnceWith(response);
  expect(onDismiss).not.toHaveBeenCalled();
});
