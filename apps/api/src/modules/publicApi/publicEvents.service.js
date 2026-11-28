import mongoose from 'mongoose';
import { WebhookEvent } from '../webhooks/webhook.models.js';
import { PublicApiError } from './publicApi.errors.js';
import { cursorOf, decodeOpaque, encodeOpaque, invalidCursor, limitOf, listResponse } from './pagination.js';

/**
 * Events API: the events we sent (or tried to send) to your webhook endpoints in the last 30 days, in the
 * key's mode. Use it to catch up after downtime — every event carries the same id as the webhook, so
 * processing both is safe if you dedupe on id. Events are recorded only when an endpoint was subscribed.
 * A key sees order.* events with orders:read and catalog.* events with catalog:read.
 */

function visibleTypes(apiKey) {
  const prefixes = [];
  if (apiKey.scopes?.includes('orders:read')) prefixes.push('order\\.');
  if (apiKey.scopes?.includes('catalog:read')) prefixes.push('catalog\\.');
  if (!prefixes.length) {
    throw new PublicApiError(403, 'insufficient_scope', 'Reading events needs the "orders:read" or "catalog:read" scope');
  }
  return new RegExp(`^(${prefixes.join('|')})`);
}

export async function listEvents({ apiKey, query }) {
  const limit = limitOf(query, { fallback: 25, max: 100 });
  const visible = visibleTypes(apiKey);
  const filter = { tenantId: apiKey.tenantId, mode: apiKey.mode, type: visible };
  if (query.type) filter.type = visible.test(String(query.type)) ? String(query.type) : '__none__';
  const range = {};
  if (query.created_from) range.$gte = new Date(String(query.created_from));
  if (query.created_to) range.$lte = new Date(String(query.created_to));
  if (Object.keys(range).length) filter.createdAt = range;

  const cur = cursorOf(query);
  if (cur.value) {
    const id = decodeOpaque(cur.value);
    if (!mongoose.isValidObjectId(id) || !/^[a-f\d]{24}$/i.test(id)) throw invalidCursor(cur.param);
    filter._id = { $lt: new mongoose.Types.ObjectId(id) };
  }
  const rows = await WebhookEvent.find(filter).sort({ _id: -1 }).limit(limit + 1).lean();
  const page = rows.slice(0, limit);
  const hasMore = rows.length > limit;
  return listResponse(page.map((e) => e.payload), { hasMore, nextCursor: hasMore ? encodeOpaque(page[page.length - 1]._id) : null });
}

export async function getEvent({ apiKey, id }) {
  const e = await WebhookEvent.findOne({ tenantId: apiKey.tenantId, mode: apiKey.mode, publicId: String(id), type: visibleTypes(apiKey) }).lean();
  if (!e) throw new PublicApiError(404, 'resource_missing', `No event ${id} (events are kept for 30 days)`, { param: 'id' });
  return e.payload;
}
