import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Contact } from '../contacts/contact.model.js';
import { createOrRestoreContact, prepareContactPayloadForUser, searchContactsRead, listContactsForUser, getContactRead } from '../contacts/contacts.service.js';
import { ApiError, ForbiddenError, NotFoundError } from '../../utils/errors.js';
import { env, mergeConfigured, zohoPeopleConfigured } from '../../config/env.js';
import { employeeReaderFromContext } from './employeesRead.js';
import { executeMcpWrite, loadMcpActor, prepareMcpWrite } from './mcpWriteSafety.js';
import { McpPointsSetup } from './mcpPointsSetup.model.js';
import { McpWriteConfirmation } from './mcpWriteConfirmation.model.js';
import { SendPointsOperation } from '../copilot/sendPointsWorkflow.js';
import { listShops } from './shopsRead.js';
import { prepareSendPoints, executeSendPoints } from '../copilot/sendPointsWorkflow.js';
import { MERGE_HRIS_INTEGRATIONS } from '../integrations/merge/merge.constants.js';
import { listMergeConnections, getOwnedMergeConnection, enqueueMergeConnectionSync } from '../integrations/merge/merge.service.js';
import { ZohoIntegration } from '../integrations/zoho/zohoIntegration.model.js';
import { resolveZohoIntegrationPublicStatus } from '../integrations/zoho/zohoIntegrationStatus.service.js';
import { syncZohoEmployees } from '../integrations/zoho/zohoSync.service.js';
import { listBalancesForCaller } from './walletsRead.js';
import { downloadChatFileBytes, chatUploadInput } from './chatFileUpload.js';
import { parseContactImportPreview } from '../imports/imports.service.js';
import { SPREADSHEET_TYPES } from '../../middleware/upload.middleware.js';
import { activePointsCard, advancePointsCard, claimPointsCard, newPointsConversation, newPointsReference, POINTS_METHOD_LABELS,
  POINTS_METHODS, pointsCardStatus, requirePointsCard } from './pointsConversation.js';
import { pointsNarration } from './pointsNarration.js';
import { assertUniquePointsCampaignName } from './pointsSetupErrors.js';

