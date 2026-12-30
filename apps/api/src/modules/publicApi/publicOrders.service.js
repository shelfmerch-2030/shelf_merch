import { CatalogProduct } from '../catalog/catalogProduct.model.js';
import { Order } from '../orders/order.model.js';
import { createOrderWithNumber } from '../orders/orderNumber.js';
import { resolveLineItems } from '../orders/orderItemResolver.js';
import { Shipment } from '../shipments/shipment.model.js';
import { ProductionTask } from '../platform/productionTask.model.js';
import { computeAmountBreakdown, withShipping } from '../../services/pricing.service.js';
import { quoteOrderShipping } from '../shippingRates/shippingRates.service.js';
import { canTransition, transitionState } from '../../services/stateMachine.service.js';
import { scheduleOrderEvent } from '../webhooks/webhooks.service.js';
import { PublicApiError } from './publicApi.errors.js';
import { buildPlacements, fetchArtworkInfo, serializePrintAreas } from './printAreas.js';
import { cursorOf, invalidCursor, limitOf, listResponse } from './pagination.js';
import { attachStockToOrder, restoreStock, takeStock } from './orderStock.js';
import { checkDelhiveryPincode } from '../../services/delhivery.service.js';
import { loadFiles } from './apiFiles.service.js';
import { applyDecoration } from './decoration.js';
import { internalStatusesFor, publicStatus, serializeOrderLine, serializePrintPlacement, serializePublicOrder, serializeShippingCharge, estimateShipDate } from './publicOrder.serializer.js';

/** Statuses in which a client may still edit or cancel. */
const RECEIVED_STATUSES = ['created', 'approved'];
export const BULK_ORDERS_MAX = 50;

function isTestKey(apiKey) {
  return apiKey.mode === 'test';
}

/** Every public query is confined to the key's tenant, API orders, and the key's mode. */
function scopeFilter(apiKey) {
  return { tenantId: apiKey.tenantId, source: 'api', testMode: isTestKey(apiKey) };
}

function normalizeCountry(c) {
  const v = String(c ?? '').trim();
  if (!v || /^india$/i.test(v)) return 'IN';
  return v.toUpperCase();
}

/** Field-level address checks beyond schema shape (couriers need these). */
function addressDetails(addr) {
  const details = [];
  const add = (field, code, message) => details.push({ param: `shipping_address.${field}`, code, message });
  if (addr.country === 'IN' && !/^\d{6}$/.test(addr.pincode)) add('pincode', 'invalid_pincode', 'Indian pincodes have 6 digits');
  if (String(addr.phone).replace(/\D/g, '').length < 10) add('phone', 'invalid_phone', 'Phone must have at least 10 digits');
  return details;
}

/**
 * Courier serviceability for an Indian pincode. → { serviceable: true|false|null, … }; null = not checked
 * (courier not configured or unreachable) — callers fail open so an outage never blocks orders.
 */
export async function validateAddress({ pincode, city, state, country }) {
  const pin = String(pincode ?? '').replace(/\s+/g, '');
  if (normalizeCountry(country) !== 'IN' || !/^\d{6}$/.test(pin)) {
    return { object: 'address_validation', pincode: pin, checked: false, serviceable: null, city: null, state: null, district: null, matches: null };
  }
  const r = await checkDelhiveryPincode(pin);
  if (!r) return { object: 'address_validation', pincode: pin, checked: false, serviceable: null, city: null, state: null, district: null, matches: null };
  const lc = (v) => String(v ?? '').trim().toLowerCase();
  const cityOk = !city || !r.city || lc(r.city) === lc(city) || lc(r.district) === lc(city);
  return {
    object: 'address_validation',
    pincode: pin,
    checked: true,
    serviceable: r.serviceable,
    city: r.city,
    state: r.state,
    district: r.district,
    // false when the city you sent doesn't match the pincode's city/district (a hint, not an error).
    matches: city ? cityOk : null,
  };
}

async function serviceabilityDetails(addr) {
  const v = await validateAddress(addr);
  if (v.checked && v.serviceable === false) {
    return [{ param: 'shipping_address.pincode', code: 'pincode_not_serviceable', message: `We can't deliver to pincode ${v.pincode} yet` }];
  }
  return [];
}

