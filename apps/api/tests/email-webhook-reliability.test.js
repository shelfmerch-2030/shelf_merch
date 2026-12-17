import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';

const nodemailerMock = vi.hoisted(() => {
  const transports = [];
  const createTransport = vi.fn((config) => {
    const sendMail = vi.fn(async (mail) => ({ messageId: `msg-${transports.length + 1}`, mail, config }));
    const entry = { config, sendMail };
    transports.push(entry);
    return { sendMail };
  });
  return { transports, createTransport };
});

vi.mock('nodemailer', () => ({
  default: { createTransport: nodemailerMock.createTransport },
  createTransport: nodemailerMock.createTransport,
}));

const redisMock = vi.hoisted(() => ({
  ready: false,
  ensureRedisReady: vi.fn(async () => redisMock.ready),
  getRedis: vi.fn(() => ({ get: vi.fn(async () => null), set: vi.fn(async () => 'OK') })),
}));

vi.mock('../src/config/redis.js', () => ({
  ensureRedisReady: redisMock.ensureRedisReady,
  getRedis: redisMock.getRedis,
}));

const queueMock = vi.hoisted(() => ({
  add: vi.fn(async () => ({ id: 'job-1' })),
  getJob: vi.fn(async () => null),
}));

vi.mock('../src/jobs/queues.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getNotificationQueue: vi.fn(() => ({ add: queueMock.add, getJob: queueMock.getJob })),
    enqueueWebhookDelivery: vi.fn(async () => ({ queued: true })),
  };
});

import { connectTestDb, clearTestDb, disconnectTestDb } from './setup.js';
import { makeTenant, makeUser } from './helpers.js';
import * as envModule from '../src/config/env.js';
import {
  appEnv,
  bullmqPrefix,
  emailDeliveryMode,
  isEmailAllowlisted,
  legacyDrainQueuePrefix,
  webhookWorkerHeartbeatKey,
} from '../src/config/deployment.js';
import {
  LEGACY_DRAIN_QUEUE_NAMES,
  processLegacyScheduledJob,
  processLegacyWebhookJob,
  startLegacyQueueDrainWorkers,
} from '../src/jobs/legacyDrain.js';
import {
  CATALOG_SWEEP_JOB,
  TRACKING_SYNC_JOB,
  WEBHOOK_SWEEP_JOB,
} from '../src/modules/webhooks/webhooks.constants.js';
import * as ledger from '../src/services/ledger.service.js';
import { resetEmailTransporters, sendEmail } from '../src/services/email.service.js';
import {
  OpsAlertCooldown,
  checkWebhookHealth,
  resetOpsWatchState,
} from '../src/services/opsWatch.service.js';
import {
  WebhookDelivery,
  WebhookEndpoint,
  WebhookEvent,
} from '../src/modules/webhooks/webhook.models.js';
import { sweepDueDeliveries } from '../src/modules/webhooks/webhooks.service.js';
import { encryptToken } from '../src/utils/tokenEncryption.js';
import { notify, notifyPlatformAdmins } from '../src/modules/notifications/notifications.service.js';
import { Wallet } from '../src/modules/wallets/wallet.model.js';
import { WalletTransaction } from '../src/modules/wallets/walletTransaction.model.js';
import { approveFunding } from '../src/modules/platform/finance.service.js';

const env = envModule.env;
const saved = {};
const setEnv = (patch) => {
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in saved)) saved[k] = env[k];
    env[k] = v;
  }
};

beforeAll(connectTestDb);
afterAll(disconnectTestDb);

beforeEach(async () => {
  await clearTestDb();
  await OpsAlertCooldown.syncIndexes();
  resetOpsWatchState();
  resetEmailTransporters();
  nodemailerMock.transports.length = 0;
  nodemailerMock.createTransport.mockClear();
  queueMock.add.mockReset();
  queueMock.add.mockResolvedValue({ id: 'job-1' });
  queueMock.getJob.mockReset();
  queueMock.getJob.mockResolvedValue(null);
  redisMock.ready = false;
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const [k, v] of Object.entries(saved)) env[k] = v;
  for (const k of Object.keys(saved)) delete saved[k];
  resetEmailTransporters();
});

