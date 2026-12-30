import { sanitizeOrderItems } from '../orders/order.model.js';
import { publicStatus } from '../orders/publicStatus.js';

export { PUBLIC_ORDER_STATUSES, internalStatusesFor, publicStatus } from '../orders/publicStatus.js';

const iso = (d) => (d ? new Date(d).toISOString() : null);
const DEFAULT_PRODUCTION_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Estimated dispatch date: the slowest line's production time from `from` (calendar days).
 * ShelfMerch ops can override it per order (ProductionTask.expectedDispatchAt).
 */
export function estimateShipDate(items, from, override = null) {
  if (override) return iso(override);
  if (!from) return null;
  const days = Math.max(DEFAULT_PRODUCTION_DAYS, ...items.map((i) => Number(i.productionDays) || 0));
  return iso(new Date(new Date(from).getTime() + days * DAY_MS));
}

function requestedOf(i) {
  const r = i.requested;
  if (!r) return null;
  return {
    sku: r.sku ?? null,
    product_id: r.productId ?? null,
    variant_id: r.variantId ?? null,
    size: r.size ?? null,
    color: r.color ?? null,
  };
}

/** How the line's decoration charge was worked out, per print area. */
function decorationOf(i) {
  if (Array.isArray(i.decoration) && i.decoration.length) {
    return i.decoration.map((d) => ({
      area: d.key,
      method: d.method ?? null,
      width_in: d.widthIn ?? null,
      height_in: d.heightIn ?? null,
      price: d.priceInr ?? 0,
      sized_by: d.sizedBy ?? 'placement',
    }));
  }
  // Branded listings record it on their placements (sized from the saved design).
  return (i.placements ?? [])
    .filter((p) => p.decorationInr != null && p.method)
    .map((p) => ({ area: p.key, method: p.method, width_in: p.artWidthIn ?? null, height_in: p.artHeightIn ?? null, price: p.decorationInr, sized_by: 'design' }));
}

export function serializePrintPlacement(p) {
  return {
    area: p.key,
    artwork_url: p.artworkUrl || null,
    file_id: p.fileId ? String(p.fileId) : null,
    rotation_deg: p.rot || 0,
    method: p.method ?? null,
    width_in: p.widthIn,
    height_in: p.heightIn,
    left_in: p.leftIn,
    top_in: p.topIn,
    ...(p.requestedWidthIn != null ? { requested_width_in: p.requestedWidthIn, requested_height_in: p.requestedHeightIn } : {}),
    ...(p.requestedLeftIn != null ? { requested_left_in: p.requestedLeftIn } : {}),
    ...(p.requestedTopIn != null ? { requested_top_in: p.requestedTopIn } : {}),
    effective_dpi: p.effectiveDpi ?? null,
    low_resolution: Boolean(p.lowResolution),
  };
}

/** One order line (also used by quotes, where lines have no id yet). */
export function serializeOrderLine(i) {
  return {
    id: i._id ? String(i._id) : null,
    reference: i.reference ?? null,
    sku: i.sku ?? '',
    product_id: i.catalogProductId ? String(i.catalogProductId) : null,
    name: i.name ?? '',
    quantity: i.qty,
    size: i.variant?.size ?? null,
    color: i.variant?.color ?? null,
    unit_price: i.unitPriceInr ?? 0,
    // Per-unit printing/embroidery charge, already included in unit_price.
    decoration_price: i.decorationInr ?? 0,
    decoration: decorationOf(i),
    image_url: i.imageUrl || null,
    mockup_url: i.clientMockup?.frontUrl || null,
    mockup_back_url: i.clientMockup?.backUrl || null,
    artwork_url: i.artworkUrl || null,
    // What the client sent for this line (sku/ids/size/colour), so any difference is visible.
    requested: requestedOf(i),
    // Effective print placements; empty for lines placed by a listing or without exact placements.
    print_areas: (i.placements ?? [])
      .filter((p) => Number(p.widthIn) > 0)
      .map(serializePrintPlacement),
  };
}

const OPEN_STATUSES = ['received', 'in_production', 'on_hold'];

/** Courier tracking history, newest first (at most 50). */
function trackingEvents(shipment) {
  return (shipment?.events ?? [])
    .slice(-50)
    .reverse()
    .map((e) => ({ status: e.status, description: e.note || null, location: e.location || null, at: iso(e.at) }));
}

