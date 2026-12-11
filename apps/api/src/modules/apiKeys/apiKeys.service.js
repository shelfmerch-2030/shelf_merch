import crypto from 'node:crypto';
import net from 'node:net';
import { ApiError, NotFoundError } from '../../utils/errors.js';
import { resolveEncryptionKey } from '../../utils/tokenEncryption.js';
import { ApiKey, publicApiKey } from './apiKey.model.js';

const TOKEN_RE = /^smk_(live|test)_([0-9a-f]{16})_([0-9a-f]{48})$/;
const MAX_ACTIVE_KEYS = 20;

/** HMAC key derived from TOKEN_ENCRYPTION_KEY, dedicated to API key hashing. */
function hashingKey() {
  return Buffer.from(crypto.hkdfSync('sha256', resolveEncryptionKey(), Buffer.alloc(0), 'shelfmerch-api-key-v1', 32));
}

export function hashSecret(secret) {
  return crypto.createHmac('sha256', hashingKey()).update(secret).digest('hex');
}

export function parseToken(token) {
  const m = TOKEN_RE.exec(String(token ?? '').trim());
  return m ? { mode: m[1], publicId: m[2], secret: m[3] } : null;
}

/** Creates a key. Returns { apiKey (public), token } — the token is never retrievable again. */
export async function createApiKey({ tenantId, name, mode, scopes, expiresAt = null, allowedIps = [], userId = null, rolledFromId = null }) {
  const active = await ApiKey.countDocuments({ tenantId, revokedAt: null });
  if (active >= MAX_ACTIVE_KEYS) {
    throw new ApiError(422, `A workspace can have at most ${MAX_ACTIVE_KEYS} active API keys`, 'API_KEY_LIMIT');
  }
  const publicId = crypto.randomBytes(8).toString('hex');
  const secret = crypto.randomBytes(24).toString('hex');
  const doc = await ApiKey.create({
    tenantId,
    name,
    mode,
    publicId,
    secretHash: hashSecret(secret),
    last4: secret.slice(-4),
    ...(scopes?.length ? { scopes } : {}),
    expiresAt,
    allowedIps: normalizeAllowedIps(allowedIps),
    rolledFromId,
    createdByUserId: userId,
  });
  return { apiKey: publicApiKey(doc), token: `smk_${mode}_${publicId}_${secret}` };
}

/**
 * Look up and verify a presented token. Returns the ApiKey doc or a reason
 * string. Timing-safe on the secret; same answer for unknown id and wrong secret.
 */
export async function verifyToken(token, now = new Date()) {
  const parsed = parseToken(token);
  if (!parsed) return { reason: 'malformed' };
  const doc = await ApiKey.findOne({ publicId: parsed.publicId })
    .setOptions({ skipTenantGuard: true })
    .select('+secretHash');
  const expected = Buffer.from(doc?.secretHash ?? '0'.repeat(64), 'hex');
  const given = Buffer.from(hashSecret(parsed.secret), 'hex');
  const match = crypto.timingSafeEqual(expected, given);
  if (!doc || !match || doc.mode !== parsed.mode) return { reason: 'invalid' };
  if (doc.revokedAt) return { reason: 'revoked' };
  if (doc.expiresAt && doc.expiresAt <= now) return { reason: 'expired' };
  return { apiKey: doc };
}

/** Playground path: the key is identified by id (the caller proved who it is another way). Same checks as verifyToken. */
export async function verifyApiKeyById(apiKeyId, now = new Date()) {
  const doc = await ApiKey.findOne({ _id: apiKeyId }).setOptions({ skipTenantGuard: true });
  if (!doc) return { reason: 'invalid' };
  if (doc.revokedAt) return { reason: 'revoked' };
  if (doc.expiresAt && doc.expiresAt <= now) return { reason: 'expired' };
  return { apiKey: doc };
}

export async function listApiKeys({ tenantId, includeRevoked = false }) {
  const filter = { tenantId };
  if (!includeRevoked) filter.revokedAt = null;
  const rows = await ApiKey.find(filter).sort({ createdAt: -1 }).lean();
  return rows.map(publicApiKey);
}

