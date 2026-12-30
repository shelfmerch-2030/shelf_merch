import { z } from 'zod';
import { ApiError, ForbiddenError, NotFoundError } from '../../utils/errors.js';
import { rolesForTenantArea } from '../../middleware/tenantAccess.middleware.js';
import { writeAudit } from '../../services/audit.service.js';
import { Collection } from '../collections/collection.model.js';
import { collectionsForShopFilter } from '../collections/collectionQueries.js';
import { Shop } from '../shops/shop.model.js';
import { listingKey } from '../shops/listingKeys.js';
import { filterValidListingKeys, replaceReviewedListingKeys } from '../shops/shopCatalogSync.js';
import { employeeReaderFromContext } from './employeesRead.js';
import { executeMcpWrite, prepareMcpWrite } from './mcpWriteSafety.js';

const WRITE_ROLES = new Set(rolesForTenantArea('shops', 'write'));
const STALE_PREVIEW_MESSAGE = 'The store changed since your preview. Review the updated selection and confirm again.';

const listingKeysSchema = z.array(z.string().trim().min(1).max(80)).max(500);

const catalogSchema = z.object({
  shopId: z.string().trim().regex(/^[a-fA-F0-9]{24}$/),
  activeListingKeys: listingKeysSchema,
  featuredListingKeys: listingKeysSchema,
}).strict();

export const SHOPS_PREPARE_CATALOG_DESCRIPTION = [
  'Preview which products a company store will show, hide, or feature on its storefront.',
  'Company admins only. Use shops_get first — it returns activeListingKeys, featuredListingKeys, and availableListings (listingKey + productName) from ready collections.',
  'To show an existing collection product (for example ActiveDry Polo), copy its listingKey from availableListings into activeListingKeys and keep other shown keys unless the user asked to hide them.',
  'Featured products must also appear in activeListingKeys. Unknown keys are rejected.',
  'This does not create collections or pull products from the master catalog into a new collection — only visibility of ready-collection listings.',
  'Nothing is saved until confirmation. Saving requires shops_execute_catalog_update via the Confirm button.',
].join(' ');

export const SHOPS_EXECUTE_CATALOG_DESCRIPTION = [
  'After explicit confirmation, replace the store product visibility from shops_prepare_catalog_update.',
  'Requires the confirmation id and an idempotency key.',
  'Fully replaces activeListingKeys, featuredListingKeys, and synced legacy product ids; any currently shown or featured product omitted from the supplied lists is immediately hidden or unfeatured (an empty list hides all products).',
  'Collections and underlying products are not deleted, but this tool does not save a previous snapshot or provide automatic undo.',
  'Rechecks the caller, the store, and that every listing is still eligible.',
  'A repeated key returns the original result. A newer store change invalidates the preview.',
].join(' ');

const listingSummarySchema = z.object({
  listingKey: z.string(),
  productName: z.string(),
  collectionName: z.string(),
});

export const shopsPrepareCatalogInputSchema = catalogSchema;
export const shopsExecuteCatalogInputSchema = catalogSchema.extend({
  confirmationId: z.string().trim().min(20).max(200),
  idempotencyKey: z.string().trim().min(8).max(200),
});
export const shopsPrepareCatalogOutputSchema = z.object({
  confirmationId: z.string(),
  expiresAt: z.string(),
  preview: z.object({
    shopId: z.string(),
    version: z.string(),
    shown: z.array(listingSummarySchema),
    hidden: z.array(listingSummarySchema),
    featured: z.array(listingSummarySchema),
  }),
});
export const shopsExecuteCatalogOutputSchema = z.object({
  id: z.string(),
  activeListingKeys: z.array(z.string()),
  featuredListingKeys: z.array(z.string()),
});

function invalidDetails() {
  return new ApiError(400, 'Store listing details are not valid', 'VALIDATION');
}

function businessInput(input) {
  if (!input || typeof input !== 'object') return {};
  const { confirmationId: _confirmationId, idempotencyKey: _idempotencyKey, ...rest } = input;
  return rest;
}

function parseCatalog(input) {
  const parsed = catalogSchema.safeParse(businessInput(input));
  if (!parsed.success) throw invalidDetails();
  if (new Set(parsed.data.activeListingKeys).size !== parsed.data.activeListingKeys.length) throw invalidDetails();
  if (new Set(parsed.data.featuredListingKeys).size !== parsed.data.featuredListingKeys.length) throw invalidDetails();
  return parsed.data;
}

function assertShopWriter(actor) {
  if (!WRITE_ROLES.has(actor?.user?.role)) {
    throw new ForbiddenError('Store product changes require a company admin');
  }
}