export const POINTS_SETUP_URI = 'ui://shelfmerch/points-setup-v26.html';
export const POINTS_RECIPIENTS_URI = 'ui://shelfmerch/points-recipients-v11.html';
export const POINTS_RECIPIENTS_LEGACY_URIS = [
  'ui://shelfmerch/points-recipients-v1.html', 'ui://shelfmerch/points-recipients-v2.html',
  'ui://shelfmerch/points-recipients-v3.html', 'ui://shelfmerch/points-recipients-v4.html',
  'ui://shelfmerch/points-recipients-v5.html', 'ui://shelfmerch/points-recipients-v6.html',
  'ui://shelfmerch/points-recipients-v7.html', 'ui://shelfmerch/points-recipients-v8.html',
  'ui://shelfmerch/points-recipients-v9.html', 'ui://shelfmerch/points-recipients-v10.html',
];
export const POINTS_STEP_URI = 'ui://shelfmerch/points-step-v13.html';
export const POINTS_STEP_LEGACY_URIS = [
  'ui://shelfmerch/points-step-v1.html', 'ui://shelfmerch/points-step-v2.html',
  'ui://shelfmerch/points-step-v3.html', 'ui://shelfmerch/points-step-v4.html',
  'ui://shelfmerch/points-step-v5.html', 'ui://shelfmerch/points-step-v6.html',
  'ui://shelfmerch/points-step-v7.html', 'ui://shelfmerch/points-step-v8.html',
  'ui://shelfmerch/points-step-v9.html', 'ui://shelfmerch/points-step-v10.html',
  'ui://shelfmerch/points-step-v11.html', 'ui://shelfmerch/points-step-v12.html',
];
export const POINTS_SETUP_LEGACY_URIS = [
  'ui://shelfmerch/points-setup-v1.html',
  'ui://shelfmerch/points-setup-v2.html',
  'ui://shelfmerch/points-setup-v3.html',
  'ui://shelfmerch/points-setup-v4.html',
  'ui://shelfmerch/points-setup-v5.html',
  'ui://shelfmerch/points-setup-v6.html',
  'ui://shelfmerch/points-setup-v7.html',
  'ui://shelfmerch/points-setup-v8.html',
  'ui://shelfmerch/points-setup-v9.html',
  'ui://shelfmerch/points-setup-v10.html',
  'ui://shelfmerch/points-setup-v11.html',
  'ui://shelfmerch/points-setup-v12.html',
  'ui://shelfmerch/points-setup-v13.html',
  'ui://shelfmerch/points-setup-v14.html',
  'ui://shelfmerch/points-setup-v15.html',
  'ui://shelfmerch/points-setup-v16.html',
  'ui://shelfmerch/points-setup-v17.html',
  'ui://shelfmerch/points-setup-v18.html',
  'ui://shelfmerch/points-setup-v19.html',
  'ui://shelfmerch/points-setup-v20.html',
  'ui://shelfmerch/points-setup-v21.html',
  'ui://shelfmerch/points-setup-v22.html',
  'ui://shelfmerch/points-setup-v23.html',
  'ui://shelfmerch/points-setup-v24.html',
  'ui://shelfmerch/points-setup-v25.html',
];
export const POINTS_SETUP_SCOPE = ['campaigns:draft', 'employees:read'];
export const POINTS_SEND_SCOPE = ['wallets:allocate', 'campaigns:send'];
const maxRecipients = 500; // Existing points draft contract.
const id = z.string().regex(/^[a-f0-9]{24}$/i);
const key = z.string().min(8).max(100);
const employee = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(200),
  department: z.string().trim().max(120).optional(),
  phone: z.string().trim().max(40).optional(),
  employeeCode: z.string().trim().max(120).optional(),
  address: z.object({ line1: z.string().max(250), line2: z.string().max(250),
    city: z.string().max(120), state: z.string().max(120), pincode: z.string().max(32), country: z.string().max(80) }).optional(),
});
const rows = z.array(z.object({
  name: z.string().max(500), email: z.string().max(500),
  department: z.string().max(500).optional(), phone: z.string().max(100).optional(),
})).min(1).max(100);
export const pointsSetupOpenSchema = z.object({ setupId: id.optional() }).strict();
export const pointsRecipientsOpenSchema = z.object({ setupId: id }).strict();
export const pointsCardId = z.string().regex(/^[a-f0-9]{32}$/).optional();
export const pointsStepOpenSchema = z.object({ setupId: id.optional(), cardId: pointsCardId,
  reference: z.string().regex(/^sp_[a-f0-9]{32}$/).optional(), campaignName: z.string().trim().min(1).max(160).optional(),
  resume: z.boolean().optional() }).strict();
export const pointsSetupActionSchema = z.object({
  setupId: id,
  action: z.enum(['directory', 'configure', 'renameCampaign', 'setupStatus', 'selection', 'reviewEmployees', 'saveEmployees', 'reviewSend', 'send', 'wallets',
    'hris', 'connectHris', 'checkHris', 'cancelHris', 'syncHris', 'cardStatus', 'chooseMethod', 'reviewRecipients', 'setRewards',
    'changeMethod', 'backToRecipients', 'backToRewards']),
  cardId: pointsCardId,
  method: z.enum(POINTS_METHODS).optional(),
  page: z.number().int().min(1).max(10000).optional(),
  query: z.string().trim().max(80).optional(),
  department: z.string().trim().max(120).optional(),
  name: z.string().trim().min(1).max(160).optional(),
  shopId: id.optional(),
  acknowledgeCredits: z.boolean().optional(),
  recipientsEditKey: key.optional(),
  ids: z.array(id).max(maxRecipients).optional(),
  all: z.boolean().optional(),
  rows: rows.optional(),
  confirmationId: key.optional(),
  walletId: id.optional(),
  amount: z.number().int().positive().optional(),
  provider: z.string().regex(/^[a-z-]+$/).max(32).optional(),
}).strict();
export const pointsSetupFileSchema = z.object({ setupId: id, cardId: pointsCardId, file: chatUploadInput.shape.file }).strict();

function requireScope(ctx, scopes) {
  const granted = (ctx?.http?.authInfo ?? ctx?.authInfo)?.scopes || [];
  if (scopes.some(scope => !granted.includes(scope))) throw new ForbiddenError('ShelfMerch permission is required for this step.');
}

