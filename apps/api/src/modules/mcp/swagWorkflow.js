import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { ApiError, ForbiddenError } from '../../utils/errors.js';
import { rolesForTenantArea } from '../../middleware/tenantAccess.middleware.js';
import { objectId } from '../users/users.validation.js';
import { Shop } from '../shops/shop.model.js';
import { Collection } from '../collections/collection.model.js';
import { employeeReaderFromContext } from './employeesRead.js';
import { loadMcpActor } from './mcpWriteSafety.js';
import { listCatalogCategories } from './catalogRead.js';
import { listShops } from './shopsRead.js';
import { catalogSiteOrigin } from './catalogProductCard.js';
import { McpCollectionPickerTicket } from './mcpCollectionPickerTicket.model.js';
import { McpShopAssetTicket } from './mcpShopAssetTicket.model.js';
import { McpSwagWorkflow } from './mcpSwagWorkflow.model.js';
import { getProductDesignOptions } from './productDesignOptions.js';
import {
  executeProductArtworkDesign,
  prepareProductArtworkDesign,
} from './productArtworkWrite.js';
import {
  executeCollectionPublish,
  prepareCollectionPublish,
  resolveShop,
} from './shopsCollectionWrite.js';

const ROLES = new Set(rolesForTenantArea('shops', 'write'));
const STEPS = ['name', 'categories', 'products', 'artwork', 'customize', 'review', 'store', 'publish', 'done'];
const publishOpen = new Set();

const placementSchema = z.object({
  centerXPercent: z.number().finite(),
  centerYPercent: z.number().finite(),
  widthPercent: z.number().finite(),
  rotationDeg: z.number().finite().min(-180).max(180).optional(),
}).strict();

const designOverrideSchema = z.object({
  catalogProductId: objectId,
  decorationArea: z.string().trim().min(1).max(80).optional(),
  placement: placementSchema.optional(),
  variant: z.object({
    sku: z.string().trim().min(1).max(80).optional(),
    color: z.string().trim().min(1).max(80).optional(),
    size: z.string().trim().min(1).max(40).optional(),
  }).strict().optional(),
}).strict();

export const swagWorkflowGetInputSchema = z.object({}).strict();

export const swagWorkflowContinueInputSchema = z.object({
  collectionId: objectId.optional(),
  name: z.string().trim().min(1).max(160).optional(),
  categories: z.array(z.string().trim().min(1).max(80)).min(1).max(8).optional(),
  artworkTicketId: z.string().trim().min(8).max(80).optional(),
  reviewed: z.boolean().optional(),
  shopId: objectId.optional(),
  shopName: z.string().trim().min(1).max(80).optional(),
  confirmShopId: objectId.optional(),
  confirmPublish: z.boolean().optional(),
  designs: z.array(designOverrideSchema).max(50).optional(),
}).strict();

const productOutSchema = z.object({
  catalogProductId: z.string(),
  name: z.string(),
  mockupUrl: z.string(),
  designed: z.boolean(),
});

export const swagWorkflowOutputSchema = z.object({
  step: z.enum(STEPS),
  nextInstruction: z.string(),
  known: z.object({
    name: z.string(),
    categories: z.array(z.string()),
    productCount: z.number().int(),
    artworkReady: z.boolean(),
    storeId: z.string(),
    storeName: z.string(),
  }),
  missing: z.array(z.string()),
  lastError: z.string(),
  published: z.boolean(),
  collectionId: z.string(),
  artworkTicketId: z.string(),
  catalogCategories: z.array(z.object({ id: z.string(), name: z.string() })),
  pickerInput: z.object({
    name: z.string(),
    categories: z.array(z.string()),
    deferShop: z.literal(true),
  }).nullable(),
  products: z.array(productOutSchema),
  stores: z.array(z.object({
    id: z.string(),
    name: z.string(),
    status: z.string(),
  })),
});

export const SWAG_WORKFLOW_GET_DESCRIPTION = [
  'Read the ChatGPT swag collection workflow for this signed-in company admin.',
  'Progress is stored for the account, so a new ChatGPT conversation resumes at step. Do not start over.',
  'This call rechecks a ready product artwork ticket for this account. When artworkReady is true, do not ask for another upload.',
  'Follow step and nextInstruction. Do not skip a step or publish early.',
  'Do not ask again for any field listed in known.',
  'If ShelfMerch tools cannot be called in this chat, say the ShelfMerch connection is not active here and that the user should enable ShelfMerch and sign in again. Do not say the artwork failed.',
  'The collection stays an unpublished draft until step is publish and the user confirms.',
].join(' ');