function buildAddress(raw) {
  return {
    name: raw.name,
    phone: raw.phone,
    line1: raw.line1,
    line2: raw.line2 ?? '',
    city: raw.city,
    state: raw.state,
    pincode: String(raw.pincode).replace(/\s+/g, ''),
    country: normalizeCountry(raw.country),
  };
}

function validationError(details, subject = 'order') {
  return new PublicApiError(422, 'validation_failed', details.length === 1 ? details[0].message : `${details.length} problems with this ${subject}`, {
    param: details[0].param,
    details,
  });
}

async function findExisting(apiKey, externalId) {
  return Order.findOne({ ...scopeFilter(apiKey), 'apiRef.externalId': externalId });
}

function orderExists(order) {
  return new PublicApiError(409, 'order_exists', `An order with external_id "${order.apiRef.externalId}" already exists`, {
    param: 'external_id',
    details: [{ param: 'external_id', code: 'order_exists', message: String(order._id) }],
  });
}

/**
 * Billing hook — API orders are not charged yet (decision deferred).
 * When billing lands: debit the tenant wallet here with ledger
 * createTransaction({ type: 'order_payment', idempotencyKey: `order_payment:${order._id}` }).
 */
async function chargeApiOrder(_order) {}

/** Shipment + latest production task: what the serializer needs beyond the order. */
async function loadExtras(orders, tenantId) {
  const ids = orders.map((o) => o._id);
  if (!ids.length) return { shipments: new Map(), tasks: new Map() };
  const [shipments, tasks] = await Promise.all([
    Shipment.find({ orderId: { $in: ids }, tenantId }).lean(),
    ProductionTask.find({ orderId: { $in: ids }, tenantId }).sort({ createdAt: -1 }).select('orderId expectedDispatchAt').lean(),
  ]);
  const taskByOrder = new Map();
  for (const t of tasks) if (!taskByOrder.has(String(t.orderId))) taskByOrder.set(String(t.orderId), t);
  return { shipments: new Map(shipments.map((s) => [String(s.orderId), s])), tasks: taskByOrder };
}

function serializeWith(order, extras) {
  const key = String(order._id);
  return serializePublicOrder(order, extras.shipments.get(key) ?? null, { expectedDispatchAt: extras.tasks.get(key)?.expectedDispatchAt ?? null });
}

export async function serializeWithShipment(order) {
  return serializeWith(order, await loadExtras([order], order.tenantId));
}

/**
 * Validate print_areas on each line and freeze them onto the resolved items as placements
 * (the format production views already render). Returns error details and the catalog products used.
 */
async function applyPrintAreas(lines, items, tenantId) {
  const withAreas = lines.map((l, i) => ({ l, i })).filter(({ l }) => l.print_areas?.length);
  if (!withAreas.length) return { details: [], productsById: new Map() };
  // Registered files (print_areas[].file_id): use the size recorded at upload — no download now.
  const files = await loadFiles(tenantId, withAreas.flatMap(({ l }) => l.print_areas.map((a) => a.file_id).filter(Boolean)));
  const fileDetails = [];
  for (const { l, i } of withAreas) {
    l.print_areas.forEach((a, j) => {
      if (!a.file_id) return;
      const f = files.get(String(a.file_id));
      if (!f) fileDetails.push({ param: `items[${i}].print_areas[${j}].file_id`, code: 'file_not_found', message: `No file ${a.file_id}` });
      else a.artwork_url = f.url;
    });
  }
  if (fileDetails.length) return { details: fileDetails };
  const known = new Map([...files.values()].map((f) => [f.url, { format: f.format, width: f.widthPx ?? undefined, height: f.heightPx ?? undefined }]));
  const urls = [...new Set(withAreas.flatMap(({ l }) => l.print_areas.map((a) => a.artwork_url)))].filter((u) => !known.has(u));
  if (urls.length > 20) {
    return { details: [{ param: 'items', code: 'too_many_artworks', message: 'A request can reference at most 20 different artwork files' }] };
  }
  const productIds = [...new Set(withAreas.map(({ i }) => String(items[i].catalogProductId)))];
  const [infos, products] = await Promise.all([
    Promise.all(urls.map((u) => fetchArtworkInfo(u))),
    CatalogProduct.find({ _id: { $in: productIds } }).select('name printAreas physicalDimensions dpi').lean(),
  ]);
  const artworkInfoByUrl = new Map([...known, ...urls.map((u, k) => [u, infos[k]])]);
  const productById = new Map(products.map((p) => [String(p._id), p]));

  const details = [];
  for (const { l, i } of withAreas) {
    const product = productById.get(String(items[i].catalogProductId));
    if (!product) {
      details.push({ param: `items[${i}]`, code: 'product_unavailable', message: 'The resolved ShelfMerch product is no longer available' });
      continue;
    }
    const { placements, errors } = buildPlacements({ product, printAreas: l.print_areas, artworkInfoByUrl, paramPrefix: `items[${i}]` });
    details.push(...errors);
    if (errors.length) continue;
    const { key: _k, artworkUrl, ...first } = placements[0];
    items[i].placements = placements;
    items[i].placement = { printCxPct: first.printCxPct, printCyPct: first.printCyPct, printWPct: first.printWPct, xPct: first.xPct, yPct: first.yPct, wPct: first.wPct, rot: first.rot };
    items[i].artworkUrl = artworkUrl;
  }
  return { details, productsById: productById };
}