export async function pointsSetupActor(ctx, scopes = POINTS_SETUP_SCOPE) {
  requireScope(ctx, scopes);
  const caller = employeeReaderFromContext(ctx);
  const actor = await loadMcpActor({ tenantId: caller.tenantId, actorUserId: caller.user.userId });
  if (actor.user.role !== 'company_admin') throw new ForbiddenError('Company administrator access is required.');
  return { tenantId: caller.tenantId, actorUserId: caller.user.userId, user: actor.user };
}

export async function loadPointsSetup(actor, setupId) {
  const row = await McpPointsSetup.findOne({
    _id: setupId, tenantId: actor.tenantId, userId: actor.actorUserId, expiresAt: { $gt: new Date() },
  });
  if (!row) throw new NotFoundError('This campaign setup is unavailable or expired.');
  return row;
}

function state(row) {
  return { setupId: String(row._id), name: row.name, shopId: row.shopId, currency: row.currency, recipientIds: row.recipientIds };
}

function setupCompletion(row) {
  const completion = row.setupCompletion;
  return completion ? { name: completion.name, storeName: completion.storeName, currency: completion.currency } : null;
}

function directory(actor, query = {}) {
  return searchContactsRead({ ...actor, query, allowEmailSearch: true });
}

function dashboardUrl(path) {
  const origin = new URL(env.CLIENT_URL || env.APP_URL || env.BASE_URL || 'http://localhost:5173');
  if (!['https:', 'http:'].includes(origin.protocol) || (env.NODE_ENV === 'production' && origin.protocol !== 'https:')) {
    throw new Error('Invalid ShelfMerch dashboard origin');
  }
  return new URL(path, origin);
}

async function sendCanBeAbandoned(actor, review) {
  if (!review?.confirmationId) return true;
  const journal = await SendPointsOperation.findOne({
    tenantId: actor.tenantId, actorUserId: actor.actorUserId, confirmationId: review.confirmationId,
  }).select('_id');
  if (journal) return false;
  const confirmation = await McpWriteConfirmation.findOne({
    tenantId: actor.tenantId, actorUserId: actor.actorUserId, confirmationId: review.confirmationId,
  }).select('status expiresAt');
  if (confirmation?.status === 'consumed') return false;
  return !confirmation || confirmation.status === 'rejected' || confirmation.expiresAt <= new Date();
}

async function releaseAbandonedSend(actor, row) {
  if (!row.sendStarted || !(await sendCanBeAbandoned(actor, row.sendReview))) return false;
  row.sendStarted = false;
  await row.save();
  return true;
}

function requireRewardAmount(row, amount) {
  const points = row.currency === 'points';
  const minimum = points ? 500 : 250;
  if (!Number.isInteger(amount) || amount < minimum) {
    throw new ApiError(422, points
      ? 'Minimum 500 points (₹250) must be allocated per recipient.'
      : 'Minimum of ₹250 must be allocated per recipient.', 'BUDGET_TOO_LOW');
  }
}

async function pointsSetupSnapshot(actor, row) {
  const { shops } = await listShops({ ...actor, input: { status: 'live' } });
  const page = await directory(actor, { limit: 25 });
  return { ...state(row), shops: shops.sort((a, b) => Number(b.currencyMode === 'points') - Number(a.currencyMode === 'points')),
    page, contactsUrl: dashboardUrl('/app/contacts').href,
    sendReview: row.sendReview ? { preview: row.sendReview.preview, confirmationId: row.sendReview.confirmationId } : null,
    amount: row.sendReview?.input.pointsPerRecipient ?? row.sendReview?.input.creditsPerRecipient ?? null,
    walletId: row.sendReview?.input.walletId ?? null, sendStarted: row.sendStarted };
}

