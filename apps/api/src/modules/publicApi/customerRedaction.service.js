import { Order } from '../orders/order.model.js';
import { internalStatusesFor } from '../orders/publicStatus.js';
import { WebhookEvent } from '../webhooks/webhook.models.js';
import { writeAudit } from '../../services/audit.service.js';

/**
 * Data erasure for an end customer of a client (right-to-erasure requests the client receives).
 * Removes the customer's name, email, phone and street address from the client's closed API orders
 * (delivered or cancelled) and from the stored webhook events for them. City, state and pincode are kept
 * for tax and shipping records. Open orders are left intact — they still have to be delivered — and are
 * counted so the client can repeat the request once they close. Cached Idempotency-Key responses expire
 * within 24 hours; request logs never contain bodies.
 */

const REDACTED = '[redacted]';
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export async function redactCustomer({ apiKey, email, req }) {
  const match = { tenantId: apiKey.tenantId, source: 'api', 'customerSnapshot.email': new RegExp(`^${escapeRe(email.trim())}$`, 'i') };
  const closed = [...internalStatusesFor('delivered'), ...internalStatusesFor('cancelled')];
  const [toRedact, open] = await Promise.all([
    Order.find({ ...match, status: { $in: closed } }).select('_id').lean(),
    Order.countDocuments({ ...match, status: { $nin: closed } }),
  ]);
  const ids = toRedact.map((o) => o._id);
  const now = new Date();
  if (ids.length) {
    await Order.updateMany(
      { tenantId: apiKey.tenantId, _id: { $in: ids } },
      {
        $set: {
          customerSnapshot: { name: REDACTED, email: '', phone: '' },
          'shippingAddress.name': REDACTED,
          'shippingAddress.phone': '',
          'shippingAddress.line1': REDACTED,
          'shippingAddress.line2': '',
          redactedAt: now,
        },
      },
    );
    await WebhookEvent.updateMany(
      { tenantId: apiKey.tenantId, orderId: { $in: ids } },
      {
        $set: {
          'payload.data.object.customer': { name: REDACTED, email: '', phone: '' },
          'payload.data.object.shipping_address.name': REDACTED,
          'payload.data.object.shipping_address.phone': '',
          'payload.data.object.shipping_address.line1': REDACTED,
          'payload.data.object.shipping_address.line2': '',
        },
      },
    );
  }
  // The audit trail records that an erasure happened, never the email itself.
  writeAudit({ req, action: 'customer.redact', entityType: 'Order', entityId: null, after: { redactedOrders: ids.length, openOrders: open } });
  return { object: 'customer_redaction', redacted_orders: ids.length, open_orders: open, redacted_at: now.toISOString() };
}
