import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { ApiError, ForbiddenError } from '../../utils/errors.js';
import { readTemporaryS3Upload, signTemporaryS3Upload, temporaryS3UploadOrigin } from '../../services/storage.service.js';
import { employeeReaderFromContext } from './employeesRead.js';
import { McpWalletDocumentTicket } from './mcpWalletDocumentTicket.model.js';
import { getWalletDocumentUpload, storeWalletDocumentForActor } from './walletsDocumentUpload.js';

const mime = 'application/pdf';
const maxBytes = 25 * 1024 * 1024;
const ticketId = z.string().regex(/^[a-f0-9]{32}$/);
export const beginDirectPdfSchema = z.object({
  ticketId, size: z.number().int().positive().max(maxBytes),
  mime: z.enum(['', mime, 'application/x-pdf', 'application/octet-stream']),
  name: z.string().max(200).regex(/^[^/\\\x00-\x1f]+\.pdf$/i),
}).strict();
export const finishDirectPdfSchema = z.object({ ticketId, uploadId: ticketId }).strict();

export function directPdfOrigin() {
  // Prefer Direct S3 whenever private storage is configured. Set MCP_S3_PDF_UPLOAD_ENABLED=false to disable.
  if (env.MCP_S3_PDF_UPLOAD_ENABLED === 'false') return null;
  return temporaryS3UploadOrigin();
}

async function ownedTicket(ctx, id) {
  if (!directPdfOrigin()) throw new ForbiddenError('Direct document upload is unavailable.');
  const caller = employeeReaderFromContext(ctx);
  const actor = { tenantId: caller.tenantId, actorUserId: caller.user.userId, ticketId: id };
  if (!actor.tenantId || !actor.actorUserId) throw new ForbiddenError('Sign in to upload this document.');
  await getWalletDocumentUpload(actor);
  const filter = { tenantId: actor.tenantId, userId: actor.actorUserId, ticketId: id };
  const row = await McpWalletDocumentTicket.findOne(filter).select('+directUpload');
  if (!row) throw new ApiError(404, 'Upload ticket not found.', 'NOT_FOUND');
  return { actor, filter, row };
}

export async function beginDirectPdf(ctx, args, sign = signTemporaryS3Upload) {
  const input = beginDirectPdfSchema.parse(args);
  const { filter, row } = await ownedTicket(ctx, input.ticketId);
  const expiresIn = Math.min(90, Math.floor((row.expiresAt.getTime() - Date.now()) / 1000));
  if (row.status !== 'pending' || expiresIn <= 0) throw new ApiError(409, 'Document ticket is unavailable.', 'CONFIRMATION_UNAVAILABLE');
  const id = randomBytes(16).toString('hex');
  const key = `mcp-staging/${filter.tenantId}/wallet-pdf/${filter.userId}/${id}.pdf`;
  const grant = await sign({ key, size: input.size, mime, expiresIn });
  // Allow replacing a previous grant while still pending so Try again works after a failed browser PUT.
  const result = await McpWalletDocumentTicket.updateOne(
    { ...filter, status: 'pending', expiresAt: { $gt: new Date() } },
    { $set: { directUpload: { id, key, size: input.size, originalName: input.name,
      expiresAt: new Date(Math.min(row.expiresAt.getTime(), Date.now() + 180000)) } } },
  );
  if (result.modifiedCount !== 1) {
    throw new ApiError(409, 'A direct upload was already prepared for this ticket.', 'CONFIRMATION_REUSED');
  }
  return { ...grant, uploadId: id };
}

export async function finishDirectPdf(ctx, args, read = readTemporaryS3Upload) {
  const input = finishDirectPdfSchema.parse(args);
  const { actor, row } = await ownedTicket(ctx, input.ticketId);
  const grant = row.directUpload;
  if (!grant || grant.id !== input.uploadId) throw new ApiError(404, 'Direct upload not found.', 'NOT_FOUND');
  if (row.status !== 'ready' && grant.expiresAt <= new Date()) {
    throw new ApiError(410, 'Direct upload expired.', 'CONFIRMATION_EXPIRED');
  }
  return storeWalletDocumentForActor({ ...actor, transferMethod: 'direct_s3', loadFile: async () => ({
    buffer: await read({ key: grant.key, size: grant.size, mime }),
    originalname: grant.originalName, mimetype: mime,
  }) });
}
