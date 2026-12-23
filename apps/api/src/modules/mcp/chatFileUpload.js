import { get } from 'node:https';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { ApiError, ForbiddenError } from '../../utils/errors.js';
import { resolvePublicHostname } from '../copilot/copilotExternalListingMedia.js';
import { employeeReaderFromContext } from './employeesRead.js';
import { storeChatArtwork, storeChatStoreLogo } from './shopsAssetUpload.js';
import { normalizeWalletPdf, storeWalletDocumentForActor } from './walletsDocumentUpload.js';
import { WALLET_DOCUMENT_TRANSFER_METHODS, WALLET_DOCUMENT_TYPES } from './mcpWalletDocumentTicket.model.js';

const MB = 1024 * 1024;
// OpenAI documents *.oaiusercontent.com for ChatGPT file transfers.
// https://help.openai.com/en/articles/9247338
const DNS_HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const FILE_HOST_SUFFIX = '.oaiusercontent.com';
// ChatGPT regional Azure accounts use the oaisdmntpr* prefix (account names are 3–24 chars).
// Extra exact accounts can still be added via MCP_OPENAI_AZURE_FILE_ACCOUNTS.
const OPENAI_AZURE_FILE_HOST = /^oaisdmntpr[a-z0-9]{1,14}\.blob\.core\.windows\.net$/;
const EXTRA_OPENAI_AZURE_FILE_HOSTS = new Set(
  env.MCP_OPENAI_AZURE_FILE_ACCOUNTS.map(account => `${account}.blob.core.windows.net`),
);

export function isAllowedChatDownloadHost(hostname) {
  if (!hostname) return false;
  if (hostname.endsWith(FILE_HOST_SUFFIX)) return true;
  if (OPENAI_AZURE_FILE_HOST.test(hostname)) return true;
  return EXTRA_OPENAI_AZURE_FILE_HOSTS.has(hostname);
}

