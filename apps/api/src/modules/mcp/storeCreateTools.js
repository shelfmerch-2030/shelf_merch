import { z } from 'zod';
import { ApiError, ForbiddenError } from '../../utils/errors.js';
import { rolesForTenantArea } from '../../middleware/tenantAccess.middleware.js';
import { DEFAULT_STORE_BUILDER_CATEGORIES } from '../shops/storeBuilderCategories.js';
import { employeeReaderFromContext } from './employeesRead.js';
import { uploadAppResourceMeta } from './chatFileUploadApp.js';
import { collectionPickerAppToolMeta } from './collectionPickerApp.js';
import { staticWidgetScopeChallenge } from './staticWidgetScope.js';
import {
  getShopAssetUploadForCaller,
  prepareShopAssetUploadForCaller,
  shopAssetUploadError,
} from './shopsAssetUpload.js';
import {
  executeShopCreateForCaller,
  prepareShopCreateForCaller,
  shopWriteError,
} from './shopsWrite.js';
import {
  readStoreCreateApp,
  STORE_CREATE_LEGACY_URIS,
  STORE_CREATE_URI,
} from './storeCreateApp.js';

const WRITE_ROLES = new Set(rolesForTenantArea('shops', 'write'));
const STORE_SCOPE = ['shops:write'];
const STORE_SECURITY = [{ type: 'oauth2', scopes: STORE_SCOPE }];

const openStoreCreateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  currencyMode: z.enum(['points', 'inr']).optional(),
}).strict();

const logoTicketSchema = z.string().trim().regex(/^[a-f0-9]{32}$/);

const prepareLogoActionSchema = z.object({
  action: z.literal('prepareLogo'),
  originalName: z.string().trim().min(1).max(200).optional(),
}).strict();

const verifyLogoActionSchema = z.object({
  action: z.literal('verifyLogo'),
  ticketId: logoTicketSchema,
}).strict();

const reviewFields = {
  name: z.string().trim().min(1).max(80),
  currencyMode: z.enum(['points', 'inr']),
  logoDecision: z.enum(['upload', 'skip']),
  logoTicketId: logoTicketSchema.optional(),
};

function validLogoDecision(value) {
  return value.logoDecision === 'upload'
    ? Boolean(value.logoTicketId)
    : !value.logoTicketId;
}

const prepareReviewActionSchema = z.object({
  action: z.literal('prepareReview'),
  ...reviewFields,
}).strict().refine(validLogoDecision, {
  message: 'Provide a verified logo upload when Upload logo is chosen, or omit logoTicketId when skipping.',
});

const confirmCreateActionSchema = z.object({
  action: z.literal('confirmCreate'),
  ...reviewFields,
  confirmationId: z.string().trim().min(20).max(200),
  idempotencyKey: z.string().trim().min(8).max(200),
}).strict().refine(validLogoDecision, {
  message: 'Provide a verified logo upload when Upload logo is chosen, or omit logoTicketId when skipping.',
});

const storeCreateCardActionSchema = z.union([
  prepareLogoActionSchema,
  verifyLogoActionSchema,
  prepareReviewActionSchema,
  confirmCreateActionSchema,
]);

function assertCompanyAdminCaller(ctx) {
  const caller = employeeReaderFromContext(ctx);
  if (!caller.tenantId || !caller.user?.userId || !WRITE_ROLES.has(caller.user.role)) {
    throw new ForbiddenError('Only a company admin can create a store.');
  }
  return caller;
}

export const SHOPS_OPEN_CREATE_SETUP_DESCRIPTION = [
  'Company admins only. Start the guided ShelfMerch Create Store workflow when the user asks to create a new store.',
  'If the signed-in user is an entity manager, tell them a company admin must create the store.',
  'Pass name and currencyMode only if the user already provided them. Let the interactive card collect missing details: store name, currency (points or inr), explicit Upload Logo or Skip Logo decision, review, and explicit Confirm & Publish.',
  'Default categories and banner are applied automatically — never ask for categories.',
  'Keep confirmation IDs, ticket IDs, idempotency keys, and tool names out of user-facing messages. Never create or publish from chat text alone.',
  'The store is published only after the user clicks Confirm & publish store on the card.',
  'If a follow-up says the store was published, reply in the user\'s language with one or two short natural sentences. Acknowledge the confirmed store name, currency, logo choice, and live status from the conversation. The reply is guidance, not a script to copy.',
  'Do not invent tool names, confirmation IDs, or a second create-store card.',
].join(' ');

