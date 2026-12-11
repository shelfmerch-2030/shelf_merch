import { env } from '../config/env.js';
import { ApiError } from '../utils/errors.js';

const TIMEOUT_MS = 20_000;

export function isDelhiveryConfigured() {
  return Boolean(env.DELHIVERY_API_TOKEN && env.DELHIVERY_PICKUP_LOCATION);
}

export function delhiveryTrackingUrl(awb) {
  return `https://www.delhivery.com/track/package/${encodeURIComponent(awb)}`;
}

/** Delhivery's manifest API rejects a handful of special characters in free-text fields. */
function clean(value, max = 200) {
  return String(value ?? '')
    .replace(/[&#%;\\"'<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/**
 * Manifest a forward (prepaid) shipment on Delhivery One via the CMU create API.
 * Weight and dimensions are intentionally omitted — the Delhivery team measures
 * the parcel at pickup and updates it on their dashboard.
 *
 * @returns {{ waybill: string, raw: object }}
 */
export async function createDelhiveryShipment(order) {
  if (!isDelhiveryConfigured()) {
    throw new ApiError(
      503,
      'Delhivery is not configured. Set DELHIVERY_API_TOKEN and DELHIVERY_PICKUP_LOCATION.',
      'DELHIVERY_NOT_CONFIGURED',
    );
  }

  const addr = order.shippingAddress ?? {};
  const missing = ['name', 'phone', 'line1', 'city', 'state', 'pincode'].filter((k) => !String(addr[k] ?? '').trim());
  if (missing.length) {
    throw new ApiError(
      422,
      `Order shipping address is missing: ${missing.join(', ')}`,
      'SHIPPING_ADDRESS_INCOMPLETE',
    );
  }

  const items = order.items ?? [];
  const quantity = items.reduce((sum, i) => sum + (Number(i.qty) || 0), 0) || 1;
  const productsDesc = items
    .map((i) => `${i.name ?? 'Item'}${i.variant?.size ? ` (${i.variant.size})` : ''} x${i.qty ?? 1}`)
    .join(', ');

  const shipment = {
    name: clean(addr.name, 100),
    add: clean([addr.line1, addr.line2].filter(Boolean).join(', '), 250),
    pin: String(addr.pincode).trim(),
    city: clean(addr.city, 60),
    state: clean(addr.state, 60),
    country: 'India',
    phone: String(addr.phone).replace(/\D/g, '').slice(-10),
    order: order.orderNumber,
    payment_mode: 'Prepaid',
    products_desc: clean(productsDesc, 250) || 'Merchandise',
    total_amount: Number(order.amountBreakdown?.total ?? 0),
    cod_amount: 0,
    quantity: String(quantity),
    // Express when the client chose it on the order (shipping_method); Surface otherwise.
    shipping_mode: order.shippingMethod === 'express' ? 'Express' : 'Surface',
  };

  const payload = {
    shipments: [shipment],
    pickup_location: { name: env.DELHIVERY_PICKUP_LOCATION },
  };

  const body = new URLSearchParams({ format: 'json', data: JSON.stringify(payload) });
  let res;
  try {
    res = await fetch(`${env.DELHIVERY_BASE_URL.replace(/\/$/, '')}/api/cmu/create.json`, {
      method: 'POST',
      headers: {
        Authorization: `Token ${env.DELHIVERY_API_TOKEN}`,
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new ApiError(502, `Could not reach Delhivery: ${err.message}`, 'DELHIVERY_UNREACHABLE');
  }

  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ApiError(502, `Delhivery returned HTTP ${res.status}: ${text.slice(0, 200)}`, 'DELHIVERY_ERROR');
  }

  const pkg = data?.packages?.[0];
  if (!res.ok || !data?.success || !pkg?.waybill || String(pkg.status).toLowerCase() !== 'success') {
    const remarks = [pkg?.remarks, data?.rmk, data?.error].flat().filter(Boolean).join('; ');
    throw new ApiError(
      502,
      `Delhivery rejected the shipment${remarks ? `: ${remarks}` : ''}`,
      'DELHIVERY_REJECTED',
      { response: data },
    );
  }

  return { waybill: String(pkg.waybill), raw: data };
}

// ---------------------------------------------------------------------------
// Tracking, cancellation and serviceability (Delhivery One APIs).
// Response shapes follow Delhivery's documented JSON; parsing is defensive because
// field presence varies by account/plan. Verify against a staging account.
// ---------------------------------------------------------------------------

function baseUrl() {
  return env.DELHIVERY_BASE_URL.replace(/\/$/, '');
}

async function delhiveryRequest(path, { method = 'GET', json } = {}) {
  let res;
  try {
    res = await fetch(`${baseUrl()}${path}`, {
      method,
      headers: {
        Authorization: `Token ${env.DELHIVERY_API_TOKEN}`,
        Accept: 'application/json',
        ...(json ? { 'Content-Type': 'application/json' } : {}),
      },
      body: json ? JSON.stringify(json) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new ApiError(502, `Could not reach Delhivery: ${err.message}`, 'DELHIVERY_UNREACHABLE');
  }
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  if (!res.ok || data === null) {
    throw new ApiError(502, `Delhivery returned HTTP ${res.status}: ${text.slice(0, 200)}`, 'DELHIVERY_ERROR');
  }
  return data;
}

const toDate = (v) => {
  const d = v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

/**
 * Track up to 50 waybills. → Map<awb, { status, statusType, at, location, expectedDelivery, scans: [...] }>
 * scans: [{ status, type, code, at, location, note }] oldest first.
 */
export async function trackDelhiveryShipments(awbs) {
  const list = [...new Set(awbs.filter(Boolean).map(String))].slice(0, 50);
  const out = new Map();
  if (!list.length) return out;
  const data = await delhiveryRequest(`/api/v1/packages/json/?waybill=${encodeURIComponent(list.join(','))}`);
  for (const row of data?.ShipmentData ?? []) {
    const s = row?.Shipment ?? {};
    const awb = String(s.AWB ?? s.Waybill ?? '');
    if (!awb) continue;
    const scans = (s.Scans ?? [])
      .map((x) => x?.ScanDetail ?? x)
      .map((d) => ({
        status: String(d?.Scan ?? '').trim(),
        type: String(d?.ScanType ?? '').trim(),
        code: String(d?.StatusCode ?? '').trim(),
        at: toDate(d?.ScanDateTime ?? d?.StatusDateTime),
        location: String(d?.ScannedLocation ?? '').trim(),
        note: String(d?.Instructions ?? '').trim(),
      }))
      .filter((d) => d.status || d.type)
      .sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0));
    out.set(awb, {
      status: String(s.Status?.Status ?? '').trim(),
      statusType: String(s.Status?.StatusType ?? '').trim(),
      at: toDate(s.Status?.StatusDateTime),
      location: String(s.Status?.StatusLocation ?? '').trim(),
      expectedDelivery: toDate(s.ExpectedDeliveryDate ?? s.PromisedDeliveryDate),
      scans,
    });
  }
  return out;
}

/** Cancel a manifested waybill (only possible before pickup). → true when Delhivery confirms. */
export async function cancelDelhiveryShipment(awb) {
  const data = await delhiveryRequest('/api/p/edit', { method: 'POST', json: { waybill: String(awb), cancellation: 'true' } });
  if (data?.status === true || data?.status === 'true' || /cancel/i.test(String(data?.remark ?? data?.remarks ?? ''))) return true;
  throw new ApiError(502, `Delhivery did not cancel ${awb}: ${String(data?.remark ?? data?.error ?? 'unknown reason').slice(0, 200)}`, 'DELHIVERY_CANCEL_FAILED');
}

const pincodeCache = new Map(); // pin → { at, result }
const PINCODE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Is this pincode serviceable for prepaid delivery? → { serviceable, city, state, district, prepaid, cod }
 * or null when the lookup could not be made (callers must then fail open).
 */
export async function checkDelhiveryPincode(pin) {
  const p = String(pin ?? '').trim();
  if (!/^\d{6}$/.test(p) || !isDelhiveryConfigured()) return null;
  const cached = pincodeCache.get(p);
  if (cached && Date.now() - cached.at < PINCODE_TTL_MS) return cached.result;
  let data;
  try {
    data = await delhiveryRequest(`/c/api/pin-codes/json/?filter_codes=${p}`);
  } catch {
    return null;
  }
  const code = data?.delivery_codes?.[0]?.postal_code ?? null;
  const result = code
    ? {
        serviceable: String(code.pre_paid ?? 'Y').toUpperCase() === 'Y',
        city: code.city ?? null,
        state: code.state_code ?? null,
        district: code.district ?? null,
        prepaid: String(code.pre_paid ?? '').toUpperCase() === 'Y',
        cod: String(code.cod ?? '').toUpperCase() === 'Y',
      }
    : { serviceable: false, city: null, state: null, district: null, prepaid: false, cod: false };
  pincodeCache.set(p, { at: Date.now(), result });
  return result;
}

/** For tests. */
export function clearPincodeCache() {
  pincodeCache.clear();
}

const rateCache = new Map(); // key → { at, amount }
const RATE_TTL_MS = 30 * 60 * 1000;

/**
 * Delhivery's own shipping cost for one prepaid parcel (GST-inclusive ₹), or null when it could not be
 * fetched (not configured, unreachable, unexpected answer) — callers fall back to the rate card.
 * Cached 30 min so a quote and the order placed right after it get the same price.
 * Endpoint: GET /api/kinko/v1/invoice/charges/.json (md S=surface/E=express, cgm = grams).
 * Response fields vary by account; verify against a staging account.
 */
export async function fetchDelhiveryShippingCost({ originPin, destPin, grams, express = false }) {
  const o = String(originPin ?? '').trim();
  const d = String(destPin ?? '').trim();
  const g = Math.max(1, Math.round(Number(grams) || 0));
  if (!env.DELHIVERY_API_TOKEN || !/^\d{6}$/.test(o) || !/^\d{6}$/.test(d)) return null;
  const key = `${o}:${d}:${g}:${express ? 'E' : 'S'}`;
  const cached = rateCache.get(key);
  if (cached && Date.now() - cached.at < RATE_TTL_MS) return cached.amount;
  const qs = new URLSearchParams({ md: express ? 'E' : 'S', ss: 'Delivered', o_pin: o, d_pin: d, cgm: String(g), pt: 'Pre-paid', cod: '0' });
  let data;
  try {
    data = await delhiveryRequest(`/api/kinko/v1/invoice/charges/.json?${qs}`);
  } catch {
    return null;
  }
  const row = Array.isArray(data) ? data[0] : data;
  const amount = Number(row?.total_amount ?? row?.gross_amount);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  rateCache.set(key, { at: Date.now(), amount });
  return amount;
}

/** For tests. */
export function clearShippingCostCache() {
  rateCache.clear();
}
