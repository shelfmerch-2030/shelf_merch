import path from 'node:path';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { env, s3Configured } from '../config/env.js';
import { ApiError } from '../utils/errors.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOCAL_UPLOAD_DIR = path.resolve(__dirname, '../../uploads');

const ALLOWED_TYPES = {
  qc: ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'],
  artwork: ['image/svg+xml', 'image/png', 'image/jpeg', 'image/jpg', 'image/webp'],
  document: [
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ],
  logo: ['image/svg+xml', 'image/png', 'image/jpeg', 'image/webp'],
  product: ['image/svg+xml', 'image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'],
  mockup: ['image/png', 'image/jpeg', 'image/webp'],
  production: ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'],
  // Support-ticket attachments: images + PDF only. Deliberately no SVG — the
  // multer layer blocks it too, this is defense in depth against stored XSS.
  attachment: ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'application/pdf'],
  blog: ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'],
};

const r2Configured = () => Boolean(env.R2_ENDPOINT && env.R2_ACCESS_KEY && env.R2_SECRET_KEY);

let r2Client = null;
async function getR2() {
  if (!r2Client) {
    const { S3Client } = await import('@aws-sdk/client-s3');
    r2Client = new S3Client({
      region: 'auto',
      endpoint: env.R2_ENDPOINT,
      credentials: { accessKeyId: env.R2_ACCESS_KEY, secretAccessKey: env.R2_SECRET_KEY },
    });
  }
  return r2Client;
}

let s3Client = null;
let privateS3Client = null;
let privateS3Signer = null;
async function createS3Client(region, options = {}) {
  const { S3Client } = await import('@aws-sdk/client-s3');
  return new S3Client({
    region,
    credentials: {
      accessKeyId: env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    },
    ...options,
  });
}

async function getS3() {
  return s3Client ??= createS3Client(env.AWS_REGION);
}

async function getPrivateS3(forPresigning = false) {
  // The browser supplies the body after signing. Skip the automatic checksum
  // of the empty server-side request for presigned uploads.
  if (forPresigning) {
    return privateS3Signer ??= createS3Client(env.MCP_PRIVATE_S3_REGION, { requestChecksumCalculation: 'WHEN_REQUIRED' });
  }
  return privateS3Client ??= createS3Client(env.MCP_PRIVATE_S3_REGION);
}

export function temporaryS3UploadOrigin() {
  const bucket = env.MCP_PRIVATE_S3_BUCKET;
  const region = env.MCP_PRIVATE_S3_REGION;
  if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY || bucket === env.S3_BUCKET_NAME ||
      !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) ||
      !/^[a-z]{2}-[a-z]+-\d+$/.test(region)) return null;
  const host = `s3.${region}.amazonaws.com`;
  return `https://${bucket.includes('.') ? host : bucket + '.' + host}`;
}

function privateBucket() {
  if (!temporaryS3UploadOrigin()) {
    throw new ApiError(503, 'Private document storage is unavailable.', 'PRIVATE_STORAGE_UNAVAILABLE');
  }
  return env.MCP_PRIVATE_S3_BUCKET;
}

export async function signTemporaryS3Upload({ key, size, mime, expiresIn }) {
  const { PutObjectCommand } = await import('@aws-sdk/client-s3');
  const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner');
  const headers = { 'content-type': mime, 'if-none-match': '*' };
  const client = await getPrivateS3(true);
  const command = new PutObjectCommand({ Bucket: privateBucket(), Key: key,
    ContentLength: size, ContentType: mime, IfNoneMatch: '*' });
  const url = await getSignedUrl(client, command, { expiresIn,
    signableHeaders: new Set(['content-type', 'content-length', 'if-none-match']) });
  const parsed = new URL(url);
  const signed = parsed.searchParams.get('X-Amz-SignedHeaders')?.split(';') ?? [];
  if (parsed.origin !== temporaryS3UploadOrigin() ||
      !['content-type', 'content-length', 'if-none-match'].every(header => signed.includes(header))) {
    throw new Error('Unexpected staging upload signature');
  }
  return { url, headers };
}

export async function readTemporaryS3Upload({ key, size, mime }) {
  const { GetObjectCommand } = await import('@aws-sdk/client-s3');
  const response = await (await getPrivateS3()).send(new GetObjectCommand({ Bucket: privateBucket(), Key: key }),
    { abortSignal: AbortSignal.timeout(20000) });
  if (!response.Body || response.ContentLength !== size || response.ContentType !== mime) {
    response.Body?.destroy();
    throw new ApiError(422, 'Uploaded file does not match the upload grant.', 'INVALID_FILE');
  }
  const chunks = [];
  let received = 0;
  for await (const chunk of response.Body) {
    received += chunk.length;
    if (received > size) throw new ApiError(422, 'Uploaded file exceeds the upload grant.', 'INVALID_FILE');
    chunks.push(chunk);
  }
  if (received !== size) throw new ApiError(422, 'Uploaded file is incomplete.', 'INVALID_FILE');
  return Buffer.concat(chunks, received);
}

