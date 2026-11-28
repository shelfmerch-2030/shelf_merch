import { Shipment, SHIPMENT_EXCEPTION_STATUSES } from './shipment.model.js';
import { Order } from '../orders/order.model.js';
import { Recipient } from '../campaigns/recipient.model.js';
import { transitionState, canTransition } from '../../services/stateMachine.service.js';
import { sendNotificationEmail } from '../../services/email.service.js';
import { ApiError, ConflictError, NotFoundError } from '../../utils/errors.js';
import { cancelDelhiveryShipment, createDelhiveryShipment, delhiveryTrackingUrl } from '../../services/delhivery.service.js';
import { scheduleOrderEvent } from '../webhooks/webhooks.service.js';
import { delhiveryBookingAllowed } from '../../config/deployment.js';
import { getPagination, paginatedResponse } from '../../utils/pagination.js';
import { assertOrderShippable } from '../platform/productionQc.service.js';
import { scheduleOrderDispatchedSlackNotification, scheduleDeliveryFailedIfNeeded } from '../integrations/slack/slackNotify.service.js';

function buildFilter(query) {
  const filter = {};
  if (query.status) filter.status = query.status;
  if (query.tenantId) filter.tenantId = query.tenantId;
  if (query.orderId) filter.orderId = query.orderId;
  if (query.courier) filter.courier = { $regex: query.courier, $options: 'i' };
  if (query.awb) filter.awb = query.awb;
  return filter;
}

export async function listShipments({ query }) {
  const { page, limit, skip } = getPagination(query);
  const filter = buildFilter(query);

  const [items, total] = await Promise.all([
    Shipment.find(filter).setOptions({ skipTenantGuard: true }).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Shipment.countDocuments(filter).setOptions({ skipTenantGuard: true }),
  ]);

  const orderIds = items.map((s) => s.orderId);
  const orders = await Order.find({ _id: { $in: orderIds } })
    .setOptions({ skipTenantGuard: true })
    .select('orderNumber status shippingAddress.name recipientId source')
    .lean();
  const orderById = Object.fromEntries(orders.map((o) => [String(o._id), o]));

  const enriched = items.map((s) => {
    const order = orderById[String(s.orderId)];
    return {
      ...s,
      orderNumber: order?.orderNumber ?? '',
      recipientName: order?.shippingAddress?.name ?? '',
      // API / external orders: the client emails its own customer (from our webhooks); we never do.
      clientNotifiesCustomer: Boolean(order && !order.recipientId),
    };
  });

  return paginatedResponse(enriched, total, { page, limit });
}

export async function getShipment(shipmentId) {
  const shipment = await Shipment.findById(shipmentId).setOptions({ skipTenantGuard: true });
  if (!shipment) throw new NotFoundError('Shipment not found');
  return shipment;
}

/** §3.7 Add AWB — creates the shipment for a packed order. */
export async function createShipment({ orderId, courier, awb, trackingUrl = '', eta = null, actor }) {
  const order = await Order.findById(orderId).setOptions({ skipTenantGuard: true });
  if (!order) throw new NotFoundError('Order not found');
  if (order.status !== 'packed') throw new ApiError(422, 'The order must be packed before requesting shipment.', 'ORDER_NOT_SHIPPABLE');
  await assertOrderShippable(order);

  const existing = await Shipment.findOne({ orderId: order._id, tenantId: order.tenantId });
  if (existing) throw new ConflictError('A shipment already exists for this order');

  let shipment;
  try {
    shipment = await Shipment.create({
      tenantId: order.tenantId,
      orderId: order._id,
      courier,
      awb,
      trackingUrl,
      eta,
      status: 'pending',
      statusHistory: [{ status: 'pending', at: new Date(), actorUserId: actor?.userId ?? null, note: 'AWB added' }],
      events: [{ status: 'pending', note: `AWB ${awb} (${courier})`, at: new Date() }],
    });
  } catch (err) {
    if (err?.code === 11000) throw new ConflictError('A shipment already exists for this order');
    throw err;
  }

  order.trackingNumber = awb;
  await order.save();

  return shipment;
}

