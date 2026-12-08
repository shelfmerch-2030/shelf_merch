import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { appEnv } from '../../config/deployment.js';
import { env } from '../../config/env.js';
import { readTemporaryS3Upload, signTemporaryS3Upload, temporaryS3UploadOrigin } from '../../services/storage.service.js';
import { ApiError, ForbiddenError, NotFoundError } from '../../utils/errors.js';
import { loadPointsSetup, POINTS_SETUP_SCOPE, POINTS_SPREADSHEET_MAX_BYTES, pointsCardId, pointsSetupActor, reviewPointsSpreadsheet } from './pointsSetup.js';
import { requirePointsCard } from './pointsConversation.js';

export const POINTS_IMPORT_SCOPES = [...POINTS_SETUP_SCOPE, 'employees:write'];
const setupId = z.string().regex(/^[a-f0-9]{24}$/i);
const mimes = {
  csv: 'text/csv',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
export const beginPointsUploadSchema = z.object({
  setupId, cardId: pointsCardId, size: z.number().int().positive().max(POINTS_SPREADSHEET_MAX_BYTES),
  name: z.string().max(200).regex(/^[^/\\\x00-\x1f]+\.(csv|xlsx|xls)$/i),
}).strict();
export const finishPointsUploadSchema = z.object({ setupId, cardId: pointsCardId, uploadId: z.string().regex(/^[a-f0-9]{32}$/) }).strict();

export function directPointsUploadOrigin() {
  return appEnv() === 'staging' && env.MCP_S3_POINTS_IMPORT_ENABLED === 'true' ? temporaryS3UploadOrigin() : null;
}

async function uploadActor(ctx) {
  if (!directPointsUploadOrigin()) throw new ForbiddenError('Direct spreadsheet upload is unavailable.');
  return pointsSetupActor(ctx, POINTS_IMPORT_SCOPES);
}

export async function beginPointsUpload(ctx, args, sign = signTemporaryS3Upload) {
  const input = beginPointsUploadSchema.parse(args);
  const actor = await uploadActor(ctx);
  const row = await loadPointsSetup(actor, input.setupId);
  requirePointsCard(row, input.cardId, 'import');
  const expiresIn = Math.min(90, Math.floor((row.expiresAt.getTime() - Date.now()) / 1000));
  if (expiresIn <= 0) throw new NotFoundError('This campaign setup is unavailable or expired.');
  const id = randomBytes(16).toString('hex');
  const extension = input.name.split('.').pop().toLowerCase();
  const mime = mimes[extension];
  const key = `mcp-staging/${actor.tenantId}/points-import/${actor.actorUserId}/${id}.${extension}`;
  const expiresAt = new Date(Math.min(row.expiresAt.getTime(), Date.now() + 180000));
  const grant = await sign({ key, size: input.size, mime, expiresIn });
  row.spreadsheetUpload = { id, key, name: input.name, size: input.size, mime, expiresAt };
  await row.save();
  return { ...grant, uploadId: id };
}

function currentUpload(row, id) {
  const upload = row.spreadsheetUpload;
  if (!upload || upload.id !== id) throw new NotFoundError('This spreadsheet upload is unavailable.');
  if (upload.expiresAt <= new Date()) throw new ApiError(410, 'The spreadsheet upload expired. Upload the file again.', 'UPLOAD_EXPIRED');
  if (upload.review?.confirmationId && row.employeeReview?.confirmationId !== upload.review.confirmationId) {
    throw new ApiError(409, 'A newer employee review is already open.', 'REVIEW_SUPERSEDED');
  }
  return upload;
}

export async function finishPointsUpload(ctx, args, read = readTemporaryS3Upload) {
  const input = finishPointsUploadSchema.parse(args);
  const actor = await uploadActor(ctx);
  const row = await loadPointsSetup(actor, input.setupId);
  requirePointsCard(row, input.cardId, 'import');
  const upload = currentUpload(row, input.uploadId);
  if (upload.review) return upload.review;
  const { key, size, mime, name } = upload;
  let bytes;
  try { bytes = await read({ key, size, mime }); }
  catch (error) {
    if (error instanceof ApiError && error.code === 'INVALID_FILE') throw error;
    throw new ApiError(503, 'ShelfMerch could not read the uploaded spreadsheet. Try verifying again.', 'STORAGE_READ_FAILED');
  }
  if (bytes?.length !== size) throw new ApiError(422, 'The spreadsheet upload is incomplete.', 'INVALID_FILE');
  currentUpload(row, input.uploadId);
  try {
    return await reviewPointsSpreadsheet(actor, row, bytes, name, upload);
  } catch (error) {
    if (error.name !== 'VersionError') throw error;
    const refreshed = await loadPointsSetup(actor, input.setupId);
    requirePointsCard(refreshed, input.cardId, 'import');
    const latest = currentUpload(refreshed, input.uploadId);
    if (latest.review) return latest.review;
    throw new ApiError(409, 'The setup changed during verification. Try verifying again.', 'UPLOAD_RETRY');
  }
}