describe('1 & 2. Staging capture-only email safety & production transactional email', () => {
  it('routes staging emails to capture-only SMTP by default and blocks unapproved recipients without capture SMTP', async () => {
    setEnv({
      NODE_ENV: 'production',
      APP_ENV: 'staging',
      EMAIL_MODE: undefined,
      EMAIL_USER: 'live@shelfmerch.com',
      EMAIL_PASSWORD: 'secret-password',
      EMAIL_CAPTURE_HOST: '127.0.0.1',
      EMAIL_CAPTURE_PORT: 1025,
      EMAIL_TEST_ALLOWLIST: '',
    });
    expect(emailDeliveryMode()).toBe('capture');

    const captured = await sendEmail({
      to: 'customer@example.com',
      subject: 'Test staging email',
      text: 'hello',
    });
    expect(captured.provider).toBe('capture_smtp');
    expect(nodemailerMock.transports).toHaveLength(1);
    expect(nodemailerMock.transports[0].config.host).toBe('127.0.0.1');
    expect(nodemailerMock.transports[0].sendMail).toHaveBeenCalledTimes(1);

    // Without a capture SMTP host, staging blocks unapproved recipients instead of sending via live SMTP.
    resetEmailTransporters();
    nodemailerMock.transports.length = 0;
    setEnv({ EMAIL_CAPTURE_HOST: '', EMAIL_HOST: '' });

    const blocked = await sendEmail({
      to: 'real.customer@example.com',
      subject: 'Should be blocked',
      text: 'hello',
    });
    expect(blocked).toMatchObject({ success: true, provider: 'captured', blocked: true });
    expect(nodemailerMock.transports).toHaveLength(0);
  });

  it('allows explicitly allowlisted test recipients in staging while still capturing unapproved ones', async () => {
    setEnv({
      NODE_ENV: 'production',
      APP_ENV: 'staging',
      EMAIL_MODE: undefined,
      EMAIL_USER: 'live@shelfmerch.com',
      EMAIL_PASSWORD: 'secret-password',
      EMAIL_CAPTURE_HOST: '127.0.0.1',
      EMAIL_TEST_ALLOWLIST: 'qa@shelfmerch.com, @test.shelfmerch.com',
    });
    expect(isEmailAllowlisted('qa@shelfmerch.com')).toBe(true);
    expect(isEmailAllowlisted('dev@test.shelfmerch.com')).toBe(true);
    expect(isEmailAllowlisted('customer@external.com')).toBe(false);

    const res = await sendEmail({
      to: 'qa@shelfmerch.com, customer@external.com',
      subject: 'Mixed recipients',
      text: 'hello',
    });
    expect(res.provider).toBe('smtp');
    expect(res.capturedRecipients).toEqual(['customer@external.com']);
    expect(nodemailerMock.transports).toHaveLength(2);
    // Live transport only received the allowlisted address
    expect(nodemailerMock.transports[0].sendMail.mock.calls[0][0].to).toBe('qa@shelfmerch.com');
    // Capture transport received the unapproved address
    expect(nodemailerMock.transports[1].config.host).toBe('127.0.0.1');
    expect(nodemailerMock.transports[1].sendMail.mock.calls[0][0].to).toBe('customer@external.com');
  });

  it('keeps production transactional emails sending normally via live SMTP', async () => {
    setEnv({
      NODE_ENV: 'production',
      APP_ENV: 'production',
      EMAIL_MODE: undefined,
      EMAIL_USER: 'support@shelfmerch.com',
      EMAIL_PASSWORD: 'prod-password',
      EMAIL_CAPTURE_HOST: '',
      EMAIL_TEST_ALLOWLIST: '',
    });
    expect(emailDeliveryMode()).toBe('live');

    const res = await sendEmail({
      to: 'customer@company.com',
      subject: 'Order confirmed',
      text: 'Your order is confirmed.',
    });
    expect(res.provider).toBe('smtp');
    expect(nodemailerMock.transports).toHaveLength(1);
    expect(nodemailerMock.transports[0].sendMail.mock.calls[0][0].to).toBe('customer@company.com');
  });

  it('sends real SMTP mail on staging when EMAIL_MODE=live without require allowlisting', async () => {
    setEnv({
      NODE_ENV: 'production',
      APP_ENV: 'staging',
      EMAIL_MODE: 'live',
      EMAIL_USER: 'live@shelfmerch.com',
      EMAIL_PASSWORD: 'secret-password',
      EMAIL_CAPTURE_HOST: '',
      EMAIL_HOST: '',
      EMAIL_TEST_ALLOWLIST: '',
    });
    expect(emailDeliveryMode()).toBe('live');

    const res = await sendEmail({
      to: 'manager@example.com',
      subject: 'Your ShelfMerch invite',
      text: 'Accept your invite',
    });
    expect(res).toMatchObject({ success: true, provider: 'smtp' });
    expect(res.blocked).toBeUndefined();
    expect(nodemailerMock.transports).toHaveLength(1);
    expect(nodemailerMock.transports[0].sendMail).toHaveBeenCalledTimes(1);
    expect(nodemailerMock.transports[0].sendMail.mock.calls[0][0].to).toBe('manager@example.com');
  });
});