export function registerStoreCreateTools(server, requireScopes, mimeType) {
  const scopeChallenge = requireScopes(...STORE_SCOPE);
  for (const [index, uri] of [STORE_CREATE_URI, ...STORE_CREATE_LEGACY_URIS].entries()) {
    server.registerResource(index ? `store_create_legacy_${index}` : 'store_create', uri, {
      title: 'Create a company store',
      mimeType,
      scopeChallenge: staticWidgetScopeChallenge(requireScopes, ...STORE_SCOPE),
      _meta: uploadAppResourceMeta,
    }, async () => readStoreCreateApp(uri));
  }

  server.registerTool('shops_open_create_setup', {
    title: 'Create a company store',
    description: SHOPS_OPEN_CREATE_SETUP_DESCRIPTION,
    inputSchema: openStoreCreateSchema,
    outputSchema: z.object({ reply: z.string() }),
    scopeChallenge,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    _meta: {
      ui: { resourceUri: STORE_CREATE_URI, visibility: ['model'] },
      'openai/outputTemplate': STORE_CREATE_URI,
      securitySchemes: STORE_SECURITY,
    },
  }, async (args, ctx) => {
    try {
      assertCompanyAdminCaller(ctx);
      const prefill = {
        ...(args?.name ? { name: args.name } : {}),
        ...(args?.currencyMode ? { currencyMode: args.currencyMode } : {}),
      };
      return {
        structuredContent: {
          reply: 'Continue in the Create Store card to set your store name, currency, and logo choice, then review and confirm.',
        },
        _meta: {
          storeCreate: {
            prefill,
            defaults: { categories: [...DEFAULT_STORE_BUILDER_CATEGORIES] },
          },
        },
        content: [],
      };
    } catch (error) {
      const message = error instanceof ApiError && error.status < 500
        ? error.message
        : 'Could not open Create Store.';
      return { isError: true, content: [{ type: 'text', text: message }] };
    }
  });

  server.registerTool('shops_create_card_action', {
    title: 'Update Create Store card',
    description: 'Interactive Create Store card actions for logo upload preparation, review preview, and explicit live store publication.',
    inputSchema: storeCreateCardActionSchema,
    scopeChallenge,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    _meta: { ...collectionPickerAppToolMeta(), securitySchemes: STORE_SECURITY },
  }, async (args, ctx) => {
    try {
      assertCompanyAdminCaller(ctx);
      if (args.action === 'prepareLogo') {
        const prepared = await prepareShopAssetUploadForCaller(ctx, {
          kind: 'logo',
          ...(args.originalName ? { originalName: args.originalName } : {}),
        });
        return {
          _meta: {
            storeCreateResult: {
              ticketId: prepared.ticketId,
              expiresAt: prepared.expiresAt,
              status: prepared.status || 'pending',
              fallbackUrl: prepared.uploadPageUrl,
            },
          },
          content: [],
        };
      }

      if (args.action === 'verifyLogo') {
        const checked = await getShopAssetUploadForCaller(ctx, { ticketId: args.ticketId });
        const verified = checked.status === 'ready' && Boolean(checked.assetUrl);
        return {
          _meta: {
            storeCreateResult: {
              ticketId: checked.ticketId,
              status: checked.status,
              verified,
              originalName: checked.originalName || '',
              expiresAt: checked.expiresAt,
            },
          },
          content: [],
        };
      }

      if (args.logoDecision === 'upload') {
        const checked = await getShopAssetUploadForCaller(ctx, { ticketId: args.logoTicketId });
        if ((checked.status !== 'ready' && checked.status !== 'consumed') || !checked.assetUrl) {
          throw new ApiError(
            422,
            'Upload and verify your PNG logo before continuing, or choose Skip logo.',
            'ASSET_REQUIRED',
          );
        }
      }

      const createInput = {
        name: args.name,
        currencyMode: args.currencyMode,
        ...(args.logoDecision === 'upload' && args.logoTicketId ? { logoTicketId: args.logoTicketId } : {}),
      };

      if (args.action === 'prepareReview') {
        const prepared = await prepareShopCreateForCaller(ctx, createInput);
        return {
          _meta: {
            storeCreateResult: {
              ...prepared,
              preview: {
                ...prepared.preview,
                hasLogo: Boolean(prepared.preview?.logoUrl),
              },
            },
          },
          content: [],
        };
      }

      const created = await executeShopCreateForCaller(ctx, {
        ...createInput,
        confirmationId: args.confirmationId,
        idempotencyKey: args.idempotencyKey,
      });
      return {
        _meta: {
          storeCreateResult: {
            ...created,
            hasLogo: Boolean(created.logoUrl),
          },
        },
        content: [],
      };
    } catch (error) {
      const message = args?.action === 'prepareLogo' || args?.action === 'verifyLogo'
        ? shopAssetUploadError(error, 'Could not verify logo upload.')
        : shopWriteError(error, 'Could not complete store creation.');
      return { isError: true, content: [{ type: 'text', text: message }] };
    }
  });
}