export const SWAG_WORKFLOW_CONTINUE_DESCRIPTION = [
  'Continue the saved swag collection. Keep user-facing replies to one or two sentences and omit ticket IDs and tool names.',
  'A new ChatGPT conversation uses the same saved progress for this account. Recheck it instead of starting over.',
  'A ready artwork ticket is kept. Do not ask the user to upload again when one is already ready.',
  'Send only the detail the current step asks for. Fields for later steps are ignored.',
  'Do not set confirmPublish until step is publish and the user has explicitly confirmed the store.',
  'A failed step stays on that step. Call this again to resume. Do not start over.',
  'If ShelfMerch tools cannot be called in this chat, say the ShelfMerch connection is not active here and that the user should enable ShelfMerch and sign in again. Do not say the artwork failed.',
  'Company admins only.',
].join(' ');

const INSTRUCTIONS = {
  name: 'Ask for the swag collection name. Then call collections_continue_swag_workflow with that name. Do not ask for categories, products, artwork, or a store.',
  categories: 'Show the catalog categories in this result. After the user selects one or more, call collections_continue_swag_workflow with categories. Do not ask for the collection name again.',
  products: 'Call collections_prepare_product_picker with pickerInput. The picker opens in this chat. Do not ask for product ids or a store. After the user confirms the draft, call collections_continue_swag_workflow.',
  artwork: 'Use the upload card. Only open one if no existing upload is pending. When the user says they uploaded, call collections_continue_swag_workflow without asking them to check the ticket.',
  customize: 'Call collections_continue_swag_workflow to apply the uploaded artwork to every selected product that does not yet have a mockup. Do not publish.',
  review: 'Show each saved mockup as an image and ask which store should receive the collection. Pass reviewed true and the selected shopId together.',
  store: 'Show the stores in this result and ask which store should receive the collection. Call collections_continue_swag_workflow with that shopId. Do not publish yet.',
  publish: 'Ask the user to confirm publication to the store named in known. After confirmation pass confirmPublish true and known.storeId as confirmShopId.',
  done: 'The collection is published. Do not publish it again.',
};

let indexesReady;
function ensureIndexes() {
  indexesReady ??= McpSwagWorkflow.syncIndexes();
  return indexesReady;
}

function invalid(message = 'Swag collection details are not valid') {
  return new ApiError(400, message, 'VALIDATION');
}

