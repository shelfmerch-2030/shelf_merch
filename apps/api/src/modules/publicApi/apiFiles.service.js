import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { env } from '../../config/env.js';
import { tenantScopePlugin } from '../../plugins/tenantScope.plugin.js';
import { uploadFile } from '../../services/storage.service.js';
import { readImageInfo } from '../../utils/imageInfo.js';
import { PublicApiError } from './publicApi.errors.js';
import { fetchArtworkInfo } from './printAreas.js';

/**
 * Files API: register print files once, then reference them by id in `print_areas[].file_id`.
 * Registered files are never re-downloaded when an order is placed, so a slow or down client CDN
 * can't slow or fail order creation; format and pixel size are recorded at registration.
 */

const apiFileSchema = new mongoose.Schema(
  {
    apiKeyId: { type: mongoose.Schema.Types.ObjectId, ref: 'ApiKey', default: null },
    source: { type: String, enum: ['upload', 'url'], required: true },
    url: { type: String, required: true },
    storageKey: { type: String, default: '' },
    filename: { type: String, default: '' },
    format: { type: String, enum: ['png', 'jpeg', 'webp', 'gif', 'pdf'], required: true },
    widthPx: { type: Number, default: null },
    heightPx: { type: Number, default: null },
    sizeBytes: { type: Number, default: null },
    sha256: { type: String, default: '' },
  },
  { timestamps: true },
);
apiFileSchema.plugin(tenantScopePlugin);
apiFileSchema.index({ tenantId: 1, createdAt: -1 });
export const ApiFile = mongoose.models.ApiFile || mongoose.model('ApiFile', apiFileSchema);

const MIME_BY_FORMAT = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf' };
const PRINT_FORMATS = ['png', 'jpeg', 'webp', 'pdf'];

export function serializeFile(f) {
  return {
    object: 'file',
    id: String(f._id),
    url: f.url,
    filename: f.filename || null,
    format: f.format,
    width_px: f.widthPx ?? null,
    height_px: f.heightPx ?? null,
    size_bytes: f.sizeBytes ?? null,
    source: f.source,
    created_at: f.createdAt,
  };
}

/** Uploaded multipart file → stored ApiFile. */
export async function createUploadedFile({ apiKey, file }) {
  const info = readImageInfo(file.buffer);
  if (!info || !PRINT_FORMATS.includes(info.format)) {
    throw new PublicApiError(422, 'artwork_unsupported_format', 'Upload a PNG, JPEG, WebP or PDF file (SVG is not print-ready)', { param: 'file' });
  }
  // Store with the detected type (never trust the client's declared MIME for what we serve back).
  const stored = await uploadFile({
    tenantId: apiKey.tenantId,
    kind: info.format === 'pdf' ? 'production' : 'artwork',
    file: { ...file, mimetype: MIME_BY_FORMAT[info.format] },
  });
  // Local-disk storage returns a relative path; clients need an absolute URL.
  const url = /^https?:\/\//.test(stored.url) ? stored.url : `${String(env.APP_URL).replace(/\/$/, '')}${stored.url}`;
  const doc = await ApiFile.create({
    tenantId: apiKey.tenantId,
    apiKeyId: apiKey._id,
    source: 'upload',
    url,
    storageKey: stored.key,
    filename: String(file.originalname || '').slice(0, 200),
    format: info.format,
    widthPx: info.width ?? null,
    heightPx: info.height ?? null,
    sizeBytes: file.size ?? file.buffer.length,
    sha256: crypto.createHash('sha256').update(file.buffer).digest('hex'),
  });
  return serializeFile(doc);
}

/** Remote https URL → ApiFile (read once now, never again at order time). */
export async function createFileFromUrl({ apiKey, url, filename }) {
  const info = await fetchArtworkInfo(url);
  if (info.error) throw new PublicApiError(422, info.error.code, info.error.message, { param: 'url' });
  if (!PRINT_FORMATS.includes(info.format)) {
    throw new PublicApiError(422, 'artwork_unsupported_format', 'The file must be a PNG, JPEG, WebP or PDF', { param: 'url' });
  }
  const doc = await ApiFile.create({
    tenantId: apiKey.tenantId,
    apiKeyId: apiKey._id,
    source: 'url',
    url,
    filename: filename ?? '',
    format: info.format,
    widthPx: info.width ?? null,
    heightPx: info.height ?? null,
  });
  return serializeFile(doc);
}

export async function getFile({ apiKey, id }) {
  const f = mongoose.isValidObjectId(id) ? await ApiFile.findOne({ _id: id, tenantId: apiKey.tenantId }).lean() : null;
  if (!f) throw new PublicApiError(404, 'resource_missing', `No file ${id}`, { param: 'id' });
  return serializeFile(f);
}

/** For print_areas: registered files by id (this tenant only). → Map<id, ApiFile> */
export async function loadFiles(tenantId, ids) {
  const valid = [...new Set(ids)].filter((id) => mongoose.isValidObjectId(id));
  if (!valid.length) return new Map();
  const rows = await ApiFile.find({ _id: { $in: valid }, tenantId }).lean();
  return new Map(rows.map((f) => [String(f._id), f]));
}
