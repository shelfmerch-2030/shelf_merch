import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { ApiError, ForbiddenError, NotFoundError, UnauthorizedError } from '../../utils/errors.js';
import { rolesForTenantArea } from '../../middleware/tenantAccess.middleware.js';
import { objectId } from '../users/users.validation.js';
import { CatalogProduct } from '../catalog/catalogProduct.model.js';
import { categoryFilter } from '../catalog/catalogFilters.js';
import { Collection } from '../collections/collection.model.js';
import { Shop } from '../shops/shop.model.js';
import { getPagination, paginatedResponse } from '../../utils/pagination.js';
import { employeeReaderFromContext } from './employeesRead.js';
import { loadMcpActor } from './mcpWriteSafety.js';
import { sha256, tokenMatches } from './shopsAssetUpload.js';
import { catalogSearchMongoFilter } from './catalogSearch.js';
import { officialCatalogImageUrl } from './catalogProductCard.js';
import { McpCollectionPickerTicket } from './mcpCollectionPickerTicket.model.js';
import {
  COLLECTION_DRAFT_PRODUCT_LIMIT,
  executeCollectionDraft,
  prepareCollectionDraft,
  resolveShop,
} from './shopsCollectionWrite.js';

const ROLES = new Set(rolesForTenantArea('shops', 'write'));
const TICKET_TTL_MS = 30 * 60 * 1000;
const PAGE_LIMIT = 24;

const prepareInputSchema = z.object({
  categories: z.array(z.string().trim().min(1).max(80)).min(1).max(8),
  name: z.string().trim().min(1).max(160).optional(),
  shopId: objectId.optional(),
  shopName: z.string().trim().min(1).max(80).optional(),
}).strict();

const selectionSchema = z.object({
  catalogProductIds: z.array(z.string().trim().min(1).max(40)).min(1).max(COLLECTION_DRAFT_PRODUCT_LIMIT),
  name: z.string().trim().min(1).max(160).optional(),
  shopId: objectId.optional(),
}).strict();

const productOutSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: z.string(),
  subcategory: z.string(),
  sellingPriceInr: z.number().int(),
  primaryImageUrl: z.string(),
});

export const collectionPickerOutputSchema = z.object({
  ticketId: z.string(),
  status: z.enum(['pending', 'ready', 'consumed', 'expired']),
  matchCount: z.number().int(),
  categories: z.array(z.string()),
  pickerPageUrl: z.string().optional(),
  collectionName: z.string(),
  shopId: z.string(),
  shopName: z.string(),
  selectedProducts: z.array(productOutSchema),
  collectionId: z.string(),
  published: z.boolean(),
  instructions: z.string(),
});

export const collectionPickerPrepareInputSchema = prepareInputSchema;
export const collectionPickerGetInputSchema = z.object({
  ticketId: z.string().trim().min(8).max(80),
}).strict();

export const COLLECTION_PICKER_PREPARE_DESCRIPTION = [
  'Open a ShelfMerch product picker for a new draft collection.',
  'ChatGPT cannot show every matching catalog product with a Select control. catalog_search reports pagination.total but its card is one page and cannot select products.',
  'Pass the category names the user chose. Show pickerPageUrl as a clickable link. The token stays in the URL fragment.',
  'The page lists every matching ShelfMerch product with its catalog image, name, category, and price.',
  'The user selects products, can remove any, then confirms. That confirmation saves a draft and does not publish it.',
  'Do not invent product ids, names, images, or prices. Do not ask the user to type product ids.',
  'After the user returns, call collections_get_product_picker.',
  'Company admins only.',
].join(' ');

export const COLLECTION_PICKER_GET_DESCRIPTION = [
  'Read a product picker started by collections_prepare_product_picker.',
  'status=pending means the user is still choosing on the picker page.',
  'status=ready means they are reviewing and have not confirmed the draft.',
  'status=consumed means a draft collection was saved. Use collectionId and selectedProducts from this response.',
  'Do not invent products that are not in selectedProducts.',
].join(' ');

let indexesReady;
function ensureIndexes() {
  indexesReady ??= McpCollectionPickerTicket.syncIndexes();
  return indexesReady;
}

