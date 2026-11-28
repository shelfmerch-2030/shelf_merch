import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';

// The courier call and the QC gate are mocked: these tests are about the guards around them.
const delhivery = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../src/services/delhivery.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  createDelhiveryShipment: delhivery.create,
}));
vi.mock('../src/modules/platform/productionQc.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  assertOrderShippable: vi.fn(async () => ({ _id: 'task-1' })),
}));

import { connectTestDb, clearTestDb, disconnectTestDb } from './setup.js';
import { makeTenant, makeUser } from './helpers.js';
import * as envModule from '../src/config/env.js';
import { appEnv, assertDatabaseAllowed, delhiveryBookingAllowed } from '../src/config/deployment.js';
import { Order } from '../src/modules/orders/order.model.js';
import { Shipment } from '../src/modules/shipments/shipment.model.js';
import { requestDelhiveryShipment } from '../src/modules/shipments/shipments.service.js';
import { WebhookDelivery } from '../src/modules/webhooks/webhook.models.js';
import { checkWebhookHealth, resetOpsWatchState, webhookHealth } from '../src/services/opsWatch.service.js';
import { notifyPlatformAdmins } from '../src/modules/notifications/notifications.service.js';
import { Notification } from '../src/modules/notifications/notification.model.js';

const env = envModule.env;
const saved = {};
const setEnv = (patch) => {
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in saved)) saved[k] = env[k];
    env[k] = v;
  }
};

let tenant;
let n = 0;
const makeOrder = (extra = {}) =>
  Order.create({
    tenantId: tenant._id,
    orderNumber: `SM-T-${Date.now()}-${++n}`,
    status: 'packed',
    source: 'api',
    items: [{ name: 'Tee', sku: 'TEE', qty: 1, unitPriceInr: 100 }],
    shippingAddress: { name: 'A', phone: '9876543210', line1: 'x', city: 'Pune', state: 'MH', pincode: '411001' },
    ...extra,
  });

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(async () => {
  await clearTestDb();
  await Shipment.syncIndexes();
  tenant = await makeTenant();
  delhivery.create.mockReset();
  resetOpsWatchState();
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) env[k] = v;
  for (const k of Object.keys(saved)) delete saved[k];
});

describe('deployment guards', () => {
  it('derives APP_ENV from NODE_ENV and allows live courier bookings only where intended', () => {
    setEnv({ APP_ENV: undefined, NODE_ENV: 'test', DELHIVERY_BASE_URL: 'https://track.delhivery.com', DELHIVERY_ALLOW_LIVE: 'false' });
    expect(appEnv()).toBe('local');
    expect(delhiveryBookingAllowed()).toBe(false);
    setEnv({ DELHIVERY_BASE_URL: 'https://staging-express.dlv.one' });
    expect(delhiveryBookingAllowed()).toBe(true);
    setEnv({ DELHIVERY_BASE_URL: 'https://track.delhivery.com', DELHIVERY_ALLOW_LIVE: 'true' });
    expect(delhiveryBookingAllowed()).toBe(true);
    setEnv({ DELHIVERY_ALLOW_LIVE: 'false', APP_ENV: 'staging' });
    expect(delhiveryBookingAllowed()).toBe(true);
  });

  it('refuses a protected database from a local process unless explicitly allowed', () => {
    setEnv({ APP_ENV: 'local', PROTECTED_DB_NAMES: 'shelfmerch_test, shelfmerch_prod', ALLOW_SHARED_DB: 'false' });
    expect(() => assertDatabaseAllowed('shelfmerch_test')).toThrow(/PROTECTED_DB_NAMES/);
    expect(() => assertDatabaseAllowed('shelfmerch_dev_me')).not.toThrow();
    setEnv({ ALLOW_SHARED_DB: 'true' });
    expect(() => assertDatabaseAllowed('shelfmerch_test')).not.toThrow();
    setEnv({ ALLOW_SHARED_DB: 'false', APP_ENV: 'staging' });
    expect(() => assertDatabaseAllowed('shelfmerch_test')).not.toThrow();
  });
});