/** Resolve the vendor's SKU and apply the same artwork checks used for fulfillment. */
async function prepareArtworkLines(apiKey, lines) {
  const { items, errors } = await resolveLineItems({
    tenantId: apiKey.tenantId,
    connectionId: null,
    requireActiveCatalog: true,
    lines: lines.map((i) => ({
      sku: i.sku,
      productId: i.product_id,
      variantId: i.variant_id,
      reference: i.reference,
      qty: i.quantity,
      variant: { size: i.size, color: i.color },
      artworkUrl: i.artwork_url,
      mockupUrl: i.mockup_url,
      mockupBackUrl: i.mockup_back_url,
    })),
  });
  const details = errors.map((e) => ({ param: `items[${e.index}].${e.field ?? 'sku'}`, code: e.code, message: e.message }));
  // Exact artwork placement (print_areas). Resolved items line up with the request lines when no line failed.
  if (details.length) return { items, details };
  const artwork = await applyPrintAreas(lines, items, apiKey.tenantId);
  return { items, ...artwork };
}

/** Resolve, validate and price request lines into order items. */
async function prepareLines(apiKey, lines) {
  const { items, details } = await prepareArtworkLines(apiKey, lines);
  // Decoration charge (rate card: method × printed size), once placements are known.
  if (!details.length) details.push(...(await applyDecoration(lines, items)));
  return { items, details };
}

function artworkWarnings(placement, area) {
  const warnings = [];
  if (placement.requestedWidthIn != null) {
    const inches = (width, height) => `${Number(width.toFixed(2))} × ${Number(height.toFixed(2))} in`;
    const requested = inches(placement.requestedWidthIn, placement.requestedHeightIn);
    const fitted = inches(placement.widthIn, placement.heightIn);
    const limit = inches(area.width_in, area.height_in);
    const rotation = placement.rot ? ` at ${placement.rot}°` : '';
    warnings.push({ code: 'artwork_scaled_to_fit', message: `The requested ${requested} print${rotation} exceeds the ${area.label} area (${limit}). It was scaled to ${fitted} and centred.` });
  } else if (placement.requestedLeftIn != null || placement.requestedTopIn != null) {
    warnings.push({ code: 'artwork_position_adjusted', message: `The artwork was moved to fit the ${area.label} area. The print size stays the same.` });
  }
  if (placement.lowResolution) {
    warnings.push({ code: 'artwork_low_resolution', message: `The fitted print is ${placement.effectiveDpi} DPI. Use a higher-resolution file for a sharper print.` });
  }
  return warnings;
}

/** POST /artwork/preview — check uploaded artwork before the customer confirms a design. */
export async function previewArtwork({ apiKey, body }) {
  const { items, details, productsById } = await prepareArtworkLines(apiKey, body.items);
  if (details.length) throw validationError(details, 'artwork preview');
  return {
    object: 'artwork_preview',
    items: items.map((item) => {
      const productId = String(item.catalogProductId);
      const areas = new Map(serializePrintAreas(productsById.get(productId)).map((area) => [area.key, area]));
      return {
        sku: item.sku,
        product_id: productId,
        reference: item.reference ?? null,
        print_areas: item.placements.map((placement) => {
          const area = areas.get(placement.key);
          return {
            ...serializePrintPlacement(placement),
            print_area: area,
            artwork_width_px: placement.artworkWidthPx,
            artwork_height_px: placement.artworkHeightPx,
            warnings: artworkWarnings(placement, area),
          };
        }),
      };
    }),
  };
}

