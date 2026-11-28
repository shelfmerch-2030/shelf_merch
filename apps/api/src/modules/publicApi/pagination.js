import { PublicApiError } from './publicApi.errors.js';

/**
 * One pagination contract for every public list endpoint:
 *   request:  ?limit=<n>&cursor=<next_cursor from the previous page>
 *   response: { object: 'list', data: [...], has_more, next_cursor }   (next_cursor is null on the last page)
 * Cursors are opaque to clients. `starting_after` (and `page` on /products?type=catalog) are deprecated
 * aliases kept for clients written against the first v1 release.
 */

/** The cursor a client sent, under its current or deprecated name. → { value, param } */
export function cursorOf(query) {
  if (query.cursor !== undefined && query.cursor !== '') return { value: String(query.cursor), param: 'cursor' };
  if (query.starting_after !== undefined && query.starting_after !== '') {
    return { value: String(query.starting_after), param: 'starting_after' };
  }
  return { value: null, param: 'cursor' };
}

/** Coerce ?limit (Express 5 leaves query values as raw strings). */
export function limitOf(query, { fallback, max }) {
  return Math.min(max, Math.max(1, Number(query.limit) || fallback));
}

export function invalidCursor(param, message = 'cursor is not one returned by this endpoint') {
  return new PublicApiError(400, 'invalid_cursor', message, { param });
}

/** Standard list envelope. `extra` carries endpoint-specific fields (e.g. sync_checkpoint). */
export function listResponse(data, { hasMore = false, nextCursor = null, ...extra } = {}) {
  return { object: 'list', data, has_more: Boolean(hasMore), next_cursor: hasMore ? nextCursor : null, ...extra };
}

/** Opaque cursor helpers for endpoints whose position isn't a plain id. */
export function encodeOpaque(value) {
  return Buffer.from(String(value)).toString('base64url');
}
export function decodeOpaque(cursor) {
  return Buffer.from(String(cursor), 'base64url').toString('utf8');
}
