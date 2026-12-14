import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { ApiError, ForbiddenError, NotFoundError, UnauthorizedError } from '../../utils/errors.js';
import { rolesForTenantArea } from '../../middleware/tenantAccess.middleware.js';
import { objectId } from '../users/users.validation.js';
import { CatalogProduct } from '../catalog/catalogProduct.model.js';
import { categoryFilter } from '../catalog/catalogFilters.js';
import { listCatalogCategories } from './catalogRead.js';
import { indexSwagCategories, resolveSwagCategories, swagCategoryMatch } from './swagCategories.js';
import { Collection } from '../collections/collection.model.js';
import { Shop } from '../shops/shop.model.js';
import { getPagination, paginatedResponse } from '../../utils/pagination.js';
import { employeeReaderFromContext } from './employeesRead.js';
import { loadMcpActor } from './mcpWriteSafety.js';
import { ensureMcpIndexes } from './mcpIndexes.js';
import { sha256, tokenMatches } from './shopsAssetUpload.js';
import { catalogSearchMongoFilter } from './catalogSearch.js';
import { officialCatalogImageUrl } from './catalogProductCard.js';
import { McpCollectionPickerTicket } from './mcpCollectionPickerTicket.model.js';
import {
  COLLECTION_DRAFT_PRODUCT_LIMIT,
  executeCollectionDraft,
  executeUnassignedCollectionDraft,
  prepareCollectionDraft,
  prepareUnassignedCollectionDraft,
  resolveShop,
} from './shopsCollectionWrite.js';

const ROLES = new Set(rolesForTenantArea('shops', 'write'));
const TICKET_TTL_MS = 30 * 60 * 1000;
const PAGE_LIMIT = 24;

const prepareInputSchema = z.object({
  categories: z.array(z.string().trim().min(1).max(640)).min(1).max(8),
  categoryIds: z.array(objectId).min(1).max(8).optional(),
  name: z.string().trim().min(1).max(160).optional(),
  shopId: objectId.optional(),
  shopName: z.string().trim().min(1).max(80).optional(),
  deferShop: z.boolean().optional(),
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

const ticketIdSchema = z.string().trim().min(8).max(80);

export const collectionPickerListInputSchema = z.object({
  ticketId: ticketIdSchema,
  page: z.number().int().min(1).max(100).optional(),
}).strict();

export const collectionPickerStageInputSchema = z.object({
  ticketId: ticketIdSchema,
  catalogProductIds: z.array(z.string().trim().min(1).max(40)).min(1).max(COLLECTION_DRAFT_PRODUCT_LIMIT),
  name: z.string().trim().min(1).max(160).optional(),
  shopId: objectId.optional(),
}).strict();

export const collectionPickerConfirmInputSchema = z.object({
  ticketId: ticketIdSchema,
}).strict();

const shopOutSchema = z.object({ id: z.string(), name: z.string() });
const paginationOutSchema = z.object({
  page: z.number().int(),
  limit: z.number().int(),
  total: z.number().int(),
  totalPages: z.number().int(),
});

export const collectionPickerListOutputSchema = z.object({
  items: z.array(productOutSchema),
  pagination: paginationOutSchema,
  shops: z.array(shopOutSchema),
  shopLocked: z.boolean(),
  productLimit: z.number().int(),
  collectionName: z.string(),
  shopId: z.string(),
  shopName: z.string(),
  shopDeferred: z.boolean(),
  status: z.string(),
});

export const collectionPickerStageOutputSchema = z.object({
  status: z.string(),
  published: z.boolean(),
  preview: z.object({
    name: z.string(),
    shopId: z.string(),
    shopName: z.string(),
    products: z.array(productOutSchema),
  }),
});

export const collectionPickerConfirmOutputSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  published: z.boolean(),
  productCount: z.number().int(),
});