export function privateWalletPdfKey(tenantId, reference) {
  const parts = /^mcp-private:([a-f0-9]{24})\/wallet-pdf\/([a-f0-9]{32})\.pdf$/.exec(String(reference || ''));
  return parts?.[1] === String(tenantId) ? `mcp-private/${parts[1]}/wallet-pdf/${parts[2]}.pdf` : null;
}

export async function persistPrivateWalletPdf({ tenantId, ticketId, file }) {
  const reference = `mcp-private:${tenantId}/wallet-pdf/${ticketId}.pdf`;
  const key = privateWalletPdfKey(tenantId, reference);
  if (!key) throw new ApiError(400, 'Private document reference is invalid.', 'INVALID_DOCUMENT_URL');
  const Bucket = privateBucket();
  const { PutObjectCommand } = await import('@aws-sdk/client-s3');
  try {
    await (await getPrivateS3()).send(new PutObjectCommand({ Bucket, Key: key, Body: file.buffer,
      ContentType: file.mimetype, IfNoneMatch: '*' }), { abortSignal: AbortSignal.timeout(20000) });
  } catch (error) {
    if (error?.$metadata?.httpStatusCode !== 412) throw error;
    const stored = await readTemporaryS3Upload({ key, size: file.size, mime: file.mimetype });
    if (!stored.equals(file.buffer)) throw new ApiError(409, 'A document already exists for this ticket.', 'CONFIRMATION_REUSED');
  }
  return reference;
}

export async function getPrivateWalletPdf(tenantId, reference) {
  const key = privateWalletPdfKey(tenantId, reference);
  if (!key) throw new ApiError(404, 'Document not found.', 'NOT_FOUND');
  const { GetObjectCommand } = await import('@aws-sdk/client-s3');
  return (await getPrivateS3()).send(new GetObjectCommand({ Bucket: privateBucket(), Key: key }),
    { abortSignal: AbortSignal.timeout(20000) });
}

/** Public URL for an S3 object key (path-style when bucket name contains dots). */
function s3PublicUrl(key) {
  if (env.S3_PUBLIC_BASE_URL) {
    return `${env.S3_PUBLIC_BASE_URL.replace(/\/$/, '')}/${key}`;
  }
  const bucket = env.S3_BUCKET_NAME;
  const region = env.AWS_REGION;
  if (bucket.includes('.')) {
    return `https://s3.${region}.amazonaws.com/${bucket}/${key}`;
  }
  return `https://${bucket}.s3.${region}.amazonaws.com/${key}`;
}

export function storageImageOrigins() {
  const urls = [env.R2_ENDPOINT, env.S3_PUBLIC_BASE_URL];
  if (env.S3_BUCKET_NAME) urls.push(s3PublicUrl(''));
  const origins = new Set();
  for (const value of urls) {
    try {
      const url = new URL(value);
      if (url.protocol === 'https:' && !url.username && !url.password) origins.add(url.origin);
    } catch {
      // This storage origin is unavailable.
    }
  }
  return [...origins];
}

function mapS3Error(err) {
  const code = err?.name ?? err?.Code;
  if (code === 'AccessDenied') {
    throw new ApiError(
      403,
      `S3 upload denied for bucket "${env.S3_BUCKET_NAME}": IAM user needs s3:PutObject on arn:aws:s3:::${env.S3_BUCKET_NAME}/*. Set STORAGE_DRIVER=local in .env to use disk uploads until IAM is fixed.`,
      'S3_ACCESS_DENIED',
    );
  }
  if (code === 'NoSuchBucket') {
    throw new ApiError(404, `S3 bucket "${env.S3_BUCKET_NAME}" does not exist`, 'S3_NO_BUCKET');
  }
  if (code === 'InvalidAccessKeyId' || code === 'SignatureDoesNotMatch') {
    throw new ApiError(401, 'Invalid AWS credentials', 'S3_AUTH_FAILED');
  }
  throw err;
}

function useR2() {
  if (env.STORAGE_DRIVER === 'local' || env.STORAGE_DRIVER === 's3') return false;
  return env.STORAGE_DRIVER === 'r2' || (env.STORAGE_DRIVER === 'auto' && r2Configured());
}

function useS3() {
  if (env.STORAGE_DRIVER === 'local' || env.STORAGE_DRIVER === 'r2') return false;
  return env.STORAGE_DRIVER === 's3' || (env.STORAGE_DRIVER === 'auto' && s3Configured());
}

