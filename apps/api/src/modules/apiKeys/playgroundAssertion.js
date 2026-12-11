import crypto from 'node:crypto';
import { resolveEncryptionKey } from '../../utils/tokenEncryption.js';

/**
 * The API playground (Settings → Developers) calls the real public API over a loopback connection
 * without ever handling a key secret. Instead of a bearer token, the proxy sends
 *   X-ShelfMerch-Playground: <apiKeyId>.<userId>.<expUnixSec>.<hmac>
 * where the HMAC covers the key, the dashboard user, the expiry, the HTTP method and the exact URL.
 * The signing key is derived from TOKEN_ENCRYPTION_KEY and is never sent anywhere, so the header
 * cannot be forged from outside; it is valid for 60 seconds and only for that one request.
 */
export const PLAYGROUND_HEADER = 'x-shelfmerch-playground';
const TTL_SEC = 60;

function signingKey() {
  return Buffer.from(crypto.hkdfSync('sha256', resolveEncryptionKey(), Buffer.alloc(0), 'shelfmerch-api-playground-v1', 32));
}

const mac = (payload) => crypto.createHmac('sha256', signingKey()).update(payload).digest('hex');

export function signPlaygroundAssertion({ apiKeyId, userId, method, url, now = Date.now() }) {
  const exp = Math.floor(now / 1000) + TTL_SEC;
  const head = `${apiKeyId}.${userId}.${exp}`;
  return `${head}.${mac(`${head}.${String(method).toUpperCase()}.${url}`)}`;
}

/** Returns { apiKeyId, userId } when the request carries a valid assertion, else null. Synchronous. */
export function verifyPlaygroundAssertion(req, now = Date.now()) {
  const raw = req.headers?.[PLAYGROUND_HEADER];
  if (typeof raw !== 'string' || raw.length > 200) return null;
  const parts = raw.split('.');
  if (parts.length !== 4) return null;
  const [apiKeyId, userId, expStr, sig] = parts;
  if (!/^[a-f\d]{24}$/i.test(apiKeyId) || !/^[a-f\d]{24}$/i.test(userId) || !/^\d{1,12}$/.test(expStr) || !/^[a-f\d]{64}$/.test(sig)) return null;
  const exp = Number(expStr);
  if (exp * 1000 < now || exp * 1000 > now + (TTL_SEC + 5) * 1000) return null;
  const expected = Buffer.from(mac(`${apiKeyId}.${userId}.${expStr}.${String(req.method).toUpperCase()}.${req.originalUrl}`), 'hex');
  const given = Buffer.from(sig, 'hex');
  if (!crypto.timingSafeEqual(expected, given)) return null;
  return { apiKeyId, userId };
}