export const COLLECTION_PICKER_PREPARE_DESCRIPTION = [
  'Open a ShelfMerch product picker for a new draft collection.',
  'When this client supports MCP Apps, the result renders an in-chat picker with every matching product image, name, category, and price, plus Select and Remove.',
  'The user reviews the selection and confirms inside that picker. Do not list the products, do not ask for product ids, and do not send the user to another page.',
  'Pass the category names the user chose. One picker covers every matching product in those categories.',
  'When collections_get_swag_workflow says the step is products, pass deferShop true and do not ask for a store. The store is chosen after review.',
  'If the result includes pickerPageUrl, this client cannot show the in-chat picker. Show that link. The token stays in the URL fragment.',
  'Confirming saves a draft collection and does not publish it.',
  'Do not invent product ids, names, images, or prices.',
  'After the user finishes, call collections_get_product_picker if you need the saved draft id.',
  'Company admins only.',
].join(' ');

export const COLLECTION_PICKER_GET_DESCRIPTION = [
  'Read a product picker started by collections_prepare_product_picker.',
  'status=pending means the user is still choosing in the picker.',
  'status=ready means they are reviewing and have not confirmed the draft.',
  'status=consumed means a draft collection was saved. Use collectionId and selectedProducts from this response.',
  'Do not invent products that are not in selectedProducts.',
].join(' ');

export const COLLECTION_PICKER_LIST_DESCRIPTION = [
  'App-only page of ShelfMerch products for the in-chat collection picker.',
  'The picker calls this. Do not call it from the conversation and do not list the products.',
].join(' ');

export const COLLECTION_PICKER_STAGE_DESCRIPTION = [
  'App-only review step for the in-chat collection picker.',
  'The picker calls this before saving. Do not call it from the conversation.',
].join(' ');

export const COLLECTION_PICKER_CONFIRM_DESCRIPTION = [
  'App-only save step for the in-chat collection picker.',
  'Saves the reviewed selection as a draft collection and does not publish it.',
  'The picker calls this. Do not call it from the conversation.',
].join(' ');

