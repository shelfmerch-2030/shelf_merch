import { readFileSync } from 'node:fs';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

const { MongoClient, ObjectId } = mongoose.mongo;
const target = { campaign: /^christmas rewards$/i, shop: 'Husain Store Swag', wallet: 'sushant walet' };
const findings = [];
function refuse(message) {
  throw new Error(message);
}

function readSettings(path) {
  try { return dotenv.parse(readFileSync(path)); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return {};
  }
}

async function diagnose() {
  if (process.cwd() !== '/var/www/shelfmerch-staging') refuse('Run from /var/www/shelfmerch-staging.');
  const settings = { ...readSettings('.env'), ...readSettings('apps/api/.env'), ...process.env };
  const configured = settings.MONGODB_URI || settings.MONGO_URL;
  const supplied = process.env.SHELFMERCH_DIAGNOSTIC_URI;
  const slug = process.argv[2]?.trim().toLowerCase();
  if (!configured || !supplied || !slug || (settings.APP_ENV && settings.APP_ENV !== 'staging')) {
    refuse('Staging configuration, read-only credentials, and a workspace slug are required.');
  }
  const options = { serverSelectionTimeoutMS: 5000 };
  const expected = new MongoClient(configured, options).options;
  const client = new MongoClient(supplied, options);
  const endpoint = opt => opt.srvHost || opt.hosts.map(host => host.toString()).sort().join(',');
  if (!expected.dbName || expected.dbName === 'test' || expected.dbName !== client.options.dbName ||
      endpoint(expected) !== endpoint(client.options)) refuse('The read-only URI must match the configured staging endpoint and database.');
  try {
    await client.connect();
    const db = client.db(expected.dbName);
    const { authInfo } = await db.command({ connectionStatus: 1 });
    const roles = authInfo?.authenticatedUserRoles;
    if (!authInfo?.authenticatedUsers?.length || !roles?.length ||
        roles.some(role => role.role !== 'read' || role.db !== db.databaseName)) {
      refuse('Use an account whose only MongoDB role is read on the configured staging database.');
    }
    const lookup = async (name, query, projection) => db.collection(name).findOne(query, { projection, maxTimeMS: 5000 });
    const tenant = await lookup('tenants', { slug }, { _id: 1 });
    if (!tenant) refuse('Workspace slug was not found in the configured database.');
    const tenantId = tenant._id;
    const base = { tenantId };
    const campaignFor = id => id ? lookup('campaigns', { ...base, _id: id },
      { status: 1, totalBudget: 1, entityId: 1, 'launchApproval.funding': 1 }) : null;
    const report = async (operationStatus, campaignId, funding) => {
      const campaign = await campaignFor(campaignId);
      funding = campaign?.launchApproval?.funding || funding;
      const debit = campaign?.totalBudget === 13000 && funding?.walletId && await lookup('wallettransactions', {
        ...base, idempotencyKey: `campaign_spend:${campaign._id}`, type: 'campaign_spend',
        amount: -13000, walletId: new ObjectId(funding.walletId),
        relatedEntityId: funding.scope === 'department_budget' ? campaign.entityId : null,
      }, { _id: 1 });
      findings.push({ operationStatus, campaignStatus: campaign?.status ?? null, walletDebitVerified: Boolean(debit) });
    };
    const journals = await db.collection('sendpointsoperations').find({
      ...base, 'plan.preview.name': target.campaign, 'plan.preview.totalBudget': 13000,
      'plan.preview.creditsPerRecipient': 1000, 'plan.preview.recipientCount': 13,
      'plan.preview.shopName': target.shop, 'plan.preview.fundingName': target.wallet,
    }, { projection: { campaignId: 1, confirmationId: 1, phase: 1, owner: 1, leaseExpiresAt: 1,
      'plan.resources.funding': 1 }, maxTimeMS: 5000 }).toArray();
    for (const journal of journals) {
      const phase = journal.phase === 'completed' ? 'completed' :
        journal.owner && journal.leaseExpiresAt > new Date() ? 'in_progress' : journal.phase;
      await report(phase, journal.campaignId, journal.plan.resources.funding);
    }
    const setups = await db.collection('mcppointssetups').find({
      ...base, name: target.campaign, 'sendReview.preview.totalBudget': 13000,
      'sendReview.preview.creditsPerRecipient': 1000, 'sendReview.preview.recipientCount': 13,
      'sendReview.preview.shopName': target.shop, 'sendReview.preview.fundingName': target.wallet,
      'sendReview.confirmationId': { $nin: journals.map(journal => journal.confirmationId) },
    }, { projection: { userId: 1, sendStarted: 1, 'sendReview.confirmationId': 1,
      'sendReview.idempotencyKey': 1, 'sendReview.expiresAt': 1 }, maxTimeMS: 5000 }).toArray();
    for (const setup of setups) {
      const reservation = await lookup('mcpwriteidempotencies', { ...base, actorUserId: setup.userId,
        key: setup.sendReview.idempotencyKey }, { status: 1, leaseExpiresAt: 1, 'result.campaignId': 1 });
      const status = reservation?.status === 'pending'
        ? (reservation.leaseExpiresAt > new Date() ? 'in_progress' : 'reservation_pending_lease_inactive')
        : reservation?.status ?? (setup.sendStarted ? 'outcome_unverified' :
          setup.sendReview.expiresAt <= new Date() ? 'confirmation_expired' : 'awaiting_confirmation');
      const id = reservation?.result?.campaignId;
      await report(status, id && new ObjectId(id));
    }
    console.log(JSON.stringify(findings, null, 2));
  } finally {
    await client.close();
  }
}

try {
  await diagnose();
} catch (error) {
  // Driver errors may include connection details. Only emit fixed diagnostic errors.
  console.error(error.constructor === Error && /^(Run from |Staging configuration|The read-only URI|Use an account|Workspace slug)/.test(error.message)
    ? error.message : 'Diagnostic could not complete. Check the staging configuration and read-only database access.');
  process.exitCode = 1;
}
