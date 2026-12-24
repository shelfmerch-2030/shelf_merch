import * as paymentsService from './payments.service.js';
import { writeAudit } from '../../services/audit.service.js';
import { env } from '../../config/env.js';
import { Tenant } from '../tenants/tenant.model.js';

/** Checkout returns to the public site origin. CLIENT_URL may include the Google OAuth SPA path. */
function checkoutReturnOrigin() {
  for (const value of [env.APP_URL, env.BASE_URL, env.CLIENT_URL]) {
    const raw = String(value || '').trim();
    if (!raw) continue;
    try {
      const url = new URL(raw);
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin;
    } catch {
      // Ignore malformed public URL config and try the next candidate.
    }
  }
  return '';
}

export async function createRazorpayOrder(req, res) {
  const result = await paymentsService.createRazorpayOrder({
    tenantId: req.tenantId,
    userId: req.user.userId,
    walletId: req.body.walletId,
    amountInr: req.body.amount,
    purpose: req.body.purpose,
    checkoutReturn: req.body.checkoutReturn,
  });
  writeAudit({
    req,
    action: 'payment.razorpay_order_created',
    entityType: 'Payment',
    entityId: result.paymentId,
    after: { orderId: result.orderId, amount: result.amount },
  });
  res.status(201).json(result);
}

export async function verifyRazorpayPayment(req, res) {
  const result = await paymentsService.verifyWalletPayment({
    tenantId: req.tenantId,
    userId: req.user.userId,
    razorpayOrderId: req.body.razorpay_order_id,
    razorpayPaymentId: req.body.razorpay_payment_id,
    razorpaySignature: req.body.razorpay_signature,
  });
  writeAudit({
    req,
    action: 'payment.razorpay_verified',
    entityType: 'Payment',
    entityId: result.paymentId,
    after: { walletId: result.walletId, amount: result.amount, status: result.status },
  });
  res.json(result);
}

export async function razorpayCheckoutCallback(req, res) {
  const result = await paymentsService.settleCheckoutCallback({
    razorpayOrderId: req.body?.razorpay_order_id,
    razorpayPaymentId: req.body?.razorpay_payment_id,
    razorpaySignature: req.body?.razorpay_signature,
  });
  const client = checkoutReturnOrigin();
  let location = `${client}/dashboard/wallets?wallet=${encodeURIComponent(result.walletId)}&payment=received`;
  if (result.checkoutReturn === 'copilot') {
    const tenant = result.tenantId
      ? await Tenant.findById(result.tenantId).select('slug').lean()
      : null;
    const slug = String(tenant?.slug || '').trim();
    if (slug) {
      location = `${client}/${encodeURIComponent(slug)}/copilot?wallet=${encodeURIComponent(result.walletId)}&payment=received`;
    }
  }
  res.redirect(303, location);
}

export async function razorpayWebhook(req, res) {
  const signature = req.headers['x-razorpay-signature'];
  if (!signature) {
    return res.status(400).json({ error: { code: 'MISSING_SIGNATURE', message: 'X-Razorpay-Signature required' } });
  }
  const result = await paymentsService.handleRazorpayWebhook(req.body, signature);
  res.json({ received: true, ...result });
}