function serializeShipment(s) {
  return {
    id: String(s._id),
    courier: s.courier || null,
    awb: s.awb || null,
    url: s.trackingUrl || null,
    status: s.status,
    estimated_delivery: iso(s.eta),
    delivered_at: iso(s.deliveredAt),
    events: trackingEvents(s),
  };
}

/**
 * Order (+ optional shipment, + extras such as the production task's dispatch date) → the documented
 * public order object.
 */
export function serializePublicOrder(order, shipment = null, extras = {}) {
  const o = order?.toObject ? order.toObject() : order;
  const addr = o.shippingAddress ?? {};
  const status = publicStatus(o.status);
  const items = sanitizeOrderItems(o.items ?? []);
  return {
    object: 'order',
    id: String(o._id),
    number: o.orderNumber,
    external_id: o.apiRef?.externalId ?? null,
    status,
    test: Boolean(o.testMode),
    customer: {
      name: o.customerSnapshot?.name ?? '',
      email: o.customerSnapshot?.email ?? '',
      phone: o.customerSnapshot?.phone ?? '',
    },
    shipping_address: {
      name: addr.name ?? '',
      phone: addr.phone ?? '',
      line1: addr.line1 ?? '',
      line2: addr.line2 ?? '',
      city: addr.city ?? '',
      state: addr.state ?? '',
      pincode: addr.pincode ?? '',
      country: addr.country ?? 'IN',
    },
    items: items.map(serializeOrderLine),
    cancelled_items: (o.cancelledItems ?? []).map((c) => ({
      id: c.itemId ? String(c.itemId) : null,
      reference: c.reference ?? null,
      sku: c.sku ?? '',
      name: c.name ?? '',
      quantity: c.qty,
      size: c.variant?.size ?? null,
      color: c.variant?.color ?? null,
      reason: c.reason || null,
      cancelled_at: iso(c.at),
    })),
    amounts: {
      currency: 'INR',
      subtotal: o.amountBreakdown?.subtotal ?? 0,
      // Decoration (printing/embroidery) within subtotal: Σ decoration_price × quantity.
      decoration: items.reduce((sum, i) => sum + (Number(i.decorationInr) || 0) * (Number(i.qty) || 0), 0),
      shipping: o.amountBreakdown?.shipping ?? 0,
      // Prices are GST-inclusive: `tax` (added on top) is always 0; the GST inside the total is tax_included.
      tax: o.amountBreakdown?.gst ?? 0,
      tax_inclusive: true,
      tax_included: o.amountBreakdown?.taxIncluded ?? null,
      taxable_amount: o.amountBreakdown?.taxableAmount ?? null,
      total: o.amountBreakdown?.total ?? 0,
    },
    shipping_method: o.shippingMethod ?? 'standard',
    shipping_charge: serializeShippingCharge(o.shippingCharge),
    estimated_ship_date: OPEN_STATUSES.includes(status) ? estimateShipDate(items, o.createdAt, extras.expectedDispatchAt) : null,
    estimated_delivery_date: iso(shipment?.eta),
    tracking: shipment || o.trackingNumber
      ? {
          courier: shipment?.courier || null,
          awb: shipment?.awb || o.trackingNumber || null,
          url: shipment?.trackingUrl || null,
          status: shipment?.status ?? null,
          estimated_delivery: iso(shipment?.eta),
          events: trackingEvents(shipment),
        }
      : null,
    // One entry per parcel. Today an order ships as one parcel; the array is ready for split shipments.
    shipments: shipment ? [serializeShipment(shipment)] : [],
    replacement_of: o.replacementOfOrderId ? String(o.replacementOfOrderId) : null,
    notes: o.notes ?? null,
    metadata: o.metadata ?? {},
    created_at: iso(o.createdAt),
    updated_at: iso(o.updatedAt),
  };
}

/** How the shipping amount was worked out (shipping rate card); null when shipping wasn't charged. */
export function serializeShippingCharge(c) {
  if (!c || c.amountInr == null) return null;
  return {
    amount: c.amountInr,
    zone: c.zone,
    weight_grams: c.weightGrams,
    chargeable_weight_grams: c.chargeableWeightGrams,
    free: Boolean(c.free),
    source: c.source ?? 'rate_card',
  };
}
