import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../src/jobs/queues.js', async (importOriginal) => ({
  ...(await importOriginal()),
  enqueueWebhookDelivery: vi.fn(async () => ({ queued: true })),
}));
// QC/packing gates are covered elsewhere; here every packed order is shippable.
vi.mock('../src/modules/platform/productionQc.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  assertOrderShippable: vi.fn(async () => ({ _id: 'task-1' })),
}));

import request from 'supertest';
import { connectTestDb, clearTestDb, disconnectTestDb } from './setup.js';
import { makeTenant, makeUser } from './helpers.js';
import * as envModule from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { CatalogProduct } from '../src/modules/catalog/catalogProduct.model.js';
import { Order } from '../src/modules/orders/order.model.js';
import { Shipment } from '../src/modules/shipments/shipment.model.js';
import { WebhookEndpoint, WebhookEvent } from '../src/modules/webhooks/webhook.models.js';
import { encryptToken } from '../src/utils/tokenEncryption.js';
import { createApiKey } from '../src/modules/apiKeys/apiKeys.service.js';
import { mapDelhiveryScan, syncDelhiveryTracking } from '../src/modules/shipments/trackingSync.service.js';
import { clearPincodeCache } from '../src/services/delhivery.service.js';

const env = envModule.env;
let app;
let tenant;
let live;
let order;
let shipment;
const ADDRESS = { name: 'Asha', phone: '9876543210', line1: '12 MG Road', city: 'Bengaluru', state: 'KA', pincode: '560001' };
const api = (p) => `/api/public/v1${p}`;
let n = 0;
const call = (method, p, token, body) => {
  let r = request(app)[method](api(p)).set('Authorization', `Bearer ${token}`);
  if (method !== 'get') r = r.set('Idempotency-Key', `trk-${++n}`);
  return body === undefined ? r : r.send(body);
};

/** Fake Delhivery: tracking scans per AWB, pincode table, cancellations. */
let scansByAwb = {};
let pincodes = {};
const cancelled = [];
function fakeDelhivery(url, init = {}) {
  const u = new URL(String(url));
  if (u.pathname.startsWith('/api/v1/packages/json')) {
    const awbs = u.searchParams.get('waybill').split(',');
    return new Response(JSON.stringify({
      ShipmentData: awbs.filter((a) => scansByAwb[a]).map((a) => ({
        Shipment: {
          AWB: a,
          Status: { Status: scansByAwb[a].at(-1)?.Scan ?? 'Manifested', StatusType: 'UD' },
          ExpectedDeliveryDate: '2026-12-05T18:00:00',
          Scans: scansByAwb[a].map((d) => ({ ScanDetail: d })),
        },
      })),
    }));
  }
  if (u.pathname.startsWith('/c/api/pin-codes/json')) {
    const pin = u.searchParams.get('filter_codes');
    const code = pincodes[pin];
    return new Response(JSON.stringify({ delivery_codes: code ? [{ postal_code: { pin, city: code.city, state_code: code.state, pre_paid: code.prepaid ?? 'Y', cod: 'Y' } }] : [] }));
  }
  if (u.pathname === '/api/p/edit') {
    cancelled.push(JSON.parse(init.body).waybill);
    return new Response(JSON.stringify({ status: true, remark: 'Shipment has been cancelled' }));
  }
  return new Response('not found', { status: 404 });
}

beforeAll(async () => {
  await connectTestDb();
  env.TOKEN_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  app = createApp();
});
afterAll(disconnectTestDb);
afterEach(() => vi.restoreAllMocks());

beforeEach(async () => {
  await clearTestDb();
  await Shipment.syncIndexes();
  Object.assign(env, { DELHIVERY_API_TOKEN: 'tok', DELHIVERY_PICKUP_LOCATION: 'Shelf Merch', DELHIVERY_BASE_URL: 'https://staging-express.dlv.one' });
  clearPincodeCache();
  scansByAwb = {};
  pincodes = { 560001: { city: 'Bengaluru', state: 'KA' } };
  cancelled.length = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => fakeDelhivery(url, init));
  tenant = await makeTenant();
  live = (await createApiKey({ tenantId: tenant._id, name: 'live', mode: 'live' })).token;
  await CatalogProduct.create({ sku: 'MUG-1', name: 'Mug', category: 'Drinkware', basePriceInr: 199, inventory: { mode: 'made_to_order' } });
  const created = await call('post', '/orders', live, { external_id: 'TRK-1', shipping_address: ADDRESS, items: [{ sku: 'MUG-1', quantity: 1 }] });
  order = await Order.findOne({ _id: created.body.id, tenantId: tenant._id });
  for (const st of ['approved', 'in_production', 'qc_pending', 'packed']) {
    order.status = st;
    order.statusHistory.push({ status: st, at: new Date() });
  }
  await order.save();
  shipment = await Shipment.create({ tenantId: tenant._id, orderId: order._id, courier: 'Delhivery', provider: 'delhivery', awb: 'AWB100', status: 'pending' });
});

const scan = (Scan, ScanDateTime, extra = {}) => ({ Scan, ScanType: 'UD', ScanDateTime, ScannedLocation: 'Bengaluru_Hub', Instructions: '', ...extra });

describe('scan mapping', () => {
  it('maps Delhivery statuses to shipment statuses', () => {
    expect(mapDelhiveryScan({ status: 'Manifested' })).toBeNull();
    expect(mapDelhiveryScan({ status: 'Picked Up', type: 'PU' })).toBe('shipped');
    expect(mapDelhiveryScan({ status: 'In Transit' })).toBe('in_transit');
    expect(mapDelhiveryScan({ status: 'Dispatched' })).toBe('out_for_delivery');
    expect(mapDelhiveryScan({ status: 'Delivered', type: 'DL' })).toBe('delivered');
    expect(mapDelhiveryScan({ status: 'RTO Initiated', type: 'RT' })).toBe('rto');
  });
});

