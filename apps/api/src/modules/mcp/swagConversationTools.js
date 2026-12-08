import { z } from 'zod';
import { ApiError } from '../../utils/errors.js';
import {
  CHAT_UPLOADS, chatUploadInput, chatUploadOutput, chatUploadError, chatDownloadHostname, downloadChatFile,
} from './chatFileUpload.js';
import { collectionPickerAppResourceMeta, collectionPickerAppToolMeta, readCollectionPickerApp, SWAG_PICKER_URI } from './collectionPickerApp.js';
import { getRequestContext } from '../../config/requestContext.js';
import { logger } from '../../config/logger.js';
import { readSwagSetupApp, SWAG_CATEGORIES_URI, SWAG_SETUP_URI } from './swagSetupApp.js';
import { readSwagPhase3App, SWAG_ARTWORK_URI, SWAG_CUSTOMIZE_URI, SWAG_REVIEW_URI } from './swagPhase3App.js';
import { uploadAppResourceMeta } from './chatFileUploadApp.js';
import {
  openSwagConversationCard, readSwagConversation, renewSwagConversationHandoff,
  startSwagConversation, submitSwagConversationAction, swagSetupPrefillSchema,
  uploadSwagConversationArtworkByTicket,
} from './swagWorkflow.js';

const scope = ['shops:publish'];
const artworkScope = ['shops:publish', 'shops:write'];
const securitySchemes = [{ type: 'oauth2', scopes: scope }];
const artworkSecurity = [{ type: 'oauth2', scopes: artworkScope }];
const reference = z.string().regex(/^sw_[a-f0-9]{48}$/);
const cardId = z.string().regex(/^[a-f0-9]{32}$/);
const handoffSchema = z.object({ reference, cardReference: z.string().regex(/^sc_[a-f0-9]{48}$/) }).strict();
const actionSchema = z.object({
  reference, cardId, revision: z.number().int().positive().optional(),
  action: z.enum([
    'status', 'renewHandoff', 'setName', 'setCategories', 'preparePicker', 'listProducts', 'stageSelection', 'confirmDraft',
    'prepareArtwork', 'verifyArtwork', 'applyArtwork', 'recoverArtwork', 'reviewMockups',
  ]),
  input: z.record(z.string(), z.unknown()).optional(),
}).strict();
const storeArtworkSchema = chatUploadInput;

const currentCardGuidance = 'The card is shown above your reply. Use the reply from ShelfMerch in one short sentence. Keep internal references and tool names out of the conversation. Never confirm or publish from chat text.';
const handoffGuidance = 'Use the exact reference and cardReference from swagCollection model context. If the context is missing, ask the user to return to the saved card to retry. Never guess references or start another collection in response to a follow-up.';

function swagReply({ card, state }) {
  if (card.step === 'name') return state.name ? 'Review your collection name to get started.' : 'Give your collection a name to get started.';
  if (card.step === 'categories') return 'Choose the product categories you’d like to include.';
  if (card.step === 'products') {
    const count = Number(card.summary?.Products);
    if (card.completed && Number.isFinite(count) && count > 0) {
      return `Your collection draft is saved with ${count} product${count === 1 ? '' : 's'}.`;
    }
    return 'Browse products in your selected categories and choose what to include in your collection.';
  }
  if (card.step === 'artwork') return 'Upload your artwork to customize the products in this collection.';
  if (card.step === 'customize') {
    const products = state.products || [];
    const missing = products.filter(item => !item.designed).length;
    if (missing > 0) return `Apply the uploaded artwork. ${missing} product${missing === 1 ? '' : 's'} still need mockups.`;
    return 'Apply the uploaded artwork to create product mockups.';
  }
  if (card.step === 'review') return 'Review the saved designs before continuing.';
  return 'Continue in the current Swag Collection card.';
}

function toolFailure(error, appOnly) {
  const known = error instanceof ApiError && error.status < 500;
  const message = known ? error.message : 'ShelfMerch couldn’t complete this step. Try again.';
  return { isError: true, content: [{ type: 'text', text: message }],
    ...(appOnly && { _meta: { swagError: { code: known ? error.code : 'UNAVAILABLE' } } }),
  };
}