export async function openPointsSetup(ctx, { setupId } = {}, { conversational = false, recipients = false, fullConversation = false } = {}) {
  const actor = await pointsSetupActor(ctx);
  const row = setupId ? await loadPointsSetup(actor, setupId) : await McpPointsSetup.create({
    tenantId: actor.tenantId, userId: actor.actorUserId, conversational, expiresAt: new Date(Date.now() + 86400000),
    ...(fullConversation && { conversation: newPointsConversation() }),
  });
  if (recipients && (row.conversation || !row.conversational || !row.setupCompletion)) {
    throw new ApiError(409, 'Complete Send Points setup before opening recipients.', 'SETUP_INCOMPLETE');
  }
  if (row.conversation) {
    const current = activePointsCard(row);
    if (setupId && current.step === 'setup') {
      advancePointsCard(row, 'setup', [['Status', 'Continued in a newer card']]);
      activePointsCard(row).opened = true;
      await row.save();
    }
    const latestSetup = row.conversation.cards.findLast(card => card.step === 'setup');
    const { flowCard } = pointsCardStatus(row, latestSetup.id);
    return { ...(flowCard.summary ? state(row) : await pointsSetupSnapshot(actor, row)), flowCard };
  }
  if (row.conversational && !recipients && row.setupCompletion) {
    return { ...state(row), card: 'setup', completion: setupCompletion(row) };
  }
  return { ...await pointsSetupSnapshot(actor, row),
    ...(row.conversational && (recipients ? { card: 'recipients', recipientsEditKey: row.setupCompletion.recipientsEditKey } : { card: 'setup' })) };
}

export async function openPointsStep(ctx, args, { legacyOnly = false } = {}) {
  const actor = await pointsSetupActor(ctx);
  const row = legacyOnly ? await loadPointsSetup(actor, args.setupId) : await resolvePointsHandoff(actor, args);
  if (legacyOnly && (row.conversation || !row.setupCompletion)) {
    throw new ApiError(409, 'This recipients card is unavailable. Reopen the campaign by name.', 'STALE_CARD');
  }
  const resume = !args.reference && !args.setupId && args.resume;
  if (!row.conversation && row.setupCompletion) {
    if (row.setupCompletion.recipientsOpened && !resume) {
      throw new ApiError(409, 'The recipients card is already open.', 'CARD_ALREADY_OPEN');
    }
    const setup = await pointsSetupSnapshot(actor, row);
    row.setupCompletion.recipientsOpened = true;
    await saveOpenedStep(row);
    return { ...setup, card: 'recipients', recipientsEditKey: row.setupCompletion.recipientsEditKey,
      narration: pointsNarration('methods', { legacySetupCompleted: !resume, currency: row.currency || setup.currency }) };
  }
  const current = activePointsCard(row);
  if (args.reference && current?.reference !== args.reference) {
    throw new ApiError(409, 'This Send Points step is no longer available.', 'STALE_CARD');
  }
  const previous = resume ? undefined : row.conversation?.cards.at(-2);
  const flowCard = claimPointsCard(row, { ...args, resume });
  const setup = flowCard.step === 'success' ? { ...state(row), receipt: row.conversation.receipt } : await pointsSetupSnapshot(actor, row);
  if (flowCard.step === 'recipientReview') {
    const ids = new Set(row.recipientIds);
    setup.recipientReview = (await listContactsForUser(actor)).filter(item => ids.has(String(item._id)))
      .map(item => ({ name: item.name, department: item.department }));
  }
  await saveOpenedStep(row);
  return { ...setup, flowCard, narration: pointsNarration(flowCard.step, {
    previous, receipt: setup.receipt, currency: row.currency || setup.currency,
  }) };
}

async function resolvePointsHandoff(actor, args) {
  const { reference, campaignName, setupId, cardId, resume } = args;
  const scope = { tenantId: actor.tenantId, userId: actor.actorUserId, expiresAt: { $gt: new Date() } };
  if (reference) {
    const row = await McpPointsSetup.findOne({ ...scope, $or: [{ 'conversation.cards.reference': reference }, { 'setupCompletion.reference': reference }] });
    if (row) return row;
    throw new NotFoundError('This Send Points handoff is unavailable. Reopen the campaign by name.');
  }
  if (setupId && cardId) return loadPointsSetup(actor, setupId);
  if (resume && campaignName) {
    const matches = await McpPointsSetup.find({ ...scope, name: campaignName, $or: [
      { 'conversation.cards.1': { $exists: true } }, { 'setupCompletion.name': { $exists: true } },
    ] }).limit(2);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) throw new ApiError(409, 'More than one active Send Points setup has that name.', 'AMBIGUOUS_SETUP');
    throw new NotFoundError('No active Send Points setup matches that campaign name.');
  }
  throw new ApiError(422, 'Which Send Points campaign would you like to reopen? Use its campaign name.', 'CAMPAIGN_NAME_REQUIRED');
}

async function saveOpenedStep(row) {
  try { await row.save(); }
  catch (error) {
    if (error.name === 'VersionError') throw new ApiError(409, 'This Send Points step changed. Open the latest step.', 'STALE_CARD');
    throw error;
  }
}

