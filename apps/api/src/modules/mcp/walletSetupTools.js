import { z } from 'zod';
import { ApiError } from '../../utils/errors.js';
import { collectionPickerAppToolMeta } from './collectionPickerApp.js';
import { uploadAppResourceMeta } from './chatFileUploadApp.js';
import { staticWidgetScopeChallenge } from './staticWidgetScope.js';
import {
  getChatWalletDocumentUploadForCaller,
  prepareChatWalletDocumentUploadForCaller,
  walletsDocumentUploadError,
} from './walletsDocumentUpload.js';
import {
  WALLETS_OPEN_SETUP_DESCRIPTION,
  executeWalletSetupForCaller,
  openWalletSetupForCaller,
  prepareWalletSetupForCaller,
  walletsOpenSetupInputSchema,
  walletsOpenSetupOutputSchema,
  walletsSetupError,
} from './walletsSetupWrite.js';
import {
  WALLET_SETUP_LEGACY_URIS,
  WALLET_SETUP_URI,
  readWalletSetupApp,
} from './walletSetupApp.js';

const SCOPE = ['wallets:setup'];
const SECURITY = [{ type: 'oauth2', scopes: SCOPE }];

const setupFields = {
  name: z.string().trim().min(1).max(120),
  amount: z.coerce.number().nonnegative().optional().default(0),
  validFrom: z.string().trim().min(4).max(40).optional().nullable(),
  validTo: z.string().trim().min(4).max(40).optional().nullable(),
  fundingMethod: z.enum(['po_upload', 'online']).optional().default('po_upload'),
  address: z.string().trim().min(1),
  pinCode: z.string().trim().regex(/^\d{6}$/),
  mobileNumber: z.string().trim().regex(/^\d{10}$/),
  gstin: z.string().trim().min(15).max(15),
  docType: z.string().trim().max(120).optional().default(''),
  docNumber: z.string().trim().max(120).optional().default(''),
  documentTicketId: z.string().trim().min(8).max(80).optional(),
  documentUrl: z.string().trim().min(1).max(2000).optional(),
};

const prepareDocumentActionSchema = z.object({
  action: z.literal('prepareDocument'),
  docType: z.string().trim().min(1).max(120).optional(),
}).strict();

const verifyDocumentActionSchema = z.object({
  action: z.literal('verifyDocument'),
  ticketId: z.string().trim().regex(/^[a-f0-9]{32}$/),
}).strict();

const preparePreviewActionSchema = z.object({
  action: z.literal('preparePreview'),
  ...setupFields,
}).strict();

const confirmSetupActionSchema = z.object({
  action: z.literal('confirmSetup'),
  ...setupFields,
  confirmationId: z.string().trim().min(20).max(200),
  idempotencyKey: z.string().trim().min(8).max(200),
}).strict();

const walletSetupCardActionSchema = z.union([
  prepareDocumentActionSchema,
  verifyDocumentActionSchema,
  preparePreviewActionSchema,
  confirmSetupActionSchema,
]);

function setupInputFromCard(args) {
  const {
    action: _action,
    confirmationId: _confirmationId,
    idempotencyKey: _idempotencyKey,
    ...rest
  } = args;
  return rest;
}

export function registerWalletSetupUiTools(server, requireScopes, mimeType) {
  const scopeChallenge = requireScopes(...SCOPE);
  for (const [index, uri] of [WALLET_SETUP_URI, ...WALLET_SETUP_LEGACY_URIS].entries()) {
    server.registerResource(index ? `wallet_setup_legacy_${index}` : 'wallet_setup', uri, {
      title: 'Set up organisation budget',
      mimeType,
      scopeChallenge: staticWidgetScopeChallenge(requireScopes, ...SCOPE),
      _meta: uploadAppResourceMeta,
    }, async () => readWalletSetupApp(uri));
  }

  server.registerTool('wallets_open_setup', {
    title: 'Set up organisation budget',
    description: WALLETS_OPEN_SETUP_DESCRIPTION,
    inputSchema: walletsOpenSetupInputSchema,
    outputSchema: walletsOpenSetupOutputSchema,
    scopeChallenge,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    _meta: {
      ui: { resourceUri: WALLET_SETUP_URI, visibility: ['model'] },
      'openai/outputTemplate': WALLET_SETUP_URI,
      securitySchemes: SECURITY,
    },
  }, async (args, ctx) => {
    try {
      const output = await openWalletSetupForCaller(ctx, args);
      return {
        structuredContent: { reply: output.reply, availability: output.availability },
        _meta: {
          walletSetup: {
            availability: output.availability,
            prefill: output.prefill || {},
          },
        },
        content: output.availability === 'not_configured'
          ? []
          : [{ type: 'text', text: output.reply }],
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: 'text', text: walletsSetupError(err, 'Could not open organisation budget setup.') }],
      };
    }
  });

  server.registerTool('wallets_setup_card_action', {
    title: 'Update organisation budget setup card',
    description: 'Interactive organisation budget card actions for document upload, preview validation via wallets_prepare_setup, and explicit wallet creation after confirmation.',
    inputSchema: walletSetupCardActionSchema,
    scopeChallenge,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    _meta: { ...collectionPickerAppToolMeta(), securitySchemes: SECURITY },
  }, async (args, ctx) => {
    try {
      if (args.action === 'prepareDocument') {
        const prepared = await prepareChatWalletDocumentUploadForCaller(ctx, {
          ...(args.docType ? { docType: args.docType } : {}),
        });
        return {
          _meta: {
            walletSetupResult: {
              ticketId: prepared.ticketId,
              expiresAt: prepared.expiresAt,
              status: prepared.status || 'pending',
              fallbackUrl: prepared.uploadPageUrl || prepared.browserUploadUrl,
              browserUploadUrl: prepared.browserUploadUrl,
              ...(prepared.docType ? { docType: prepared.docType } : {}),
            },
          },
          content: [],
        };
      }

      if (args.action === 'verifyDocument') {
        const checked = await getChatWalletDocumentUploadForCaller(ctx, { ticketId: args.ticketId });
        const verified = checked.status === 'ready' && Boolean(checked.documentUrl || checked.ticketId);
        return {
          _meta: {
            walletSetupResult: {
              ticketId: checked.ticketId,
              status: checked.status,
              verified,
              docType: checked.docType || '',
              expiresAt: checked.expiresAt,
            },
          },
          content: [],
        };
      }

      const setupInput = setupInputFromCard(args);
      if (args.action === 'preparePreview') {
        const prepared = await prepareWalletSetupForCaller(ctx, setupInput);
        return {
          _meta: { walletSetupResult: prepared },
          content: [],
        };
      }

      const created = await executeWalletSetupForCaller(ctx, {
        ...setupInput,
        confirmationId: args.confirmationId,
        idempotencyKey: args.idempotencyKey,
      });
      return {
        _meta: { walletSetupResult: created },
        content: [],
      };
    } catch (error) {
      const message = args?.action === 'prepareDocument' || args?.action === 'verifyDocument'
        ? walletsDocumentUploadError(error, 'Could not verify the PDF upload.')
        : walletsSetupError(error, 'Could not complete organisation budget setup.');
      if (error instanceof ApiError && error.status < 500) {
        return { isError: true, content: [{ type: 'text', text: message }] };
      }
      return { isError: true, content: [{ type: 'text', text: message }] };
    }
  });
}
