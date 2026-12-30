import { z } from 'zod';
import { ApiError } from '../../utils/errors.js';
import {
  CHAT_UPLOADS, chatUploadInput, chatUploadOutput, chatUploadError, chatDownloadHostname, downloadChatFile,
} from './chatFileUpload.js';
import { collectionPickerAppResourceMeta, collectionPickerAppToolMeta, readCollectionPickerApp, SWAG_PICKER_LEGACY_URIS, SWAG_PICKER_URI } from './collectionPickerApp.js';
import { getRequestContext } from '../../config/requestContext.js';
import { logger } from '../../config/logger.js';
import { readSwagSetupApp, SWAG_CATEGORIES_LEGACY_URIS, SWAG_CATEGORIES_URI, SWAG_SETUP_LEGACY_URIS, SWAG_SETUP_URI } from './swagSetupApp.js';
import {
  PREVIOUS_SWAG_ARTWORK_URI, PREVIOUS_SWAG_CUSTOMIZE_URI, PREVIOUS_SWAG_REVIEW_URI,
  readSwagPhase3App, SWAG_ARTWORK_LEGACY_URIS, SWAG_ARTWORK_URI, SWAG_CUSTOMIZE_LEGACY_URIS, SWAG_CUSTOMIZE_URI,
  SWAG_REVIEW_LEGACY_URIS, SWAG_REVIEW_URI,
} from './swagPhase3App.js';
import {
  PREVIOUS_SWAG_PUBLISH_CONFIRM_URI, PREVIOUS_SWAG_PUBLISH_REVIEW_URI, PREVIOUS_SWAG_PUBLISHED_URI,
  PREVIOUS_SWAG_STORE_URI, readSwagPhase4App, SWAG_PUBLISHED_LEGACY_URIS, SWAG_PUBLISHED_URI,
  SWAG_PUBLISH_CONFIRM_URI, SWAG_PUBLISH_REVIEW_URI, SWAG_STORE_URI,
} from './swagPhase4App.js';
import { uploadAppResourceMeta } from './chatFileUploadApp.js';
import { staticWidgetScopeChallenge } from './staticWidgetScope.js';
import { formatNaturalCategoryList, formatSelectedCategoryNames } from './swagCategories.js';
import {
  openRecoverableSwagCard, openSwagCategories, openSwagProducts, readSwagConversation,
  renewSwagConversationHandoff, resumeSwagConversation, startSwagConversation,
  submitSwagConversationAction, swagResumeSchema, swagSetupPrefillSchema,
  uploadSwagConversationArtworkByTicket,
} from './swagWorkflow.js';

const scope = ['shops:publish'];
const artworkScope = ['shops:publish', 'shops:write'];
const ARTWORK_CARD_ACTIONS = new Set(['prepareArtwork', 'verifyArtwork', 'applyArtwork', 'recoverArtwork']);
const securitySchemes = [{ type: 'oauth2', scopes: scope }];
const artworkSecurity = [{ type: 'oauth2', scopes: artworkScope }];
const reference = z.string().regex(/^sw_[a-f0-9]{48}$/);
const cardId = z.string().regex(/^[a-f0-9]{32}$/);
const handoffSchema = z.object({ reference, cardReference: z.string().regex(/^sc_[a-f0-9]{48}$/) }).strict();
const recoverableOpenSchema = handoffSchema.partial().extend({
  name: swagResumeSchema.shape.name, reopen: z.boolean().optional(),
}).refine(({ reference, cardReference, name, reopen }) =>
  (!reference && !cardReference) || Boolean(reference && cardReference && !name && reopen === undefined),
{ message: 'Use both handoff references, or recover by saved collection name.' });
const actionSchema = z.object({
  reference, cardId, revision: z.number().int().positive().optional(),
  action: z.enum([
    'status', 'renewHandoff', 'setName', 'setCategories', 'preparePicker', 'listProducts', 'stageSelection', 'confirmDraft',
    'prepareArtwork', 'verifyArtwork', 'applyArtwork', 'recoverArtwork', 'reviewMockups',
    'selectStore', 'reviewPublish', 'confirmPublish', 'cancelPublish', 'verifyPublish',
  ]),
  input: z.record(z.string(), z.unknown()).optional(),
}).strict();
const storeArtworkSchema = chatUploadInput;