export async function reviewPointsEmployees(actor, row, input, source = 'manual', upload) {
  const valid = [];
  const errors = [];
  const seen = new Set();
  let duplicates = 0;
  const existing = await Contact.find({
    tenantId: actor.tenantId, email: { $in: [...new Set(input.map(item => item.email.trim().toLowerCase()))] },
  }).select('email').lean();
  const saved = new Set(existing.map(item => item.email));
  for (const [index, entry] of input.entries()) {
    const line = entry.line || index + 1;
    const parsed = employee.safeParse(entry);
    if (!parsed.success) {
      errors.push({ row: line, message: 'Check the name, work email, department and phone.' });
      continue;
    }
    const email = parsed.data.email.toLowerCase();
    if (seen.has(email) || saved.has(email)) {
      duplicates++;
      errors.push({ row: line, message: 'Duplicate work email. This row will be skipped.' });
      continue;
    }
    seen.add(email);
    valid.push({ ...Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => value !== undefined)), email });
  }
  row.employeeReview = null;
  const payload = { setupId: String(row._id), source, employees: valid };
  if (valid.length) {
    const approval = await prepareMcpWrite({ ...actor, operation: 'employees.points_onboarding', payload });
    row.employeeReview = { ...approval, payload, idempotencyKey: randomBytes(16).toString('hex') };
  }
  const result = { confirmationId: row.employeeReview?.confirmationId, valid: valid.length, newContacts: valid.length,
    invalid: errors.length - duplicates, duplicates, errors: errors.slice(0, 100) };
  if (upload) upload.review = result;
  await row.save();
  return result;
}

export const POINTS_SPREADSHEET_MAX_BYTES = 5 * 1024 * 1024;

export async function reviewPointsSpreadsheet(actor, row, bytes, filename, upload) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > POINTS_SPREADSHEET_MAX_BYTES) {
    throw new ApiError(422, 'Choose a nonempty spreadsheet up to 5 MB.', 'INVALID_FILE');
  }
  let input;
  try { input = parseContactImportPreview(bytes, filename); }
  catch { throw new ApiError(422, 'Check the spreadsheet format and include name and work email headers. Use up to 1,000 rows per file.', 'INVALID_FILE'); }
  return reviewPointsEmployees(actor, row, input, 'csv', upload);
}

export async function pointsSetupFile(ctx, args, download = downloadChatFileBytes) {
  const actor = await pointsSetupActor(ctx, [...POINTS_SETUP_SCOPE, 'employees:write']);
  const row = await loadPointsSetup(actor, args.setupId);
  requirePointsCard(row, args.cardId, 'import');
  const mime = String(args.file.mime_type || '').split(';')[0].trim().toLowerCase();
  const filename = args.file.file_name || '';
  const extension = filename.toLowerCase().match(/\.[a-z]+$/)?.[0];
  if (!SPREADSHEET_TYPES.exts.has(extension) || (mime && mime !== 'application/octet-stream' && !SPREADSHEET_TYPES.mimes.has(mime))) {
    throw new ApiError(422, 'Choose a CSV, XLSX, or XLS file.', 'INVALID_FILE');
  }
  const bytes = await download(5, args.file);
  return reviewPointsSpreadsheet(actor, row, bytes, filename);
}

async function hrisProviders(actor) {
  const providers = [];
  if (mergeConfigured()) {
    const { connections } = await listMergeConnections(actor);
    for (const provider of MERGE_HRIS_INTEGRATIONS) {
      const linked = connections.find(connection => connection.provider === provider);
      providers.push({ provider, name: linked?.integrationName || provider, connectionId: linked?.id,
        status: linked?.status || 'not_connected', syncStatus: linked?.lastSyncStatus || 'idle',
        lastSync: linked?.lastSyncAt || null, connector: 'merge' });
    }
  }
  if (zohoPeopleConfigured()) {
    const zoho = await ZohoIntegration.findOne({ tenantId: actor.tenantId });
    providers.push({ provider: 'zoho-people', name: 'Zoho People', status: resolveZohoIntegrationPublicStatus(zoho),
      lastSync: zoho?.lastSyncedAt || null, connector: 'zoho' });
  }
  return providers;
}