const DELHIVERY_BLOCKED_ORDER_STATUSES = ['cancelled', 'shipped', 'delivered'];

/**
 * Manifest the order on Delhivery One (so it shows on the Delhivery dashboard)
 * and record the returned AWB as this order's shipment.
 */
export async function requestDelhiveryShipment({ orderId, taskId, actor }) {
  const order = await Order.findById(orderId).setOptions({ skipTenantGuard: true });
  if (!order) throw new NotFoundError('Order not found');
  if (DELHIVERY_BLOCKED_ORDER_STATUSES.includes(order.status)) {
    throw new ApiError(422, `Cannot request a shipment for a ${order.status} order`, 'ORDER_NOT_SHIPPABLE');
  }
  const task = await assertOrderShippable(order);
  if (taskId && String(task._id) !== String(taskId)) throw new ApiError(422, 'Request shipment from the current production task.', 'STALE_TASK');
  // Checked after QC/packing (more useful errors first) but always before Delhivery is called.
  // Sandbox orders are never produced or shipped: a real courier booking would be billable.
  if (order.testMode) {
    throw new ApiError(
      409,
      'This is a test (sandbox) order — no courier is booked. Use POST /orders/{id}/simulate with a test API key to move it to shipped/delivered.',
      'TEST_ORDER_NO_COURIER',
    );
  }
  if (!delhiveryBookingAllowed()) {
    throw new ApiError(
      409,
      'Real Delhivery bookings are disabled on this local environment. Use a Delhivery staging DELHIVERY_BASE_URL, or set DELHIVERY_ALLOW_LIVE=true deliberately.',
      'COURIER_BOOKING_DISABLED',
    );
  }

  const existing = await Shipment.findOne({ orderId: order._id, tenantId: order.tenantId });
  if (existing) {
    throw new ConflictError(
      existing.awb
        ? `A shipment already exists for this order (AWB ${existing.awb})`
        : 'A shipment already exists for this order',
    );
  }

  // Reserve the order's shipment row BEFORE calling Delhivery: the unique index on orderId makes a
  // second concurrent request fail here, so a double click can never book two waybills.
  let shipment;
  try {
    shipment = await Shipment.create({
      tenantId: order.tenantId,
      orderId: order._id,
      courier: 'Delhivery',
      provider: 'delhivery',
      status: 'pending',
      statusHistory: [
        { status: 'pending', at: new Date(), actorUserId: actor?.userId ?? null, note: 'Requesting shipment on Delhivery' },
      ],
    });
  } catch (err) {
    if (err?.code === 11000) throw new ConflictError('A shipment is already being requested for this order');
    throw err;
  }

  let waybill;
  try {
    ({ waybill } = await createDelhiveryShipment(order));
  } catch (err) {
    // Nothing was booked: release the reservation so the request can be retried.
    await Shipment.deleteOne({ _id: shipment._id, tenantId: order.tenantId }).catch(() => {});
    throw err;
  }

  Object.assign(shipment, { awb: waybill, trackingUrl: delhiveryTrackingUrl(waybill) });
  shipment.statusHistory[0].note = 'Shipment requested on Delhivery';
  shipment.events.push({ status: 'pending', note: `Manifested on Delhivery, AWB ${waybill}`, at: new Date() });
  await shipment.save();

  order.trackingNumber = waybill;
  await order.save();

  return shipment;
}

