import { z } from 'zod';
import { ApiError } from '../../utils/errors.js';
import { collectionPickerAppResourceMeta, collectionPickerAppToolMeta, readCollectionPickerApp, SWAG_PICKER_URI } from './collectionPickerApp.js';
import { readSwagSetupApp, SWAG_CATEGORIES_URI, SWAG_SETUP_URI } from './swagSetupApp.js';
import {
  openSwagConversationCard, readSwagConversation, renewSwagConversationHandoff,
  startSwagConversation, submitSwagConversationAction, swagSetupPrefillSchema,
} from './swagWorkflow.js';

const scope = ['shops:publish'];
const securitySchemes = [{ type: 'oauth2', scopes: scope }];
const reference = z.string().regex(/^sw_[a-f0-9]{48}$/);
const cardId = z.string().regex(/^[a-f0-9]{32}$/);
const handoffSchema = z.object({ reference, cardReference: z.string().regex(/^sc_[a-f0-9]{48}$/) }).strict();
const actionSchema = z.object({
  reference, cardId, revision: z.number().int().positive().optional(),
  action: z.enum(['status', 'renewHandoff', 'setName', 'setCategories', 'preparePicker', 'listProducts', 'stageSelection', 'confirmDraft']),
  input: z.record(z.string(), z.unknown()).optional(),
}).strict();

const currentCardGuidance = 'The card is shown above your reply. Use the reply from ShelfMerch in one short sentence. Keep internal references and tool names out of the conversation. Never confirm or publish from chat text.';
const handoffGuidance = 'Use the exact reference and cardReference from swagCollection model context. If the context is missing, ask the user to return to the saved card to retry. Never guess references or start another collection in response to a follow-up.';

function swagReply({ card, state }) {
  if (card.step === 'name') return state.name ? 'Review your collection name to get started.' : 'Give your collection a name to get started.';
  if (card.step === 'categories') return 'Choose the product categories you’d like to include.';
  return 'Browse products in your selected categories and choose what to include in your collection.';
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
      open: startSwagConversation, read: readSwagSetupApp },
    { tool: 'collections_open_swag_step', uri: SWAG_CATEGORIES_URI, title: 'Select collection categories', inputSchema: handoffSchema,
      description: 'Open the category-selection card after Collection Setup was saved and swagCollection.step is categories. ' + handoffGuidance,
      open: (ctx, args) => openSwagConversationCard(ctx, args, 'categories'), read: readSwagSetupApp },
    { tool: 'collections_open_swag_products', uri: SWAG_PICKER_URI, title: 'Select collection products', inputSchema: handoffSchema,
      description: 'Open the product picker after categories were saved and swagCollection.step is products. The user reviews and explicitly confirms a draft from the picker. ' + handoffGuidance,
      open: (ctx, args) => openSwagConversationCard(ctx, args, 'products'), read: readCollectionPickerApp },
  ]) {
    server.registerResource(item.tool, item.uri, { title: item.title, mimeType, scopeChallenge: requireScopes(...scope),
      ...(item.uri === SWAG_PICKER_URI && { _meta: collectionPickerAppResourceMeta() }),
    }, async () => item.read(item.uri));
    server.registerTool(item.tool, {
      title: item.title, description: item.description + ' ' + currentCardGuidance, inputSchema: item.inputSchema,
      outputSchema: z.object({ reply: z.string() }),
      scopeChallenge: requireScopes(...scope),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: item.uri, visibility: ['model'] }, 'openai/outputTemplate': item.uri, securitySchemes },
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
    description: 'For interactive collection cards. Draft creation requires an explicit click on Confirm and save draft after product review.',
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
}