async function hrisAction(actor, row, args) {
  const providers = await hrisProviders(actor);
  if (args.action === 'hris') return { providers, handoff: row.hrisHandoff };
  if (args.action === 'cancelHris') {
    row.hrisHandoff = null;
    await row.save();
    return { providers, handoff: null };
  }
  const provider = providers.find(item => item.provider === (args.provider || row.hrisHandoff?.provider));
  if (!provider) throw new ApiError(404, 'This provider is unavailable in ShelfMerch.', 'NOT_FOUND');
  if (args.action === 'connectHris') {
    const link = dashboardUrl('/app/integrations');
    link.searchParams.set('provider', provider.provider);
    row.hrisHandoff = { provider: provider.provider, expiresAt: new Date(Date.now() + 600000) };
    await row.save();
    return { providers, handoff: row.hrisHandoff, url: link.href };
  }
  if (args.action === 'checkHris') {
    if (!row.hrisHandoff || row.hrisHandoff.provider !== provider.provider || new Date(row.hrisHandoff.expiresAt) <= new Date()) {
      throw new ApiError(410, 'The connection handoff expired. Open it again or cancel and return to your campaign.', 'CONFIRMATION_EXPIRED');
    }
    if (provider.status === 'connected') {
      row.hrisHandoff = null;
      await row.save();
    }
    return { providers, handoff: row.hrisHandoff };
  }
  if (provider.status !== 'connected') throw new ApiError(409, 'Connect this provider before syncing.', 'VALIDATION');
  if (provider.connector === 'zoho') {
    await syncZohoEmployees(actor.tenantId);
    return { providers: await hrisProviders(actor), page: await directory(actor, { limit: 25 }) };
  }
  const connection = await getOwnedMergeConnection({ ...actor, connectionId: provider.connectionId });
  if (connection.status !== 'connected' || !connection.encryptedAccountToken) {
    throw new ApiError(409, 'Reconnect this provider before syncing.', 'VALIDATION');
  }
  const queued = await enqueueMergeConnectionSync(connection, { reason: 'manual', requestedByUserId: actor.actorUserId });
  if (!queued.queued && !queued.alreadyQueuedOrRunning) throw new ApiError(503, 'Could not start employee sync.', 'SYNC_UNAVAILABLE');
  return { queued: true, providers: await hrisProviders(actor) };
}

async function saveEmployees(actor, row, confirmationId) {
  const review = row.employeeReview;
  if (!review || review.confirmationId !== confirmationId) throw new ApiError(409, 'Review the employees before saving.', 'CONFIRMATION_INVALID');
  return executeMcpWrite({
    ...actor, ...review, operation: 'employees.points_onboarding',
    execute: async () => {
      let added = 0;
      let skipped = 0;
      for (const body of review.payload.employees) {
        const payload = await prepareContactPayloadForUser({ ...actor, body });
        try {
          await createOrRestoreContact({ tenantId: actor.tenantId, payload, source: review.payload.source });
          added++;
        } catch (error) {
          if (error.status !== 409 && error.code !== 11000) throw error;
          skipped++;
        }
      }
      return { added, skipped };
    },
  });
}