describe('tracking sync', () => {
  it('moves the shipment and order forward from courier scans, once per scan', async () => {
    scansByAwb.AWB100 = [scan('Manifested', '2026-11-28T10:00:00'), scan('In Transit', '2026-11-29T09:00:00')];
    await syncDelhiveryTracking();
    let s = await Shipment.findById(shipment._id).setOptions({ skipTenantGuard: true }).lean();
    expect(s.status).toBe('in_transit');
    expect(s.eta).toBeTruthy();
    expect((await Order.findOne({ _id: order._id, tenantId: tenant._id }).lean()).status).toBe('shipped');

    // Re-polling the same scans records nothing new.
    const before = s.events.length;
    await syncDelhiveryTracking();
    s = await Shipment.findById(shipment._id).setOptions({ skipTenantGuard: true }).lean();
    expect(s.events.length).toBe(before);

    scansByAwb.AWB100.push(scan('Dispatched', '2026-11-30T08:00:00'), scan('Delivered', '2026-11-30T15:00:00', { ScanType: 'DL' }));
    await syncDelhiveryTracking();
    s = await Shipment.findById(shipment._id).setOptions({ skipTenantGuard: true }).lean();
    expect(s.status).toBe('delivered');
    expect((await Order.findOne({ _id: order._id, tenantId: tenant._id }).lean()).status).toBe('delivered');

    const res = await call('get', `/orders/${order._id}`, live);
    expect(res.body).toMatchObject({ status: 'delivered', tracking: { status: 'delivered', awb: 'AWB100' } });
    expect(res.body.tracking.events[0]).toMatchObject({ status: 'delivered' });
    expect(res.body.shipments).toHaveLength(1);
  });

  it('sends opt-in tracking events only to endpoints that selected them', async () => {
    const optIn = await WebhookEndpoint.create({ tenantId: tenant._id, url: 'https://hooks.example/a', mode: 'live', events: ['order.tracking_updated', 'order.delivery_failed'], encryptedSecret: encryptToken('whsec_a') });
    await WebhookEndpoint.create({ tenantId: tenant._id, url: 'https://hooks.example/b', mode: 'live', events: [], encryptedSecret: encryptToken('whsec_b') });
    scansByAwb.AWB100 = [scan('In Transit', '2026-11-29T09:00:00'), scan('RTO Initiated', '2026-11-30T09:00:00', { ScanType: 'RT' })];
    await syncDelhiveryTracking();
    await new Promise((r) => setTimeout(r, 50));
    const types = (await WebhookEvent.find({ tenantId: tenant._id }).lean()).map((e) => e.type);
    expect(types).toContain('order.tracking_updated');
    expect(types).toContain('order.delivery_failed');
    const { WebhookDelivery } = await import('../src/modules/webhooks/webhook.models.js');
    const deliveries = await WebhookDelivery.find({ tenantId: tenant._id, eventType: { $in: ['order.tracking_updated', 'order.delivery_failed'] } }).lean();
    expect(deliveries.every((d) => String(d.endpointId) === String(optIn._id))).toBe(true);
  });
});

describe('cancel AWB', () => {
  it('cancels the waybill before pickup and frees the order for a new booking', async () => {
    const ops = await makeUser(null, 'platform_super_admin', 'platform');
    const res = await request(app).post(`/api/v1/platform/shipments/${shipment._id}/cancel`).set('Authorization', `Bearer ${ops.token}`).send({});
    expect(res.status).toBe(200);
    expect(cancelled).toEqual(['AWB100']);
    expect(await Shipment.countDocuments({ tenantId: tenant._id, orderId: order._id })).toBe(0);

    // After pickup it can no longer be cancelled.
    const picked = await Shipment.create({ tenantId: tenant._id, orderId: order._id, courier: 'Delhivery', provider: 'delhivery', awb: 'AWB200', status: 'in_transit' });
    const late = await request(app).post(`/api/v1/platform/shipments/${picked._id}/cancel`).set('Authorization', `Bearer ${ops.token}`).send({});
    expect(late.status).toBe(409);
  });
});

describe('address validation and shipping method', () => {
  it('reports serviceability, blocks unserviceable pincodes, and fails open when unchecked', async () => {
    const ok = await call('post', '/shipping/validate-address', live, { pincode: '560001', city: 'Bengaluru' });
    expect(ok.body).toMatchObject({ checked: true, serviceable: true, city: 'Bengaluru', matches: true });
    const no = await call('post', '/shipping/validate-address', live, { pincode: '999999' });
    expect(no.body).toMatchObject({ checked: true, serviceable: false });

    const blocked = await call('post', '/orders', live, { external_id: 'TRK-2', shipping_address: { ...ADDRESS, pincode: '999999' }, items: [{ sku: 'MUG-1', quantity: 1 }] });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.details[0]).toMatchObject({ code: 'pincode_not_serviceable', param: 'shipping_address.pincode' });

    // Courier unreachable → the order still goes through.
    clearPincodeCache();
    globalThis.fetch.mockImplementation(async () => { throw new Error('network down'); });
    const open = await call('post', '/orders', live, { external_id: 'TRK-3', shipping_address: { ...ADDRESS, pincode: '999999' }, items: [{ sku: 'MUG-1', quantity: 1 }], shipping_method: 'express' });
    expect(open.status).toBe(201);
    expect(open.body.shipping_method).toBe('express');
  });
});