const currentCardGuidance = 'The Swag Collection card is already visible above your reply. Reply in the user\'s language with one or two short, natural sentences. Acknowledge the confirmed saved choice from this tool result, then say the next step for the currently displayed card. Use only backend-confirmed collection names, categories, product counts, and store names. The reply field is confirmed guidance, not a script to copy. If the tool fails, say so and do not claim the card opened. Keep internal references and tool names out of the conversation. Never confirm or publish from chat text.';
const productsCardGuidance = 'The product picker is already visible above your reply. Reply in the user\'s language with one or two short, natural sentences. Acknowledge the saved categories from this tool result, then ask the user to choose products in the picker. Keep the selected category names intact. The reply field is confirmed guidance, not a script to copy. If the tool fails, say so and do not claim the picker opened. Keep internal references, category IDs, and tool names out of the conversation. Never confirm or publish from chat text.';
const recoveryGuidance = 'Use both exact handoff references from swagCollection model context if available. If missing or reported expired, use the exact saved collection name already in the conversation, or omit the name to resolve the only active workflow. For a missing or closed card that was already requested, use reopen=true with the saved name if known. Do not guess a workflow or start over.';

function swagReply({ card, state }) {
  if (card.step === 'setup' || card.step === 'name' || card.step === 'categories') {
    if (card.superseded) return 'Continue in the latest collection setup card.';
    if (state.setupSaved) return `${state.name} is saved with the selected categories. Choose the products to include.`;
    return state.name
      ? `Name ${state.name} and choose the product categories for this collection.`
      : 'Give this collection a name and choose the product categories.';
  }
  if (card.step === 'products') {
    const count = Number(card.summary?.Products);
    if (card.completed && Number.isFinite(count) && count > 0) {
      return `Your collection draft is saved with ${count} product${count === 1 ? '' : 's'}.`;
    }
    const categoryNames = formatSelectedCategoryNames(state.categories);
    if (categoryNames.length) {
      return `${state.name || 'This collection'} is saved with ${formatNaturalCategoryList(categoryNames)}. Choose the products you'd like to include.`;
    }
    return 'Browse products in your selected categories and choose what to include in your collection.';
  }
  if (card.step === 'artwork' || card.step === 'customize' || card.step === 'review') {
    const products = state.products || [];
    const designed = products.filter(item => item.designed).length;
    if (designed && designed === products.length) {
      return `Mockups for ${state.name || 'this collection'} are ready. Review them on the card, then confirm.`;
    }
    return `Upload artwork for ${state.name || 'this collection'}. Mockups will appear on the same card for review.`;
  }
  if (card.step === 'publish' || card.step === 'store' || card.step === 'confirmPublish') {
    const stores = state.stores || [];
    if (!stores.length) return 'No eligible swag stores are available yet. Create a store in ShelfMerch, then return to this saved draft.';
    const storeName = state.publishReview?.storeName || state.selectedStore?.name;
    if (storeName) return `Review ${state.name || 'this collection'} for ${storeName}, then confirm and publish.`;
    return `Choose the destination store for ${state.name || 'this collection'}, review the details, then confirm and publish.`;
  }
  if (card.step === 'published') {
    const receipt = state.publishReceipt;
    if (receipt?.verified) {
      return `${receipt.collectionName} is published to ${receipt.shopName} with ${receipt.publishedProductCount} product${receipt.publishedProductCount === 1 ? '' : 's'}.`;
    }
    return 'Publication needs verification before it can be confirmed.';
  }
  return 'Continue in the current Swag Collection card.';
}

const RECOVERABLE_SWAG_ERRORS = new Set([
  'VALIDATION', 'NO_ELIGIBLE_STORES', 'NOT_FOUND', 'SHOP_AMBIGUOUS',
  'COLLECTION_EXISTS', 'DESIGN_REQUIRED', 'ASSET_REQUIRED',
  'PRODUCT_ALREADY_IN_SHOP', 'CONFIRMATION_STALE', 'CONFIRMATION_EXPIRED',
  'CONFIRMATION_REUSED', 'CONFIRMATION_INVALID', 'CONFIRMATION_MISMATCH',
  'CARD_BUSY', 'ALREADY_PUBLISHED', 'PUBLISH_VERIFICATION_REQUIRED',
  'WORKFLOW_AMBIGUOUS', 'WORKFLOW_NOT_FOUND', 'WORKFLOW_STEP',
]);