/**
 * Amounts for items shipped to `pincode`: item prices plus the shipping rate card charge.
 * → { amountBreakdown, shippingCharge, details }. `shipping: false` keeps shipping at 0 (orders placed
 * before shipping was charged keep their terms when edited).
 */
async function priceOrder(items, { pincode, method = 'standard', shipping = true }) {
  if (!shipping) return { details: [], amountBreakdown: computeAmountBreakdown(items), shippingCharge: undefined };
  const q = await quoteOrderShipping({ items, pincode, method });
  if (method === 'express' && q.enabled && !q.expressEnabled) {
    return { details: [{ param: 'shipping_method', code: 'shipping_method_unavailable', message: 'Express shipping is not available right now — use standard' }] };
  }
  return {
    details: [],
    amountBreakdown: withShipping(computeAmountBreakdown(items), q.amountInr),
    shippingCharge: q.enabled
      ? { zone: q.zone, weightGrams: q.weightGrams, chargeableWeightGrams: q.chargeableWeightGrams, amountInr: q.amountInr, free: q.free, source: q.source }
      : undefined,
  };
}

/** Take physical stock for live orders. → error details (nothing taken on shortage). */
async function takeStockFor(apiKey, items, externalId) {
  if (isTestKey(apiKey)) return [];
  const { errors } = await takeStock(items, { reason: `API order ${externalId}` });
  return errors.map((e) => ({ param: `items[${e.index}].quantity`, code: e.code, message: e.message }));
}

/** POST /orders/quote — everything create would check and price, without creating anything. */
export async function quoteApiOrder({ apiKey, body }) {
  const shippingAddress = buildAddress(body.shipping_address);
  const details = addressDetails(shippingAddress);
  if (!details.length) details.push(...(await serviceabilityDetails(shippingAddress)));
  const { items, details: lineDetails } = await prepareLines(apiKey, body.items);
  details.push(...lineDetails);
  if (details.length) throw validationError(details);
  const priced = await priceOrder(items, { pincode: shippingAddress.pincode, method: body.shipping_method ?? 'standard' });
  if (priced.details.length) throw validationError(priced.details);
  const amounts = priced.amountBreakdown;
  return {
    object: 'quote',
    test: isTestKey(apiKey),
    shipping_method: body.shipping_method ?? 'standard',
    items: items.map((i) => serializeOrderLine(i)),
    amounts: {
      currency: 'INR',
      subtotal: amounts.subtotal,
      decoration: items.reduce((sum, i) => sum + (Number(i.decorationInr) || 0) * (Number(i.qty) || 0), 0),
      shipping: amounts.shipping ?? 0,
      tax: amounts.gst ?? 0,
      tax_inclusive: true,
      tax_included: amounts.taxIncluded ?? null,
      taxable_amount: amounts.taxableAmount ?? null,
      total: amounts.total,
    },
    shipping_charge: serializeShippingCharge(priced.shippingCharge),
    estimated_ship_date: estimateShipDate(items, new Date()),
  };
}