/** §3.7 Bulk AWB — rows of { orderNumber, courier, awb }. Partial success allowed. */
export async function bulkAddAwb({ rows, actor }) {
  const results = [];
  for (const row of rows) {
    try {
      const order = await Order.findOne({ orderNumber: row.orderNumber }).setOptions({ skipTenantGuard: true });
      if (!order) throw new NotFoundError(`Order "${row.orderNumber}" not found`);
      const shipment = await createShipment({
        orderId: order._id,
        courier: row.courier,
        awb: row.awb,
        actor,
      });
      results.push({ orderNumber: row.orderNumber, ok: true, shipmentId: String(shipment._id) });
    } catch (err) {
      results.push({ orderNumber: row.orderNumber, ok: false, error: err.message });
    }
  }
  return {
    created: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
  };
}

/** CSV text → rows. Expected header: orderNumber,courier,awb. */
export function parseBulkAwbCsv(csvText) {
  const lines = csvText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) throw new ApiError(422, 'CSV is empty', 'INVALID_CSV');

  const header = lines[0].split(',').map((h) => h.trim());
  const idx = {
    orderNumber: header.indexOf('orderNumber'),
    courier: header.indexOf('courier'),
    awb: header.indexOf('awb'),
  };
  if (Object.values(idx).some((i) => i === -1)) {
    throw new ApiError(422, 'CSV header must be: orderNumber,courier,awb', 'INVALID_CSV');
  }

  return lines.slice(1).map((line) => {
    const cols = line.split(',').map((c) => c.trim());
    return { orderNumber: cols[idx.orderNumber], courier: cols[idx.courier], awb: cols[idx.awb] };
  });
}

/**
 * §3.7 — order advancement always goes through the order machine, never a
 * direct `.status =`. `shipped` pushes packed→shipped; `delivered` walks the
 * chain to delivered.
 */
async function syncOrderWithShipment(shipment, status, actor) {
  const order = await Order.findOne({ _id: shipment.orderId, tenantId: shipment.tenantId }).setOptions({
    skipTenantGuard: true,
  });
  if (!order) return;

  const priorStatus = order.status;
  if (status === 'shipped' && canTransition('order', order.status, 'shipped')) {
    transitionState('order', order, 'shipped', actor, 'Shipment dispatched');
  }
  if (status === 'delivered') {
    if (order.status === 'packed' && canTransition('order', 'packed', 'shipped')) {
      transitionState('order', order, 'shipped', actor, 'Shipment delivered');
    }
    if (order.status === 'shipped' && canTransition('order', 'shipped', 'delivered')) {
      transitionState('order', order, 'delivered', actor, 'Shipment delivered');
    }
  }
  if (shipment.awb && !order.trackingNumber) order.trackingNumber = shipment.awb;
  await order.save();

  // Slack Phase 2: notify once when the order newly reaches (or passes through) shipped.
  const becameShipped =
    priorStatus !== 'shipped' &&
    (order.status === 'shipped' ||
      (priorStatus === 'packed' && order.status === 'delivered'));
  scheduleOrderDispatchedSlackNotification(order, becameShipped);
}

export async function addShipmentEvent({ shipmentId, status, location, note, at, actor, providerEventId }) {
  const shipment = await getShipment(shipmentId);
  if (['shipped', 'in_transit', 'out_for_delivery', 'delivered'].includes(status)) {
    const order = await Order.findOne({ _id: shipment.orderId, tenantId: shipment.tenantId });
    if (!order) throw new NotFoundError('Order not found');
    await assertOrderShippable(order);
  }
  const eventAt = at ?? new Date();
  const priorStatus = shipment.status;

  shipment.events.push({ status, location: location ?? '', note: note ?? '', at: eventAt, providerEventId });
  if (shipment.status !== status) {
    transitionState('shipment', shipment, status, actor, note ?? '');
  }
  if (status === 'delivered') shipment.deliveredAt = eventAt;

  await shipment.save();
  await syncOrderWithShipment(shipment, status, actor);
  await scheduleDeliveryFailedIfNeeded({ shipment, priorStatus, note });
  emitTrackingEvents(shipment, { priorStatus });
  return shipment;
}

/**
 * Client webhooks for tracking detail (public-API orders; both are opt-in event types):
 *   order.tracking_updated — every new tracking event
 *   order.delivery_failed  — the shipment newly entered an exception (RTO, lost, damaged, delayed)
 */