export function registerSwagConversationTools(server, requireScopes, mimeType) {
  for (const item of [
    { tool: 'collections_open_swag_setup', uri: SWAG_SETUP_URI, title: 'Set up a swag collection', inputSchema: swagSetupPrefillSchema,
      description: 'Start a new swag collection when the user asks to create one. Pass the collection name if the user supplied it. The user saves setup in the card. Existing legacy chats can continue with their current tools.',
      open: startSwagConversation, read: readSwagSetupApp, scopes: scope },
    { tool: 'collections_open_swag_step', uri: SWAG_CATEGORIES_URI, title: 'Select collection categories', inputSchema: handoffSchema,
      description: 'Open the category-selection card after Collection Setup was saved and swagCollection.step is categories. ' + handoffGuidance,
      open: (ctx, args) => openSwagConversationCard(ctx, args, 'categories'), read: readSwagSetupApp, scopes: scope },
    { tool: 'collections_open_swag_products', uri: SWAG_PICKER_URI, title: 'Select collection products', inputSchema: handoffSchema,
      description: 'Open the product picker after categories were saved and swagCollection.step is products. The user reviews and explicitly confirms a draft from the picker. ' + handoffGuidance,
      open: (ctx, args) => openSwagConversationCard(ctx, args, 'products'), read: readCollectionPickerApp, scopes: scope },
    { tool: 'collections_open_swag_artwork', uri: SWAG_ARTWORK_URI, title: 'Upload collection artwork', inputSchema: handoffSchema,
      description: 'Open the artwork upload card after the draft was saved and swagCollection.step is artwork. ' + handoffGuidance,
      open: (ctx, args) => openSwagConversationCard(ctx, args, 'artwork'), read: readSwagPhase3App, scopes: artworkScope },
    { tool: 'collections_open_swag_customize', uri: SWAG_CUSTOMIZE_URI, title: 'Customize collection products', inputSchema: handoffSchema,
      description: 'Open the customization card after artwork was verified and swagCollection.step is customize. Applies the uploaded artwork to create mockups. Does not publish. ' + handoffGuidance,
      open: (ctx, args) => openSwagConversationCard(ctx, args, 'customize'), read: readSwagPhase3App, scopes: artworkScope },
    { tool: 'collections_open_swag_review', uri: SWAG_REVIEW_URI, title: 'Review collection mockups', inputSchema: handoffSchema,
      description: 'Open the mockup review card after customization was saved and swagCollection.step is review. Does not choose a store or publish. ' + handoffGuidance,
      open: (ctx, args) => openSwagConversationCard(ctx, args, 'review'), read: readSwagPhase3App, scopes: scope },
  ]) {
    server.registerResource(item.tool, item.uri, { title: item.title, mimeType, scopeChallenge: requireScopes(...item.scopes),
      ...(item.uri === SWAG_PICKER_URI && { _meta: collectionPickerAppResourceMeta() }),
      ...(item.uri === SWAG_ARTWORK_URI && { _meta: uploadAppResourceMeta }),
    }, async () => item.read(item.uri));
    server.registerTool(item.tool, {
      title: item.title, description: item.description + ' ' + currentCardGuidance, inputSchema: item.inputSchema,
      outputSchema: z.object({ reply: z.string() }),
      scopeChallenge: requireScopes(...item.scopes),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: item.uri, visibility: ['model'] }, 'openai/outputTemplate': item.uri,
        securitySchemes: item.scopes === artworkScope ? artworkSecurity : securitySchemes },
    }, async (args, ctx) => {
      try {
        const swag = await item.open(ctx, args);
        return { structuredContent: { reply: swagReply(swag) }, _meta: { swag }, content: [] };
      } catch (error) {
        return toolFailure(error, false);
      }
    });
  }

  server.registerTool('collections_swag_card_action', {
    title: 'Update the current swag collection card',
    description: 'For interactive collection cards. Draft creation requires an explicit click on Confirm and save draft after product review. Artwork upload, customization, and mockup review stay unpublished.',
    inputSchema: actionSchema, scopeChallenge: requireScopes(...scope),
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