/** POST /orders */
export async function createApiOrder({ apiKey, body }) {
  const testMode = isTestKey(apiKey);
  const existing = await findExisting(apiKey, body.external_id);
  if (existing) throw orderExists(existing);

  const shippingAddress = buildAddress(body.shipping_address);
  const details = addressDetails(shippingAddress);
  if (!details.length) details.push(...(await serviceabilityDetails(shippingAddress)));
  const { items, details: lineDetails } = await prepareLines(apiKey, body.items);
  details.push(...lineDetails);
  if (details.length) throw validationError(details);
  const priced = await priceOrder(items, { pincode: shippingAddress.pincode, method: body.shipping_method ?? 'standard' });
  if (priced.details.length) throw validationError(priced.details);

  const stockDetails = await takeStockFor(apiKey, items, body.external_id);
  if (stockDetails.length) throw validationError(stockDetails);

  let order;
  try {
    order = await createOrderWithNumber({
      tenantId: apiKey.tenantId,
      source: 'api',
      testMode,
      apiRef: { apiKeyId: apiKey._id, externalId: body.external_id },
      customerSnapshot: {
        name: body.customer?.name ?? shippingAddress.name,
        email: body.customer?.email ?? '',
        phone: body.customer?.phone ?? shippingAddress.phone,
      },
      shippingAddress,
      shippingMethod: body.shipping_method ?? 'standard',
      items,
      amountBreakdown: priced.amountBreakdown,
      shippingCharge: priced.shippingCharge,
      notes: body.notes,
      metadata: body.metadata,
      status: 'created',
      statusHistory: [
        { status: 'created', at: new Date(), actorUserId: null, note: `Submitted via API key "${apiKey.name}"` },
      ],
    });
  } catch (err) {
    // The order wasn't created: give back the stock taken for it.
    await restoreStock({ _id: null }, items, { reason: `API order ${body.external_id} not created` });
    // Two concurrent submissions of the same external_id: the loser reports the winner.
    if (err?.code === 11000 && err?.keyPattern?.['apiRef.externalId']) {
      const winner = await findExisting(apiKey, body.external_id);
      if (winner) throw orderExists(winner);
    }
    throw err;
  }

  if (!testMode) {
    await attachStockToOrder(order);
    await chargeApiOrder(order);
  }
  return serializeWith(order, { shipments: new Map(), tasks: new Map() });
}

/**
 * POST /orders/bulk — up to 50 orders, each created (or rejected) on its own. Re-sending a batch is safe:
 * rows whose external_id already exists come back as `exists` with the existing order id.
 */
export async function bulkCreateApiOrders({ apiKey, orders }) {
  const data = [];
  for (let index = 0; index < orders.length; index += 1) {
    const body = orders[index];
    try {
      const order = await createApiOrder({ apiKey, body });
      data.push({ index, external_id: body.external_id, result: 'created', order });
    } catch (err) {
      if (err?.code === 'order_exists') {
        data.push({ index, external_id: body.external_id, result: 'exists', order_id: err.publicDetails?.[0]?.message ?? null });
      } else if (err instanceof PublicApiError) {
        data.push({
          index,
          external_id: body.external_id,
          result: 'failed',
          error: { code: err.code, message: err.message, param: err.param ?? null, details: err.publicDetails ?? null },
        });
      } else {
        throw err;
      }
    }
  }
  const summary = { created: 0, exists: 0, failed: 0 };
  for (const d of data) summary[d.result] += 1;
  return { object: 'order_bulk_result', summary, data };
}

async function loadOrder(apiKey, id) {
  const filter = { ...scopeFilter(apiKey) };
  // Strict hex check: isValidObjectId() also accepts any 12-char string (e.g. an order number).
  if (/^[a-f\d]{24}$/i.test(String(id))) filter._id = id;
  else filter.orderNumber = String(id);
  const order = await Order.findOne(filter);
  if (!order) throw new PublicApiError(404, 'resource_missing', `No order ${id}`, { param: 'id' });
  return order;
}

function assertEditable(order) {
  if (!RECEIVED_STATUSES.includes(order.status)) {
    throw new PublicApiError(409, 'order_locked', `Order is ${publicStatus(order.status)} and can no longer be changed`);
  }
}

/** GET /orders/:id */
export async function getApiOrder({ apiKey, id }) {
  return serializeWithShipment(await loadOrder(apiKey, id));
}

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** GET /orders — newest first, cursor = last order id seen. */
export async function listApiOrders({ apiKey, query }) {
  const limit = limitOf(query, { fallback: 20, max: 100 });
  const filter = { ...scopeFilter(apiKey) };
  if (query.status) filter.status = { $in: internalStatusesFor(query.status) };
  if (query.external_id) filter['apiRef.externalId'] = String(query.external_id);
  if (query.number) filter.orderNumber = String(query.number);
  if (query.updated_since) filter.updatedAt = { $gte: new Date(query.updated_since) };
  if (query.created_from || query.created_to) {
    filter.createdAt = {};
    if (query.created_from) filter.createdAt.$gte = new Date(query.created_from);
    if (query.created_to) filter.createdAt.$lte = new Date(query.created_to);
  }
  if (query.customer_email) filter['customerSnapshot.email'] = new RegExp(`^${escapeRegex(query.customer_email)}$`, 'i');
  if (query.sku) filter.$and = [{ $or: [{ 'items.sku': String(query.sku) }, { 'items.requested.sku': String(query.sku) }] }];
  const cur = cursorOf(query);
  if (cur.value) {
    // The cursor is the id of the last order on the previous page.
    const at = /^[a-f\d]{24}$/i.test(cur.value)
      ? await Order.findOne({ ...scopeFilter(apiKey), _id: cur.value }).select('createdAt').lean()
      : null;
    if (!at) throw invalidCursor(cur.param, `${cur.param} does not match one of your orders`);
    filter.$or = [{ createdAt: { $lt: at.createdAt } }, { createdAt: at.createdAt, _id: { $lt: at._id } }];
  }
  const rows = await Order.find(filter).sort({ createdAt: -1, _id: -1 }).limit(limit + 1).lean();
  const page = rows.slice(0, limit);
  const extras = await loadExtras(page, apiKey.tenantId);
  const hasMore = rows.length > limit;
  return listResponse(page.map((o) => serializeWith(o, extras)), {
    hasMore,
    nextCursor: hasMore ? String(page[page.length - 1]._id) : null,
  });
}