function normalize(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function sameSet(left, right) {
  const a = [...new Set((left || []).map(normalize).filter(Boolean))].sort();
  const b = [...new Set((right || []).map(normalize).filter(Boolean))].sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function assertAdmin(actor) {
  if (!ROLES.has(actor?.user?.role)) throw new ForbiddenError('Swag collections require a company admin');
}

function requireCaller(ctx) {
  const caller = employeeReaderFromContext(ctx);
  if (!caller.tenantId || !caller.user?.userId) {
    throw new ForbiddenError('Swag collections are not available for this account');
  }
  return caller;
}

function refDesigned(ref) {
  return Boolean(String(ref?.mockupUrl || '').trim());
}

function deriveStep(row, collection) {
  if (!row || row.status === 'published') return row?.status === 'published' ? 'done' : 'name';
  if (!String(row.name || '').trim()) return 'name';
  if (!row.categories?.length) return 'categories';
  if (!row.collectionId) return 'products';
  if (!row.artworkTicketId) return 'artwork';
  const refs = collection?.productRefs || [];
  if (!refs.length || refs.some((ref) => !refDesigned(ref))) return 'customize';
  if (!row.reviewed) return 'review';
  if (!row.destinationShopId) return 'store';
  return 'publish';
}

function flattenCategories(nodes, out = []) {
  for (const node of nodes || []) {
    if (node?.name) out.push({ id: String(node.id || ''), name: node.name });
    flattenCategories(node.children, out);
  }
  return out;
}

function instructionFor(step, row) {
  const pendingTicketId = row?.$locals?.pendingArtworkTicketId || '';
  if (step === 'artwork' && pendingTicketId) {
    return 'The existing upload is still pending. Ask the user to finish uploading in the card. Keep the reply to one sentence and do not say the artwork failed.';
  }
  return INSTRUCTIONS[step];
}

function missingFor(step, collection) {
  if (step === 'name') return ['name'];
  if (step === 'categories') return ['categories'];
  if (step === 'products') return ['products'];
  if (step === 'artwork') return ['artworkTicketId'];
  if (step === 'customize') {
    return (collection?.productRefs || [])
      .filter((ref) => !refDesigned(ref))
      .map((ref) => String(ref.catalogProductId));
  }
  if (step === 'review') return ['reviewed'];
  if (step === 'store') return ['shopId'];
  if (step === 'publish') return ['confirmPublish'];
  return [];
}

function presentProducts(collection) {
  return (collection?.productRefs || []).map((ref) => ({
    catalogProductId: String(ref.catalogProductId || ''),
    name: ref.name || '',
    mockupUrl: ref.mockupUrl?.startsWith('/uploads/')
      ? new URL(ref.mockupUrl, catalogSiteOrigin()).href
      : ref.mockupUrl || '',
    designed: refDesigned(ref),
  }));
}

async function loadCollection(row) {
  if (!row?.collectionId) return null;
  return Collection.findOne({ _id: row.collectionId, tenantId: row.tenantId });
}

async function present(row) {
  const collection = await loadCollection(row);
  const step = deriveStep(row, collection);
  const destination = row?.destinationShopId
    ? await Shop.findOne({ _id: row.destinationShopId, tenantId: row.tenantId }).select('name').lean()
    : null;
  let catalogCategories = [];
  if (step === 'categories') {
    const listed = await listCatalogCategories();
    catalogCategories = flattenCategories(listed.categories);
  }
  let stores = [];
  if (['review', 'store', 'publish'].includes(step) && row) {
    const listed = await listShops({ tenantId: row.tenantId, actorUserId: row.userId, input: {} });
    stores = (listed.shops || []).map((shop) => ({
      id: shop.id,
      name: shop.name || '',
      status: shop.status || '',
    }));
  }
  return {
    step,
    nextInstruction: instructionFor(step, row),
    known: {
      name: row?.name || '',
      categories: row?.categories || [],
      productCount: collection?.productRefs?.length || 0,
      artworkReady: Boolean(row?.artworkTicketId),
      storeId: destination ? String(destination._id) : '',
      storeName: destination?.name || '',
    },
    missing: missingFor(step, collection),
    lastError: row?.lastError || '',
    published: row?.status === 'published',
    collectionId: row?.collectionId ? String(row.collectionId) : '',
    artworkTicketId: row?.artworkTicketId || '',
    catalogCategories,
    pickerInput: step === 'products' && row
      ? { name: row.name, categories: row.categories || [], deferShop: true }
      : null,
    products: presentProducts(collection),
    stores,
  };
}

async function acceptCategories(row, categories) {
  const listed = await listCatalogCategories();
  const catalog = flattenCategories(listed.categories);
  const canonical = [];
  const unknown = [];
  const seen = new Set();
  for (const value of categories) {
    const match = catalog.find((category) => normalize(category.name) === normalize(value));
    if (!match) {
      unknown.push(String(value).trim());
      continue;
    }
    const key = normalize(match.name);
    if (seen.has(key)) continue;
    seen.add(key);
    canonical.push(match.name);
  }
  if (unknown.length || !canonical.length) {
    row.lastError = unknown.length
      ? `Choose categories from the ShelfMerch catalog. These were not found: ${unknown.join(', ')}.`
      : 'Choose categories from the ShelfMerch catalog.';
    return;
  }
  row.categories = canonical;
  row.lastError = '';
}

async function syncProducts(row) {
  const tickets = await McpCollectionPickerTicket.find({
    tenantId: row.tenantId,
    userId: row.userId,
    deferShop: true,
    createdAt: { $gte: row.createdAt },
  }).sort({ createdAt: -1 }).limit(8);
  const ticket = tickets.find((item) => sameSet(item.categories, row.categories));
  if (!ticket) return;
  row.pickerTicketId = ticket.ticketId;
  if (ticket.status !== 'consumed' || !ticket.collectionId) return;
  const collection = await Collection.findOne({ _id: ticket.collectionId, tenantId: row.tenantId });
  if (!collection || collection.status !== 'draft') return;
  if (collection.shopId || (collection.shopIds || []).length) return;
  row.collectionId = collection._id;
  if (collection.name) row.name = collection.name;
  row.lastError = '';
}

function artworkUsable(ticket) {
  return Boolean(
    ticket
    && ticket.kind === 'product_artwork'
    && ticket.assetUrl
    && (ticket.status === 'ready' || ticket.status === 'consumed'),
  );
}

async function ownedArtwork(row, ticketId) {
  if (!ticketId) return null;
  return McpShopAssetTicket.findOne({
    tenantId: row.tenantId,
    userId: row.userId,
    ticketId,
    kind: 'product_artwork',
    draftCollectionId: { $in: [row.collectionId, null] },
  });
}

async function recheckArtwork(row, explicitId) {
  row.$locals = row.$locals || {};
  const previous = row.artworkTicketId || '';
  const stored = await ownedArtwork(row, previous);
  if (previous && !artworkUsable(stored)) row.artworkTicketId = '';
  const named = await ownedArtwork(row, explicitId);
  if (!row.artworkTicketId && artworkUsable(named)) row.artworkTicketId = named.ticketId;
  if (!row.artworkTicketId && !explicitId) {
    const ready = await McpShopAssetTicket.findOne({
      tenantId: row.tenantId,
      userId: row.userId,
      kind: 'product_artwork',
      draftCollectionId: { $in: [row.collectionId, null] },
      createdAt: { $gte: row.createdAt },
      status: { $in: ['ready', 'consumed'] },
      assetUrl: { $nin: ['', null] },
    }).sort({ updatedAt: -1 });
    if (artworkUsable(ready)) row.artworkTicketId = ready.ticketId;
  }
  if (row.artworkTicketId) {
    if (row.artworkTicketId !== previous) row.lastError = '';
    row.$locals.pendingArtworkTicketId = '';
    return;
  }
  const pending = await McpShopAssetTicket.findOne({
    tenantId: row.tenantId,
    userId: row.userId,
    kind: 'product_artwork',
    draftCollectionId: { $in: [row.collectionId, null] },
    createdAt: { $gte: row.createdAt },
    status: 'pending',
    expiresAt: { $gt: new Date() },
  }).sort({ updatedAt: -1 });
  row.$locals.pendingArtworkTicketId = pending?.ticketId || '';
  if (explicitId && !named) row.lastError = 'That artwork ticket was not found for this account.';
  else if (explicitId || pending) row.lastError = 'The artwork upload is not ready yet.';
}

async function resumeProgress(row, explicitId) {
  if (!row || row.status !== 'active') return;
  if (!row.collectionId) await syncProducts(row);
  const step = deriveStep(row, await loadCollection(row));
  if (step === 'artwork' || step === 'customize') await recheckArtwork(row, explicitId);
}

function chooseArea(options, override) {
  const areas = options?.decorationAreas || [];
  if (override?.decorationArea) {
    return areas.find((area) => area.key === override.decorationArea)
      || { key: override.decorationArea, defaultPlacement: override.placement };
  }
  if (options?.defaultDecorationArea) {
    const match = areas.find((area) => area.key === options.defaultDecorationArea);
    if (match) return match;
  }
  return areas.find((area) => area.rendererCompatible) || areas[0] || null;
}

function variantInput(variant) {
  if (!variant) return undefined;
  const row = {};
  if (variant.sku) row.sku = variant.sku;
  if (variant.color) row.color = variant.color;
  if (variant.size) row.size = variant.size;
  return Object.keys(row).length ? row : undefined;
}

async function applyDesigns(row, actorUserId, overrides) {
  const collection = await loadCollection(row);
  if (!collection) {
    row.lastError = 'The draft collection could not be found.';
    return;
  }
  const failures = [];
  for (const ref of collection.productRefs || []) {
    if (refDesigned(ref)) continue;
    const productId = String(ref.catalogProductId);
    const override = (overrides || []).find((item) => String(item.catalogProductId) === productId);
    const label = ref.name || productId;
    try {
      const options = await getProductDesignOptions(productId);
      const area = chooseArea(options, override);
      if (!area?.key || (!area.defaultPlacement && !override?.placement)) {
        failures.push(`${label} has no decoration area.`);
        continue;
      }
      const placement = override?.placement || area.defaultPlacement;
      const variant = variantInput(override?.variant) || variantInput(options.variants?.[0]);
      const input = {
        draftCollectionId: String(collection._id),
        name: row.name,
        catalogProductId: productId,
        artworkTicketId: row.artworkTicketId,
        decorationArea: area.key,
        placement,
        ...(variant ? { variant } : {}),
      };
      const preview = await prepareProductArtworkDesign({
        tenantId: row.tenantId,
        actorUserId,
        input,
      });
      await executeProductArtworkDesign({
        tenantId: row.tenantId,
        actorUserId,
        input,
        confirmationId: preview.confirmationId,
        idempotencyKey: randomBytes(16).toString('hex'),
      });
      const saved = await Collection.findOne({ _id: collection._id, tenantId: row.tenantId }).select('productRefs');
      const updated = (saved?.productRefs || []).find((item) => String(item.catalogProductId) === productId);
      if (!refDesigned(updated)) failures.push(`${label} did not receive a mockup.`);
    } catch {
      failures.push(`${label} could not be customized.`);
    }
  }
  row.lastError = failures.join(' ');
}

async function acceptStore(row, input) {
  if (!input.shopId && !input.shopName) return;
  try {
    const shop = await resolveShop(row.tenantId, { shopId: input.shopId, shopName: input.shopName });
    row.destinationShopId = shop._id;
    row.lastError = '';
  } catch (error) {
    row.lastError = error?.message || 'That store was not found.';
  }
}

export function openSwagWorkflowPublish(workflowId) {
  publishOpen.add(String(workflowId));
}

export function closeSwagWorkflowPublish(workflowId) {
  publishOpen.delete(String(workflowId));
}

export async function assertSwagWorkflowAllowsDraft({ tenantId, userId, name }) {
  const row = await McpSwagWorkflow.findOne({ tenantId, userId, status: 'active' });
  if (!row?.name || normalize(row.name) !== normalize(name) || row.collectionId) return;
  throw new ApiError(409, 'Choose products in the swag collection picker before saving this draft.', 'WORKFLOW_STEP');
}

export async function assertSwagWorkflowAllowsPublish({ tenantId, userId, collectionId, shopId }) {
  const row = await McpSwagWorkflow.findOne({ tenantId, userId, status: 'active' });
  if (!row) return;
  const collection = await Collection.findOne({ _id: collectionId, tenantId }).select('name');
  const ownsCollection = row.collectionId && String(row.collectionId) === String(collectionId);
  const ownsName = collection && normalize(row.name) === normalize(collection.name);
  if (!ownsCollection && !ownsName) return;
  if (!publishOpen.has(String(row._id))) {
    throw new ApiError(409, 'Confirm the store in the swag collection workflow before publishing.', 'WORKFLOW_STEP');
  }
  if (shopId && row.destinationShopId && String(row.destinationShopId) !== String(shopId)) {
    throw new ApiError(409, 'Publish this collection to the store chosen in the swag workflow.', 'WORKFLOW_STEP');
  }
}

async function publishWorkflow(row, actorUserId) {
  const input = {
    collectionId: String(row.collectionId),
    shopId: String(row.destinationShopId),
  };
  openSwagWorkflowPublish(row._id);
  try {
    const preview = await prepareCollectionPublish({
      tenantId: row.tenantId,
      actorUserId,
      input,
    });
    const published = await executeCollectionPublish({
      tenantId: row.tenantId,
      actorUserId,
      input,
      confirmationId: preview.confirmationId,
      idempotencyKey: randomBytes(16).toString('hex'),
    });
    const collection = await loadCollection(row);
    if (published.status !== 'ready' || published.shopId !== input.shopId || published.id !== input.collectionId ||
        !collection?.productRefs?.length || !collection.productRefs.every(ref =>
          published.visibleProducts.some(product => product.catalogProductId === String(ref.catalogProductId)))) {
      throw new ApiError(409, 'ShelfMerch could not verify publication.', 'WORKFLOW_STEP');
    }
    row.status = 'published';
    row.lastError = '';
  } finally {
    closeSwagWorkflowPublish(row._id);
  }
}

async function advance(row, actorUserId, input) {
  await resumeProgress(row, input.artworkTicketId);
  if (input.collectionId && String(row.collectionId) !== input.collectionId) {
    throw new ApiError(409, 'This card belongs to a different collection.', 'WORKFLOW_STEP');
  }
  if (input.name && row.name && normalize(input.name) !== normalize(row.name)) {
    row.lastError = 'This swag collection already has a name. Continue the current collection.';
    return;
  }
  const collection = await loadCollection(row);
  const step = deriveStep(row, collection);
  if (step === 'name') {
    if (!input.name) return;
    row.name = input.name.trim();
    row.lastError = '';
    return;
  }
  if (step === 'categories') {
    if (!input.categories) return;
    await acceptCategories(row, input.categories);
    return;
  }
  if (step === 'products') {
    await syncProducts(row);
    return;
  }
  if (step === 'artwork') return;
  if (step === 'customize') {
    if (input.artworkTicketId && row.artworkTicketId !== input.artworkTicketId) return;
    await applyDesigns(row, actorUserId, input.designs);
    return;
  }
  if (step === 'review') {
    if (input.reviewed === true) {
      row.reviewed = true;
      row.lastError = '';
      await acceptStore(row, input);
    }
    return;
  }
  if (step === 'store') {
    await acceptStore(row, input);
    return;
  }
  if (step === 'publish') {
    if (input.confirmPublish === true && (input.shopId || input.shopName)) {
      throw new ApiError(409, 'Select the store before confirming publication.', 'WORKFLOW_STEP');
    }
    if (input.confirmShopId && input.confirmShopId !== String(row.destinationShopId)) {
      throw new ApiError(409, 'The store changed. Review the new destination before publishing.', 'WORKFLOW_STEP');
    }
    await acceptStore(row, input);
    if (input.confirmPublish !== true || !row.destinationShopId) return;
    try {
      await publishWorkflow(row, actorUserId);
    } catch (error) {
      row.lastError = error?.message || 'The collection was not published.';
    }
  }
}

async function activeWorkflow(tenantId, userId) {
  return McpSwagWorkflow.findOne({ tenantId, userId }).sort({ updatedAt: -1 });
}

export async function getSwagWorkflow({ tenantId, actorUserId }) {
  await ensureIndexes();
  const actor = await loadMcpActor({ tenantId, actorUserId });
  assertAdmin(actor);
  const row = await activeWorkflow(tenantId, actorUserId);
  if (row?.status === 'active') {
    await resumeProgress(row);
    await row.save();
  }
  return present(row);
}

export async function continueSwagWorkflow({ tenantId, actorUserId, input }) {
  await ensureIndexes();
  const actor = await loadMcpActor({ tenantId, actorUserId });
  assertAdmin(actor);
  const parsed = swagWorkflowContinueInputSchema.safeParse(input || {});
  if (!parsed.success) throw invalid();
  const data = parsed.data;
  let row = await activeWorkflow(tenantId, actorUserId);
  if (data.collectionId && (!row || (row.collectionId && String(row.collectionId) !== data.collectionId))) {
    throw new ApiError(409, 'This card belongs to a different collection.', 'WORKFLOW_STEP');
  }
  if (!row || (row.status === 'published' && data.name && normalize(data.name) !== normalize(row.name))) {
    if (!data.name) return present(row);
    row = await McpSwagWorkflow.create({
      tenantId,
      userId: actorUserId,
      name: data.name.trim(),
      status: 'active',
    });
    return present(row);
  }
  await advance(row, actorUserId, data);
  await row.save();
  return present(row);
}

export async function getSwagWorkflowForCaller(ctx) {
  const caller = requireCaller(ctx);
  return getSwagWorkflow({ tenantId: caller.tenantId, actorUserId: caller.user.userId });
}

export async function continueSwagWorkflowForCaller(ctx, args) {
  const caller = requireCaller(ctx);
  return continueSwagWorkflow({
    tenantId: caller.tenantId,
    actorUserId: caller.user.userId,
    input: args,
  });
}

export function swagWorkflowText(output) {
  if (output.published) return `${output.known.name} was published to ${output.known.storeName}.`;
  if (output.lastError) return output.lastError;
  if (output.step === 'review' || output.step === 'store') return 'Your mockups are ready. Which store should receive this collection?';
  if (output.step === 'publish') return `Publish ${output.known.name} to ${output.known.storeName}?`;
  return output.nextInstruction;
}

export function swagWorkflowError(error, fallback) {
  if (error?.code === 'FORBIDDEN') return 'You cannot create a swag collection.';
  if (error?.code === 'VALIDATION') return error.message || 'The swag collection details are not valid.';
  if (error?.code === 'WORKFLOW_STEP') return error.message || 'Stay on the current swag collection step.';
  return error?.message || fallback;
}