function assertFeaturedSubset(activeListingKeys, featuredListingKeys) {
  const active = new Set(activeListingKeys);
  if (featuredListingKeys.some((key) => !active.has(key))) {
    throw new ApiError(422, 'Featured products must also be shown on the store', 'FEATURED_NOT_ACTIVE');
  }
}

async function loadShop(tenantId, shopId) {
  const shop = await Shop.findOne({ _id: shopId, tenantId });
  if (!shop) throw new NotFoundError('Store not found');
  return shop;
}

/** Ready collection listings eligible for store show/hide (shared with shops_get). */
export async function listReadyShopListings(shopId, tenantId) {
  const collections = await Collection.find({
    tenantId,
    status: 'ready',
    ...collectionsForShopFilter(shopId),
  }).select('name productRefs.catalogProductId productRefs.name');
  const listings = new Map();
  for (const collection of collections) {
    for (const ref of collection.productRefs || []) {
      if (!ref.catalogProductId) continue;
      const key = listingKey(collection._id, ref.catalogProductId);
      listings.set(key, {
        listingKey: key,
        productName: ref.name || '',
        collectionName: collection.name,
      });
    }
  }
  return listings;
}

async function readyListings(shopId, tenantId) {
  return listReadyShopListings(shopId, tenantId);
}

async function assertEligible(shopId, tenantId, keys) {
  if (!keys.length) return new Map();
  const listings = await readyListings(shopId, tenantId);
  const accepted = await filterValidListingKeys(shopId, tenantId, keys);
  const acceptedSet = new Set(accepted);
  if (
    accepted.length !== keys.length
    || keys.some((key) => !acceptedSet.has(key) || !listings.has(key))
  ) {
    throw new ApiError(422, 'A listing key is not available on this store', 'LISTING_KEY_INVALID');
  }
  return listings;
}

function describeListing(listings, key) {
  return listings.get(key) || { listingKey: key, productName: '', collectionName: '' };
}

function shopVersion(shop) {
  return {
    shopId: String(shop._id),
    version: shop.__v ?? null,
    status: shop.status,
    activeListingKeys: (shop.activeListingKeys || []).map(String),
    featuredListingKeys: (shop.featuredListingKeys || []).map(String),
    updatedAt: new Date(shop.updatedAt).toISOString(),
  };
}