async function uploadLocal(key, buffer) {
  const target = path.join(LOCAL_UPLOAD_DIR, key.replaceAll('/', path.sep));
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, buffer);
  return { key, url: `/uploads/${key}`, driver: 'local' };
}

export function validateUpload(file, kind) {
  if (!file) throw new ApiError(400, 'No file uploaded', 'FILE_REQUIRED');
  if (!ALLOWED_TYPES[kind]?.includes(file.mimetype)) {
    throw new ApiError(
      415,
      `Unsupported file type "${file.mimetype}" for ${kind}. Allowed: ${ALLOWED_TYPES[kind].join(', ')}`,
      'UNSUPPORTED_FILE_TYPE',
    );
  }
}

/**
 * §9.2 — Cloud storage when configured (R2 or AWS S3); local disk fallback for dev.
 * Returns a URL usable by the frontend.
 */
export async function uploadFile({ tenantId, kind, file }) {
  validateUpload(file, kind);
  const ext = path.extname(file.originalname) || '';
  const key = `${tenantId}/${kind}/${crypto.randomBytes(12).toString('hex')}${ext}`;

  if (env.STORAGE_DRIVER === 'local') {
    return uploadLocal(key, file.buffer);
  }

  const { PutObjectCommand } = await import('@aws-sdk/client-s3');

  if (useR2()) {
    const client = await getR2();
    await client.send(
      new PutObjectCommand({
        Bucket: env.R2_BUCKET,
        Key: key,
        Body: file.buffer,
        ContentType: file.mimetype,
      }),
    );
    return { key, url: `${env.R2_ENDPOINT}/${env.R2_BUCKET}/${key}`, driver: 'r2' };
  }

  if (useS3()) {
    try {
      const client = await getS3();
      await client.send(
        new PutObjectCommand({
          Bucket: env.S3_BUCKET_NAME,
          Key: key,
          Body: file.buffer,
          ContentType: file.mimetype,
        }),
      );
      return { key, url: s3PublicUrl(key), driver: 's3' };
    } catch (err) {
      mapS3Error(err);
    }
  }

  return uploadLocal(key, file.buffer);
}

/** Read an immutable uploaded asset from the driver used when it was created. */
export async function readStoredFile({ key, driver }) {
  if (driver === 'local') {
    const absolute = path.resolve(LOCAL_UPLOAD_DIR, key);
    if (!absolute.startsWith(`${LOCAL_UPLOAD_DIR}${path.sep}`)) {
      throw new ApiError(400, 'Invalid storage key', 'INVALID_STORAGE_KEY');
    }
    await fs.access(absolute);
    return createReadStream(absolute);
  }
  const { GetObjectCommand } = await import('@aws-sdk/client-s3');
  if (driver === 'r2') {
    const result = await (await getR2()).send(new GetObjectCommand({ Bucket: env.R2_BUCKET, Key: key }));
    return result.Body;
  }
  if (driver === 's3') {
    const result = await (await getS3()).send(new GetObjectCommand({ Bucket: env.S3_BUCKET_NAME, Key: key }));
    return result.Body;
  }
  throw new ApiError(500, 'Unknown storage driver', 'STORAGE_DRIVER_UNKNOWN');
}

/** Upload a raw buffer (e.g. generated PDF) to configured storage. */
export async function uploadBuffer({
  tenantId,
  kind,
  buffer,
  filename,
  contentType = 'application/pdf',
}) {
  const ext = path.extname(filename) || '.pdf';
  const key = `${tenantId}/${kind}/${crypto.randomBytes(12).toString('hex')}${ext}`;

  if (env.STORAGE_DRIVER === 'local') {
    return uploadLocal(key, buffer);
  }

  const { PutObjectCommand } = await import('@aws-sdk/client-s3');

  if (useR2()) {
    const client = await getR2();
    await client.send(
      new PutObjectCommand({
        Bucket: env.R2_BUCKET,
        Key: key,
        Body: buffer,
        ContentType: contentType,
      }),
    );
    return { key, url: `${env.R2_ENDPOINT}/${env.R2_BUCKET}/${key}` };
  }

  if (useS3()) {
    try {
      const client = await getS3();
      await client.send(
        new PutObjectCommand({
          Bucket: env.S3_BUCKET_NAME,
          Key: key,
          Body: buffer,
          ContentType: contentType,
        }),
      );
      return { key, url: s3PublicUrl(key) };
    } catch (err) {
      mapS3Error(err);
    }
  }

  return uploadLocal(key, buffer);
}

export { LOCAL_UPLOAD_DIR };