/** PATCH /orders/:id — address/customer/notes/metadata, and the full item list, while still received. */
export async function updateApiOrder({ apiKey, id, body }) {
  const order = await loadOrder(apiKey, id);
  assertEditable(order);
  if (body.shipping_address) {
    const merged = { ...order.shippingAddress?.toObject?.() ?? order.shippingAddress, ...body.shipping_address };
    merged.pincode = String(merged.pincode ?? '').replace(/\s+/g, '');
    merged.country = normalizeCountry(merged.country);
    const details = addressDetails(merged);
    if (details.length) throw validationError(details);
    order.shippingAddress = merged;
  }
  if (body.items) {
    // Full replacement: the new lines are resolved and validated like a new order.
    const { items, details } = await prepareLines(apiKey, body.items);
    if (details.length) throw validationError(details);
    await restoreStock(order, order.items, { reason: `API order ${order.orderNumber} items replaced` });
    const stockDetails = await takeStockFor(apiKey, items, order.apiRef?.externalId);
    if (stockDetails.length) {
      // Put the original lines' stock back before reporting the shortage.
      await takeStockFor(apiKey, order.items, order.apiRef?.externalId).catch(() => {});
      throw validationError(stockDetails);
    }
    order.items = items;
  }
  if (body.items || body.shipping_address) {
    // Items or destination changed: re-price, shipping included when the order was placed with it.
    const priced = await priceOrder(order.items, { pincode: order.shippingAddress?.pincode, method: order.shippingMethod ?? 'standard', shipping: Boolean(order.shippingCharge) });
    if (priced.details.length) throw validationError(priced.details);
    order.amountBreakdown = priced.amountBreakdown;
    if (order.shippingCharge) order.shippingCharge = priced.shippingCharge;
  }
  if (body.customer) order.customerSnapshot = { ...order.customerSnapshot?.toObject?.() ?? order.customerSnapshot, ...body.customer };
  if (body.notes !== undefined) order.notes = body.notes;
  if (body.metadata !== undefined) order.metadata = body.metadata;
  order.internalNotes.push({ body: `Updated via API key "${apiKey.name}"${body.items ? ' (items replaced)' : ''}` });
  await order.save();
  if (body.items && !isTestKey(apiKey)) await attachStockToOrder(order);
  // Status didn't change, so the save hook stays silent; data did — tell subscribers.
  scheduleOrderEvent(order, 'order.updated');
  return serializeWithShipment(order);
}

/** POST /orders/:id/cancel */
export async function cancelApiOrder({ apiKey, id, reason }) {
  const order = await loadOrder(apiKey, id);
  if (order.status === 'cancelled') return serializeWithShipment(order);
  if (!RECEIVED_STATUSES.includes(order.status) || !canTransition('order', order.status, 'cancelled')) {
    throw new PublicApiError(409, 'order_not_cancellable', `Order is ${publicStatus(order.status)} and can no longer be cancelled — contact ShelfMerch support`);
  }
  transitionState('order', order, 'cancelled', null, `Cancelled via API${reason ? `: ${reason}` : ''}`);
  await restoreStock(order, order.items, { reason: `API order ${order.orderNumber} cancelled` });
  await order.save();
  return serializeWithShipment(order);
}