export async function revokeApiKey({ tenantId, apiKeyId, userId = null }) {
  const doc = await ApiKey.findOneAndUpdate(
    { _id: apiKeyId, tenantId, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedByUserId: userId } },
    { returnDocument: 'after' },
  );
  if (!doc) throw new NotFoundError('API key not found or already revoked');
  return publicApiKey(doc);
}

/**
 * Roll a key: a new key with the same name, mode, scopes and IP allowlist. The old key keeps working for
 * `overlapHours` (0 = revoked now) so the new one can be deployed without downtime.
 * → { apiKey (new, public), token, previous (old, public) }
 */
export async function rollApiKey({ tenantId, apiKeyId, overlapHours = 24, userId = null, now = new Date() }) {
  const old = await ApiKey.findOne({ _id: apiKeyId, tenantId, revokedAt: null });
  if (!old || (old.expiresAt && old.expiresAt <= now)) throw new NotFoundError('API key not found, expired or revoked');
  const created = await createApiKey({
    tenantId,
    name: old.name,
    mode: old.mode,
    scopes: old.scopes,
    allowedIps: old.allowedIps,
    userId,
    rolledFromId: old._id,
  });
  const set = overlapHours > 0
    ? { expiresAt: new Date(Math.min(old.expiresAt?.getTime() ?? Infinity, now.getTime() + overlapHours * 3600_000)) }
    : { revokedAt: now, revokedByUserId: userId };
  const previous = await ApiKey.findOneAndUpdate({ _id: old._id, tenantId }, { $set: set }, { returnDocument: 'after' });
  return { ...created, previous: publicApiKey(previous) };
}

/** Rename a key or change its IP allowlist. */
export async function updateApiKey({ tenantId, apiKeyId, patch }) {
  const set = {};
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.allowedIps !== undefined) set.allowedIps = normalizeAllowedIps(patch.allowedIps);
  const doc = await ApiKey.findOneAndUpdate({ _id: apiKeyId, tenantId, revokedAt: null }, { $set: set }, { returnDocument: 'after' });
  if (!doc) throw new NotFoundError('API key not found or revoked');
  return publicApiKey(doc);
}

// ---- IP allowlist ----

/** "1.2.3.4", "1.2.3.0/24", "2001:db8::/32" → { address, prefix, family } or null. */
export function parseIpRange(entry) {
  const [address, bits, extra] = String(entry ?? '').trim().split('/');
  if (extra !== undefined) return null;
  const family = net.isIP(address);
  if (!family) return null;
  const max = family === 4 ? 32 : 128;
  const prefix = bits === undefined ? max : Number(bits);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max || (bits !== undefined && !/^\d+$/.test(bits))) return null;
  return { address, prefix, family: family === 4 ? 'ipv4' : 'ipv6' };
}

export function normalizeAllowedIps(list = []) {
  const out = [];
  for (const raw of list) {
    const r = parseIpRange(raw);
    if (!r) throw new ApiError(422, `"${raw}" is not an IP address or CIDR range`, 'INVALID_IP_RANGE');
    const max = r.family === 'ipv4' ? 32 : 128;
    out.push(r.prefix === max ? r.address : `${r.address}/${r.prefix}`);
  }
  return [...new Set(out)];
}

/** Is `ip` inside any of the key's ranges? Empty list = any IP. IPv4-mapped IPv6 is treated as IPv4. */
export function ipAllowed(ip, ranges = []) {
  if (!ranges.length) return true;
  let addr = String(ip ?? '');
  if (addr.startsWith('::ffff:') && net.isIPv4(addr.slice(7))) addr = addr.slice(7);
  const family = net.isIP(addr);
  if (!family) return false;
  const list = new net.BlockList();
  for (const entry of ranges) {
    const r = parseIpRange(entry);
    if (r) list.addSubnet(r.address, r.prefix, r.family);
  }
  return list.check(addr, family === 4 ? 'ipv4' : 'ipv6');
}

/** Record use at most once a minute per key (avoids a write per request). */
export function touchApiKey(doc, now = new Date()) {
  if (doc.lastUsedAt && now - doc.lastUsedAt < 60_000) return;
  void ApiKey.updateOne({ _id: doc._id, tenantId: doc.tenantId }, { $set: { lastUsedAt: now } }).catch(() => {});
}