function ensureIndexes() {
  return ensureMcpIndexes();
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

export function pickerMongoFilter(categories, query, categoryMatch) {
  const filter = catalogSearchMongoFilter({ query });
  if (categoryMatch) {
    filter.$and.push(categoryMatch);
    return filter;
  }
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

async function loadOwnedTicket(caller, ticketId) {
  const actor = await loadMcpActor({ tenantId: caller.tenantId, actorUserId: caller.user.userId });
  assertAdmin(actor);
  const parsed = collectionPickerGetInputSchema.safeParse({ ticketId });
  if (!parsed.success) throw invalid('Product picker id is not valid');
  const ticket = await McpCollectionPickerTicket.findOne({
    tenantId: caller.tenantId,
    ticketId: parsed.data.ticketId,
    userId: caller.user.userId,
  });
  if (!ticket) throw new NotFoundError('Product picker not found');
  if (ticket.expiresAt <= new Date() && ticket.status === 'pending') {
    ticket.status = 'expired';
    await ticket.save();
  }
  if (ticket.expiresAt <= new Date() || ticket.status === 'expired') {
    throw new ApiError(410, 'This product picker has expired. Ask for a new one.', 'PICKER_EXPIRED');
  }
  return ticket;
}

async function shopsForTicket(ticket) {
  if (ticket.deferShop && !ticket.shopId) return [];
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
    return `The user is reviewing ${ticket.selectedProductIds.length} products. The draft is not saved until they confirm in the picker.`;
  }
  const storeNote = ticket.deferShop && !ticket.shopId ? ' Do not ask for a store.' : '';
  return `${matchCount} matching ShelfMerch products are in the picker. The user has not confirmed a draft.${storeNote}`;
}

async function presentTicket(ticket, { pickerPageUrl = '', matchCount } = {}) {
  const total = Number.isFinite(matchCount)
    ? matchCount
    : await CatalogProduct.countDocuments(pickerMongoFilter(ticket.categories, undefined, ticket.categoryMatch));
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

export async function prepareCollectionProductPicker({
  tenantId, actorUserId, input, swagWorkflowId, categoryIds, preserveLegacyAccessories = false,
}) {
  await ensureIndexes();
  const actor = await loadMcpActor({ tenantId, actorUserId });
  assertAdmin(actor);
  const parsed = prepareInputSchema.safeParse(input || {});
  if (!parsed.success) throw invalid('Choose one or more catalog categories');
  const index = indexSwagCategories((await listCatalogCategories()).categories);
  const exactIds = categoryIds || parsed.data.categoryIds;
  const { selected, legacy, ambiguous, unknown } = resolveSwagCategories(index, exactIds || parsed.data.categories,
    { allowLegacyNames: !exactIds, preserveLegacyAccessories });
  if (ambiguous.length) throw invalid('More than one catalog category matches. Choose its full category path.');
  if (unknown.length) throw invalid('One or more selected catalog categories are no longer available.');
  const categories = normalizeCategories([...selected.map(item => item.label), ...legacy]);
  const categoryMatch = swagCategoryMatch(index, selected, legacy);
  let shop = null;
  if (parsed.data.shopId || parsed.data.shopName) {
    shop = await resolveShop(tenantId, { shopId: parsed.data.shopId, shopName: parsed.data.shopName });
  }
  const matchCount = await CatalogProduct.countDocuments(pickerMongoFilter(categories, undefined, categoryMatch));
  const ticketId = randomBytes(16).toString('hex');
  const token = randomBytes(24).toString('base64url');
  const ticket = await McpCollectionPickerTicket.create({
    tenantId,
    ticketId,
    tokenHash: sha256(token),
    userId: actorUserId,
    swagWorkflowId,
    categories,
    categoryMatch,
    collectionName: parsed.data.name || '',
    shopId: shop?._id || null,
    shopName: shop?.name || '',
    deferShop: Boolean(parsed.data.deferShop) && !shop,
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
  const matchCount = await CatalogProduct.countDocuments(pickerMongoFilter(ticket.categories, undefined, ticket.categoryMatch));
  return {
    ticketId: ticket.ticketId,
    status: ticket.status,
    matchCount,
    categories: ticket.categories,
    collectionName: ticket.collectionName || '',
    shopId: ticket.shopId ? String(ticket.shopId) : '',
    shopName: ticket.shopName || '',
    shopLocked: Boolean(ticket.shopId),
    deferShop: Boolean(ticket.deferShop) && !ticket.shopId,
    shops: await shopsForTicket(ticket),
    productLimit: COLLECTION_DRAFT_PRODUCT_LIMIT,
    published: false,
    collectionId: ticket.collectionId ? String(ticket.collectionId) : '',
  };
}

async function listProductsForTicket(ticket, page, query) {
  const { page: current, limit, skip } = getPagination(
    { page, limit: PAGE_LIMIT },
    { defaultLimit: PAGE_LIMIT, maxLimit: PAGE_LIMIT },
  );
  const filter = pickerMongoFilter(ticket.categories, query, ticket.categoryMatch);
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

export async function listPickerProducts({ ticketId, token, page }) {
  const ticket = await loadTicket(ticketId, token);
  return listProductsForTicket(ticket, page);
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
    ...pickerMongoFilter(ticket.categories, undefined, ticket.categoryMatch),
    _id: { $in: unique },
  }).select('_id').lean();
  if (allowed.length !== unique.length) {
    throw new ApiError(422, 'A selected product is not in these categories', 'PRODUCT_NOT_IN_PICKER');
  }
  return unique;
}

export async function preparePickerSelection({ ticketId, token, input }) {
  const ticket = await loadTicket(ticketId, token);
  return stageSelection(ticket, input);
}

function requirePickerWorkflow(ticket, workflow) {
  if (String(ticket.swagWorkflowId || '') !== String(workflow?._id || '')) {
    throw new ApiError(409, 'Use the active Swag Collection card for this picker.', 'WORKFLOW_STEP');
  }
}

async function stageSelection(ticket, input, workflow) {
  requirePickerWorkflow(ticket, workflow);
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
  const deferred = Boolean(ticket.deferShop) && !shopId && !ticket.shopName;
  if (!deferred && !shopId && !ticket.shopName) throw invalid('Choose a store');
  const draftInput = deferred
    ? { name, catalogProductIds }
    : {
      name,
      catalogProductIds,
      ...(shopId ? { shopId } : { shopName: ticket.shopName }),
    };
  const prepared = deferred
    ? await prepareUnassignedCollectionDraft({
      tenantId: ticket.tenantId,
      actorUserId: ticket.userId,
      input: draftInput,
      managedDraftId: workflow?.conversation.draftId,
    })
    : await prepareCollectionDraft({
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
  if (workflow) {
    const revision = workflow.conversation.cards.at(-1).revision;
    const updated = await McpCollectionPickerTicket.updateOne({
      _id: ticket._id, tenantId: ticket.tenantId, swagWorkflowId: workflow._id,
      expiresAt: { $gt: new Date() }, status: { $in: ['pending', 'ready'] },
      $or: [{ swagStageRevision: { $exists: false } }, { swagStageRevision: { $lt: revision } }],
    }, { $set: {
      status: 'ready', collectionName: name, selectedProductIds: catalogProductIds, draftPayload: draftInput,
      confirmationId: prepared.confirmationId, idempotencyKey: ticket.idempotencyKey, swagStageRevision: revision,
    } });
    if (!updated.matchedCount && !await McpCollectionPickerTicket.exists({
      _id: ticket._id, tenantId: ticket.tenantId, swagWorkflowId: workflow._id,
      status: 'ready', swagStageRevision: revision, expiresAt: { $gt: new Date() },
    })) throw new ApiError(409, 'This product selection is no longer current.', 'STALE_CARD');
  } else {
    ticket.markModified('draftPayload');
    await ticket.save();
  }
  return {
    status: 'ready',
    published: false,
    preview: {
      name,
      shopId: prepared.preview.shopId || '',
      shopName: shop?.name || ticket.shopName || '',
      products: await productsByIds(catalogProductIds),
    },
  };
}

export async function confirmPickerSelection({ ticketId, token }) {
  const ticket = await loadTicket(ticketId, token);
  return finishPickerSelection(ticket);
}

async function finishPickerSelection(ticket, workflow) {
  requirePickerWorkflow(ticket, workflow);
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
  const deferred = Boolean(ticket.deferShop) && !ticket.draftPayload.shopId && !ticket.draftPayload.shopName;
  const executeDraft = deferred ? executeUnassignedCollectionDraft : executeCollectionDraft;
  const saved = await executeDraft({
    tenantId: ticket.tenantId,
    actorUserId: ticket.userId,
    input: ticket.draftPayload,
    confirmationId: ticket.confirmationId,
    idempotencyKey: ticket.idempotencyKey,
    managedDraftId: workflow?.conversation.draftId,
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
    preserveLegacyAccessories: true,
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

async function pickerPageForTicket(ticket, page, query) {
  const listed = await listProductsForTicket(ticket, page, query);
  return {
    ...listed,
    shops: await shopsForTicket(ticket),
    shopLocked: Boolean(ticket.shopId),
    shopDeferred: Boolean(ticket.deferShop) && !ticket.shopId,
    productLimit: COLLECTION_DRAFT_PRODUCT_LIMIT,
    collectionName: ticket.collectionName || '',
    shopId: ticket.shopId ? String(ticket.shopId) : '',
    shopName: ticket.shopName || '',
    status: ticket.status,
    ...(ticket.swagWorkflowId && page === 1 && { selectedProducts: await productsByIds(ticket.selectedProductIds) }),
  };
}

export async function listPickerProductsForCaller(ctx, args) {
  const caller = requireCaller(ctx);
  const parsed = collectionPickerListInputSchema.safeParse(args || {});
  if (!parsed.success) throw invalid('Product picker id is not valid');
  const ticket = await loadOwnedTicket(caller, parsed.data.ticketId);
  return pickerPageForTicket(ticket, parsed.data.page || 1);
}

export async function stagePickerSelectionForCaller(ctx, args) {
  const caller = requireCaller(ctx);
  const parsed = collectionPickerStageInputSchema.safeParse(args || {});
  if (!parsed.success) throw invalid('Choose a collection name, a store, and at least one product');
  const ticket = await loadOwnedTicket(caller, parsed.data.ticketId);
  return stageSelection(ticket, {
    catalogProductIds: parsed.data.catalogProductIds,
    name: parsed.data.name,
    shopId: parsed.data.shopId,
  });
}

export async function confirmPickerDraftForCaller(ctx, args) {
  const caller = requireCaller(ctx);
  const parsed = collectionPickerConfirmInputSchema.safeParse(args || {});
  if (!parsed.success) throw invalid('Product picker id is not valid');
  const ticket = await loadOwnedTicket(caller, parsed.data.ticketId);
  return finishPickerSelection(ticket);
}

export async function requireSavedSwagPickerForCaller(ctx, args) {
  const caller = requireCaller(ctx);
  const ticket = await loadOwnedTicket(caller, args.ticketId);
  requirePickerWorkflow(ticket);
  if (!ticket.deferShop || ticket.status !== 'consumed' || !ticket.collectionId) {
    throw new ApiError(409, 'Confirm the swag product selection before uploading artwork.', 'WORKFLOW_STEP');
  }
  const draft = await Collection.exists({ _id: ticket.collectionId, tenantId: ticket.tenantId, status: 'draft' });
  if (!draft) throw new ApiError(409, 'The saved swag draft is no longer available.', 'WORKFLOW_STEP');
  return String(ticket.collectionId);
}

export async function actOnSwagPicker(workflow, action, input) {
  const ticket = await loadOwnedTicket({ tenantId: workflow.tenantId, user: { userId: workflow.userId } }, workflow.pickerTicketId);
  requirePickerWorkflow(ticket, workflow);
  if (action === 'listProducts') return pickerPageForTicket(ticket, input.page || 1, input.query);
  if (action === 'stageSelection') return stageSelection(ticket, { catalogProductIds: input.catalogProductIds }, workflow);
  return finishPickerSelection(ticket, workflow);
}

export async function pickerAppMetaForCaller(ctx, output) {
  const caller = requireCaller(ctx);
  const ticket = await loadOwnedTicket(caller, output?.ticketId);
  const page = await pickerPageForTicket(ticket, 1);
  return {
    products: page.items,
    pagination: page.pagination,
    shops: page.shops,
    shopLocked: page.shopLocked,
    shopDeferred: page.shopDeferred,
    productLimit: page.productLimit,
    collectionName: page.collectionName,
    shopId: page.shopId,
    shopName: page.shopName,
    pickerPageUrl: output?.pickerPageUrl || '',
  };
}

export function collectionPickerToolResult(output, { cardVisible = false, picker = null } = {}) {
  const structuredContent = cardVisible
    ? (({ pickerPageUrl, ...rest }) => rest)(output)
    : output;
  const result = {
    content: [{ type: 'text', text: collectionPickerText(output, { cardVisible }) }],
    structuredContent,
  };
  if (picker) result._meta = { picker };
  return result;
}

export function collectionPickerListText(output) {
  const pagination = output?.pagination || {};
  const shown = Array.isArray(output?.items) ? output.items.length : 0;
  return `Picker page ${pagination.page || 1} of ${pagination.totalPages || 1}: ${shown} products. The in-chat picker shows them. Do not list products.`;
}

export function collectionPickerStageText(output) {
  const count = output?.preview?.products?.length || 0;
  return `Reviewing ${count} products for ${output?.preview?.name || 'the collection'}. Not published until confirmed.`;
}

export function collectionPickerConfirmText(output) {
  return `Draft collection ${output?.name || ''} saved with ${output?.productCount || 0} products. It is not published.`;
}

export function collectionPickerText(output, options = {}) {
  const cardVisible = Boolean(options && typeof options === 'object' && options.cardVisible);
  if (cardVisible) {
    return [
      `ShelfMerch product picker is open in this chat. ${output.matchCount} matching products.`,
      'The picker shows each catalog image, name, category, and price.',
      'The user selects products in the picker. Do not list the products, do not ask for product ids, and do not send the user to another page.',
      'Confirming in the picker saves a draft and does not publish it.',
    ].join('\n');
  }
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