describe('3. Durable, environment-scoped webhook alert cooldown', () => {
  it('persists cooldown across process restarts and isolates environments', async () => {
    const tenant = await makeTenant();
    const old = new Date(Date.now() - 30 * 60 * 1000);
    await WebhookDelivery.collection.insertOne({
      tenantId: tenant._id,
      status: 'pending',
      nextAttemptAt: old,
      attempts: 0,
      createdAt: old,
    });

    const alert = vi.fn(async () => ({ notified: 1 }));
    const t0 = Date.now();

    setEnv({ APP_ENV: 'production' });
    await checkWebhookHealth({ now: t0, alert });
    expect(alert).toHaveBeenCalledTimes(1);

    // Simulate process restart (in-memory state cleared) within cooldown window: must NOT re-alert!
    resetOpsWatchState();
    await checkWebhookHealth({ now: t0 + 15 * 60 * 1000, alert });
    expect(alert).toHaveBeenCalledTimes(1);

    // Separate environment has its own cooldown namespace.
    setEnv({ APP_ENV: 'staging' });
    await checkWebhookHealth({ now: t0 + 15 * 60 * 1000, alert });
    expect(alert).toHaveBeenCalledTimes(2);
    expect(alert.mock.calls[1][0].sendEmail).toBe(false);

    // Back in production after cooldown expires (+61 min): alerts again.
    setEnv({ APP_ENV: 'production' });
    resetOpsWatchState();
    await checkWebhookHealth({ now: t0 + 61 * 60 * 1000, alert });
    expect(alert).toHaveBeenCalledTimes(3);
  });
});

describe('4. Webhook decryption/signing failure cannot block subsequent deliveries', () => {
  it('fails bad-secret deliveries cleanly and continues sweeping valid deliveries', async () => {
    const tenant = await makeTenant();
    const badEndpoint = await WebhookEndpoint.create({
      tenantId: tenant._id,
      url: 'https://bad.example.com/hook',
      mode: 'live',
      events: ['order.received'],
      enabled: true,
      secretPrefix: 'whsec_bad',
      encryptedSecret: 'not-valid-encrypted-ciphertext',
    });
    const goodEndpoint = await WebhookEndpoint.create({
      tenantId: tenant._id,
      url: 'https://good.example.com/hook',
      mode: 'live',
      events: ['order.received'],
      enabled: true,
      secretPrefix: 'whsec_good',
      encryptedSecret: encryptToken('whsec_valid_test_secret_123456'),
    });
    const event = await WebhookEvent.create({
      tenantId: tenant._id,
      publicId: 'evt_test_1',
      mode: 'live',
      type: 'order.received',
      payload: { id: 'evt_test_1', type: 'order.received', data: { orderId: '1' } },
      expiresAt: new Date(Date.now() + 3600_000),
    });
    const past = new Date(Date.now() - 60_000);
    const badDelivery = await WebhookDelivery.create({
      tenantId: tenant._id,
      endpointId: badEndpoint._id,
      eventId: event._id,
      eventPublicId: 'evt_test_1',
      eventType: 'order.received',
      status: 'pending',
      nextAttemptAt: past,
    });
    const goodDelivery = await WebhookDelivery.create({
      tenantId: tenant._id,
      endpointId: goodEndpoint._id,
      eventId: event._id,
      eventPublicId: 'evt_test_1',
      eventType: 'order.received',
      status: 'pending',
      nextAttemptAt: new Date(past.getTime() + 1000),
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => 'ok',
    });

    const res = await sweepDueDeliveries({ now: new Date() });
    expect(res.attempted).toBe(2);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe('https://good.example.com/hook');

    const badAfter = await WebhookDelivery.findOne({ _id: badDelivery._id, tenantId: tenant._id }).lean();
    const goodAfter = await WebhookDelivery.findOne({ _id: goodDelivery._id, tenantId: tenant._id }).lean();
    expect(badAfter.status).toBe('failed');
    expect(badAfter.lockedUntil).toBeNull();
    expect(badAfter.error).toMatch(/signing failed/i);
    expect(goodAfter.status).toBe('succeeded');
  });
});