function emitTrackingEvents(shipment, { priorStatus }) {
  const ref = { _id: shipment.orderId, tenantId: shipment.tenantId };
  scheduleOrderEvent(ref, 'order.tracking_updated');
  if (SHIPMENT_EXCEPTION_STATUSES.includes(shipment.status) && shipment.status !== priorStatus) {
    scheduleOrderEvent(ref, 'order.delivery_failed');
  }
}

/** Record a courier scan that doesn't change the shipment status (tracking history only). */
export async function recordShipmentScan({ shipmentId, location, note, at, providerEventId }) {
  const shipment = await getShipment(shipmentId);
  shipment.events.push({ status: shipment.status, location: location ?? '', note: note ?? '', at: at ?? new Date(), providerEventId });
  await shipment.save();
  emitTrackingEvents(shipment, { priorStatus: shipment.status });
  return shipment;
}

/**
 * Cancel a shipment that hasn't been picked up: cancels the waybill on Delhivery (when it was booked
 * there) and removes the shipment so a new one can be requested. The order keeps its status.
 */
export async function cancelShipment({ shipmentId, reason = '', actor = null }) {
  const shipment = await getShipment(shipmentId);
  if (!['pending', 'packed'].includes(shipment.status)) {
    throw new ApiError(409, `This shipment is ${shipment.status} and can no longer be cancelled.`, 'SHIPMENT_NOT_CANCELLABLE');
  }
  if (shipment.provider === 'delhivery' && shipment.awb) await cancelDelhiveryShipment(shipment.awb);
  shipment.statusHistory.push({ status: shipment.status, at: new Date(), actorUserId: actor?.userId ?? null, note: `Cancelled${reason ? `: ${reason}` : ''}` });
  shipment.deletedAt = new Date();
  await shipment.save();
  await Order.updateOne({ _id: shipment.orderId, tenantId: shipment.tenantId, trackingNumber: shipment.awb }, { $set: { trackingNumber: '' } });
  return shipment;
}

export async function updateShipment({ shipmentId, patch }) {
  const shipment = await getShipment(shipmentId);
  const allowed = ['courier', 'awb', 'trackingUrl', 'eta'];
  for (const key of allowed) {
    if (patch[key] !== undefined) shipment[key] = patch[key];
  }
  await shipment.save();
  return shipment;
}

/** §3.7 — resend the tracking link to the recipient on file. */
export async function resendTrackingLink({ shipmentId }) {
  const shipment = await getShipment(shipmentId);
  const order = await Order.findOne({ _id: shipment.orderId, tenantId: shipment.tenantId }).setOptions({
    skipTenantGuard: true,
  });
  if (!order) throw new NotFoundError('Order not found for this shipment');

  // ShelfMerch never contacts a client's end customers: for API / external orders the client is
  // notified by webhooks (order.shipped carries courier, AWB and tracking URL) and emails its own customers.
  if (!order.recipientId) {
    throw new ApiError(
      409,
      'This order came from a client integration — the client notifies its own customer (via the order.shipped webhook). ShelfMerch does not email end customers of API orders.',
      'CLIENT_NOTIFIES_CUSTOMER',
    );
  }
  const recipient = await Recipient.findOne({ _id: order.recipientId, tenantId: order.tenantId }).setOptions({
    skipTenantGuard: true,
  });
  if (!recipient?.email) {
    throw new ApiError(422, 'No recipient email on file for this order', 'NO_RECIPIENT_EMAIL');
  }

  await sendNotificationEmail({
    to: recipient.email,
    title: `Tracking update for order ${order.orderNumber}`,
    body: `Your gift is on its way via ${shipment.courier || 'our courier'} (AWB ${shipment.awb}).`,
    link: shipment.trackingUrl || `/redeem/track/${order.orderNumber}`,
  });

  return { sent: true, to: recipient.email };
}