export const CHAT_UPLOADS = {
  logo: {
    tool: 'shops_store_chat_logo',
    statusTool: 'shops_get_asset_upload',
    button: 'Upload logo',
    title: 'Upload store logo',
    successTitle: 'Store logo uploaded',
    uri: 'ui://shelfmerch/upload-store-logo-v4.html',
    legacyUris: ['ui://shelfmerch/upload-store-logo-v1.html', 'ui://shelfmerch/upload-store-logo-v2.html', 'ui://shelfmerch/upload-store-logo-v3.html'],
    scope: 'shops:write',
    mime: 'image/png',
    extension: '.png',
    maxMb: 5,
    hint: 'PNG · 300 DPI minimum on both axes · 5 MB max',
    followUpPrompt: "Your store logo is uploaded. Let's review your store details before continuing.",
    next: 'Resume the pending store creation or update. Verify the ticket with shops_get_asset_upload (or kind="logo" if ticketId is unavailable) and pass it as logoTicketId to shops_prepare_create or shops_prepare_update. For creation, preserve the selected name, currency, and options. For updates, use the same store and pass only the requested changes, leaving currency and unrelated settings in place. Show the preview and wait for explicit confirmation before executing or publishing. Never mention tool names, parameter names, ticket IDs, or confirmation IDs in user-facing messages.',
    store: storeChatStoreLogo,
  },
  artwork: {
    tool: 'products_store_chat_artwork',
    statusTool: 'products_get_artwork_upload',
    button: 'Upload artwork',
    uri: 'ui://shelfmerch/upload-artwork-v7.html',
    legacyUris: ['ui://shelfmerch/upload-artwork.html', 'ui://shelfmerch/upload-artwork-v2.html', 'ui://shelfmerch/upload-artwork-v3.html', 'ui://shelfmerch/upload-artwork-v4.html', 'ui://shelfmerch/upload-artwork-v5.html', 'ui://shelfmerch/upload-artwork-v6.html'],
    scope: 'shops:write',
    title: 'Upload product artwork',
    mime: 'image/png',
    extension: '.png',
    maxMb: 5,
    hint: 'PNG · 300 DPI min · 5 MB max',
    next: 'Continue the artwork workflow using products_get_artwork_upload and the verified ticket. Wait for confirmation before publishing.',
    store: storeChatArtwork,
  },
  document: {
    tool: 'wallets_store_chat_document',
    statusTool: 'wallets_get_document_upload',
    button: 'Upload document',
<<<<<<< HEAD
    uri: 'ui://shelfmerch/upload-wallet-document-v24.html',
    legacyUris: ['ui://shelfmerch/upload-wallet-document.html', 'ui://shelfmerch/upload-wallet-document-v2.html', 'ui://shelfmerch/upload-wallet-document-v3.html', 'ui://shelfmerch/upload-wallet-document-v4.html', 'ui://shelfmerch/upload-wallet-document-v5.html', 'ui://shelfmerch/upload-wallet-document-v6.html', 'ui://shelfmerch/upload-wallet-document-v7.html', 'ui://shelfmerch/upload-wallet-document-v8.html', 'ui://shelfmerch/upload-wallet-document-v9.html', 'ui://shelfmerch/upload-wallet-document-v10.html', 'ui://shelfmerch/upload-wallet-document-v11.html', 'ui://shelfmerch/upload-wallet-document-v12.html', 'ui://shelfmerch/upload-wallet-document-v13.html', 'ui://shelfmerch/upload-wallet-document-v14.html', 'ui://shelfmerch/upload-wallet-document-v15.html', 'ui://shelfmerch/upload-wallet-document-v16.html', 'ui://shelfmerch/upload-wallet-document-v17.html', 'ui://shelfmerch/upload-wallet-document-v18.html', 'ui://shelfmerch/upload-wallet-document-v19.html', 'ui://shelfmerch/upload-wallet-document-v20.html', 'ui://shelfmerch/upload-wallet-document-v21.html', 'ui://shelfmerch/upload-wallet-document-v22.html', 'ui://shelfmerch/upload-wallet-document-v23.html'],
=======
    uri: 'ui://shelfmerch/upload-wallet-document-v23.html',
    legacyUris: ['ui://shelfmerch/upload-wallet-document.html', 'ui://shelfmerch/upload-wallet-document-v2.html', 'ui://shelfmerch/upload-wallet-document-v3.html', 'ui://shelfmerch/upload-wallet-document-v4.html', 'ui://shelfmerch/upload-wallet-document-v5.html', 'ui://shelfmerch/upload-wallet-document-v6.html', 'ui://shelfmerch/upload-wallet-document-v7.html', 'ui://shelfmerch/upload-wallet-document-v8.html', 'ui://shelfmerch/upload-wallet-document-v9.html', 'ui://shelfmerch/upload-wallet-document-v10.html', 'ui://shelfmerch/upload-wallet-document-v11.html', 'ui://shelfmerch/upload-wallet-document-v12.html', 'ui://shelfmerch/upload-wallet-document-v13.html', 'ui://shelfmerch/upload-wallet-document-v14.html', 'ui://shelfmerch/upload-wallet-document-v15.html', 'ui://shelfmerch/upload-wallet-document-v16.html', 'ui://shelfmerch/upload-wallet-document-v17.html', 'ui://shelfmerch/upload-wallet-document-v18.html', 'ui://shelfmerch/upload-wallet-document-v19.html', 'ui://shelfmerch/upload-wallet-document-v20.html', 'ui://shelfmerch/upload-wallet-document-v21.html', 'ui://shelfmerch/upload-wallet-document-v22.html'],
>>>>>>> staging
    scope: 'wallets:setup',
    title: 'Upload PO / Agreement',
    mime: 'application/pdf',
    extension: '.pdf',
    maxMb: 25,
    hint: 'PDF only · Up to 25 MB',
    next: 'Resume the existing wallet setup or top-up. Confirm the ticket with wallets_get_document_upload and use it as documentTicketId. Keep the verified PDF, wallet, amount, funding method, and reference note on the card. Ask for the required Document reference number if missing. The card opens review after the number is entered. Wait for explicit Confirm top-up request before submitting.',
    store: args => storeWalletDocumentForActor({ ...args, transferMethod: 'chatgpt_fallback' }),
  },
};

export const chatUploadInput = z.object({
  ticketId: z.string().regex(/^[a-f0-9]{32}$/),
  file: z.object({
    file_id: z.string().min(1).max(256),
    download_url: z.string().min(1).max(8192),
    mime_type: z.string().max(100).optional(),
    file_name: z.string().max(255).optional(),
  }),
});
export const chatUploadOutput = z.object({
  ticketId: z.string(), status: z.literal('ready'), originalName: z.string().optional(),
  transferMethod: z.enum(WALLET_DOCUMENT_TRANSFER_METHODS).optional(),
  docType: z.enum(WALLET_DOCUMENT_TYPES).optional(),
});
export const chatUploadPrepareOutput = z.object({
  ticketId: z.string(), expiresAt: z.string(), status: z.literal('pending'),
});

function downloadError(code = 'FILE_DOWNLOAD_FAILED', details) {
  return new ApiError(422, 'Could not download the file. Select it again to get a fresh link.', code, details);
}

function requestFile(url, address, signal) {
  return new Promise((resolve, reject) => {
    get(url, {
      agent: false,
      signal,
      family: address.family,
      lookup: (_hostname, options, callback) => {
        if (options.all) callback(null, [address]);
        else callback(null, address.address, address.family);
      },
    }, resolve).on('error', reject);
  });
}

function parseRemoteUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function safeDownloadHostname(url) {
  const hostname = url?.hostname || '';
  return hostname.length <= 253 && DNS_HOSTNAME.test(hostname) ? hostname : undefined;
}