export async function pointsSetupAction(ctx, args, { prepareSend = prepareSendPoints, executeSend = executeSendPoints } = {}) {
  const actor = await pointsSetupActor(ctx);
  const row = await loadPointsSetup(actor, args.setupId);
  if (args.action === 'setupStatus') return { completion: setupCompletion(row) };
  if (args.action === 'cardStatus') {
    const status = pointsCardStatus(row, args.cardId);
    if (status.flowCard.summary) return status;
    const current = activePointsCard(row);
    const page = current.directoryReady || current.step === 'existing' ? await directory(actor, { limit: 25 }) : undefined;
    return { ...status, state: state(row), sendStarted: row.sendStarted, page };
  }
  const current = requirePointsCard(row, args.cardId, args.action);
  async function markDirectoryReady(facts) {
    if (!current || (current.directoryReady && !facts)) return;
    current.directoryReady = true;
    Object.assign(current, facts);
    row.markModified('conversation');
    await row.save();
  }
  async function advance(step, summary) {
    const transition = advancePointsCard(row, step, summary);
    try { await row.save(); }
    catch (error) {
      if (error.name === 'VersionError') throw new ApiError(409, 'The Send Points step changed. Check the latest card.', 'STALE_CARD');
      throw error;
    }
    return transition;
  }
  if (current) {
    if (args.action === 'chooseMethod') {
      if (!POINTS_METHODS.includes(args.method)) throw new ApiError(422, 'Choose a recipient method.', 'VALIDATION');
      return advance(args.method, [['Method', POINTS_METHOD_LABELS[args.method]]]);
    }
    if (args.action === 'reviewRecipients' || args.action === 'setRewards') {
      if (!row.recipientIds.length) throw new ApiError(422, 'Select at least one recipient.', 'VALIDATION');
      return advance(args.action === 'reviewRecipients' ? 'recipientReview' : 'rewards', [['Recipients', row.recipientIds.length]]);
    }
    if (args.action === 'changeMethod') return advance('methods', [['Status', 'Changed recipient method']]);
    if (args.action === 'backToRecipients') return advance('recipientReview', [['Status', 'Returned to recipient review']]);
    if (args.action === 'backToRewards') {
      if (row.sendStarted && !(await releaseAbandonedSend(actor, row))) {
        throw new ApiError(409, 'Check the submitted campaign before changing its rewards.', 'SEND_POINTS_IN_PROGRESS');
      }
      row.sendReview = null;
      return advance('rewards', [['Status', 'Returned to rewards']]);
    }
  } else if (['chooseMethod', 'reviewRecipients', 'setRewards', 'changeMethod', 'backToRecipients', 'backToRewards'].includes(args.action)) {
    throw new ApiError(409, 'This setup does not use conversational steps.', 'STALE_CARD');
  }
  if (args.action === 'directory') {
    const page = await directory(actor, { ...args, limit: 25 });
    await markDirectoryReady();
    return { ...state(row), page };
  }
  if (args.action === 'wallets') {
    requireScope(ctx, ['wallets:read']);
    return { wallets: (await listBalancesForCaller(ctx)).items };
  }
  if (['hris', 'connectHris', 'checkHris', 'cancelHris', 'syncHris'].includes(args.action)) {
    if (args.action !== 'hris') requireScope(ctx, ['employees:write']);
    const result = await hrisAction(actor, row, args);
    if (result.page) await markDirectoryReady(args.provider === 'zoho-people' ? { zohoPeopleSyncCompleted: true } : undefined);
    return result;
  }
  if (args.action === 'reviewEmployees' || args.action === 'saveEmployees') {
    requireScope(ctx, ['employees:write']);
    if (args.action === 'reviewEmployees') return reviewPointsEmployees(actor, row, rows.parse(args.rows));
    const result = await saveEmployees(actor, row, args.confirmationId);
    await markDirectoryReady({ employeesAddedInLastBatch: result.added });
    return { ...state(row), result, page: await directory(actor, { limit: 25 }) };
  }
  if (args.action === 'renameCampaign') {
    if (row.sendStarted) throw new ApiError(409, 'This campaign has already started. Reopen its confirmation to check the outcome.');
    if (!args.name) throw new ApiError(422, 'Enter a campaign name.', 'VALIDATION');
    await assertUniquePointsCampaignName(actor.tenantId, args.name, {
      assignedEntityIds: actor.user.scopeType === 'entity' ? actor.user.assignedEntityIds : undefined,
    });
    row.name = args.name;
    row.sendReview = null;
    await row.save();
    return state(row);
  }
  if (args.action === 'configure') {
    if (!current && row.conversational && row.setupCompletion && args.recipientsEditKey !== row.setupCompletion.recipientsEditKey) {
      throw new ApiError(409, 'This setup step is already complete.', 'SETUP_COMPLETED');
    }
    if (row.sendStarted) throw new ApiError(409, 'This campaign has already started. Reopen its confirmation to check the outcome.');
    const { shops } = await listShops({ ...actor, input: { status: 'live' } });
    const shop = shops.find(item => item.id === args.shopId);
    if (!args.name || !shop) throw new ApiError(422, 'Choose a live store and campaign name.', 'VALIDATION');
    if (shop.currencyMode === 'inr' && !args.acknowledgeCredits) {
      throw new ApiError(422, 'Acknowledge that this store uses INR Credits.', 'VALIDATION');
    }
    await assertUniquePointsCampaignName(actor.tenantId, args.name, {
      assignedEntityIds: actor.user.scopeType === 'entity' ? actor.user.assignedEntityIds : undefined,
    });
    row.name = args.name;
    row.shopId = shop.id;
    row.currency = shop.currencyMode;
    if (current?.step === 'setup') {
      return advance('methods', [['Campaign', row.name], ['Store', shop.name],
        ['Rewards', row.currency === 'points' ? 'Points' : 'INR Credits']]);
    }
    if (!current && row.conversational && !row.setupCompletion) {
      row.setupCompletion = { name: row.name, storeName: shop.name, currency: row.currency,
        recipientsEditKey: randomBytes(16).toString('hex'), reference: newPointsReference() };
      row.sendReview = null;
      try { await row.save(); }
      catch (error) {
        if (error.name === 'VersionError' && (await loadPointsSetup(actor, args.setupId)).setupCompletion) {
          throw new ApiError(409, 'This setup step is already complete.', 'SETUP_COMPLETED');
        }
        throw error;
      }
      return { ...state(row), completion: setupCompletion(row), reference: row.setupCompletion.reference };
    }
  }
  if (args.action === 'selection') {
    if (row.sendStarted) throw new ApiError(409, 'This campaign has already started. Reopen its confirmation to check the outcome.');
    let ids = [...new Set(args.ids || [])];
    if (args.all) {
      const first = await directory(actor, { limit: 25 });
      if (first.pagination.total > maxRecipients) {
        throw new ApiError(422, 'This campaign supports up to 500 recipients. Select a subset.', 'VALIDATION');
      }
      ids = (await listContactsForUser(actor)).map(item => String(item._id));
      if (ids.length > maxRecipients) throw new ApiError(422, 'This campaign supports up to 500 recipients. Select a subset.', 'VALIDATION');
    } else {
      for (const contactId of ids) await getContactRead({ ...actor, contactId });
    }
    row.recipientIds = ids;
  }
  if (args.action === 'reviewSend' || args.action === 'send') {
    requireScope(ctx, POINTS_SEND_SCOPE);
    if (args.action === 'send') {
      const review = row.sendReview;
      if (!review || review.confirmationId !== args.confirmationId) {
        throw new ApiError(409, 'Review the campaign before confirming.', 'CONFIRMATION_INVALID');
      }
      if (!row.sendStarted) {
        const confirmation = await McpWriteConfirmation.findOne({
          tenantId: actor.tenantId, actorUserId: actor.actorUserId, confirmationId: review.confirmationId,
        }).select('status expiresAt');
        if (confirmation && confirmation.status !== 'pending' && confirmation.status !== 'rejected') {
          throw new ApiError(409, 'Review the campaign before confirming.', 'CONFIRMATION_INVALID');
        }
        if (!review.expiresAt || new Date(review.expiresAt) <= new Date()
          || confirmation?.status === 'rejected' || (confirmation && confirmation.expiresAt <= new Date())) {
          throw new ApiError(409, 'This campaign review expired. Review the campaign again.', 'CONFIRMATION_EXPIRED');
        }
        row.sendStarted = true;
        await row.save();
      }
      let outcome;
      try {
        outcome = await executeSend({ ...actor, ...review });
      } catch (error) {
        await releaseAbandonedSend(actor, row);
        throw error;
      }
      if (!current || outcome?.outcome !== 'completed') return outcome;
      row.conversation.receipt = outcome;
      return advance('success', [['Status', 'Campaign sent'], ['Campaign', row.name], ['Recipients', outcome.recipientCount]]);
    }
    if (row.sendStarted) throw new ApiError(409, 'This campaign has already started. Reopen its confirmation to check the outcome.');
    requireRewardAmount(row, args.amount);
    const input = {
      name: row.name, shopId: row.shopId, walletId: args.walletId,
      recipients: row.recipientIds.map(contactId => ({ contactId })),
      ...(row.currency === 'points' ? { pointsPerRecipient: args.amount } : { creditsPerRecipient: args.amount }),
    };
    const approval = await prepareSend({ ...actor, input });
    row.sendReview = { input, preview: approval.preview, confirmationId: approval.confirmationId, expiresAt: approval.expiresAt,
      idempotencyKey: randomBytes(16).toString('hex') };
    if (current) return advance('campaignReview', [['Wallet', approval.preview.fundingName],
      [row.currency === 'points' ? 'Points per recipient' : 'INR Credits per recipient', args.amount]]);
    await row.save();
    return approval;
  }
  row.sendReview = null;
  await row.save();
  return state(row);
}