describe('5. Environment-scoped BullMQ prefixes prevent staging/prod queue overlap', () => {
  it('namespaces BullMQ prefix and webhook heartbeat key by APP_ENV and honors QUEUE_PREFIX', () => {
    setEnv({ APP_ENV: 'staging', QUEUE_PREFIX: '' });
    expect(bullmqPrefix()).toBe('shelfmerch:staging');
    expect(webhookWorkerHeartbeatKey()).toBe('heartbeat:staging:webhook-worker');

    setEnv({ APP_ENV: 'production', QUEUE_PREFIX: '' });
    expect(bullmqPrefix()).toBe('shelfmerch:production');
    expect(webhookWorkerHeartbeatKey()).toBe('heartbeat:production:webhook-worker');

    setEnv({ QUEUE_PREFIX: 'custom-prefix' });
    expect(bullmqPrefix()).toBe('custom-prefix');
  });
});

describe('6. Duplicate notification prevention & finance approval double-credit race', () => {
  it('does not double-send inline when Redis is ready and queue.add throws with uncertain persistence', async () => {
    setEnv({
      NODE_ENV: 'production',
      APP_ENV: 'production',
      EMAIL_USER: 'support@shelfmerch.com',
      EMAIL_PASSWORD: 'prod-password',
    });
    redisMock.ready = true;
    queueMock.add.mockRejectedValueOnce(new Error('Connection reset after write'));
    queueMock.getJob.mockRejectedValueOnce(new Error('Redis timeout'));

    await notify({
      type: 'wallet_funded',
      email: 'owner@company.com',
      title: 'Budget funded',
      body: '₹5,000 added.',
    });

    expect(queueMock.add).toHaveBeenCalledTimes(1);
    // Must NOT fall back to inline sendMail when persistence is uncertain.
    expect(nodemailerMock.transports).toHaveLength(0);
  });

  it('recovers via inline delivery when queue.add fails and job is confirmed missing, without losing notifications', async () => {
    setEnv({
      NODE_ENV: 'production',
      APP_ENV: 'production',
      EMAIL_USER: 'support@shelfmerch.com',
      EMAIL_PASSWORD: 'prod-password',
    });
    redisMock.ready = true;
    queueMock.add.mockRejectedValueOnce(new Error('READONLY You cannot write against a read only replica'));
    queueMock.getJob.mockResolvedValueOnce(null);

    await notify({
      type: 'wallet_funded',
      email: 'owner@company.com',
      title: 'Budget funded',
      body: 'INR 5,000 added.',
    });
    await new Promise((r) => setImmediate(r));

    expect(queueMock.add).toHaveBeenCalledTimes(1);
    expect(nodemailerMock.transports).toHaveLength(1);
    expect(nodemailerMock.transports[0].sendMail).toHaveBeenCalledTimes(1);
  });

  it('skips inline fallback when queue.add throws after Redis already persisted the job', async () => {
    setEnv({
      NODE_ENV: 'production',
      APP_ENV: 'production',
      EMAIL_USER: 'support@shelfmerch.com',
      EMAIL_PASSWORD: 'prod-password',
    });
    redisMock.ready = true;
    queueMock.add.mockRejectedValueOnce(new Error('Socket closed mid-response'));
    queueMock.getJob.mockResolvedValueOnce({ id: 'notif-persisted' });

    await notify({
      type: 'wallet_funded',
      email: 'owner@company.com',
      title: 'Budget funded',
      body: 'INR 5,000 added.',
    });
    await new Promise((r) => setImmediate(r));

    expect(nodemailerMock.transports).toHaveLength(0);
  });

  it('deduplicates platform admin alerts across overlapping roles and forwards dedupeKey as BullMQ jobId', async () => {
    setEnv({
      NODE_ENV: 'production',
      APP_ENV: 'production',
      EMAIL_USER: 'support@shelfmerch.com',
      EMAIL_PASSWORD: 'prod-password',
    });
    redisMock.ready = true;
    const { RoleAssignment } = await import('../src/modules/roles/roleAssignment.model.js');
    const admin = await makeUser(null, 'platform_super_admin', 'platform', { email: 'ops@shelfmerch.com' });
    await RoleAssignment.create({
      userId: admin.user._id,
      tenantId: null,
      role: 'platform_ops_admin',
      scopeType: 'platform',
      scopeId: null,
    });

    await notifyPlatformAdmins({ title: 'Stalled webhooks', body: 'Check worker', sendEmail: true });
    expect(queueMock.add).toHaveBeenCalledTimes(1);
    expect(queueMock.add.mock.calls[0][1].email).toBe('ops@shelfmerch.com');

    await notify({
      type: 'wallet_funded',
      email: 'owner@company.com',
      title: 'Budget funded',
      body: 'Funded',
      dedupeKey: 'wallet:123:funded',
    });
    expect(queueMock.add).toHaveBeenCalledTimes(2);
    expect(queueMock.add.mock.calls[1][2]).toMatchObject({
      attempts: 1,
      jobId: 'notif-wallet-123-funded',
    });
  });

  it('prevents concurrent approveFunding calls from double-crediting the wallet', async () => {
    const tenant = await makeTenant();
    const admin = await makeUser(null, 'platform_finance_admin', 'platform');
    const wallet = await Wallet.create({
      tenantId: tenant._id,
      name: 'Main Wallet',
      currency: 'INR',
      status: 'review_pending',
      fundingMethod: 'po_upload',
      fundingDocument: {
        docType: 'PO',
        docNumber: 'PO-RACE-1',
        approvalStatus: 'pending',
        requestedAmount: 5000,
        plannedAllocations: [],
      },
    });

    const results = await Promise.allSettled([
      approveFunding({ walletId: wallet._id, amount: 5000, performedBy: admin.user._id }),
      approveFunding({ walletId: wallet._id, amount: 5000, performedBy: admin.user._id }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason.code).toBe('NOT_PENDING');

    const txns = await WalletTransaction.find({ tenantId: tenant._id, walletId: wallet._id, type: 'fund_in' }).lean();
    expect(txns).toHaveLength(1);
    expect(txns[0].amount).toBe(5000);

    const updatedWallet = await Wallet.findById(wallet._id).setOptions({ skipTenantGuard: true }).lean();
    expect(updatedWallet.balance).toBe(5000);
    expect(updatedWallet.fundingDocument.approvalStatus).toBe('approved');
  });

  it('aborts wallet claim atomically when ledger credit fails and allows clean retry with idempotencyKey', async () => {
    const tenant = await makeTenant();
    const admin = await makeUser(null, 'platform_finance_admin', 'platform');
    const wallet = await Wallet.create({
      tenantId: tenant._id,
      name: 'Crash Recovery Wallet',
      currency: 'INR',
      status: 'review_pending',
      fundingMethod: 'po_upload',
      fundingDocument: {
        docType: 'PO',
        docNumber: 'PO-CRASH-1',
        approvalStatus: 'pending',
        requestedAmount: 7500,
        plannedAllocations: [],
      },
    });

    const spy = vi.spyOn(ledger, 'createTransaction').mockRejectedValueOnce(new Error('Simulated ledger failure'));
    await expect(
      approveFunding({ walletId: wallet._id, amount: 7500, performedBy: admin.user._id }),
    ).rejects.toThrow('Simulated ledger failure');
    spy.mockRestore();

    // Transaction aborted: wallet stays pending and zero ledger credits exist.
    const afterAbort = await Wallet.findById(wallet._id).setOptions({ skipTenantGuard: true }).lean();
    expect(afterAbort.fundingDocument.approvalStatus).toBe('pending');
    expect(afterAbort.balance).toBe(0);
    expect(await WalletTransaction.countDocuments({ tenantId: tenant._id, walletId: wallet._id })).toBe(0);

    // Retry succeeds cleanly and records a deterministic ledger idempotencyKey.
    const { transaction } = await approveFunding({
      walletId: wallet._id,
      amount: 7500,
      performedBy: admin.user._id,
    });
    expect(transaction.idempotencyKey).toMatch(/^finance_approval:/);
    const afterRetry = await Wallet.findById(wallet._id).setOptions({ skipTenantGuard: true }).lean();
    expect(afterRetry.fundingDocument.approvalStatus).toBe('approved');
    expect(afterRetry.balance).toBe(7500);
  });
});

describe('7. Production-safety hardening: legacy BullMQ drain & staging fallback guards', () => {
  it('starts drain-only legacy workers when QUEUE_LEGACY_DRAIN_PREFIX differs from active prefix', async () => {
    setEnv({ APP_ENV: 'production', QUEUE_PREFIX: '', QUEUE_LEGACY_DRAIN_PREFIX: '' });
    expect(legacyDrainQueuePrefix()).toBe('');
    expect(startLegacyQueueDrainWorkers()).toEqual([]);

    setEnv({ QUEUE_LEGACY_DRAIN_PREFIX: 'shelfmerch:production' });
    expect(legacyDrainQueuePrefix()).toBe('');

    setEnv({ QUEUE_LEGACY_DRAIN_PREFIX: 'bull' });
    expect(legacyDrainQueuePrefix()).toBe('bull');

    const created = [];
    const removedSchedulers = [];
    class FakeWorker {
      constructor(name, processor, opts) {
        created.push({ name, processor, opts });
      }
      on() {}
    }
    class FakeQueue {
      constructor(name, opts) {
        this.name = name;
        this.opts = opts;
      }
      async removeJobScheduler(id) {
        removedSchedulers.push({ name: this.name, prefix: this.opts.prefix, id });
      }
      async close() {}
    }
    const workers = startLegacyQueueDrainWorkers({
      WorkerCtor: FakeWorker,
      QueueCtor: FakeQueue,
      connection: {},
    });
    expect(workers).toHaveLength(LEGACY_DRAIN_QUEUE_NAMES.length);
    expect(created.map((c) => c.name)).toEqual(LEGACY_DRAIN_QUEUE_NAMES);
    expect(created.every((c) => c.opts.prefix === 'bull')).toBe(true);
    expect(removedSchedulers.map((r) => r.id)).toEqual([
      'webhook-sweep',
      'catalog-change-sweep',
      'shipment-tracking-sync',
    ]);
    expect(removedSchedulers.every((r) => r.prefix === 'bull')).toBe(true);

    // Legacy webhook drain skips recurring scheduler jobs and legacy scheduled drain skips empty poll jobs.
    expect(await processLegacyWebhookJob({ name: WEBHOOK_SWEEP_JOB, data: {} })).toEqual({
      skipped: true,
      reason: 'legacy_scheduler_job',
    });
    expect(await processLegacyWebhookJob({ name: CATALOG_SWEEP_JOB, data: {} })).toEqual({
      skipped: true,
      reason: 'legacy_scheduler_job',
    });
    expect(await processLegacyWebhookJob({ name: TRACKING_SYNC_JOB, data: {} })).toEqual({
      skipped: true,
      reason: 'legacy_scheduler_job',
    });
    expect(await processLegacyScheduledJob({ name: 'poll', data: {} })).toEqual({
      skipped: true,
      reason: 'legacy_poll_job',
    });
  });

  it('infers staging from APP_URL when APP_ENV is omitted and rejects wildcard allowlist entries', async () => {
    setEnv({
      NODE_ENV: 'production',
      APP_ENV: undefined,
      APP_URL: 'https://staging.shelfmerch.com',
      EMAIL_MODE: undefined,
      EMAIL_USER: 'live@shelfmerch.com',
      EMAIL_PASSWORD: 'secret-password',
      EMAIL_CAPTURE_HOST: '',
      EMAIL_HOST: '',
      EMAIL_TEST_ALLOWLIST: '*, @, @com, @.shelfmerch.com',
    });

    expect(appEnv()).toBe('staging');
    expect(emailDeliveryMode()).toBe('capture');
    expect(isEmailAllowlisted('customer@external.com')).toBe(false);

    const res = await sendEmail({
      to: 'customer@external.com',
      subject: 'Must never leave staging',
      text: 'hello',
    });
    expect(res).toMatchObject({ success: true, provider: 'captured', blocked: true });
    expect(nodemailerMock.transports).toHaveLength(0);
  });
});