function sameList(left, right) {
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

function safeResult(shop) {
  return {
    id: String(shop._id),
    activeListingKeys: (shop.activeListingKeys || []).map(String),
    featuredListingKeys: (shop.featuredListingKeys || []).map(String),
  };
}

async function applyVisibility(actor, requested, revision) {
  assertFeaturedSubset(requested.activeListingKeys, requested.featuredListingKeys);
  await assertEligible(revision.shopId, actor.tenant._id, requested.activeListingKeys);
  const shop = await replaceReviewedListingKeys(actor.tenant._id, revision, requested);
  if (!shop) throw new ApiError(409, STALE_PREVIEW_MESSAGE, 'CONFIRMATION_STALE');
  await writeAudit({
    tenantId: actor.tenant._id,
    req: { tenantId: actor.tenant._id, user: { userId: actor.user.userId, role: actor.user.role } },
    action: 'shop.catalog_visibility',
    entityType: 'Shop',
    entityId: shop._id,
    after: { activeCount: shop.activeListingKeys.length, featuredCount: shop.featuredListingKeys.length },
  });
  return safeResult(shop);
}

export async function prepareShopCatalogUpdate({ tenantId, actorUserId, input, now }) {
  const requested = parseCatalog(input);
  const planned = {};
  const prepared = await prepareMcpWrite({
    tenantId,
    actorUserId,
    operation: 'shops.catalog_update',
    payload: requested,
    now,
    authorize: async (actor) => {
      assertShopWriter(actor);
      assertFeaturedSubset(requested.activeListingKeys, requested.featuredListingKeys);
      planned.shop = await loadShop(tenantId, requested.shopId);
      planned.listings = await assertEligible(planned.shop._id, tenantId, requested.activeListingKeys);
    },
    validate: async () => requested,
    resourceState: async () => shopVersion(planned.shop),
    summary: async () => ({
      action: 'preview',
      shopId: requested.shopId,
      activeCount: requested.activeListingKeys.length,
      featuredCount: requested.featuredListingKeys.length,
    }),
  });
  const next = new Set(requested.activeListingKeys);
  return {
    confirmationId: prepared.confirmationId,
    expiresAt: prepared.expiresAt,
    preview: {
      shopId: String(planned.shop._id),
      version: new Date(planned.shop.updatedAt).toISOString(),
      shown: requested.activeListingKeys.map((key) => describeListing(planned.listings, key)),
      hidden: (planned.shop.activeListingKeys || [])
        .map(String)
        .filter((key) => !next.has(key))
        .map((key) => describeListing(planned.listings, key)),
      featured: requested.featuredListingKeys.map((key) => describeListing(planned.listings, key)),
    },
  };
}

export async function executeShopCatalogUpdate({
  tenantId,
  actorUserId,
  input,
  confirmationId,
  idempotencyKey,
  now,
}) {
  const requested = parseCatalog(input);
  let reviewedRevision;
  return executeMcpWrite({
    tenantId,
    actorUserId,
    operation: 'shops.catalog_update',
    payload: requested,
    confirmationId,
    idempotencyKey,
    now,
    authorize: async (actor) => {
      assertShopWriter(actor);
      assertFeaturedSubset(requested.activeListingKeys, requested.featuredListingKeys);
      const shop = await loadShop(tenantId, requested.shopId);
      await assertEligible(shop._id, tenantId, requested.activeListingKeys);
    },
    validate: async () => requested,
    // Use the same snapshot for the confirmation hash and the conditional write.
    resourceState: async () => (reviewedRevision ??= shopVersion(await loadShop(tenantId, requested.shopId))),
    reconcile: async () => {
      const shop = await Shop.findOne({ _id: requested.shopId, tenantId });
      if (!shop) return { outcome: 'uncertain' };
      const result = safeResult(shop);
      if (
        sameList(result.activeListingKeys, requested.activeListingKeys)
        && sameList(result.featuredListingKeys, requested.featuredListingKeys)
      ) {
        return { outcome: 'completed', result };
      }
      return { outcome: 'absent' };
    },
    execute: async (actor) => applyVisibility(actor, requested, reviewedRevision),
  });
}

function requireCaller(ctx) {
  const caller = employeeReaderFromContext(ctx);
  if (!caller.tenantId || !caller.user.userId) {
    throw new ForbiddenError('Stores are not available for this account');
  }
  return caller;
}

export async function prepareShopCatalogUpdateForCaller(ctx, args) {
  const caller = requireCaller(ctx);
  return prepareShopCatalogUpdate({
    tenantId: caller.tenantId,
    actorUserId: caller.user.userId,
    input: args,
  });
}

export async function executeShopCatalogUpdateForCaller(ctx, args) {
  const caller = requireCaller(ctx);
  return executeShopCatalogUpdate({
    tenantId: caller.tenantId,
    actorUserId: caller.user.userId,
    input: args,
    confirmationId: args?.confirmationId,
    idempotencyKey: args?.idempotencyKey,
  });
}

export function shopCatalogText(output, heading) {
  const preview = output.preview;
  if (!preview) {
    return [
      heading,
      `${output.activeListingKeys?.length || 0} shown, ${output.featuredListingKeys?.length || 0} featured`,
    ].join('\n');
  }
  const lines = [
    heading,
    `Show: ${preview.shown.map((item) => item.productName || item.listingKey).join(', ') || 'none'}`,
    `Hide: ${preview.hidden.map((item) => item.productName || item.listingKey).join(', ') || 'none'}`,
    `Feature: ${preview.featured.map((item) => item.productName || item.listingKey).join(', ') || 'none'}`,
  ];
  if (output.confirmationId) lines.push('Confirm this preview before it expires.');
  return lines.join('\n');
}

const WRITE_ERRORS = {
  FORBIDDEN: 'You cannot change store products.',
  NOT_FOUND: 'Store not found.',
  VALIDATION: 'Store listing details are not valid.',
  LISTING_KEY_INVALID: 'A listing key is not available on this store.',
  FEATURED_NOT_ACTIVE: 'Featured products must also be shown on the store.',
  CONFIRMATION_STALE: STALE_PREVIEW_MESSAGE,
  CONFIRMATION_EXPIRED: 'This confirmation has expired. Prepare the change again.',
  CONFIRMATION_REUSED: 'This confirmation was already used.',
  CONFIRMATION_INVALID: 'This confirmation is not valid.',
  CONFIRMATION_MISMATCH: 'This confirmation does not match the requested change.',
  IDEMPOTENCY_PAYLOAD_MISMATCH: 'This idempotency key was used for a different change.',
  IDEMPOTENT_REPLAY_IN_FLIGHT: 'This store change is already in progress.',
  ACTOR_INACTIVE: 'This account cannot change stores.',
  TENANT_INACTIVE: 'This workspace cannot change stores.',
};

export function shopCatalogError(error, fallback) {
  return WRITE_ERRORS[error?.code] || fallback;
}
