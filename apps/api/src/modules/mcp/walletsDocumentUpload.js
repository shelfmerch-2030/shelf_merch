import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { ApiError, ForbiddenError } from '../../utils/errors.js';
import { rolesForTenantArea } from '../../middleware/tenantAccess.middleware.js';
import { persistPrivateWalletPdf, uploadFile } from '../../services/storage.service.js';
import { appEnv } from '../../config/deployment.js';
import { Wallet } from '../wallets/wallet.model.js';
import { employeeReaderFromContext } from './employeesRead.js';
import { McpWalletDocumentTicket, WALLET_DOCUMENT_TRANSFER_METHODS, WALLET_DOCUMENT_TYPES } from './mcpWalletDocumentTicket.model.js';
import { loadMcpActor } from './mcpWriteSafety.js';

const WRITE_ROLES = new Set(rolesForTenantArea('wallets', 'write'));
const TICKET_TTL_MS = 15 * 60 * 1000;
const READY_GRACE_MS = 24 * 60 * 60 * 1000;

let indexesReady;

async function ensureIndexes() {
  indexesReady ??= McpWalletDocumentTicket.syncIndexes();
  return indexesReady;
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function tokenMatches(storedHash, uploadToken) {
  const expected = Buffer.from(String(storedHash || ''), 'hex');
  const actual = Buffer.from(sha256(uploadToken), 'hex');
  if (expected.length === 0 || expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

function apiBase() {
  const base = (env.BASE_URL || env.APP_URL || 'http://localhost:8080').replace(/\/$/, '');
  if (env.NODE_ENV === 'production' && !/^https:\/\//i.test(base)) {
    throw new ApiError(500, 'Upload handoff requires HTTPS BASE_URL in production', 'INVALID_CONFIG');
  }
  return base;
}

/** PDF-only allowlist for MCP wallet PO uploads (stricter than shared DOCUMENT_TYPES). */
export const WALLET_PO_UPLOAD_TYPES = {
  mimes: new Set(['application/pdf', 'application/x-pdf']),
  exts: new Set(['.pdf']),
};

const GENERIC_PDF_MIMES = new Set(['', 'application/pdf', 'application/x-pdf', 'application/octet-stream']);

/** Browsers and ChatGPT often label a real PDF as octet-stream or x-pdf. Storage only accepts application/pdf. */
export function normalizeWalletPdf(file) {
  const originalname = String(file?.originalname || '');
  const mime = String(file?.mimetype || '').split(';')[0].trim().toLowerCase();
  const buffer = file?.buffer;
  if (!originalname.toLowerCase().endsWith('.pdf') || !GENERIC_PDF_MIMES.has(mime) || !Buffer.isBuffer(buffer)) {
    return null;
  }
  const header = buffer.subarray(0, Math.min(buffer.length, 1024)).toString('latin1');
  if (!header.includes('%PDF-')) return null;
  return { buffer, originalname, mimetype: 'application/pdf', size: buffer.length };
}

export function applyUploadSecurityHeaders(res, { sessionUpload = false } = {}) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; script-src 'unsafe-inline'" +
      (sessionUpload ? "; connect-src 'self'" : ''),
  );
}

export { tokenMatches, sha256 };

function assertWriter(actor) {
  if (!WRITE_ROLES.has(actor?.user?.role)) {
    throw new ForbiddenError('Wallet document upload requires a company admin');
  }
}

function requireCaller(ctx) {
  const caller = employeeReaderFromContext(ctx);
  if (!caller.tenantId || !caller.user.userId) {
    throw new ForbiddenError('Wallet document upload is not available for this account');
  }
  return caller;
}

export const WALLETS_PREPARE_DOCUMENT_UPLOAD_DESCRIPTION = [
  'Start the PO/Agreement upload handoff for organization budget setup (dashboard Step1Wallet Upload Agreement / PO).',
  'ChatGPT and other MCP clients cannot attach binary files to tool calls — do not ask the user to paste a PDF into chat.',
  'Call this tool first when fundingMethod is po_upload and amount > 0.',
  'Then show the user uploadPageUrl as a clickable browser link so they can select and upload the PDF themselves.',
  'After they confirm upload, call wallets_get_document_upload with ticketId until status is ready, then pass documentTicketId into wallets_prepare_setup (new wallet) or wallets_prepare_topup (existing wallet Request top-up).',
  'Company admins only. Does not create or fund a wallet.',
].join(' ');

export const WALLETS_GET_DOCUMENT_UPLOAD_DESCRIPTION = [
  'Check whether the user finished uploading a PO/Agreement via uploadPageUrl.',
  'Poll with ticketId until status is ready, then pass documentTicketId (preferred) or documentUrl into wallets_prepare_setup or wallets_prepare_topup.',
  'If status is still pending, ask the user to open uploadPageUrl and upload the PDF in their browser.',
].join(' ');

export const walletsPrepareDocumentUploadInputSchema = z.object({
  originalName: z.string().trim().min(1).max(200).optional(),
}).strict();

export const walletTopupContextSchema = z.object({
  walletId: z.string().regex(/^[a-fA-F0-9]{24}$/),
  amount: z.number().min(1),
  description: z.string().trim().max(500).optional(),
}).strict();

export const walletsChatPrepareDocumentUploadInputSchema = walletsPrepareDocumentUploadInputSchema.extend({
  ticketId: z.string().regex(/^[a-f0-9]{32}$/).optional()
    .describe('Existing upload ticket to reopen. Omit only when starting a new upload.'),
  docType: z.enum(WALLET_DOCUMENT_TYPES).optional()
    .describe('Pass the exact type the user already selected. Required for a new top-up ticket. When reopening a ticket missing its type, pass the previously selected type.'),
  topup: walletTopupContextSchema.optional().describe('Existing wallet, amount, and optional reference note.'),
});

export const walletsRecoverDocumentTypeInputSchema = z.object({
  ticketId: z.string().regex(/^[a-f0-9]{32}$/),
  docType: z.enum(WALLET_DOCUMENT_TYPES),
}).strict();
export const walletsRecoverDocumentTypeOutputSchema = walletsRecoverDocumentTypeInputSchema;

export const walletsChatPrepareDocumentUploadOutputSchema = z.object({
  ticketId: z.string(),
  expiresAt: z.string(),
  status: z.enum(['pending', 'ready']),
  docType: z.enum(WALLET_DOCUMENT_TYPES).optional(),
  browserUploadUrl: z.string().optional(),
});

export const walletsPrepareDocumentUploadOutputSchema = z.object({
  ticketId: z.string(),
  uploadUrl: z.string(),
  uploadPageUrl: z.string(),
  uploadToken: z.string(),
  expiresAt: z.string(),
  instructions: z.string(),
});

export const walletsGetDocumentUploadInputSchema = z.object({
  ticketId: z.string().trim().min(8).max(80),
}).strict();

export const walletsGetDocumentUploadOutputSchema = z.object({
  ticketId: z.string(),
  status: z.enum(['pending', 'ready', 'expired', 'consumed']),
  documentUrl: z.string().optional(),
  docType: z.enum(WALLET_DOCUMENT_TYPES).optional(),
  transferMethod: z.enum(WALLET_DOCUMENT_TRANSFER_METHODS).optional(),
  mimeType: z.string().optional(),
  originalName: z.string().optional(),
  expiresAt: z.string(),
});

export const walletsChatGetDocumentUploadOutputSchema = walletsGetDocumentUploadOutputSchema.extend({
  browserUploadUrl: z.string().optional(),
});

function browserUploadUrl(ticketId) {
  return `${apiBase()}/api/v1/mcp/wallet-documents/${ticketId}?signIn=1`;
}

async function walletTopupContext(tenantId, topup) {
  const wallet = await Wallet.findOne({ tenantId, _id: topup.walletId }).select('name').lean();
  if (!wallet) throw new ApiError(404, 'That wallet was not found.', 'NOT_FOUND');
  return { ...topup, walletId: String(wallet._id), walletName: wallet.name };
}

export async function walletTopupContextForCaller(ctx, args) {
  const caller = requireCaller(ctx);
  assertWriter(await loadMcpActor({ tenantId: caller.tenantId, actorUserId: caller.user.userId }));
  return walletTopupContext(caller.tenantId, args);
}

export async function prepareWalletDocumentUpload({ tenantId, actorUserId, input = {} }) {
  await ensureIndexes();
  const actor = await loadMcpActor({ tenantId, actorUserId });
  assertWriter(actor);
  const topup = input.topup && appEnv() !== 'production' ? await walletTopupContext(tenantId, input.topup) : undefined;
  const ticketId = randomBytes(16).toString('hex');
  const uploadToken = randomBytes(24).toString('base64url');
  const expiresAt = new Date(Date.now() + TICKET_TTL_MS);
  await McpWalletDocumentTicket.create({
    tenantId,
    ticketId,
    tokenHash: sha256(uploadToken),
    userId: actorUserId,
    status: 'pending',
    originalName: input.originalName || '',
    ...(input.docType ? { docType: input.docType } : {}),
    ...(topup ? { topup } : {}),
    expiresAt,
  });
  const uploadUrl = `${apiBase()}/api/v1/mcp/wallet-documents/${ticketId}`;
  const uploadPageUrl = `${uploadUrl}#uploadToken=${encodeURIComponent(uploadToken)}`;
  return {
    ticketId,
    uploadUrl,
    uploadPageUrl,
    uploadToken,
    expiresAt: expiresAt.toISOString(),
    ...(input.docType ? { docType: input.docType } : {}),
    ...(topup ? { topup } : {}),
    instructions: [
      'Open uploadPageUrl in a browser (clickable link). The secure token is in the URL fragment (after #), not the query string.',
      'Do not paste the file into chat — ChatGPT cannot forward binaries to ShelfMerch.',
      'Allowed type: PDF (application/pdf). Max 25 MB.',
      'When the browser page shows success, call wallets_get_document_upload with this ticketId.',
      'Then pass documentTicketId into wallets_prepare_setup or wallets_prepare_topup.',
      `Programmatic clients may POST multipart field "document" to ${uploadUrl} with header X-Mcp-Upload-Token.`,
    ].join(' '),
  };
}

export async function getWalletDocumentUpload({ tenantId, actorUserId, ticketId }) {
  await ensureIndexes();
  const actor = await loadMcpActor({ tenantId, actorUserId });
  assertWriter(actor);
  const ticket = await McpWalletDocumentTicket.findOne({ tenantId, ticketId, userId: actorUserId });
  if (!ticket) throw new ApiError(404, 'Upload ticket not found', 'NOT_FOUND');
  if (ticket.status === 'pending' && ticket.expiresAt <= new Date()) {
    ticket.status = 'expired';
    await ticket.save();
  }
  return walletDocumentUploadOutput(ticket);
}

function walletDocumentUploadOutput(ticket) {
  return {
    ticketId: ticket.ticketId,
    status: ticket.status,
    documentUrl: ticket.documentUrl || undefined,
    ...(ticket.docType ? { docType: ticket.docType } : {}),
    ...(ticket.transferMethod ? { transferMethod: ticket.transferMethod } : {}),
    mimeType: ticket.mimeType || undefined,
    originalName: ticket.originalName || undefined,
    expiresAt: new Date(ticket.expiresAt).toISOString(),
  };
}

export async function completeWalletDocumentUpload({ ticketId, uploadToken, file }) {
  await ensureIndexes();
  if (!uploadToken) throw new ApiError(401, 'Upload token required', 'UNAUTHORIZED');
  if (!file) throw new ApiError(400, 'No file uploaded', 'FILE_REQUIRED');
  const ticket = await McpWalletDocumentTicket.findOne({ ticketId }).select('+directUpload').setOptions({ skipTenantGuard: true });
  if (!ticket) throw new ApiError(404, 'Upload ticket not found', 'NOT_FOUND');
  if (!tokenMatches(ticket.tokenHash, uploadToken)) {
    throw new ApiError(401, 'Upload token is invalid', 'UNAUTHORIZED');
  }
  return storeWalletDocument(ticket, () => file);
}

export async function storeWalletDocumentForActor({ tenantId, actorUserId, ticketId, loadFile, transferMethod }) {
  await ensureIndexes();
  assertWriter(await loadMcpActor({ tenantId, actorUserId }));
  const ticket = await McpWalletDocumentTicket.findOne({ tenantId, userId: actorUserId, ticketId }).select('+directUpload');
  if (!ticket) throw new ApiError(404, 'Upload ticket not found', 'NOT_FOUND');
  return storeWalletDocument(ticket, loadFile, transferMethod);
}

async function storeWalletDocument(ticket, loadFile, transferMethod) {
  const { ticketId } = ticket;
  // Already uploaded: never demote ready/consumed to expired on late retries.
  if (ticket.status === 'ready' && ticket.documentUrl) {
    return walletDocumentUploadOutput(ticket);
  }
  if (ticket.status === 'consumed') {
    throw new ApiError(409, 'Upload ticket was already used', 'CONFIRMATION_REUSED');
  }
  if (ticket.status === 'expired' || ticket.expiresAt <= new Date()) {
    if (ticket.status !== 'expired') {
      ticket.status = 'expired';
      await ticket.save();
    }
    throw new ApiError(410, 'Upload ticket has expired', 'CONFIRMATION_EXPIRED');
  }
  if (ticket.status !== 'pending') {
    throw new ApiError(409, 'Upload ticket was already used', 'CONFIRMATION_REUSED');
  }

  const file = normalizeWalletPdf(await loadFile());
  if (!file) {
    throw new ApiError(415, 'Only PDF documents are accepted for wallet funding.', 'UNSUPPORTED_FILE_TYPE');
  }
  const privateUpload = ticket.directUpload || (appEnv() === 'staging' && env.MCP_S3_PDF_UPLOAD_ENABLED === 'true');
  const url = privateUpload ? await persistPrivateWalletPdf({ tenantId: ticket.tenantId, ticketId, file })
    : (await uploadFile({ tenantId: ticket.tenantId, kind: 'document', file })).url;
  // Invalidate bearer token after first successful store (replay prevention).
  const deadHash = sha256(`used:${randomBytes(16).toString('hex')}`);
  const updated = await McpWalletDocumentTicket.findOneAndUpdate(
    { _id: ticket._id, status: 'pending', tokenHash: ticket.tokenHash },
    {
      $set: {
        status: 'ready',
        documentUrl: url,
        ...(transferMethod ? { transferMethod } : {}),
        mimeType: file.mimetype || '',
        originalName: file.originalname || ticket.originalName || '',
        tokenHash: deadHash,
        expiresAt: new Date(Date.now() + READY_GRACE_MS),
      },
    },
    { new: true },
  ).setOptions({ skipTenantGuard: true });
  if (!updated) {
    const again = await McpWalletDocumentTicket.findOne({ ticketId }).setOptions({ skipTenantGuard: true });
    if (again?.status === 'ready' && again.documentUrl) {
      return walletDocumentUploadOutput(again);
    }
    throw new ApiError(409, 'Upload ticket was already used', 'CONFIRMATION_REUSED');
  }
  return walletDocumentUploadOutput(updated);
}

/** Resolve and optionally consume a ready document URL for wallet setup. */
export async function resolveSetupDocumentUrl(args) {
  return (await resolveWalletFundingDocument(args)).documentUrl;
}

export async function resolveWalletFundingDocument({
  tenantId,
  actorUserId,
  documentUrl,
  documentTicketId,
  docType,
  consume = false,
}) {
  if (documentTicketId) {
    const ticket = await McpWalletDocumentTicket.findOne({
      tenantId,
      ticketId: documentTicketId,
      userId: actorUserId,
    });
    if (!ticket) throw new ApiError(404, 'Upload ticket not found', 'NOT_FOUND');
    if (ticket.expiresAt <= new Date() && ticket.status !== 'ready' && ticket.status !== 'consumed') {
      ticket.status = 'expired';
      await ticket.save();
      throw new ApiError(410, 'Upload ticket has expired', 'CONFIRMATION_EXPIRED');
    }
    if (ticket.status !== 'ready' && ticket.status !== 'consumed') {
      throw new ApiError(422, 'Purchase order document is not ready', 'DOCUMENT_REQUIRED');
    }
    if (!ticket.documentUrl) {
      throw new ApiError(422, 'Purchase order document is not ready', 'DOCUMENT_REQUIRED');
    }
    if (documentUrl && documentUrl !== ticket.documentUrl) {
      throw new ApiError(400, 'Document reference does not match the upload ticket', 'INVALID_DOCUMENT_URL');
    }
    if (ticket.docType && docType && docType !== ticket.docType) {
      throw new ApiError(422, 'Document type does not match the upload ticket.', 'DOC_TYPE_MISMATCH');
    }
    if (consume && ticket.status === 'ready') {
      ticket.status = 'consumed';
      await ticket.save();
    }
    return { documentUrl: ticket.documentUrl, docType: ticket.docType || docType };
  }
  if (!documentUrl) {
    throw new ApiError(422, 'Purchase order document reference is required', 'DOCUMENT_REQUIRED');
  }
  if (String(documentUrl).trim().startsWith('mcp-private:')) {
    throw new ApiError(400, 'Use the verified upload ticket for private documents.', 'INVALID_DOCUMENT_URL');
  }
  return { documentUrl, docType };
}

export async function prepareWalletDocumentUploadForCaller(ctx, args) {
  const caller = requireCaller(ctx);
  return prepareWalletDocumentUpload({
    tenantId: caller.tenantId,
    actorUserId: caller.user.userId,
    input: args,
  });
}

export async function prepareChatWalletDocumentUploadForCaller(ctx, args) {
  if (args.ticketId) {
    let existing = await getChatWalletDocumentUploadForCaller(ctx, { ticketId: args.ticketId });
    if (existing.status === 'expired') {
      throw new ApiError(410, 'This upload expired. Open a new upload card.', 'CONFIRMATION_EXPIRED');
    }
    if (existing.status === 'consumed') {
      throw new ApiError(409, 'This document was already used.', 'CONFIRMATION_REUSED');
    }
    if (appEnv() === 'production') return existing;
    const caller = requireCaller(ctx);
    const filter = {
      tenantId: caller.tenantId, userId: caller.user.userId, ticketId: args.ticketId,
    };
    if (args.docType) existing = await saveTicketDocumentType(filter, existing, args.docType);
    let saved = await McpWalletDocumentTicket.findOne(filter, { topup: 1 }).lean();
    if (!saved?.topup && args.topup) {
      const topup = await walletTopupContext(caller.tenantId, args.topup);
      await McpWalletDocumentTicket.updateOne({
        ...filter, status: { $in: ['pending', 'ready'] }, topup: { $exists: false },
      }, { $set: { topup } });
      saved = await McpWalletDocumentTicket.findOne(filter, { topup: 1 }).lean();
    }
    return saved?.topup ? { ...existing, topup: saved.topup } : existing;
  }
  if (appEnv() !== 'production' && args.topup && !args.docType) {
    throw new ApiError(422, 'An exact document type is required for this top-up.', 'DOC_TYPE_REQUIRED');
  }
  const upload = await prepareWalletDocumentUploadForCaller(ctx, args);
  return { ...upload, status: 'pending', browserUploadUrl: browserUploadUrl(upload.ticketId) };
}

async function saveTicketDocumentType(filter, existing, docType) {
  if (existing.docType === docType) return existing;
  if (existing.docType) throw new ApiError(409, 'This ticket already has a different document type.', 'DOC_TYPE_MISMATCH');
  const row = await McpWalletDocumentTicket.findOneAndUpdate({
    ...filter, status: { $in: ['pending', 'ready'] }, expiresAt: { $gt: new Date() },
    docType: { $in: [null, ''] },
  }, { $set: { docType } }, { returnDocument: 'after', runValidators: true });
  if (row) return { ...existing, ...walletDocumentUploadOutput(row) };
  const current = await McpWalletDocumentTicket.findOne(filter).select('docType status expiresAt').lean();
  if (!current || current.expiresAt <= new Date() || current.status === 'expired') {
    throw new ApiError(410, 'This upload ticket has expired.', 'CONFIRMATION_EXPIRED');
  }
  if (current.status === 'consumed') {
    throw new ApiError(409, 'This document was already used.', 'CONFIRMATION_REUSED');
  }
  if (current.docType === docType) return { ...existing, docType };
  throw new ApiError(409, 'This ticket already has a different document type.', 'DOC_TYPE_MISMATCH');
}

export async function recoverWalletDocumentTypeForCaller(ctx, args) {
  const caller = requireCaller(ctx);
  const filter = { tenantId: caller.tenantId, userId: caller.user.userId, ticketId: args.ticketId };
  const existing = await getWalletDocumentUpload({ ...filter, actorUserId: caller.user.userId });
  if (existing.status !== 'ready') {
    throw new ApiError(422, 'The PDF must be verified before recovering its document type.', 'DOCUMENT_REQUIRED');
  }
  const saved = await saveTicketDocumentType(filter, existing, args.docType);
  return { ticketId: saved.ticketId, docType: saved.docType };
}

export async function getWalletDocumentUploadForCaller(ctx, args) {
  const caller = requireCaller(ctx);
  const parsed = walletsGetDocumentUploadInputSchema.safeParse(args || {});
  if (!parsed.success) throw new ApiError(400, 'Upload ticket id is not valid', 'VALIDATION');
  return getWalletDocumentUpload({
    tenantId: caller.tenantId,
    actorUserId: caller.user.userId,
    ticketId: parsed.data.ticketId,
  });
}

export async function getChatWalletDocumentUploadForCaller(ctx, args) {
  const upload = await getWalletDocumentUploadForCaller(ctx, args);
  return upload.status === 'pending' ? { ...upload, browserUploadUrl: browserUploadUrl(upload.ticketId) } : upload;
}

export function walletsDocumentUploadText(output, heading) {
  if (output.uploadPageUrl) {
    return [
      heading,
      'Open this link in your browser to upload the PO/Agreement PDF:',
      output.uploadPageUrl,
      `Expires ${output.expiresAt}`,
      'After upload succeeds, continue with wallets_get_document_upload.',
    ].join('\n');
  }
  if (output.uploadUrl) {
    return [heading, `Upload to ${output.uploadUrl}`, `Expires ${output.expiresAt}`].join('\n');
  }
  return [heading, `Status ${output.status}`, output.documentUrl || output.browserUploadUrl || 'Waiting for upload.'].join('\n');
}

export function walletsDocumentUploadError(error, fallback) {
  const map = {
    FORBIDDEN: 'You cannot upload wallet funding documents.',
    NOT_FOUND: 'That upload ticket was not found.',
    VALIDATION: 'Upload details are not valid.',
    UNAUTHORIZED: 'Upload authentication failed.',
    FILE_REQUIRED: 'A document file is required.',
    UNSUPPORTED_FILE_TYPE: 'Only PDF documents are accepted for wallet funding.',
    CONFIRMATION_EXPIRED: 'This upload ticket has expired.',
    CONFIRMATION_REUSED: 'This upload ticket was already used.',
    DOCUMENT_REQUIRED: 'Upload the purchase order before continuing.',
    DOC_TYPE_REQUIRED: 'Use the exact document type the user selected before upload. If they only chose the broad funding method, ask once for Purchase Order, Agreement, or Work Order.',
    DOC_TYPE_MISMATCH: 'The saved document type differs. Use the document type already saved on this ticket.',
    INVALID_DOCUMENT_URL: 'That document reference is not valid.',
    ACTOR_INACTIVE: 'This account cannot upload documents.',
    TENANT_INACTIVE: 'This workspace cannot upload documents.',
  };
  return map[error?.code] || fallback;
}