function invalid(message = 'Product picker details are not valid') {
  return new ApiError(400, message, 'VALIDATION');
}

function assertAdmin(actor) {
  if (!ROLES.has(actor?.user?.role)) throw new ForbiddenError('Product selection requires a company admin');
}

function requireCaller(ctx) {
  const caller = employeeReaderFromContext(ctx);
  if (!caller.tenantId || !caller.user?.userId) {
    throw new ForbiddenError('Product selection is not available for this account');
  }
  return caller;
}

function apiBase() {
  const base = (env.BASE_URL || env.APP_URL || 'http://localhost:8080').replace(/\/$/, '');
  if (env.NODE_ENV === 'production' && !/^https:\/\//i.test(base)) {
    throw new ApiError(500, 'Product picker requires HTTPS BASE_URL in production', 'INVALID_CONFIG');
  }
  return base;
}

function normalizeCategories(values) {
  const seen = new Set();
  const categories = [];
  for (const value of values || []) {
    const label = String(value || '').trim();
    const key = label.toLowerCase();
    if (!label || seen.has(key)) continue;
    seen.add(key);
    categories.push(label);
  }
  return categories;
}

export function pickerMongoFilter(categories) {
  const filter = catalogSearchMongoFilter({});
  const clauses = normalizeCategories(categories)
    .map((category) => categoryFilter(category))
    .filter((clause) => Object.keys(clause).length);
  if (clauses.length === 1) filter.$and.push(clauses[0]);
  else if (clauses.length > 1) filter.$and.push({ $or: clauses });
  return filter;
}

function presentProduct(product) {
  return {
    id: String(product._id),
    name: product.name || '',
    category: product.category || '',
    subcategory: product.subcategory || '',
    sellingPriceInr: Math.round(Number(product.basePriceInr) || 0),
    primaryImageUrl: officialCatalogImageUrl(product.primaryImageUrl || ''),
  };
}

async function loadTicket(ticketId, token) {
  const ticket = await McpCollectionPickerTicket.findOne({ ticketId }).setOptions({ skipTenantGuard: true });
  if (!ticket || !tokenMatches(ticket.tokenHash, token)) {
    throw new UnauthorizedError('This product picker link is invalid or expired');
  }
  if (ticket.expiresAt <= new Date() || ticket.status === 'expired') {
    if (ticket.status !== 'expired') {
      ticket.status = 'expired';
      await ticket.save();
    }
    throw new ApiError(410, 'This product picker link has expired. Ask for a new picker link.', 'PICKER_EXPIRED');
  }
  return ticket;
}

async function shopsForTicket(ticket) {
  if (ticket.shopId) {
    return [{ id: String(ticket.shopId), name: ticket.shopName || '' }];
  }
  const rows = await Shop.find({ tenantId: ticket.tenantId }).select('name').sort({ name: 1 }).limit(50).lean();
  return rows.map((shop) => ({ id: String(shop._id), name: shop.name || '' }));
}

async function productsByIds(ids) {
  const rows = await CatalogProduct.find({ _id: { $in: ids } })
    .select('name category subcategory basePriceInr primaryImageUrl')
    .lean();
  const byId = new Map(rows.map((row) => [String(row._id), row]));
  return ids.map((id) => {
    const product = byId.get(String(id));
    return product
      ? presentProduct(product)
      : { id: String(id), name: '', category: '', subcategory: '', sellingPriceInr: 0, primaryImageUrl: '' };
  });
}

function instructionsFor(ticket, matchCount) {
  if (ticket.status === 'consumed') {
    return `Draft collection ${ticket.collectionName} is saved with ${ticket.selectedProductIds.length} products and is not published.`;
  }
  if (ticket.status === 'ready') {
    return `The user is reviewing ${ticket.selectedProductIds.length} products. The draft is not saved until they confirm on the picker page.`;
  }
  return `${matchCount} matching ShelfMerch products are on the picker page. The user has not confirmed a draft.`;
}

