type RazorpayHandlerResponse = {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
};

type RazorpayCheckoutOptions = {
  key: string;
  amount: number;
  currency: string;
  order_id: string;
  name: string;
  description?: string;
  prefill?: { name?: string; email?: string; contact?: string; method?: string };
  method?: {
    netbanking?: boolean;
    card?: boolean;
    upi?: boolean;
    wallet?: boolean;
  };
  theme?: { color?: string };
  handler: (response: RazorpayHandlerResponse) => void;
  modal?: { confirm_close?: boolean; ondismiss?: () => void };
  callback_url?: string;
  redirect?: boolean;
};

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayCheckoutOptions) => { open: () => void };
  }
}

export function loadRazorpayScript(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[src="https://checkout.razorpay.com/v1/checkout.js"]');
    if (existing) {
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () => reject(new Error("Failed to load Razorpay")));
      return;
    }

    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Failed to load Razorpay checkout"));
    document.body.appendChild(script);
  });
}

export type RazorpayOrderPayload = {
  orderId: string;
  amount: number;
  amountPaise: number;
  currency: string;
  keyId: string;
  paymentId: string;
  walletId?: string;
  callbackUrl?: string;
};

export async function openRazorpayCheckout(opts: {
  order: RazorpayOrderPayload | Omit<RazorpayOrderPayload, "walletId">;
  walletName?: string;
  title?: string;
  description?: string;
  /** Prefer a payment family in checkout (card vs UPI/netbanking). */
  preferredMethod?: "card" | "upi";
  onSuccess: (response: RazorpayHandlerResponse) => void | Promise<void>;
  onDismiss?: () => void;
  confirmClose?: boolean;
  callbackUrl?: string;
  redirect?: boolean;
}): Promise<void> {
  await loadRazorpayScript();
  const RazorpayCtor = window.Razorpay;
  if (!RazorpayCtor) {
    throw new Error("Razorpay checkout is unavailable");
  }

  const methodPreference =
    opts.preferredMethod === "card"
      ? { card: true, netbanking: false, upi: false, wallet: false }
      : opts.preferredMethod === "upi"
        ? { card: false, netbanking: true, upi: true, wallet: false }
        : undefined;

  return new Promise((resolve, reject) => {
    let completed = false;
    const rzp = new RazorpayCtor({
      key: opts.order.keyId,
      amount: opts.order.amountPaise,
      currency: opts.order.currency,
      order_id: opts.order.orderId,
      name: opts.title ?? "Shelf Merch",
      description: opts.description ?? (opts.walletName ? `Add funds to ${opts.walletName}` : "Complete your order"),
      ...(methodPreference ? { method: methodPreference } : {}),
      ...(opts.preferredMethod ? { prefill: { method: opts.preferredMethod } } : {}),
      theme: { color: "#3D5FD9" },
      ...(opts.callbackUrl ? { callback_url: opts.callbackUrl } : {}),
      ...(opts.redirect ? { redirect: true } : {}),
      handler: (response) => {
        if (completed) return;
        completed = true;
        Promise.resolve().then(() => opts.onSuccess(response)).then(resolve, reject);
      },
      modal: {
        ...(opts.confirmClose ? { confirm_close: true } : {}),
        ondismiss: () => {
          if (completed) return;
          completed = true;
          opts.onDismiss?.();
          reject(new Error("Payment cancelled"));
        },
      },
    });

    rzp.open();
  });
}