describe('courier booking guards', () => {
  it('never books a courier for a test order', async () => {
    setEnv({ DELHIVERY_ALLOW_LIVE: 'true' });
    const order = await makeOrder({ testMode: true });
    await expect(requestDelhiveryShipment({ orderId: order._id })).rejects.toMatchObject({ code: 'TEST_ORDER_NO_COURIER' });
    expect(delhivery.create).not.toHaveBeenCalled();
  });

  it('blocks real bookings from a local process', async () => {
    setEnv({ APP_ENV: 'local', DELHIVERY_BASE_URL: 'https://track.delhivery.com', DELHIVERY_ALLOW_LIVE: 'false' });
    const order = await makeOrder();
    await expect(requestDelhiveryShipment({ orderId: order._id })).rejects.toMatchObject({ code: 'COURIER_BOOKING_DISABLED' });
    expect(delhivery.create).not.toHaveBeenCalled();
  });

  it('books once even when two requests race, and releases the reservation when Delhivery fails', async () => {
    setEnv({ DELHIVERY_ALLOW_LIVE: 'true' });
    const order = await makeOrder();
    delhivery.create.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 30));
      return { waybill: 'AWB-1', raw: {} };
    });
    const results = await Promise.allSettled([
      requestDelhiveryShipment({ orderId: order._id }),
      requestDelhiveryShipment({ orderId: order._id }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(delhivery.create).toHaveBeenCalledTimes(1);
    const rows = await Shipment.find({ tenantId: tenant._id, orderId: order._id }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].awb).toBe('AWB-1');

    const other = await makeOrder();
    delhivery.create.mockRejectedValueOnce(Object.assign(new Error('Delhivery down'), { code: 'DELHIVERY_UNREACHABLE' }));
    await expect(requestDelhiveryShipment({ orderId: other._id })).rejects.toThrow('Delhivery down');
    expect(await Shipment.countDocuments({ tenantId: tenant._id, orderId: other._id })).toBe(0);
  });
});

describe('webhook health and operator alerts', () => {
  it('counts overdue deliveries and alerts operators at most once per hour', async () => {
    const old = new Date(Date.now() - 30 * 60 * 1000);
    await WebhookDelivery.collection.insertOne({ tenantId: tenant._id, status: 'pending', nextAttemptAt: old, attempts: 0, createdAt: old });
    await WebhookDelivery.collection.insertOne({ tenantId: tenant._id, status: 'pending', nextAttemptAt: new Date(), attempts: 0, createdAt: new Date() });
    expect((await webhookHealth()).overdueDeliveries).toBe(1);

    const alert = vi.fn(async () => ({ notified: 1 }));
    const t0 = Date.now();
    await checkWebhookHealth({ now: t0, alert });
    await checkWebhookHealth({ now: t0 + 10 * 60 * 1000, alert });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0].title).toContain('1 webhook deliveries are overdue');
    await checkWebhookHealth({ now: t0 + 61 * 60 * 1000, alert });
    expect(alert).toHaveBeenCalledTimes(2);
  });

  it('notifies active super/ops admins only — never tenant users', async () => {
    const admin = await makeUser(null, 'platform_super_admin', 'platform');
    const ops = await makeUser(null, 'platform_ops_admin', 'platform');
    await makeUser(null, 'platform_support_agent', 'platform');
    await makeUser(tenant, 'company_admin');
    const r = await notifyPlatformAdmins({ title: 'Webhooks stalled', body: 'x' });
    expect(r.notified).toBe(2);
    const recipients = (await Notification.find({ type: 'ops_alert' }).lean()).map((x) => String(x.userId)).sort();
    expect(recipients).toEqual([String(admin.user._id), String(ops.user._id)].sort());
  });
});