async function presentTicket(ticket, { pickerPageUrl = '', matchCount } = {}) {
  const total = Number.isFinite(matchCount)
    ? matchCount
    : await CatalogProduct.countDocuments(pickerMongoFilter(ticket.categories));
  let selectedProducts = [];
  if (ticket.collectionId) {
    const collection = await Collection.findOne({ _id: ticket.collectionId, tenantId: ticket.tenantId })
      .select('name status shopId shopIds productRefs')
      .lean();
    const ids = (collection?.productRefs || []).map((ref) => String(ref.catalogProductId));
    const catalog = await productsByIds(ids);
    const byId = new Map(catalog.map((product) => [product.id, product]));
    selectedProducts = ids.map((id) => {
      const product = byId.get(id);
      const ref = (collection?.productRefs || []).find((row) => String(row.catalogProductId) === id);
      return {
        ...(product || { id, name: '', category: '', subcategory: '', sellingPriceInr: 0, primaryImageUrl: '' }),
        name: product?.name || ref?.name || '',
      };
    });
  } else if (ticket.selectedProductIds?.length) {
    selectedProducts = await productsByIds(ticket.selectedProductIds);
  }
  return {
    ticketId: ticket.ticketId,
    status: ticket.status,
    matchCount: total,
    categories: ticket.categories || [],
    ...(pickerPageUrl ? { pickerPageUrl } : {}),
    collectionName: ticket.collectionName || '',
    shopId: ticket.shopId ? String(ticket.shopId) : '',
    shopName: ticket.shopName || '',
    selectedProducts,
    collectionId: ticket.collectionId ? String(ticket.collectionId) : '',
    published: false,
    instructions: instructionsFor(ticket, total),
  };
}

export async function prepareCollectionProductPicker({ tenantId, actorUserId, input }) {
  await ensureIndexes();
  const actor = await loadMcpActor({ tenantId, actorUserId });
  assertAdmin(actor);
  const parsed = prepareInputSchema.safeParse(input || {});
  if (!parsed.success) throw invalid('Choose one or more catalog categories');
  const categories = normalizeCategories(parsed.data.categories);
  if (!categories.length) throw invalid('Choose one or more catalog categories');
  let shop = null;
  if (parsed.data.shopId || parsed.data.shopName) {
    shop = await resolveShop(tenantId, { shopId: parsed.data.shopId, shopName: parsed.data.shopName });
  }
  const matchCount = await CatalogProduct.countDocuments(pickerMongoFilter(categories));
  const ticketId = randomBytes(16).toString('hex');
  const token = randomBytes(24).toString('base64url');
  const ticket = await McpCollectionPickerTicket.create({
    tenantId,
    ticketId,
    tokenHash: sha256(token),
    userId: actorUserId,
    categories,
    collectionName: parsed.data.name || '',
    shopId: shop?._id || null,
    shopName: shop?.name || '',
    expiresAt: new Date(Date.now() + TICKET_TTL_MS),
  });
  const pickerPageUrl = `${apiBase()}/api/v1/mcp/collection-picker/${ticketId}#pickerToken=${encodeURIComponent(token)}`;
  return presentTicket(ticket, { pickerPageUrl, matchCount });
}

export async function getCollectionProductPicker({ tenantId, actorUserId, ticketId }) {
  const actor = await loadMcpActor({ tenantId, actorUserId });
  assertAdmin(actor);
  const ticket = await McpCollectionPickerTicket.findOne({ tenantId, ticketId, userId: actorUserId });
  if (!ticket) throw new NotFoundError('Product picker not found');
  if (ticket.expiresAt <= new Date() && ticket.status === 'pending') {
    ticket.status = 'expired';
    await ticket.save();
  }
  return presentTicket(ticket);
}

export async function getPickerContext({ ticketId, token }) {
  const ticket = await loadTicket(ticketId, token);
  const matchCount = await CatalogProduct.countDocuments(pickerMongoFilter(ticket.categories));
  return {
    ticketId: ticket.ticketId,
    status: ticket.status,
    matchCount,
    categories: ticket.categories,
    collectionName: ticket.collectionName || '',
    shopId: ticket.shopId ? String(ticket.shopId) : '',
    shopName: ticket.shopName || '',
    shopLocked: Boolean(ticket.shopId),
    shops: await shopsForTicket(ticket),
    productLimit: COLLECTION_DRAFT_PRODUCT_LIMIT,
    published: false,
    collectionId: ticket.collectionId ? String(ticket.collectionId) : '',
  };
}