function toolFailure(error, appOnly) {
  const known = error instanceof ApiError && error.status < 500;
  const message = known ? error.message : 'ShelfMerch couldn’t complete this step. Try again.';
  if (appOnly && known && RECOVERABLE_SWAG_ERRORS.has(error.code)) {
    return {
      structuredContent: { success: false, code: error.code, message },
      _meta: { swagError: { code: error.code, message, ...(error.details && { details: error.details }) } },
      content: [],
    };
  }
  return { isError: true, content: [{ type: 'text', text: message }],
    ...(appOnly && { _meta: { swagError: { code: known ? error.code : 'UNAVAILABLE', message } } }),
  };
}

export function registerSwagConversationTools(server, requireScopes, mimeType) {
  const publishChallenge = requireScopes(...scope);
  const artworkChallenge = requireScopes(...artworkScope);
  for (const item of [
    { tool: 'collections_open_swag_setup', uri: SWAG_SETUP_URI, previousUris: SWAG_SETUP_LEGACY_URIS, title: 'Set up a swag collection', inputSchema: swagSetupPrefillSchema,
      description: 'Start a new swag collection when the user asks to create one. Pass the collection name if the user supplied it. The setup card collects the name and categories together. Do not ask for the name or categories in chat. After setup is saved, use collections_open_swag_products.',
      open: startSwagConversation, read: readSwagSetupApp, scopes: scope },
    { tool: 'collections_open_swag_step', uri: SWAG_CATEGORIES_URI, previousUris: SWAG_CATEGORIES_LEGACY_URIS, title: 'Set up collection categories', inputSchema: recoverableOpenSchema,
      description: 'Recover the setup card while the collection is still on setup. Do not start a new collection. ' + recoveryGuidance,
      open: openSwagCategories, read: readSwagSetupApp, scopes: scope },
    { tool: 'collections_open_swag_products', uri: SWAG_PICKER_URI, previousUris: SWAG_PICKER_LEGACY_URIS, title: 'Select collection products', inputSchema: recoverableOpenSchema,
      description: 'Use for “Show products for my selected categories” or to recover the product picker after setup was saved. The user confirms the draft from the picker. ' + recoveryGuidance,
      open: openSwagProducts, read: readCollectionPickerApp, scopes: scope },
    { tool: 'collections_open_swag_artwork', uri: SWAG_ARTWORK_URI, previousUri: PREVIOUS_SWAG_ARTWORK_URI, previousUris: SWAG_ARTWORK_LEGACY_URIS, title: 'Upload and review collection artwork', inputSchema: recoverableOpenSchema,
      description: 'Open the artwork card after the draft was saved and swagCollection.step is artwork. The same card uploads artwork. Apply artwork only after the user clicks Apply artwork, then let the user confirm the mockups. ' + recoveryGuidance,
      open: (ctx, args) => openRecoverableSwagCard(ctx, args, 'artwork', 'artwork card'), read: readSwagPhase3App, scopes: artworkScope },
    { tool: 'collections_open_swag_customize', uri: SWAG_CUSTOMIZE_URI, previousUri: PREVIOUS_SWAG_CUSTOMIZE_URI, previousUris: SWAG_CUSTOMIZE_LEGACY_URIS, title: 'Customize collection products', inputSchema: recoverableOpenSchema,
      description: 'Recover the artwork card while mockups are still being created. Does not publish. ' + recoveryGuidance,
      open: (ctx, args) => openRecoverableSwagCard(ctx, args, 'artwork', 'artwork card'), read: readSwagPhase3App, scopes: artworkScope },
    { tool: 'collections_open_swag_review', uri: SWAG_REVIEW_URI, previousUri: PREVIOUS_SWAG_REVIEW_URI, previousUris: SWAG_REVIEW_LEGACY_URIS, title: 'Review collection mockups', inputSchema: recoverableOpenSchema,
      description: 'Recover the artwork card while mockups still need review. ' + recoveryGuidance,
      open: (ctx, args) => openRecoverableSwagCard(ctx, args, 'artwork', 'artwork card'), read: readSwagPhase3App, scopes: scope },
    { tool: 'collections_open_swag_store', uri: SWAG_STORE_URI, previousUri: PREVIOUS_SWAG_STORE_URI, title: 'Publish collection', inputSchema: recoverableOpenSchema,
      description: 'Open the publish card after mockups were confirmed and swagCollection.step is publish. The user chooses a store and confirms publication on this card. Opening the card never publishes. ' + recoveryGuidance,
      open: (ctx, args) => openRecoverableSwagCard(ctx, args, 'publish', 'publish card'), read: readSwagPhase4App, scopes: scope },
    { tool: 'collections_open_swag_publish_review', uri: SWAG_PUBLISH_REVIEW_URI, previousUri: PREVIOUS_SWAG_PUBLISH_REVIEW_URI, title: 'Publish collection', inputSchema: recoverableOpenSchema,
      description: 'Recover the publish card for destination store, final details, and Confirm & Publish. Opening this card never publishes. ' + recoveryGuidance,
      open: (ctx, args) => openRecoverableSwagCard(ctx, args, 'publish', 'publish card'), read: readSwagPhase4App, scopes: scope },
    { tool: 'collections_open_swag_publish_confirm', uri: SWAG_PUBLISH_CONFIRM_URI, previousUri: PREVIOUS_SWAG_PUBLISH_CONFIRM_URI, title: 'Confirm collection publication', inputSchema: recoverableOpenSchema,
      description: 'Recover the publish card for explicit Confirm & Publish. Opening this card never publishes. ' + recoveryGuidance,
      open: (ctx, args) => openRecoverableSwagCard(ctx, args, 'publish', 'publish card'), read: readSwagPhase4App, scopes: scope },
    { tool: 'collections_open_swag_published', uri: SWAG_PUBLISHED_URI, previousUri: PREVIOUS_SWAG_PUBLISHED_URI, previousUris: SWAG_PUBLISHED_LEGACY_URIS, title: 'Published collection summary', inputSchema: recoverableOpenSchema,
      description: 'Open the verified published collection card after publication completed and swagCollection.step is published. ' + recoveryGuidance,
      open: (ctx, args) => openRecoverableSwagCard(ctx, args, 'published', 'published summary card'), read: readSwagPhase4App, scopes: scope },
  ]) {
    const resource = { title: item.title, mimeType, scopeChallenge: staticWidgetScopeChallenge(requireScopes, ...item.scopes),
      ...(item.uri === SWAG_PICKER_URI && { _meta: collectionPickerAppResourceMeta() }),
      ...((item.read === readSwagPhase3App || item.uri === SWAG_PUBLISH_REVIEW_URI) && { _meta: uploadAppResourceMeta }),
    };
    server.registerResource(item.tool, item.uri, resource, async () => item.read(item.uri));
    if (item.previousUri) {
      server.registerResource(`${item.tool}_previous`, item.previousUri, resource, async () => item.read(item.previousUri));
    }
    for (const [index, uri] of (item.previousUris || []).entries()) {
      server.registerResource(`${item.tool}_previous_${index}`, uri, resource, async () => item.read(uri));
    }
    server.registerTool(item.tool, {
      title: item.title, description: item.description + ' ' + (item.tool === 'collections_open_swag_products' ? productsCardGuidance : currentCardGuidance), inputSchema: item.inputSchema,
      outputSchema: z.object({ reply: z.string(), collectionName: z.string().optional(), setupSaved: z.boolean().optional() }),
      scopeChallenge: requireScopes(...item.scopes),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: item.uri, visibility: ['model'] }, 'openai/outputTemplate': item.uri,
        securitySchemes: item.scopes === artworkScope ? artworkSecurity : securitySchemes },
    }, async (args, ctx) => {
      try {
        const swag = await item.open(ctx, args);
        const setupStep = ['setup', 'name', 'categories'].includes(swag.card.step);
        return { structuredContent: { reply: swagReply(swag), ...(setupStep && {
          collectionName: swag.state.name || undefined, setupSaved: swag.state.setupSaved,
        }) }, _meta: { swag }, content: [] };
      } catch (error) {
        return toolFailure(error, false);
      }
    });
  }

  server.registerTool('collections_resume_swag_workflow', {
    title: 'Resume a saved swag collection',
    description: 'Find or resume an existing saved conversational Swag Collection workflow for the authenticated user by exact collection name or id. This tool does not render a widget. For setup use collections_open_swag_setup or collections_open_swag_step. For products use collections_open_swag_products. For artwork use collections_open_swag_artwork. For publish use collections_open_swag_store or collections_open_swag_publish_review. Use the returned collectionName and reopen=true if prompted. Never creates a new draft or replays artwork or publication.',
    inputSchema: swagResumeSchema,
    outputSchema: z.object({
      reply: z.string(),
      step: z.string().optional(),
      collectionName: z.string().optional(),
      reopen: z.boolean().optional(),
      resumed: z.boolean().optional(),
      success: z.boolean().optional(),
      code: z.string().optional(),
      matches: z.array(z.object({ name: z.string(), step: z.string() })).optional(),
    }),
    scopeChallenge: publishChallenge,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    _meta: { securitySchemes },
  }, async (args, ctx) => {
    try {
      const swag = await resumeSwagConversation(ctx, args);
      if (swag.card.step === 'setup') {
        return { structuredContent: {
          reply: swag.state.setupSaved
            ? `${swag.state.name} is saved. Product selection is the next step.`
            : swagReply(swag),
          step: 'setup', collectionName: swag.state.name || undefined, reopen: swag.card.opened,
        }, _meta: { swag }, content: [] };
      }
      if (swag.card.step === 'products') {
        return { structuredContent: {
          reply: `${swag.state.name} is saved with the selected categories. Product selection is the next step.`,
          step: 'products', collectionName: swag.state.name, reopen: swag.card.opened,
        }, _meta: { swag }, content: [] };
      }
      return {
        structuredContent: {
          reply: swagReply(swag),
          step: swag.card.step,
          collectionName: swag.state.name || undefined,
          reopen: swag.card.opened,
          resumed: true,
        },
        _meta: { swag },
        content: [],
      };
    } catch (error) {
      if (error instanceof ApiError && ['WORKFLOW_AMBIGUOUS', 'WORKFLOW_NOT_FOUND'].includes(error.code)) {
        return {
          structuredContent: {
            reply: error.message,
            success: false,
            code: error.code,
            ...(error.details?.matches && { matches: error.details.matches }),
          },
          content: [],
        };
      }
      return toolFailure(error, false);
    }
  });

  server.registerTool('collections_swag_card_action', {
    title: 'Update the current swag collection card',
    description: 'For interactive collection cards. Draft creation requires an explicit click on Confirm. Artwork upload, mockup review, and publish stay on their cards. Confirm & Publish is required before a collection goes live.',
    inputSchema: actionSchema,
    scopeChallenge: (context) => (
      ARTWORK_CARD_ACTIONS.has(context.request?.params?.arguments?.action)
        ? artworkChallenge(context)
        : publishChallenge(context)
    ),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    _meta: { ...collectionPickerAppToolMeta(), securitySchemes },
  }, async (args, ctx) => {
    try {
      const action = args.action === 'status' ? readSwagConversation
        : args.action === 'renewHandoff' ? renewSwagConversationHandoff : submitSwagConversationAction;
      const result = await action(ctx, args);
      return { _meta: { swagResult: result }, content: [] };
    } catch (error) {
      return toolFailure(error, true);
    }
  });

  server.registerTool('collections_swag_store_artwork', {
    title: 'Store swag collection artwork',
    description: 'Store one user-selected PNG against the exact artwork ticket for the current conversational Swag Collection card.',
    inputSchema: storeArtworkSchema,
    outputSchema: chatUploadOutput,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    scopeChallenge: requireScopes(...artworkScope),
    _meta: {
      ui: { visibility: ['app'] },
      'openai/widgetAccessible': true,
      'openai/visibility': 'private',
      'openai/fileParams': ['file'],
      securitySchemes: artworkSecurity,
    },
  }, async (args, ctx) => {
    try {
      const stored = await uploadSwagConversationArtworkByTicket(ctx, { ticketId: args.ticketId },
        () => downloadChatFile(CHAT_UPLOADS.artwork, args.file));
      if (stored.status !== 'ready') throw new ApiError(409, 'The upload is not ready.', 'UPLOAD_NOT_READY');
      return {
        structuredContent: { ticketId: stored.ticketId, status: 'ready', originalName: stored.originalName || undefined },
        content: [{ type: 'text', text: 'Artwork stored and verified by ShelfMerch.' }],
      };
    } catch (error) {
      logger.warn({
        tool: 'collections_swag_store_artwork',
        requestId: getRequestContext()?.requestId,
        ticketId: args.ticketId,
        errCode: error?.code || 'FILE_UPLOAD_FAILED',
        downloadHost: chatDownloadHostname(args.file?.download_url),
      }, 'MCP swag artwork transfer failed');
      return { isError: true, content: [{ type: 'text', text: chatUploadError(error) }] };
    }
  });
}