export function chatDownloadHostname(downloadUrl) {
  return safeDownloadHostname(parseRemoteUrl(downloadUrl));
}

export async function downloadChatFileBytes(maxMb, file, { resolveHost = resolvePublicHostname, request = requestFile } = {}) {
  const url = parseRemoteUrl(file.download_url);
  const hostname = safeDownloadHostname(url);
  if (!hostname || !isAllowedChatDownloadHost(hostname) ||
      url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) {
    throw downloadError('FILE_HOST_NOT_ALLOWED', { downloadHost: hostname, stage: 'url_policy' });
  }
  const maxBytes = maxMb * MB;
  const signal = AbortSignal.timeout(20_000);
  let buffer;
  let stage = 'dns';
  try {
    const [address] = (await resolveHost(hostname)) || [];
    if (!address) throw downloadError('FILE_DOWNLOAD_FAILED', { stage: 'dns_no_public_address' });
    signal.throwIfAborted();
    stage = 'https_request';
    const response = await request(url, address, signal);
    if (response.statusCode !== 200 || Number(response.headers['content-length']) > maxBytes) {
      response.destroy();
      if (response.statusCode === 401 || response.statusCode === 403 || response.statusCode === 404 || response.statusCode === 410) {
        throw downloadError('FILE_LINK_EXPIRED', { stage: 'http_response', httpStatus: response.statusCode });
      }
      if (response.statusCode === 200) throw new ApiError(413, 'The file exceeds the upload size limit.', 'FILE_TOO_LARGE');
      throw downloadError('FILE_DOWNLOAD_FAILED', { stage: 'http_response', httpStatus: response.statusCode });
    }
    stage = 'response_body';
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > maxBytes) throw new ApiError(413, 'The file exceeds the upload size limit.', 'FILE_TOO_LARGE');
      chunks.push(chunk);
    }
    buffer = Buffer.concat(chunks);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw downloadError('FILE_DOWNLOAD_FAILED', { stage, timedOut: signal.aborted });
  }
  return buffer;
}

export async function downloadChatFile(config, file, transport) {
  const buffer = await downloadChatFileBytes(config.maxMb, file, transport);
  const originalname = (file.file_name || 'upload' + config.extension).split(/[\\/]/).pop();
  if (config.mime === 'application/pdf') {
    const pdf = normalizeWalletPdf({ buffer, originalname, mimetype: file.mime_type || '' });
    if (!pdf) throw new ApiError(422, 'Choose a valid PDF file.', 'INVALID_FILE');
    return pdf;
  }
  const mime = String(file.mime_type || '').split(';')[0].trim().toLowerCase();
  if (!originalname.toLowerCase().endsWith(config.extension) ||
      (mime && mime !== config.mime && mime !== 'application/octet-stream')) {
    throw new ApiError(422, 'Choose a valid ' + config.extension.slice(1).toUpperCase() + ' file.', 'INVALID_FILE');
  }
  return { buffer, originalname, mimetype: config.mime, size: buffer.length };
}

export async function storeChatUpload(config, ctx, args, load = downloadChatFile) {
  const caller = employeeReaderFromContext(ctx);
  if (!caller.tenantId || !caller.user?.userId) throw new ForbiddenError('Connect your ShelfMerch account to upload.');
  const result = await config.store({
    tenantId: caller.tenantId,
    actorUserId: caller.user.userId,
    ticketId: args.ticketId,
    loadFile: () => load(config, args.file),
  });
  if (result.status !== 'ready') throw new ApiError(409, 'The upload is not ready.', 'UPLOAD_NOT_READY');
  return { ticketId: result.ticketId, status: 'ready', originalName: result.originalName || undefined,
    ...(result.docType ? { docType: result.docType } : {}),
    ...(result.transferMethod ? { transferMethod: result.transferMethod } : {}) };
}

export function chatUploadError(error) {
  const messages = {
    NOT_FOUND: 'This upload ticket could not be found.',
    FORBIDDEN: 'Your account cannot upload this file.',
    FILE_HOST_NOT_ALLOWED: 'This download host is unsupported. Use the browser upload option.',
    FILE_LINK_EXPIRED: 'The file link expired or could not be accessed. Select the file again.',
    FILE_DOWNLOAD_FAILED: 'Could not download the file. Select it again to retry.',
    FILE_TOO_LARGE: 'The file exceeds the upload size limit.',
    INVALID_FILE: 'The selected file is not a valid file of the required type.',
    INVALID_ARTWORK: 'Choose a valid PNG with at least 300 DPI.',
    CONFIRMATION_EXPIRED: 'This upload ticket expired. Ask for a new upload.',
    CONFIRMATION_REUSED: 'This upload ticket has already been used.',
  };
  return messages[error?.code] || 'ShelfMerch could not store the file. Please try again.';
}