/** POST /orders/:id/items/:itemId/cancel — drop one line while received; the last line cancels the order. */
export async function cancelApiOrderItem({ apiKey, id, itemId, reason }) {
  const order = await loadOrder(apiKey, id);
  assertEditable(order);
  const line = order.items.id(itemId);
  if (!line) throw new PublicApiError(404, 'resource_missing', `No line ${itemId} on order ${order.orderNumber}`, { param: 'item_id' });
  if (order.items.length === 1) return cancelApiOrder({ apiKey, id, reason: reason || 'last line cancelled' });

  await restoreStock(order, [line], { reason: `API order ${order.orderNumber} line cancelled` });
  order.cancelledItems = [
    ...(order.cancelledItems ?? []),
    { itemId: line._id, reference: line.reference, sku: line.sku, name: line.name, qty: line.qty, variant: line.variant, reason: reason || '', at: new Date() },
  ];
  order.items.pull(line._id);
  const priced = await priceOrder(order.items, { pincode: order.shippingAddress?.pincode, method: order.shippingMethod ?? 'standard', shipping: Boolean(order.shippingCharge) });
  order.amountBreakdown = priced.amountBreakdown ?? computeAmountBreakdown(order.items);
  if (order.shippingCharge && priced.shippingCharge) order.shippingCharge = priced.shippingCharge;
  order.internalNotes.push({ body: `Line ${line.sku} × ${line.qty} cancelled via API${reason ? `: ${reason}` : ''}` });
  await order.save();
  scheduleOrderEvent(order, 'order.updated');
  return serializeWithShipment(order);
}

const ISSUE_TYPES = { damaged: 'replacement', wrong_item: 'replacement', print_quality: 'replacement', missing_item: 'delivery_issue', not_delivered: 'delivery_issue', other: 'other' };

/** POST /orders/:id/issues — report a problem with an order; opens a ticket for ShelfMerch support. */
export async function reportApiOrderIssue({ apiKey, id, body }) {
  const order = await loadOrder(apiKey, id);
  const { createSupportTicket } = await import('../support/support.service.js');
  const ticket = await createSupportTicket({
    tenantId: apiKey.tenantId,
    userId: null,
    subject: `${body.type.replace('_', ' ')} — order ${order.orderNumber}`,
    description: `${body.description}\n\nReported via API key "${apiKey.name}" (external_id ${order.apiRef?.externalId}).`,
    type: ISSUE_TYPES[body.type] ?? 'other',
    source: 'tenant',
    relatedOrderId: order._id,
    attachments: (body.photo_urls ?? []).map((url, i) => ({ url, name: `photo-${i + 1}`, contentType: '' })),
  });
  return {
    object: 'order_issue',
    id: String(ticket._id),
    order_id: String(order._id),
    type: body.type,
    status: ticket.status,
    created_at: ticket.createdAt,
  };
}

/** Internal path the sandbox walks to reach each public status. */
const SIMULATE_PATH = ['approved', 'in_production', 'qc_pending', 'packed', 'shipped', 'delivered'];
const SIMULATE_TARGET = { in_production: 'in_production', shipped: 'shipped', delivered: 'delivered' };

/** POST /orders/:id/simulate — test keys only; advances a test order like production would. */
export async function simulateApiOrder({ apiKey, id, status }) {
  if (!isTestKey(apiKey)) {
    throw new PublicApiError(403, 'test_mode_only', 'simulate is only available with a test API key (smk_test_…)');
  }
  const order = await loadOrder(apiKey, id);
  const target = SIMULATE_TARGET[status];
  const targetIdx = SIMULATE_PATH.indexOf(target);
  const currentIdx = SIMULATE_PATH.indexOf(order.status);
  if (order.status === 'cancelled' || currentIdx >= targetIdx) {
    throw new PublicApiError(409, 'invalid_transition', `Order is ${publicStatus(order.status)}; cannot move to ${status}`);
  }
  // Save after every step so each public status change is observed (webhooks).
  for (const step of SIMULATE_PATH.slice(currentIdx + 1, targetIdx + 1)) {
    transitionState('order', order, step, null, 'Sandbox simulation');
    if (step === 'shipped' && !order.trackingNumber) order.trackingNumber = `TEST${String(order._id).slice(-8).toUpperCase()}`;
    await order.save();
  }
  return serializeWithShipment(order);
}