export async function listPickerProducts({ ticketId, token, page }) {
  const ticket = await loadTicket(ticketId, token);
  const { page: current, limit, skip } = getPagination(
    { page, limit: PAGE_LIMIT },
    { defaultLimit: PAGE_LIMIT, maxLimit: PAGE_LIMIT },
  );
  const filter = pickerMongoFilter(ticket.categories);
  const [rows, total] = await Promise.all([
    CatalogProduct.find(filter)
      .select('name category subcategory basePriceInr primaryImageUrl')
      .sort({ name: 1, sku: 1, _id: 1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    CatalogProduct.countDocuments(filter),
  ]);
  return paginatedResponse(rows.map(presentProduct), total, { page: current, limit });
}

async function assertSelectable(ticket, ids) {
  const unique = [...new Set(ids.map(String))];
  if (unique.length !== ids.length) throw new ApiError(422, 'Each product can be selected once', 'VALIDATION');
  if (!unique.length) throw new ApiError(422, 'Select at least one product', 'SELECTION_REQUIRED');
  if (unique.length > COLLECTION_DRAFT_PRODUCT_LIMIT) {
    throw new ApiError(
      422,
      `A draft collection can include ${COLLECTION_DRAFT_PRODUCT_LIMIT} products. Remove some before continuing. Every match stays available to choose from.`,
      'SELECTION_LIMIT',
    );
  }
  if (unique.some((id) => !/^[a-f\d]{24}$/i.test(id))) throw invalid('A selected product is not valid');
  const allowed = await CatalogProduct.find({
    ...pickerMongoFilter(ticket.categories),
    _id: { $in: unique },
  }).select('_id').lean();
  if (allowed.length !== unique.length) {
    throw new ApiError(422, 'A selected product is not in these categories', 'PRODUCT_NOT_IN_PICKER');
  }
  return unique;
}

export async function preparePickerSelection({ ticketId, token, input }) {
  const ticket = await loadTicket(ticketId, token);
  if (ticket.status === 'consumed') {
    throw new ApiError(409, 'This picker already saved a draft collection', 'PICKER_CONSUMED');
  }
  const parsed = selectionSchema.safeParse(input || {});
  if (!parsed.success) throw invalid('Choose a collection name, a store, and at least one product');
  const catalogProductIds = await assertSelectable(ticket, parsed.data.catalogProductIds);
  const name = (parsed.data.name || ticket.collectionName || '').trim();
  if (!name) throw invalid('Enter a collection name');
  let shopId = parsed.data.shopId || (ticket.shopId ? String(ticket.shopId) : '');
  if (ticket.shopId && parsed.data.shopId && String(ticket.shopId) !== String(parsed.data.shopId)) {
    throw new ApiError(422, 'This picker is for a different store', 'SHOP_MISMATCH');
  }
  if (!shopId && !ticket.shopName) throw invalid('Choose a store');
  const draftInput = {
    name,
    catalogProductIds,
    ...(shopId ? { shopId } : { shopName: ticket.shopName }),
  };
  const prepared = await prepareCollectionDraft({
    tenantId: ticket.tenantId,
    actorUserId: ticket.userId,
    input: draftInput,
  });
  const shop = shopId
    ? await Shop.findOne({ _id: shopId, tenantId: ticket.tenantId }).select('name').lean()
    : null;
  ticket.status = 'ready';
  ticket.collectionName = name;
  ticket.selectedProductIds = catalogProductIds;
  ticket.draftPayload = draftInput;
  ticket.confirmationId = prepared.confirmationId;
  ticket.idempotencyKey = randomBytes(16).toString('hex');
  if (shop) ticket.shopName = shop.name || ticket.shopName;
  ticket.markModified('draftPayload');
  await ticket.save();
  return {
    status: 'ready',
    published: false,
    preview: {
      name,
      shopId: prepared.preview.shopId,
      shopName: shop?.name || ticket.shopName || '',
      products: await productsByIds(catalogProductIds),
    },
  };
}

export async function confirmPickerSelection({ ticketId, token }) {
  const ticket = await loadTicket(ticketId, token);
  if (ticket.status === 'consumed' && ticket.collectionId) {
    const saved = await Collection.findOne({ _id: ticket.collectionId, tenantId: ticket.tenantId }).lean();
    return {
      id: String(ticket.collectionId),
      name: saved?.name || ticket.collectionName,
      status: saved?.status || 'draft',
      published: false,
      productCount: saved?.productRefs?.length || ticket.selectedProductIds.length,
    };
  }
  if (ticket.status !== 'ready' || !ticket.draftPayload || !ticket.confirmationId || !ticket.idempotencyKey) {
    throw new ApiError(409, 'Review the selected products before confirming the draft', 'CONFIRMATION_REQUIRED');
  }
  const saved = await executeCollectionDraft({
    tenantId: ticket.tenantId,
    actorUserId: ticket.userId,
    input: ticket.draftPayload,
    confirmationId: ticket.confirmationId,
    idempotencyKey: ticket.idempotencyKey,
  });
  if (saved.published || saved.status !== 'draft') {
    throw new ApiError(409, 'The collection was not left as a draft', 'CONFLICT');
  }
  ticket.status = 'consumed';
  ticket.collectionId = saved.id;
  ticket.collectionName = saved.name;
  await ticket.save();
  return {
    id: saved.id,
    name: saved.name,
    status: saved.status,
    published: false,
    productCount: saved.productCount,
  };
}

export async function prepareCollectionProductPickerForCaller(ctx, args) {
  const caller = requireCaller(ctx);
  return prepareCollectionProductPicker({
    tenantId: caller.tenantId,
    actorUserId: caller.user.userId,
    input: args,
  });
}

export async function getCollectionProductPickerForCaller(ctx, args) {
  const caller = requireCaller(ctx);
  const parsed = collectionPickerGetInputSchema.safeParse(args || {});
  if (!parsed.success) throw invalid('Product picker id is not valid');
  return getCollectionProductPicker({
    tenantId: caller.tenantId,
    actorUserId: caller.user.userId,
    ticketId: parsed.data.ticketId,
  });
}

export function collectionPickerText(output) {
  const lines = [
    `Product picker ${output.status}. ${output.matchCount} matching ShelfMerch products.`,
  ];
  if (output.pickerPageUrl) {
    lines.push(`Open this link: ${output.pickerPageUrl}`);
    lines.push('The page shows every match with its catalog image, name, category, and price, and a Select control on each product.');
    lines.push('Do not invent products or ask the user to type product ids.');
  }
  lines.push(output.instructions);
  if (output.selectedProducts?.length) {
    lines.push(output.selectedProducts.map((product) => `${product.name} (${product.id})`).join(', '));
  }
  return lines.join('\n');
}

const PICKER_ERRORS = {
  FORBIDDEN: 'You cannot choose products for a collection.',
  NOT_FOUND: 'That product picker was not found.',
  VALIDATION: 'The product picker details are not valid.',
  PICKER_EXPIRED: 'The product picker link has expired. Start a new one.',
  PICKER_CONSUMED: 'This picker already saved a draft collection.',
  PRODUCT_NOT_IN_PICKER: 'A selected product is not in these categories.',
  SELECTION_LIMIT: 'That selection is larger than one draft collection allows. Remove some products. The full list stays on the picker page.',
  SELECTION_REQUIRED: 'Select at least one product.',
  SHOP_MISMATCH: 'This picker is for a different store.',
  CONFIRMATION_REQUIRED: 'Review the selected products before confirming the draft.',
  CONFIRMATION_STALE: 'The product list changed. Continue again from the picker.',
  CONFIRMATION_EXPIRED: 'The review expired. Continue again from the picker.',
  COLLECTION_EXISTS: 'A collection with this name already exists.',
  PRODUCT_UNAVAILABLE: 'A catalog product is not available.',
};

export function collectionPickerError(error, fallback) {
  return PICKER_ERRORS[error?.code] || fallback;
}
