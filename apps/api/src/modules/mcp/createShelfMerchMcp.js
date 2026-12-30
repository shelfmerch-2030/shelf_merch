import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { logger } from '../../config/logger.js';
import { STATIC_WIDGET_READ_SCOPE, staticWidgetScopeChallenge } from './staticWidgetScope.js';
import { getRequestContext } from '../../config/requestContext.js';
import {
  mcpConversationalPointsEnabled,
  mcpGuidedSwagEnabled,
  mcpWalletTopupEnabled,
} from '../../config/deployment.js';
import { MCP_RESULT_CARD_MIME, MCP_RESULT_CARD_URI, MCP_RESULT_CARD_LEGACY_URIS, entitiesListCard, entitiesSetupCard, readWorkspaceResultCard, registerWorkspaceResultTool } from './mcpResultCard.js';
import {
  CATALOG_SEARCH_DESCRIPTION,
  catalogCardVisibleFromContext,
  catalogSearchContent,
  catalogSearchInputSchema,
  catalogSearchOutputSchema,
  searchCatalog,
} from './catalogSearch.js';
import {
  CATALOG_GET_PRODUCT_DESCRIPTION,
  CATALOG_LIST_CATEGORIES_DESCRIPTION,
  catalogCategoriesText,
  catalogGetProductInputSchema,
  catalogGetProductOutputSchema,
  catalogListCategoriesInputSchema,
  catalogListCategoriesOutputSchema,
  catalogProductContent,
  getCatalogProduct,
  listCatalogCategories,
} from './catalogRead.js';
import {
  PRODUCTS_GET_DESIGN_OPTIONS_DESCRIPTION,
  getProductDesignOptions,
  productDesignOptionsError,
  productDesignOptionsInputSchema,
  productDesignOptionsOutputSchema,
  productDesignOptionsText,
} from './productDesignOptions.js';
import {
  CATALOG_PRODUCT_CARD_MIME,
  CATALOG_PRODUCT_CARD_URI,
  CATALOG_PRODUCT_CARD_LEGACY_URIS,
  catalogProductCardResourceMeta,
  catalogProductCardToolMeta,
  readCatalogProductCard,
} from './catalogProductCard.js';
import {
  KIT_CATALOG_CARD_MIME,
  KIT_CATALOG_CARD_URI,
  KIT_CATALOG_CARD_LEGACY_URIS,
  kitCatalogCardResourceMeta,
  kitCatalogCardToolMeta,
  readKitCatalogCard,
} from './kitCatalogCard.js';
import {
  ORDERS_GET_DESCRIPTION,
  ORDERS_SEARCH_DESCRIPTION,
  getOrderForCaller,
  orderDetailText,
  orderToolError,
  ordersGetInputSchema,
  ordersGetOutputSchema,
  ordersSearchInputSchema,
  ordersSearchOutputSchema,
  ordersSearchText,
  searchOrdersForCaller,
} from './ordersRead.js';
import {
  CAMPAIGNS_GET_DESCRIPTION,
  CAMPAIGNS_SEARCH_DESCRIPTION,
  campaignDetailText,
  campaignToolError,
  campaignsGetInputSchema,
  campaignsGetOutputSchema,
  campaignsSearchInputSchema,
  campaignsSearchOutputSchema,
  campaignsSearchText,
  getCampaignForCaller,
  searchCampaignsForCaller,
} from './campaignsRead.js';
import {
  WALLET_BALANCES_DESCRIPTION,
  WALLET_TRANSACTIONS_DESCRIPTION,
  listBalancesForCaller,
  listTransactionsForCaller,
  walletBalancesInputSchema,
  walletBalancesOutputSchema,
  walletBalancesText,
  walletOverviewCard,
  walletToolError,
  walletTransactionsInputSchema,
  walletTransactionsOutputSchema,
  walletTransactionsText,
} from './walletsRead.js';
import {
  WALLETS_EXECUTE_PAYMENT_ORDER_DESCRIPTION,
  WALLETS_EXECUTE_PAYMENT_VERIFY_DESCRIPTION,
  WALLETS_EXECUTE_SETUP_DESCRIPTION,
  WALLETS_PREPARE_PAYMENT_ORDER_DESCRIPTION,
  WALLETS_PREPARE_PAYMENT_VERIFY_DESCRIPTION,
  WALLETS_PREPARE_SETUP_DESCRIPTION,
  executeWalletPaymentOrderForCaller,
  executeWalletPaymentVerifyForCaller,
  executeWalletSetupForCaller,
  prepareWalletPaymentOrderForCaller,
  prepareWalletPaymentVerifyForCaller,
  prepareWalletSetupForCaller,
  walletsExecutePaymentOrderInputSchema,
  walletsExecutePaymentOrderOutputSchema,
  walletsExecutePaymentVerifyInputSchema,
  walletsExecutePaymentVerifyOutputSchema,
  walletsExecuteSetupInputSchema,
  walletsExecuteSetupOutputSchema,
  walletsPreparePaymentOrderInputSchema,
  walletsPreparePaymentOrderOutputSchema,
  walletsPreparePaymentVerifyInputSchema,
  walletsPreparePaymentVerifyOutputSchema,
  walletsPrepareSetupInputSchema,
  walletsPrepareSetupOutputSchema,
  walletsSetupError,
  walletsSetupText,
} from './walletsSetupWrite.js';
import {
  getChatWalletDocumentUploadForCaller,
  prepareChatWalletDocumentUploadForCaller,
  recoverWalletDocumentTypeForCaller,
  walletsDocumentUploadError,
  walletsDocumentUploadText,
  walletsGetDocumentUploadInputSchema,
  walletsChatGetDocumentUploadOutputSchema,
  walletsChatPrepareDocumentUploadInputSchema,
  walletsChatPrepareDocumentUploadOutputSchema,
  walletsRecoverDocumentTypeInputSchema,
  walletsRecoverDocumentTypeOutputSchema,
  walletTopupContextForCaller,
  walletTopupContextSchema,
} from './walletsDocumentUpload.js';
import {
  WALLETS_EXECUTE_TOPUP_DESCRIPTION,
  WALLETS_OPEN_TOPUP_DESCRIPTION,
  WALLETS_PREPARE_TOPUP_DESCRIPTION,
  executeWalletTopupForCaller,
  getWalletTopupStatusForCaller,
  prepareWalletTopupForCaller,
  walletsExecuteTopupInputSchema,
  walletsExecuteTopupOutputSchema,
  walletsGetTopupStatusInputSchema,
  walletsGetTopupStatusOutputSchema,
  walletsPrepareTopupInputSchema,
  walletsPrepareTopupOutputSchema,
  walletsTopupError,
  walletsTopupText,
} from './walletsTopupWrite.js';
import {
  EMPLOYEES_GET_DESCRIPTION,
  EMPLOYEES_SEARCH_DESCRIPTION,
  employeeDetailText,
  employeeToolError,
  employeesGetInputSchema,
  employeesGetOutputSchema,
  employeesSearchInputSchema,
  employeesSearchOutputSchema,
  employeesSearchText,
  getEmployeeForCaller,
  searchEmployeesForCaller,
} from './employeesRead.js';
import {
  EMPLOYEES_EXECUTE_CREATE_DESCRIPTION,
  EMPLOYEES_EXECUTE_UPDATE_DESCRIPTION,
  EMPLOYEES_PREPARE_CREATE_DESCRIPTION,
  EMPLOYEES_PREPARE_UPDATE_DESCRIPTION,
  employeeWriteError,
  employeeWriteText,
  employeesExecuteCreateInputSchema,
  employeesExecuteCreateOutputSchema,
  employeesExecuteUpdateInputSchema,
  employeesExecuteUpdateOutputSchema,
  employeesPrepareCreateInputSchema,
  employeesPrepareCreateOutputSchema,
  employeesPrepareUpdateInputSchema,
  employeesPrepareUpdateOutputSchema,
  executeEmployeeCreateForCaller,
  executeEmployeeUpdateForCaller,
  prepareEmployeeCreateForCaller,
  prepareEmployeeUpdateForCaller,
} from './employeesWrite.js';
import {
  CAMPAIGNS_EXECUTE_POINTS_DRAFT_DESCRIPTION,
  CAMPAIGNS_PREPARE_POINTS_DRAFT_DESCRIPTION,
  campaignsExecutePointsDraftInputSchema,
  campaignsExecutePointsDraftOutputSchema,
  campaignsPreparePointsDraftInputSchema,
  campaignsPreparePointsDraftOutputSchema,
  executePointsDraftForCaller,
  pointsDraftError,
  pointsDraftText,
  preparePointsDraftForCaller,
} from './campaignsDraftWrite.js';
import {
  SHOPS_EXECUTE_CREATE_DESCRIPTION,
  SHOPS_EXECUTE_UPDATE_DESCRIPTION,
  SHOPS_PREPARE_CREATE_DESCRIPTION,
  SHOPS_PREPARE_UPDATE_DESCRIPTION,
  executeShopCreateForCaller,
  executeShopUpdateForCaller,
  prepareShopCreateForCaller,
  prepareShopUpdateForCaller,
  shopWriteError,
  shopWriteText,
  shopsExecuteCreateInputSchema,
  shopsExecuteCreateOutputSchema,
  shopsExecuteUpdateInputSchema,
  shopsExecuteUpdateOutputSchema,
  shopsPrepareCreateInputSchema,
  shopsPrepareCreateOutputSchema,
  shopsPrepareUpdateInputSchema,
  shopsPrepareUpdateOutputSchema,
} from './shopsWrite.js';
import {
  SHOPS_GET_ASSET_UPLOAD_DESCRIPTION,
  SHOPS_PREPARE_ASSET_UPLOAD_DESCRIPTION,
  getShopAssetUploadForCaller,
  prepareShopAssetUploadForCaller,
  shopAssetUploadError,
  shopAssetUploadText,
  shopsGetAssetUploadInputSchema,
  shopsGetAssetUploadOutputSchema,
  shopsPrepareAssetUploadInputSchema,
  shopsPrepareAssetUploadOutputSchema,
} from './shopsAssetUpload.js';
import {
  PRODUCT_ARTWORK_EXECUTE_DESIGN_DESCRIPTION,
  PRODUCT_ARTWORK_GET_UPLOAD_DESCRIPTION,
  PRODUCT_ARTWORK_PREPARE_DESIGN_DESCRIPTION,
  PRODUCT_ARTWORK_PREPARE_UPLOAD_DESCRIPTION,
  executeProductArtworkDesignForCaller,
  getProductArtworkUploadForCaller,
  prepareProductArtworkDesignForCaller,
  prepareProductArtworkUploadForCaller,
  productArtworkError,
  productArtworkExecuteDesignInputSchema,
  productArtworkExecuteDesignOutputSchema,
  productArtworkGetUploadInputSchema,
  productArtworkGetUploadOutputSchema,
  productArtworkPrepareDesignInputSchema,
  productArtworkPrepareDesignOutputSchema,
  productArtworkPrepareUploadInputSchema,
  productArtworkPrepareUploadOutputSchema,
  productArtworkText,
} from './productArtworkWrite.js';
import {
  SHOPS_EXECUTE_CATALOG_DESCRIPTION,
  SHOPS_PREPARE_CATALOG_DESCRIPTION,
  executeShopCatalogUpdateForCaller,
  prepareShopCatalogUpdateForCaller,
  shopCatalogError,
  shopCatalogText,
  shopsExecuteCatalogInputSchema,
  shopsExecuteCatalogOutputSchema,
  shopsPrepareCatalogInputSchema,
  shopsPrepareCatalogOutputSchema,
} from './shopsCatalogWrite.js';
import {
  SHOPS_EXECUTE_PUBLISH_DESCRIPTION,
  SHOPS_PREPARE_PUBLISH_DESCRIPTION,
  executeShopPublishForCaller,
  prepareShopPublishForCaller,
  shopPublishError,
  shopPublishText,
  shopsExecutePublishInputSchema,
  shopsExecutePublishOutputSchema,
  shopsPreparePublishInputSchema,
  shopsPreparePublishOutputSchema,
} from './shopsPublishWrite.js';
import {
  SHOPS_EXECUTE_CATEGORIES_DESCRIPTION,
  SHOPS_GET_CATEGORIES_DESCRIPTION,
  SHOPS_PREPARE_CATEGORIES_DESCRIPTION,
  executeShopCategoriesUpdateForCaller,
  getShopCategoriesForCaller,
  prepareShopCategoriesUpdateForCaller,
  shopCategoriesError,
  shopCategoriesText,
  shopsExecuteCategoriesInputSchema,
  shopsExecuteCategoriesOutputSchema,
  shopsGetCategoriesInputSchema,
  shopsGetCategoriesOutputSchema,
  shopsPrepareCategoriesInputSchema,
  shopsPrepareCategoriesOutputSchema,
} from './shopsCategoriesWrite.js';
import {
  SHOPS_GET_DESCRIPTION,
  SHOPS_LIST_DESCRIPTION,
  getShopForCaller,
  listShopsForCaller,
  shopsGetInputSchema,
  shopsGetOutputSchema,
  shopsListInputSchema,
  shopsListOutputSchema,
  shopsReadError,
  shopsReadText,
} from './shopsRead.js';
import {
  BUDGET_EXECUTE_DESCRIPTION,
  BUDGET_PREPARE_DESCRIPTION,
  budgetError,
  budgetExecuteInputSchema,
  budgetExecuteOutputSchema,
  budgetPrepareInputSchema,
  budgetPrepareOutputSchema,
  budgetText,
  executeBudgetAllocationForCaller,
  prepareBudgetAllocationForCaller,
} from './budgetsWrite.js';
import { registerBudgetCardTools } from './budgetCardTools.js';
import {
  KITS_GET_CURATED_DESCRIPTION,
  KITS_GET_DESCRIPTION,
  KITS_LIST_CURATED_DESCRIPTION,
  KITS_LIST_DESCRIPTION,
  getCuratedKitForCaller,
  getKitForCaller,
  kitsError,
  kitsGetCuratedInputSchema,
  kitsGetCuratedOutputSchema,
  kitsGetInputSchema,
  kitsGetOutputSchema,
  kitsListCuratedInputSchema,
  kitsListCuratedOutputSchema,
  kitsListInputSchema,
  kitsListOutputSchema,
  kitsText,
  listCuratedKitsForCaller,
  listKitsForCaller,
} from './kitsRead.js';
import {
  ENTITIES_LIST_DESCRIPTION,
  entitiesListInputSchema,
  entitiesListOutputSchema,
  entitiesListText,
  entitiesReadError,
  listEntitiesForCaller,
} from './entitiesRead.js';
import {
  ENTITIES_EXECUTE_ASSIGN_DESCRIPTION,
  ENTITIES_EXECUTE_SETUP_DESCRIPTION,
  ENTITIES_PREPARE_ASSIGN_DESCRIPTION,
  ENTITIES_PREPARE_SETUP_DESCRIPTION,
  entitiesAssignText,
  entitiesExecuteAssignInputSchema,
  entitiesExecuteAssignOutputSchema,
  entitiesExecuteSetupInputSchema,
  entitiesExecuteSetupOutputSchema,
  entitiesPrepareAssignInputSchema,
  entitiesPrepareAssignOutputSchema,
  entitiesPrepareSetupInputSchema,
  entitiesPrepareSetupOutputSchema,
  entitiesSetupError,
  entitiesSetupText,
  executeAssignManagerForCaller,
  executeEntitySetupForCaller,
  prepareAssignManagerForCaller,
  prepareEntitySetupForCaller,
} from './entitiesWrite.js';
import {
  CREDIT_EXECUTE_DESCRIPTION,
  CREDIT_PREPARE_DESCRIPTION,
  LAUNCH_EXECUTE_DESCRIPTION,
  LAUNCH_PREPARE_DESCRIPTION,
  campaignSendError,
  campaignSendText,
  creditExecuteInputSchema,
  creditExecuteOutputSchema,
  creditPrepareInputSchema,
  creditPrepareOutputSchema,
  executeCreditAllocationForCaller,
  executeLaunchForCaller,
  launchExecuteInputSchema,
  launchExecuteOutputSchema,
  launchPrepareInputSchema,
  launchPrepareOutputSchema,
  prepareCreditAllocationForCaller,
  prepareLaunchForCaller,
} from './campaignsSendWrite.js';
import {
  COLLECTION_EXECUTE_DRAFT_DESCRIPTION,
  COLLECTION_EXECUTE_PUBLISH_DESCRIPTION,
  COLLECTION_PREPARE_DRAFT_DESCRIPTION,
  COLLECTION_PREPARE_PUBLISH_DESCRIPTION,
  collectionError,
  executeCollectionDraftForCaller,
  collectionExecuteDraftInputSchema,
  collectionExecuteDraftOutputSchema,
  executeCollectionPublishForCaller,
  collectionExecutePublishInputSchema,
  collectionExecutePublishOutputSchema,
  prepareCollectionDraftForCaller,
  collectionPrepareDraftInputSchema,
  collectionPrepareDraftOutputSchema,
  prepareCollectionPublishForCaller,
  collectionPreparePublishInputSchema,
  collectionPreparePublishOutputSchema,
  collectionText,
} from './shopsCollectionWrite.js';
import {
  COLLECTION_PICKER_CONFIRM_DESCRIPTION,
  COLLECTION_PICKER_GET_DESCRIPTION,
  COLLECTION_PICKER_LIST_DESCRIPTION,
  COLLECTION_PICKER_PREPARE_DESCRIPTION,
  COLLECTION_PICKER_STAGE_DESCRIPTION,
  collectionPickerConfirmInputSchema,
  collectionPickerConfirmOutputSchema,
  collectionPickerConfirmText,
  collectionPickerError,
  collectionPickerGetInputSchema,
  collectionPickerListInputSchema,
  collectionPickerListOutputSchema,
  collectionPickerListText,
  collectionPickerOutputSchema,
  collectionPickerPrepareInputSchema,
  collectionPickerStageInputSchema,
  collectionPickerStageOutputSchema,
  collectionPickerStageText,
  collectionPickerToolResult,
  confirmPickerDraftForCaller,
  requireSavedSwagPickerForCaller,
  getCollectionProductPickerForCaller,
  listPickerProductsForCaller,
  pickerAppMetaForCaller,
  prepareCollectionProductPickerForCaller,
  stagePickerSelectionForCaller,
} from './collectionPicker.js';
import {
  COLLECTION_PICKER_APP_MIME,
  COLLECTION_PICKER_APP_URI,
  COLLECTION_PICKER_LEGACY_URIS,
  collectionPickerAppResourceMeta,
  collectionPickerAppToolMeta,
  collectionPickerToolMeta,
  readCollectionPickerApp,
} from './collectionPickerApp.js';
import {
  SWAG_WORKFLOW_CONTINUE_DESCRIPTION,
  SWAG_WORKFLOW_GET_DESCRIPTION,
  continueSwagWorkflowForCaller,
  getSwagWorkflowForCaller,
  swagWorkflowContinueInputSchema,
  swagWorkflowError,
  swagWorkflowGetInputSchema,
  swagWorkflowOutputSchema,
  swagWorkflowText,
} from './swagWorkflow.js';
import {
  MERCHANDISE_EXECUTE_DRAFT_DESCRIPTION,
  MERCHANDISE_EXECUTE_LAUNCH_DESCRIPTION,
  MERCHANDISE_PREPARE_DRAFT_DESCRIPTION,
  MERCHANDISE_PREPARE_LAUNCH_DESCRIPTION,
  executeMerchandiseDraftForCaller,
  executeMerchandiseLaunchForCaller,
  merchandiseError,
  merchandiseExecuteDraftInputSchema,
  merchandiseExecuteDraftOutputSchema,
  merchandiseExecuteLaunchInputSchema,
  merchandiseExecuteLaunchOutputSchema,
  merchandisePrepareDraftInputSchema,
  merchandisePrepareDraftOutputSchema,
  merchandisePrepareLaunchInputSchema,
  merchandisePrepareLaunchOutputSchema,
  merchandiseText,
  prepareMerchandiseDraftForCaller,
  prepareMerchandiseLaunchForCaller,
} from './campaignsMerchandiseWrite.js';
import {
  GIFTS_SEARCH_DESCRIPTION,
  POINTS_SUMMARY_DESCRIPTION,
  giftsSearchInputSchema,
  giftsSearchOutputSchema,
  giftsSearchText,
  pointsGiftsToolError,
  pointsSummaryInputSchema,
  pointsSummaryOutputSchema,
  pointsSummaryText,
  searchGiftsForCaller,
  summarizePointsForCaller,
} from './pointsGiftsRead.js';

import { CHAT_UPLOADS, chatDownloadHostname, chatUploadError, chatUploadInput, chatUploadOutput, chatUploadPrepareOutput, storeChatUpload } from './chatFileUpload.js';
import { readChatUploadApp, uploadAppResourceMeta, uploadAppResult, uploadAppToolMeta } from './chatFileUploadApp.js';
import { beginDirectPdf, beginDirectPdfSchema, directPdfOrigin, finishDirectPdf, finishDirectPdfSchema } from './walletsDirectUpload.js';
import { z } from 'zod';
import { ApiError } from '../../utils/errors.js';
import { POINTS_RECIPIENTS_URI, POINTS_RECIPIENTS_LEGACY_URIS, POINTS_SETUP_URI, POINTS_SETUP_LEGACY_URIS, POINTS_SETUP_SCOPE, POINTS_SEND_SCOPE, POINTS_STEP_URI, POINTS_STEP_LEGACY_URIS,
  openPointsSetup, openPointsStep, pointsRecipientsOpenSchema, pointsSetupAction, pointsSetupActionSchema, pointsSetupFile,
  pointsSetupFileSchema, pointsSetupOpenSchema, pointsStepOpenSchema } from './pointsSetup.js';
import { pointsNarration, pointsNarrationInstructions, pointsNarrationSchema } from './pointsNarration.js';
import { pointsSetupErrorPayload } from './pointsSetupErrors.js';
import { readPointsSetupApp } from './pointsSetupApp.js';
import { registerSwagConversationTools } from './swagConversationTools.js';
import { registerStoreCreateTools } from './storeCreateTools.js';
import { registerWalletSetupUiTools } from './walletSetupTools.js';
import { beginPointsUpload, beginPointsUploadSchema, directPointsUploadOrigin, finishPointsUpload, finishPointsUploadSchema,
  POINTS_IMPORT_SCOPES } from './pointsDirectUpload.js';

/**
 * Stateless JSON handler. A fresh server is built per request and nothing is
 * stored between calls, so any of the three API replicas can serve the next
 * request. Subscription streams are refused because an in-memory listen bus
 * would not be shared across replicas.
 */
function requireScopes(...scopes) {
  const required = [...scopes];
  return ({ authInfo } = {}) => {
    if (!authInfo) return;
    const active = Array.isArray(authInfo.scopes) ? authInfo.scopes : [];
    const activeSet = new Set(active);
    if (required.every((scope) => activeSet.has(scope))) return;
    // Preserve already-granted scopes during RFC 9728 incremental step-up so
    // re-authorization does not drop existing read/write permissions.
    return { scopes: [...new Set([...active, ...required])] };
  };
}

function requireAnyScope(...scopes) {
  return ({ authInfo } = {}) => {
    if (!authInfo) return;
    const active = Array.isArray(authInfo.scopes) ? authInfo.scopes : [];
    const activeSet = new Set(active);
    if (scopes.some((scope) => activeSet.has(scope))) return;
    return { scopes: [...new Set([...active, ...scopes])] };
  };
}
const pointsSetupScopeChallenge = requireScopes(...POINTS_SETUP_SCOPE);
const pointsSendScopeChallenge = requireScopes(...POINTS_SETUP_SCOPE, ...POINTS_SEND_SCOPE);

export const shelfMerchMcpHandler = createMcpHandler(
  () => {
    const server = new McpServer({ name: 'shelfmerch', version: '0.1.0' });
    const registerResultTool = (...args) => registerWorkspaceResultTool(server, ...args);
    const walletTopupEnabled = mcpWalletTopupEnabled();
    const conversationalSwag = mcpGuidedSwagEnabled();
    const freshSwagGuidance = conversationalSwag
      ? 'For a new Create Swag Collection request, use collections_open_swag_setup. If there is already a legacy Swag Collection in this conversation, continue using its existing tools.' : '';
    registerStoreCreateTools(server, requireScopes, CATALOG_PRODUCT_CARD_MIME);
    registerWalletSetupUiTools(server, requireScopes, CATALOG_PRODUCT_CARD_MIME);
    if (conversationalSwag) registerSwagConversationTools(server, requireScopes, CATALOG_PRODUCT_CARD_MIME);
    for (const [index, uri] of [MCP_RESULT_CARD_URI, ...MCP_RESULT_CARD_LEGACY_URIS].entries()) server.registerResource(index ? `workspace_result_card_legacy_${index}` : 'workspace_result_card', uri, {
      title: 'ShelfMerch workspace result',
      mimeType: MCP_RESULT_CARD_MIME,
      scopeChallenge: requireAnyScope('wallets:read', 'wallets:setup', 'wallets:allocate', 'orders:read',
        'employees:read', 'employees:write', 'entities:read', 'entities:write', 'shops:write',
        'shops:publish', 'shops:catalog', 'campaigns:read', 'campaigns:draft', 'campaigns:send', 'campaigns:merchandise', 'gifts:read'),
      _meta: { ui: { prefersBorder: false } },
    }, async () => readWorkspaceResultCard(uri));
    server.server.registerCapabilities({
      extensions: {
        'io.modelcontextprotocol/ui': {
          mimeTypes: [CATALOG_PRODUCT_CARD_MIME],
        },
      },
    });
    for (const [index, uri] of [POINTS_SETUP_URI, ...POINTS_SETUP_LEGACY_URIS].entries()) {
      server.registerResource(index === 0 ? 'points_setup' : `points_setup_legacy_${index}`, uri, {
        title: 'Set up Send Points', mimeType: CATALOG_PRODUCT_CARD_MIME,
        scopeChallenge: staticWidgetScopeChallenge(requireScopes, ...POINTS_SETUP_SCOPE),
      }, async () => readPointsSetupApp(uri));
    }
    const conversationalPoints = mcpConversationalPointsEnabled();
    server.registerTool('campaigns_open_points_setup', {
      title: 'Set up Send Points',
      description: conversationalPoints
        ? 'Open a new Send Points setup for company administrators. For follow-ups or requests to reopen an existing campaign, use campaigns_open_points_step. ' + pointsNarrationInstructions
        : 'Open the interactive Send Points setup for company administrators. Choose the store and campaign name, then onboard or select employees. If this conversation already has a setupId, pass it to resume. Opening the card does not create a campaign.',
      scopeChallenge: requireScopes(...POINTS_SETUP_SCOPE), inputSchema: pointsSetupOpenSchema,
      outputSchema: z.object({ setupId: z.string().optional(), ...pointsNarrationSchema.partial().shape }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      _meta: { ...uploadAppToolMeta({ uri: POINTS_SETUP_URI }), 'openai/widgetAccessible': true,
        securitySchemes: [{ type: 'oauth2', scopes: POINTS_SETUP_SCOPE }] },
    }, async (args, ctx) => {
      try {
        const setup = await openPointsSetup(ctx, args, { conversational: conversationalPoints, fullConversation: conversationalPoints });
        const publicResult = setup.flowCard
          ? pointsNarration(setup.flowCard.summary ? 'setupComplete' : 'setup', { currency: setup.currency })
          : conversationalPoints ? {} : { setupId: setup.setupId };
        return { structuredContent: publicResult, _meta: { setup },
          content: setup.flowCard ? [] : [{ type: 'text', text: 'Continue in the Send Points setup card.' }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error instanceof ApiError ? error.message : 'Could not open Send Points.' }] };
      }
    });
    if (conversationalPoints) {
      for (const [index, uri] of [POINTS_STEP_URI, ...POINTS_STEP_LEGACY_URIS].entries()) {
        const name = index === 0 ? 'points_step' : `points_step_legacy_${index}`;
        server.registerResource(name, uri, {
          title: 'Send Points', mimeType: CATALOG_PRODUCT_CARD_MIME, scopeChallenge: staticWidgetScopeChallenge(requireScopes, ...POINTS_SETUP_SCOPE),
        }, async () => readPointsSetupApp(uri));
      }
      server.registerTool('campaigns_open_points_step', {
        title: 'Continue Send Points',
        description: 'For a Send Points widget follow-up, call once with sendPoints.reference from model context. If the reference is unavailable or expired, ask for the campaign name. To reopen a campaign the user identifies by name, pass campaignName and resume=true. ' + pointsNarrationInstructions,
        scopeChallenge: requireScopes(...POINTS_SETUP_SCOPE), inputSchema: pointsStepOpenSchema,
        outputSchema: pointsNarrationSchema,
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        _meta: uploadAppToolMeta({ uri: POINTS_STEP_URI }),
      }, async (args, ctx) => {
        try {
          const setup = await openPointsStep(ctx, args);
          const { narration, ...widget } = setup;
          return { structuredContent: narration, _meta: { setup: widget }, content: [] };
        } catch (error) {
          return { isError: true, content: [{ type: 'text', text: error instanceof ApiError && error.status < 500
            ? error.message : 'Could not open the current Send Points step.' }] };
        }
      });
      for (const [index, uri] of [POINTS_RECIPIENTS_URI, ...POINTS_RECIPIENTS_LEGACY_URIS].entries()) {
        server.registerResource(index ? `points_recipients_legacy_${index}` : 'points_recipients', uri, {
          title: 'Add campaign recipients', mimeType: CATALOG_PRODUCT_CARD_MIME, scopeChallenge: staticWidgetScopeChallenge(requireScopes, ...POINTS_SETUP_SCOPE),
        }, async () => readPointsSetupApp(uri));
      }
      server.registerTool('campaigns_open_points_recipients', {
        title: 'Add campaign recipients',
        description: 'Compatibility tool for an existing chat that already contains a legacy recipient-card request. For new follow-ups use Continue Send Points. ' + pointsNarrationInstructions,
        scopeChallenge: requireScopes(...POINTS_SETUP_SCOPE), inputSchema: pointsRecipientsOpenSchema,
        outputSchema: pointsNarrationSchema,
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        _meta: { ...uploadAppToolMeta({ uri: POINTS_RECIPIENTS_URI }), securitySchemes: [{ type: 'oauth2', scopes: POINTS_SETUP_SCOPE }] },
      }, async (args, ctx) => {
        try {
          const setup = await openPointsStep(ctx, args, { legacyOnly: true });
          const { narration, ...widget } = setup;
          return { structuredContent: narration, _meta: { setup: widget }, content: [] };
        } catch (error) {
          return { isError: true, content: [{ type: 'text', text: error instanceof ApiError && error.status < 500
            ? error.message : 'Could not open campaign recipients.' }] };
        }
      });
    }
    server.registerTool('campaigns_points_setup_action', {
      title: 'Update Send Points setup',
      description: 'Applies actions initiated in the Send Points setup card. Save employee records and send campaigns only after confirmation in the card. Recoverable business outcomes such as a duplicate campaign name return success=false with a friendly message instead of an MCP tool error.',
      inputSchema: pointsSetupActionSchema,
      scopeChallenge: context => {
        const action = context.request.params?.arguments?.action;
        return action === 'reviewSend' || action === 'send'
          ? pointsSendScopeChallenge(context)
          : pointsSetupScopeChallenge(context);
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      _meta: { ...collectionPickerAppToolMeta(), securitySchemes: [{ type: 'oauth2', scopes: POINTS_SETUP_SCOPE }] },
    }, async (args, ctx) => {
      try {
        const result = await pointsSetupAction(ctx, args);
        if (!conversationalPoints && args.action === 'configure') return { structuredContent: result, _meta: { setupResult: result }, content: [] };
        return { _meta: { setupResult: result }, content: [] };
      }
      catch (error) {
        return pointsSetupErrorPayload(error);
      }
    });
    const importScopes = POINTS_IMPORT_SCOPES;
    server.registerTool('campaigns_points_setup_import', {
      title: 'Review employee spreadsheet',
      description: 'Validate an uploaded spreadsheet for the current Send Points setup without creating contacts.',
      inputSchema: pointsSetupFileSchema, scopeChallenge: requireScopes(...importScopes),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      _meta: { ...collectionPickerAppToolMeta(), 'openai/fileParams': ['file'],
        securitySchemes: [{ type: 'oauth2', scopes: importScopes }] },
    }, async (args, ctx) => {
      try { return { _meta: { setupResult: await pointsSetupFile(ctx, args) }, content: [] }; }
      catch (error) {
        if (['FILE_HOST_NOT_ALLOWED', 'FILE_LINK_EXPIRED', 'FILE_DOWNLOAD_FAILED'].includes(error?.code)) {
          logger.warn({
            tool: 'campaigns_points_setup_import', requestId: getRequestContext()?.requestId,
            downloadHost: chatDownloadHostname(args.file.download_url), errCode: error.code,
            stage: error.details?.stage, httpStatus: error.details?.httpStatus, timedOut: error.details?.timedOut,
          }, 'MCP spreadsheet download failed');
          return { isError: true, structuredContent: { code: error.code },
            content: [{ type: 'text', text: chatUploadError(error) }] };
        }
        return { isError: true, structuredContent: { code: error instanceof ApiError && error.code ? error.code : 'IMPORT_FAILED' },
          content: [{ type: 'text', text: error instanceof ApiError && error.status < 500
          ? error.message : 'Could not read the spreadsheet. Try again.' }] };
      }
    });
    if (directPointsUploadOrigin()) {
      for (const [name, title, inputSchema, handler] of [
        ['campaigns_points_setup_begin_upload', 'Authorize a spreadsheet upload', beginPointsUploadSchema, beginPointsUpload],
        ['campaigns_points_setup_finish_upload', 'Review an uploaded spreadsheet', finishPointsUploadSchema, finishPointsUpload],
      ]) {
        server.registerTool(name, {
          title, inputSchema, scopeChallenge: requireScopes(...importScopes),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
          _meta: { ...collectionPickerAppToolMeta(), securitySchemes: [{ type: 'oauth2', scopes: importScopes }] },
        }, async (args, ctx) => {
          try { return { _meta: { setupResult: await handler(ctx, args) }, content: [] }; }
          catch (error) {
            const safe = error instanceof ApiError;
            return { isError: true, structuredContent: { code: safe && error.code ? error.code : 'DIRECT_UPLOAD_FAILED' },
              content: [{ type: 'text', text: safe ? error.message : 'ShelfMerch could not complete the spreadsheet upload. Try again.' }] };
          }
        });
      }
    }
    if (directPdfOrigin()) {
      for (const [name, inputSchema, handler] of [
        ['wallets_begin_direct_pdf_upload', beginDirectPdfSchema, beginDirectPdf],
        ['wallets_finish_direct_pdf_upload', finishDirectPdfSchema, finishDirectPdf],
      ]) {
        server.registerTool(name, {
          description: 'Authorize or verify a PDF against its existing wallet document ticket.',
          inputSchema, scopeChallenge: requireScopes('wallets:setup'),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
          _meta: { ...collectionPickerAppToolMeta(), securitySchemes: [{ type: 'oauth2', scopes: ['wallets:setup'] }] },
        }, async (args, ctx) => {
          try { return { _meta: { directPdf: await handler(ctx, args) }, content: [] }; }
          catch (error) {
            const status = error?.$metadata?.httpStatusCode;
            const allowedCodes = ['FORBIDDEN', 'NOT_FOUND', 'CONFIRMATION_UNAVAILABLE', 'CONFIRMATION_EXPIRED',
              'CONFIRMATION_REUSED', 'INVALID_FILE', 'UNSUPPORTED_FILE_TYPE', 'PRIVATE_STORAGE_UNAVAILABLE'];
            logger.warn({
              tool: name, requestId: getRequestContext()?.requestId,
              code: allowedCodes.includes(error?.code) ? error.code : undefined,
              s3Status: Number.isInteger(status) && status >= 400 && status <= 599 ? status : undefined,
            }, 'MCP direct PDF upload failed');
            return { isError: true, content: [{ type: 'text', text: 'ShelfMerch could not complete the direct PDF upload.' }] };
          }
        });
      }
    }
    for (const config of Object.values(CHAT_UPLOADS)) {
      const securitySchemes = [{ type: 'oauth2', scopes: [config.scope] }];
      for (const [index, uri] of [config.uri, ...config.legacyUris].entries()) {
        const name = index ? config.tool + '_legacy_' + index : config.tool;
        server.registerResource(name, uri, {
          title: config.title,
          mimeType: CATALOG_PRODUCT_CARD_MIME,
          scopeChallenge: staticWidgetScopeChallenge(requireScopes,
            config === CHAT_UPLOADS.document ? STATIC_WIDGET_READ_SCOPE : config.scope),
          _meta: uploadAppResourceMeta,
        }, async () => readChatUploadApp({ ...config, uri }));
      }
      server.registerTool(config.tool, {
        title: config.title,
        description: 'Store one user-selected file against its existing ShelfMerch upload ticket.',
        inputSchema: chatUploadInput,
        outputSchema: chatUploadOutput,
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
        scopeChallenge: requireScopes(config.scope),
        _meta: {
          ui: { visibility: ['app'] },
          'openai/widgetAccessible': true,
          'openai/visibility': 'private',
          'openai/fileParams': ['file'],
          securitySchemes,
        },
      }, async (args, ctx) => {
        try {
          const structuredContent = await storeChatUpload(config, ctx, args);
          return { structuredContent, content: [{ type: 'text', text: 'File stored and verified by ShelfMerch.' }] };
        } catch (error) {
          logger.warn({
            tool: config.tool,
            requestId: getRequestContext()?.requestId,
            ticketId: args.ticketId,
            errCode: error?.code || 'FILE_UPLOAD_FAILED',
            downloadHost: chatDownloadHostname(args.file.download_url),
          }, 'MCP file transfer failed');
          return { isError: true, content: [{ type: 'text', text: chatUploadError(error) }] };
        }
      });
    }
    for (const [index, uri] of [CATALOG_PRODUCT_CARD_URI, ...CATALOG_PRODUCT_CARD_LEGACY_URIS].entries()) server.registerResource(
      index ? `catalog_product_card_legacy_${index}` : 'catalog_product_card',
      uri,
      {
        title: 'Catalog product card',
        description:
          'Read-only cards for catalog_search and catalog_get_product. It has no product records of its own.',
        mimeType: CATALOG_PRODUCT_CARD_MIME,
        scopeChallenge: requireScopes('catalog:read'),
        _meta: catalogProductCardResourceMeta(),
      },
      async () => readCatalogProductCard(uri),
    );
    for (const [index, uri] of [KIT_CATALOG_CARD_URI, ...KIT_CATALOG_CARD_LEGACY_URIS].entries()) server.registerResource(
      index ? `catalog_kit_card_legacy_${index}` : 'catalog_kit_card',
      uri,
      {
        title: 'Kit catalog card',
        description:
          'Read-only cards for kits_list, kits_get, kits_list_curated, and kits_get_curated. It does not send a kit or copy a curated kit.',
        mimeType: KIT_CATALOG_CARD_MIME,
        scopeChallenge: requireAnyScope('catalog:read', 'campaigns:read'),
        _meta: kitCatalogCardResourceMeta(),
      },
      async () => readKitCatalogCard(uri),
    );
    for (const [name, uri] of [
      ['collection_product_picker', COLLECTION_PICKER_APP_URI],
      ...COLLECTION_PICKER_LEGACY_URIS.map((uri, index) => ['collection_product_picker_legacy_' + (index + 1), uri]),
    ]) server.registerResource(
      name,
      uri,
      {
        title: 'Collection product picker',
        description:
          'In-chat picker for collections_prepare_product_picker. It loads catalog products through picker tools and does not publish a collection.',
        mimeType: COLLECTION_PICKER_APP_MIME,
        scopeChallenge: staticWidgetScopeChallenge(requireScopes, 'shops:publish'),
        _meta: collectionPickerAppResourceMeta(),
      },
      async () => readCollectionPickerApp(uri),
    );
    server.registerTool(
      'catalog_search',
      {
        title: 'Search catalog',
        description: conversationalSwag
          ? CATALOG_SEARCH_DESCRIPTION
            .replace('To choose products for a collection, call collections_prepare_product_picker. That picker opens inside ChatGPT when MCP Apps UI is available. Do not ask the user to type product ids.', 'To choose products for a new swag collection, use collections_open_swag_setup and follow its interactive cards. Do not ask the user to type product ids.')
            .replace('A new swag collection starts with collections_get_swag_workflow. Follow its step before searching or publishing.', freshSwagGuidance)
          : CATALOG_SEARCH_DESCRIPTION,
        inputSchema: catalogSearchInputSchema,
        outputSchema: catalogSearchOutputSchema,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        scopeChallenge: requireScopes('catalog:read'),
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: ['catalog:read'] }],
          ...catalogProductCardToolMeta(),
        },
      },
      async (args, ctx) => {
        try {
          const output = await searchCatalog(args);
          return {
            content: catalogSearchContent(output, { cardVisible: catalogCardVisibleFromContext(ctx) }),
            structuredContent: output,
          };
        } catch (err) {
          logger.error({ errName: err?.name, errCode: err?.code }, 'MCP catalog_search failed');
          return {
            isError: true,
            content: [{ type: 'text', text: 'Catalog search failed.' }],
          };
        }
      },
    );
    server.registerTool(
      'catalog_get_product',
      {
        title: 'Get catalog product',
        description: CATALOG_GET_PRODUCT_DESCRIPTION,
        inputSchema: catalogGetProductInputSchema,
        outputSchema: catalogGetProductOutputSchema,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        scopeChallenge: requireScopes('catalog:read'),
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: ['catalog:read'] }],
          ...catalogProductCardToolMeta(),
        },
      },
      async (args, ctx) => {
        try {
          const output = await getCatalogProduct(args.productId);
          if (!output) {
            return {
              isError: true,
              content: [{ type: 'text', text: 'Product not found.' }],
            };
          }
          return {
            content: catalogProductContent(output, { cardVisible: catalogCardVisibleFromContext(ctx) }),
            structuredContent: output,
          };
        } catch (err) {
          logger.error({ errName: err?.name, errCode: err?.code }, 'MCP catalog_get_product failed');
          return {
            isError: true,
            content: [{ type: 'text', text: 'Product lookup failed.' }],
          };
        }
      },
    );
    server.registerTool(
      'products_get_design_options',
      {
        title: 'Get product design options',
        description: PRODUCTS_GET_DESIGN_OPTIONS_DESCRIPTION,
        inputSchema: productDesignOptionsInputSchema,
        outputSchema: productDesignOptionsOutputSchema,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        scopeChallenge: requireScopes('catalog:read'),
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: ['catalog:read'] }],
        },
      },
      async (args) => {
        try {
          const output = await getProductDesignOptions(args.productId);
          return {
            content: [{ type: 'text', text: productDesignOptionsText(output) }],
            structuredContent: output,
          };
        } catch (err) {
          logger.error({ errName: err?.name, errCode: err?.code }, 'MCP products_get_design_options failed');
          return {
            isError: true,
            content: [{ type: 'text', text: productDesignOptionsError(err, 'Product design options failed.') }],
          };
        }
      },
    );
    server.registerTool(
      'catalog_list_categories',
      {
        title: 'List catalog categories',
        description: conversationalSwag ? CATALOG_LIST_CATEGORIES_DESCRIPTION.replace('For a new swag collection, call collections_get_swag_workflow first. Show these categories only after that workflow asks for them.', freshSwagGuidance) : CATALOG_LIST_CATEGORIES_DESCRIPTION,
        inputSchema: catalogListCategoriesInputSchema,
        outputSchema: catalogListCategoriesOutputSchema,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        scopeChallenge: requireScopes('catalog:read'),
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: ['catalog:read'] }],
        },
      },
      async () => {
        try {
          const output = await listCatalogCategories();
          return {
            content: [{ type: 'text', text: catalogCategoriesText(output) }],
            structuredContent: output,
          };
        } catch (err) {
          logger.error({ errName: err?.name, errCode: err?.code }, 'MCP catalog_list_categories failed');
          return {
            isError: true,
            content: [{ type: 'text', text: 'Category list failed.' }],
          };
        }
      },
    );
    registerResultTool(
      'orders_search',
      {
        title: 'Search orders',
        description: ORDERS_SEARCH_DESCRIPTION,
        inputSchema: ordersSearchInputSchema,
        outputSchema: ordersSearchOutputSchema,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        scopeChallenge: requireScopes('orders:read'),
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: ['orders:read'] }],
        },
      },
      async (args, ctx) => {
        try {
          const output = await searchOrdersForCaller(ctx, args);
          return {
            content: [{ type: 'text', text: ordersSearchText(output) }],
            structuredContent: output,
          };
        } catch (err) {
          logger.error({ errName: err?.name, errCode: err?.code }, 'MCP orders_search failed');
          return {
            isError: true,
            content: [{ type: 'text', text: orderToolError(err, 'Order search failed.') }],
          };
        }
      },
    );
    registerResultTool(
      'orders_get',
      {
        title: 'Get order',
        description: ORDERS_GET_DESCRIPTION,
        inputSchema: ordersGetInputSchema,
        outputSchema: ordersGetOutputSchema,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        scopeChallenge: requireScopes('orders:read'),
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: ['orders:read'] }],
        },
      },
      async (args, ctx) => {
        try {
          const output = await getOrderForCaller(ctx, args.orderId);
          return {
            content: [{ type: 'text', text: orderDetailText(output) }],
            structuredContent: output,
          };
        } catch (err) {
          logger.error({ errName: err?.name, errCode: err?.code }, 'MCP orders_get failed');
          return {
            isError: true,
            content: [{ type: 'text', text: orderToolError(err, 'Order lookup failed.') }],
          };
        }
      },
    );
    registerResultTool(
      'campaigns_search',
      {
        title: 'Search campaigns',
        description: CAMPAIGNS_SEARCH_DESCRIPTION,
        inputSchema: campaignsSearchInputSchema,
        outputSchema: campaignsSearchOutputSchema,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        scopeChallenge: requireScopes('campaigns:read'),
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: ['campaigns:read'] }],
        },
      },
      async (args, ctx) => {
        try {
          const output = await searchCampaignsForCaller(ctx, args);
          return {
            content: [{ type: 'text', text: campaignsSearchText(output) }],
            structuredContent: output,
          };
        } catch (err) {
          logger.error({ errName: err?.name, errCode: err?.code }, 'MCP campaigns_search failed');
          return {
            isError: true,
            content: [{ type: 'text', text: campaignToolError(err, 'Campaign search failed.') }],
          };
        }
      },
    );
    registerResultTool(
      'campaigns_get',
      {
        title: 'Get campaign',
        description: CAMPAIGNS_GET_DESCRIPTION,
        inputSchema: campaignsGetInputSchema,
        outputSchema: campaignsGetOutputSchema,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        scopeChallenge: requireScopes('campaigns:read'),
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: ['campaigns:read'] }],
        },
      },
      async (args, ctx) => {
        try {
          const output = await getCampaignForCaller(ctx, args.campaignId);
          return {
            content: [{ type: 'text', text: campaignDetailText(output) }],
            structuredContent: output,
          };
        } catch (err) {
          logger.error({ errName: err?.name, errCode: err?.code }, 'MCP campaigns_get failed');
          return {
            isError: true,
            content: [{ type: 'text', text: campaignToolError(err, 'Campaign lookup failed.') }],
          };
        }
      },
    );
    registerResultTool(
      'wallet_list_balances',
      {
        title: 'Organisation Budget Overview',
        description: WALLET_BALANCES_DESCRIPTION,
        inputSchema: walletBalancesInputSchema,
        outputSchema: walletBalancesOutputSchema,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        scopeChallenge: requireScopes('wallets:read'),
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: ['wallets:read'] }],
        },
      },
      async (_args, ctx) => {
        try {
          const output = await listBalancesForCaller(ctx);
          return {
            content: [{ type: 'text', text: walletBalancesText(output) }],
            structuredContent: output,
          };
        } catch (err) {
          logger.error({ errName: err?.name, errCode: err?.code }, 'MCP wallet_list_balances failed');
          return {
            isError: true,
            content: [{ type: 'text', text: walletToolError(err, 'Wallet list failed.') }],
          };
        }
      },
      (title, result, ctx) => walletOverviewCard(title, result.structuredContent, ctx, walletTopupEnabled),
    );
    registerResultTool(
      'wallet_list_transactions',
      {
        title: 'List wallet transactions',
        description: WALLET_TRANSACTIONS_DESCRIPTION,
        inputSchema: walletTransactionsInputSchema,
        outputSchema: walletTransactionsOutputSchema,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        scopeChallenge: requireScopes('wallets:read'),
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: ['wallets:read'] }],
        },
      },
      async (args, ctx) => {
        try {
          const output = await listTransactionsForCaller(ctx, args);
          return {
            content: [{ type: 'text', text: walletTransactionsText(output) }],
            structuredContent: output,
          };
        } catch (err) {
          logger.error({ errName: err?.name, errCode: err?.code }, 'MCP wallet_list_transactions failed');
          return {
            isError: true,
            content: [{ type: 'text', text: walletToolError(err, 'Transaction list failed.') }],
          };
        }
      },
    );
    registerResultTool(
      'employees_search',
      {
        title: 'Search employees',
        description: EMPLOYEES_SEARCH_DESCRIPTION,
        inputSchema: employeesSearchInputSchema,
        outputSchema: employeesSearchOutputSchema,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        scopeChallenge: requireScopes('employees:read'),
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: ['employees:read'] }],
        },
      },
      async (args, ctx) => {
        try {
          const output = await searchEmployeesForCaller(ctx, args);
          return {
            content: [{ type: 'text', text: employeesSearchText(output) }],
            structuredContent: output,
          };
        } catch (err) {
          logger.error({ errName: err?.name, errCode: err?.code }, 'MCP employees_search failed');
          return {
            isError: true,
            content: [{ type: 'text', text: employeeToolError(err, 'Employee search failed.') }],
          };
        }
      },
    );
    registerResultTool(
      'employees_get',
      {
        title: 'Get employee',
        description: EMPLOYEES_GET_DESCRIPTION,
        inputSchema: employeesGetInputSchema,
        outputSchema: employeesGetOutputSchema,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        scopeChallenge: requireScopes('employees:read'),
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: ['employees:read'] }],
        },
      },
      async (args, ctx) => {
        try {
          const output = await getEmployeeForCaller(ctx, args.contactId);
          return {
            content: [{ type: 'text', text: employeeDetailText(output) }],
            structuredContent: output,
          };
        } catch (err) {
          logger.error({ errName: err?.name, errCode: err?.code }, 'MCP employees_get failed');
          return {
            isError: true,
            content: [{ type: 'text', text: employeeToolError(err, 'Employee lookup failed.') }],
          };
        }
      },
    );
    registerResultTool(
      'points_summary',
      {
        title: 'Summarize points credits',
        description: POINTS_SUMMARY_DESCRIPTION,
        inputSchema: pointsSummaryInputSchema,
        outputSchema: pointsSummaryOutputSchema,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        scopeChallenge: requireScopes('wallets:read'),
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: ['wallets:read'] }],
        },
      },
      async (_args, ctx) => {
        try {
          const output = await summarizePointsForCaller(ctx);
          return {
            content: [{ type: 'text', text: pointsSummaryText(output) }],
            structuredContent: output,
          };
        } catch (err) {
          logger.error({ errName: err?.name, errCode: err?.code }, 'MCP points_summary failed');
          return {
            isError: true,
            content: [{ type: 'text', text: pointsGiftsToolError(err, 'Points summary failed.') }],
          };
        }
      },
    );
    registerResultTool(
      'gifts_search',
      {
        title: 'Search gifts',
        description: GIFTS_SEARCH_DESCRIPTION,
        inputSchema: giftsSearchInputSchema,
        outputSchema: giftsSearchOutputSchema,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        scopeChallenge: requireScopes('gifts:read'),
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: ['gifts:read'] }],
        },
      },
      async (args, ctx) => {
        try {
          const output = await searchGiftsForCaller(ctx, args);
          return {
            content: [{ type: 'text', text: giftsSearchText(output) }],
            structuredContent: output,
          };
        } catch (err) {
          logger.error({ errName: err?.name, errCode: err?.code }, 'MCP gifts_search failed');
          return {
            isError: true,
            content: [{ type: 'text', text: pointsGiftsToolError(err, 'Gift search failed.') }],
          };
        }
      },
    );
    const employeeWriteTools = [
      ['employees_prepare_create', 'Prepare employee create', EMPLOYEES_PREPARE_CREATE_DESCRIPTION, employeesPrepareCreateInputSchema, employeesPrepareCreateOutputSchema, false, prepareEmployeeCreateForCaller, 'Employee create preview failed.'],
      ['employees_execute_create', 'Create employee', EMPLOYEES_EXECUTE_CREATE_DESCRIPTION, employeesExecuteCreateInputSchema, employeesExecuteCreateOutputSchema, true, executeEmployeeCreateForCaller, 'Employee create failed.'],
      ['employees_prepare_update', 'Prepare employee update', EMPLOYEES_PREPARE_UPDATE_DESCRIPTION, employeesPrepareUpdateInputSchema, employeesPrepareUpdateOutputSchema, false, prepareEmployeeUpdateForCaller, 'Employee update preview failed.'],
      ['employees_execute_update', 'Update employee', EMPLOYEES_EXECUTE_UPDATE_DESCRIPTION, employeesExecuteUpdateInputSchema, employeesExecuteUpdateOutputSchema, true, executeEmployeeUpdateForCaller, 'Employee update failed.'],
    ];
    for (const [name, title, description, inputSchema, outputSchema, idempotent, call, fallback] of employeeWriteTools) {
      registerResultTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: idempotent,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('employees:write'),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: ['employees:write'] }],
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            return {
              content: [{ type: 'text', text: employeeWriteText(output, title) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: employeeWriteError(err, fallback) }],
            };
          }
        },
      );
    }
    const pointsDraftTools = [
      ['campaigns_prepare_points_draft', 'Prepare points draft', CAMPAIGNS_PREPARE_POINTS_DRAFT_DESCRIPTION, campaignsPreparePointsDraftInputSchema, campaignsPreparePointsDraftOutputSchema, false, preparePointsDraftForCaller, 'Campaign draft preview failed.'],
      ['campaigns_execute_points_draft', 'Save points draft', CAMPAIGNS_EXECUTE_POINTS_DRAFT_DESCRIPTION, campaignsExecutePointsDraftInputSchema, campaignsExecutePointsDraftOutputSchema, true, executePointsDraftForCaller, 'Campaign draft save failed.'],
    ];
    for (const [name, title, description, inputSchema, outputSchema, idempotent, call, fallback] of pointsDraftTools) {
      registerResultTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: idempotent,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('campaigns:draft'),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: ['campaigns:draft'] }],
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            return {
              content: [{ type: 'text', text: pointsDraftText(output, title) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: pointsDraftError(err, fallback) }],
            };
          }
        },
      );
    }
    const shopReadTools = [
      ['shops_list', 'List stores', SHOPS_LIST_DESCRIPTION, shopsListInputSchema, shopsListOutputSchema, listShopsForCaller, 'Store list failed.'],
      ['shops_get', 'Get store', SHOPS_GET_DESCRIPTION, shopsGetInputSchema, shopsGetOutputSchema, getShopForCaller, 'Store lookup failed.'],
    ];
    for (const [name, title, description, inputSchema, outputSchema, call, fallback] of shopReadTools) {
      registerResultTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('shops:write'),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: ['shops:write'] }],
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            return {
              content: [{ type: 'text', text: shopsReadText(output, title) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: shopsReadError(err, fallback) }],
            };
          }
        },
      );
    }
    const shopAssetUploadTools = [
      ['shops_prepare_logo_upload', 'Open store logo upload', 'Open the in-chat PNG logo uploader during store creation or update. Keep the existing store details and use the verified logoTicketId when preparing the preview (if ticketId is unavailable from context, call shops_get_asset_upload with kind="logo"). Never expose tool names, parameter names, ticket IDs, or confirmation IDs in user-facing messages. Wait for explicit confirmation before executing.', shopsPrepareAssetUploadInputSchema.omit({ kind: true }), chatUploadPrepareOutput, false, (ctx, args) =>
        prepareShopAssetUploadForCaller(ctx, { ...args, kind: 'logo' }), 'Store logo upload ticket failed.', shopAssetUploadText, shopAssetUploadError],
      ['shops_prepare_asset_upload', 'Prepare store asset upload', SHOPS_PREPARE_ASSET_UPLOAD_DESCRIPTION, shopsPrepareAssetUploadInputSchema, shopsPrepareAssetUploadOutputSchema, false, prepareShopAssetUploadForCaller, 'Store asset upload ticket failed.', shopAssetUploadText, shopAssetUploadError],
      ['shops_get_asset_upload', 'Get store asset upload', SHOPS_GET_ASSET_UPLOAD_DESCRIPTION, shopsGetAssetUploadInputSchema, shopsGetAssetUploadOutputSchema, true, getShopAssetUploadForCaller, 'Store asset upload status failed.', shopAssetUploadText, shopAssetUploadError],
      ['products_prepare_artwork_upload', 'Prepare product artwork upload', PRODUCT_ARTWORK_PREPARE_UPLOAD_DESCRIPTION, productArtworkPrepareUploadInputSchema, productArtworkPrepareUploadOutputSchema, false, async (ctx, args) => {
        const workflow = ctx.authInfo?.scopes?.includes('shops:publish') ? await getSwagWorkflowForCaller(ctx) : null;
        const swagCollectionId = workflow?.step === 'artwork' ? workflow.collectionId : undefined;
        return { ...await prepareProductArtworkUploadForCaller(ctx, args, swagCollectionId), swagCollectionId };
      }, 'Product artwork upload ticket failed.', productArtworkText, productArtworkError],
      ['products_prepare_picker_artwork_upload', 'Prepare picker artwork upload', 'Prepare the artwork upload within a saved draft picker.', collectionPickerConfirmInputSchema, productArtworkPrepareUploadOutputSchema, false, async (ctx, args) => {
        const swagCollectionId = await requireSavedSwagPickerForCaller(ctx, args);
        return { ...await prepareProductArtworkUploadForCaller(ctx, {}, swagCollectionId), swagCollectionId };
      }, 'Product artwork upload ticket failed.', productArtworkText, productArtworkError],
      ['products_get_artwork_upload', 'Get product artwork upload', PRODUCT_ARTWORK_GET_UPLOAD_DESCRIPTION, productArtworkGetUploadInputSchema, productArtworkGetUploadOutputSchema, true, getProductArtworkUploadForCaller, 'Product artwork upload status failed.', productArtworkText, productArtworkError],
    ];
    for (const [name, title, description, inputSchema, outputSchema, idempotent, call, fallback, textFor, errorFor] of shopAssetUploadTools) {
      const pickerArtwork = name === 'products_prepare_picker_artwork_upload';
      const legacySwagAsset = conversationalSwag && ['products_prepare_artwork_upload', 'products_get_artwork_upload'].includes(name);
      const uploadApp = name === 'shops_prepare_logo_upload' ? CHAT_UPLOADS.logo
        : pickerArtwork || name === 'products_prepare_artwork_upload' ? CHAT_UPLOADS.artwork : null;
      server.registerTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema: uploadApp ? chatUploadPrepareOutput : outputSchema,
          annotations: {
            readOnlyHint: name.includes('_get_'),
            destructiveHint: false,
            idempotentHint: idempotent,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('shops:write'),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: ['shops:write'] }],
            ...(pickerArtwork ? collectionPickerAppToolMeta() : uploadApp ? uploadAppToolMeta(uploadApp) : {}),
            ...(legacySwagAsset ? { 'openai/visibility': 'private' } : {}),
            ...([CHAT_UPLOADS.artwork.statusTool, CHAT_UPLOADS.logo.statusTool].includes(name) ? { 'openai/widgetAccessible': true } : {}),
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            if (uploadApp) return uploadAppResult(output, uploadApp);
            return {
              content: [{ type: 'text', text: textFor(output, title) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: errorFor(err, fallback) }],
            };
          }
        },
      );
    }
    const shopWriteTools = [
      ['shops_prepare_create', 'Prepare store create', SHOPS_PREPARE_CREATE_DESCRIPTION, shopsPrepareCreateInputSchema, shopsPrepareCreateOutputSchema, false, prepareShopCreateForCaller, 'Store create preview failed.'],
      ['shops_execute_create', 'Create store', SHOPS_EXECUTE_CREATE_DESCRIPTION, shopsExecuteCreateInputSchema, shopsExecuteCreateOutputSchema, true, executeShopCreateForCaller, 'Store create failed.'],
      ['shops_prepare_update', 'Prepare store update', SHOPS_PREPARE_UPDATE_DESCRIPTION, shopsPrepareUpdateInputSchema, shopsPrepareUpdateOutputSchema, false, prepareShopUpdateForCaller, 'Store update preview failed.'],
      ['shops_execute_update', 'Update store', SHOPS_EXECUTE_UPDATE_DESCRIPTION, shopsExecuteUpdateInputSchema, shopsExecuteUpdateOutputSchema, true, executeShopUpdateForCaller, 'Store update failed.'],
    ];
    for (const [name, title, description, inputSchema, outputSchema, idempotent, call, fallback] of shopWriteTools) {
      const legacyStoreCreate = name === 'shops_prepare_create' || name === 'shops_execute_create';
      registerResultTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: idempotent,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('shops:write'),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: ['shops:write'] }],
            ...(legacyStoreCreate ? { 'openai/visibility': 'private' } : {}),
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            return {
              content: [{ type: 'text', text: shopWriteText(output, title) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: shopWriteError(err, fallback) }],
            };
          }
        },
      );
    }
    const shopPublishTools = [
      ['shops_prepare_publish', 'Prepare store publish', SHOPS_PREPARE_PUBLISH_DESCRIPTION, shopsPreparePublishInputSchema, shopsPreparePublishOutputSchema, false, prepareShopPublishForCaller, 'Store publish preview failed.'],
      ['shops_execute_publish', 'Publish store', SHOPS_EXECUTE_PUBLISH_DESCRIPTION, shopsExecutePublishInputSchema, shopsExecutePublishOutputSchema, true, executeShopPublishForCaller, 'Store publish failed.'],
    ];
    for (const [name, title, description, inputSchema, outputSchema, idempotent, call, fallback] of shopPublishTools) {
      registerResultTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: idempotent,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('shops:publish'),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: ['shops:publish'] }],
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            return {
              content: [{ type: 'text', text: shopPublishText(output, title) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: shopPublishError(err, fallback) }],
            };
          }
        },
      );
    }
    const shopCategoryTools = [
      ['shops_get_categories', 'Get store categories', SHOPS_GET_CATEGORIES_DESCRIPTION, shopsGetCategoriesInputSchema, shopsGetCategoriesOutputSchema, true, getShopCategoriesForCaller, 'Store categories lookup failed.', true],
      ['shops_prepare_categories_update', 'Prepare store categories', SHOPS_PREPARE_CATEGORIES_DESCRIPTION, shopsPrepareCategoriesInputSchema, shopsPrepareCategoriesOutputSchema, false, prepareShopCategoriesUpdateForCaller, 'Store category preview failed.', false],
      ['shops_execute_categories_update', 'Update store categories', SHOPS_EXECUTE_CATEGORIES_DESCRIPTION, shopsExecuteCategoriesInputSchema, shopsExecuteCategoriesOutputSchema, true, executeShopCategoriesUpdateForCaller, 'Store category update failed.', false],
    ];
    for (const [name, title, description, inputSchema, outputSchema, idempotent, call, fallback, isRead] of shopCategoryTools) {
      registerResultTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: Boolean(isRead),
            destructiveHint: false,
            idempotentHint: idempotent,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('shops:write'),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: ['shops:write'] }],
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            return {
              content: [{ type: 'text', text: shopCategoriesText(output, title) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: shopCategoriesError(err, fallback) }],
            };
          }
        },
      );
    }
    const shopCatalogTools = [
      ['shops_prepare_catalog_update', 'Prepare store products', SHOPS_PREPARE_CATALOG_DESCRIPTION, shopsPrepareCatalogInputSchema, shopsPrepareCatalogOutputSchema, false, prepareShopCatalogUpdateForCaller, 'Store product preview failed.'],
      ['shops_execute_catalog_update', 'Update store products', SHOPS_EXECUTE_CATALOG_DESCRIPTION, shopsExecuteCatalogInputSchema, shopsExecuteCatalogOutputSchema, true, executeShopCatalogUpdateForCaller, 'Store product update failed.'],
    ];
    for (const [name, title, description, inputSchema, outputSchema, idempotent, call, fallback] of shopCatalogTools) {
      registerResultTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: name === 'shops_execute_catalog_update',
            idempotentHint: idempotent,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('shops:catalog'),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: ['shops:catalog'] }],
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            return {
              content: [{ type: 'text', text: shopCatalogText(output, title) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: shopCatalogError(err, fallback) }],
            };
          }
        },
      );
    }
    registerBudgetCardTools(server, requireScopes);
    const budgetTools = [
      ['budget_prepare_allocation', 'Prepare budget allocation', BUDGET_PREPARE_DESCRIPTION, budgetPrepareInputSchema, budgetPrepareOutputSchema, false, prepareBudgetAllocationForCaller, 'Budget preview failed.'],
      ['budget_execute_allocation', 'Allocate department budget', BUDGET_EXECUTE_DESCRIPTION, budgetExecuteInputSchema, budgetExecuteOutputSchema, true, executeBudgetAllocationForCaller, 'Budget allocation failed.'],
    ];
    for (const [name, title, description, inputSchema, outputSchema, idempotent, call, fallback] of budgetTools) {
      registerResultTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: name === 'budget_execute_allocation',
            idempotentHint: idempotent,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('wallets:allocate'),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: ['wallets:allocate'] }],
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            return {
              content: [{ type: 'text', text: budgetText(output, title) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: budgetError(err, fallback) }],
            };
          }
        },
      );
    }
    if (walletTopupEnabled) {
      const scope = { securitySchemes: [{ type: 'oauth2', scopes: ['wallets:setup'] }] };
      server.registerTool('wallets_open_topup', {
        title: 'Top up organisation wallet',
        description: WALLETS_OPEN_TOPUP_DESCRIPTION,
        inputSchema: walletTopupContextSchema,
        scopeChallenge: requireScopes('wallets:setup'),
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        _meta: { ...scope, ...uploadAppToolMeta(CHAT_UPLOADS.document) },
      }, async (args, ctx) => {
        try {
          const topup = await walletTopupContextForCaller(ctx, args);
          return {
            content: [{ type: 'text', text: 'Let the user choose Purchase Order or Online Payment in this card.' }],
            _meta: { upload: { kind: CHAT_UPLOADS.document.tool, chooseMethod: true, topup } },
          };
        } catch (err) {
          return { isError: true, content: [{ type: 'text', text: walletsDocumentUploadError(err, 'Could not open wallet top-up.') }] };
        }
      });
      server.registerTool('wallets_get_topup_status', {
        description: 'Check whether an online wallet top-up has reached finance approval. The ChatGPT card uses this after the user returns from payment.',
        inputSchema: walletsGetTopupStatusInputSchema,
        outputSchema: walletsGetTopupStatusOutputSchema,
        scopeChallenge: requireScopes('wallets:setup'),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        _meta: { ...scope, ui: { visibility: ['app'] }, 'openai/widgetAccessible': true, 'openai/visibility': 'private' },
      }, async (args, ctx) => {
        try {
          const output = await getWalletTopupStatusForCaller(ctx, args);
          return { structuredContent: output, content: [{ type: 'text', text: output.fundingPending ? 'Finance approval is pending.' : 'No funding request is pending.' }] };
        } catch (err) {
          return { isError: true, content: [{ type: 'text', text: walletsTopupError(err, 'Could not check the top-up status.') }] };
        }
      });
      server.registerTool('wallets_start_topup_purchase_order', {
        description: 'Open the Purchase Order PDF step after the user chooses Purchase Order in the wallet top-up card.',
        inputSchema: walletTopupContextSchema,
        scopeChallenge: requireScopes('wallets:setup'),
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        _meta: { ...scope, ui: { visibility: ['app'] }, 'openai/widgetAccessible': true },
      }, async (args, ctx) => {
        try {
          const upload = await prepareChatWalletDocumentUploadForCaller(ctx, { topup: args, docType: 'Purchase Order' });
          return { _meta: uploadAppResult(upload, CHAT_UPLOADS.document)._meta, content: [] };
        } catch (err) {
          return { isError: true, content: [{ type: 'text', text: walletsDocumentUploadError(err, 'Could not start the PDF upload.') }] };
        }
      });
    }
    const walletSetupDocTools = [
      ['wallets_prepare_document_upload', 'Prepare wallet document upload', 'Prepare a PDF upload for wallet setup or reopen an existing ticket. Pass the exact docType already selected by the user when available. Reopen a known ticket using ticketId. If the card is unavailable, share browserUploadUrl so the user can sign in and upload. Verify with wallets_get_document_upload before preparing the wallet operation.' + (!walletTopupEnabled ? '' : ' For a new existing-wallet top-up, use wallets_open_topup instead. If a Purchase Order was explicitly selected outside the card and a PDF handoff is needed, pass topup and docType Purchase Order. Online Payment needs no PDF or document number.'), walletsChatPrepareDocumentUploadInputSchema, walletsChatPrepareDocumentUploadOutputSchema, false, prepareChatWalletDocumentUploadForCaller, 'Document upload ticket failed.', walletsDocumentUploadText, walletsDocumentUploadError],
      ['wallets_get_document_upload', 'Get wallet document upload', 'Check an existing PO/agreement upload ticket. Reuse a pending ticket and offer browserUploadUrl if the card is unavailable. Use a ready ticket as documentTicketId for wallet setup or top-up. If expired or unavailable, open a fresh upload only when needed.', walletsGetDocumentUploadInputSchema, walletsChatGetDocumentUploadOutputSchema, true, getChatWalletDocumentUploadForCaller, 'Document upload status failed.', walletsDocumentUploadText, walletsDocumentUploadError],
    ];
    if (walletTopupEnabled) {
      walletSetupDocTools.push(['wallets_recover_document_type', 'Recover wallet document type',
        'Save an exact document type explicitly chosen by the user on an older verified ticket that has no saved type. Keep the same PDF. An existing type cannot be changed.',
        walletsRecoverDocumentTypeInputSchema, walletsRecoverDocumentTypeOutputSchema, true, recoverWalletDocumentTypeForCaller,
        'Document type could not be saved.', () => 'Document type saved.', walletsDocumentUploadError]);
    }
    for (const [name, title, description, inputSchema, outputSchema, idempotent, call, fallback, textFor, errorFor] of walletSetupDocTools) {
      const uploadApp = name === 'wallets_prepare_document_upload' ? CHAT_UPLOADS.document : null;
      server.registerTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: name === 'wallets_get_document_upload',
            destructiveHint: false,
            idempotentHint: idempotent,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('wallets:setup'),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: ['wallets:setup'] }],
            ...(uploadApp ? uploadAppToolMeta(uploadApp) : {}),
            ...(name === CHAT_UPLOADS.document.statusTool ? { 'openai/widgetAccessible': true } : {}),
            ...(name === 'wallets_recover_document_type'
              ? { ui: { visibility: ['model', 'app'] }, 'openai/widgetAccessible': true } : {}),
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            if (uploadApp) return uploadAppResult(output, uploadApp);
            return {
              content: [{ type: 'text', text: textFor(output, title) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: errorFor(err, fallback) }],
            };
          }
        },
      );
    }

    const walletTopupTools = [
      ['wallets_prepare_topup', 'Prepare organization wallet top-up', WALLETS_PREPARE_TOPUP_DESCRIPTION, walletsPrepareTopupInputSchema, walletsPrepareTopupOutputSchema, false, prepareWalletTopupForCaller, 'Wallet top-up preview failed.', walletsTopupText, walletsTopupError],
      ['wallets_execute_topup', 'Submit organization wallet top-up', WALLETS_EXECUTE_TOPUP_DESCRIPTION, walletsExecuteTopupInputSchema, walletsExecuteTopupOutputSchema, true, executeWalletTopupForCaller, 'Wallet top-up failed.', walletsTopupText, walletsTopupError],
    ];
    for (const [name, title, description, inputSchema, outputSchema, idempotent, call, fallback, textFor, errorFor] of walletTopupTools) {
      server.registerTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: idempotent,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('wallets:setup'),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: ['wallets:setup'] }],
            ...(!walletTopupEnabled ? {} : {
              ui: { visibility: ['model', 'app'] },
              'openai/widgetAccessible': true,
              'openai/visibility': 'private',
            }),
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            return {
              content: [{ type: 'text', text: textFor(output, title) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: errorFor(err, fallback) }],
              ...(walletTopupEnabled && ['CONFIRMATION_EXPIRED', 'CONFIRMATION_STALE'].includes(err?.code)
                ? { _meta: { topupReviewExpired: true } } : {}),
            };
          }
        },
      );
    }

    const walletSetupTools = [
      ['wallets_prepare_setup', 'Set up organisation budget', WALLETS_PREPARE_SETUP_DESCRIPTION, walletsPrepareSetupInputSchema, walletsPrepareSetupOutputSchema, false, prepareWalletSetupForCaller, 'Wallet setup preview failed.'],
      ['wallets_execute_setup', 'Create organization wallet', WALLETS_EXECUTE_SETUP_DESCRIPTION, walletsExecuteSetupInputSchema, walletsExecuteSetupOutputSchema, true, executeWalletSetupForCaller, 'Wallet setup failed.'],
      ['wallets_prepare_payment_order', 'Prepare wallet Razorpay order', WALLETS_PREPARE_PAYMENT_ORDER_DESCRIPTION, walletsPreparePaymentOrderInputSchema, walletsPreparePaymentOrderOutputSchema, false, prepareWalletPaymentOrderForCaller, 'Payment order preview failed.'],
      ['wallets_execute_payment_order', 'Create wallet Razorpay order', WALLETS_EXECUTE_PAYMENT_ORDER_DESCRIPTION, walletsExecutePaymentOrderInputSchema, walletsExecutePaymentOrderOutputSchema, true, executeWalletPaymentOrderForCaller, 'Payment order failed.'],
      ['wallets_prepare_payment_verify', 'Prepare wallet payment verify', WALLETS_PREPARE_PAYMENT_VERIFY_DESCRIPTION, walletsPreparePaymentVerifyInputSchema, walletsPreparePaymentVerifyOutputSchema, false, prepareWalletPaymentVerifyForCaller, 'Payment verify preview failed.'],
      ['wallets_execute_payment_verify', 'Verify wallet Razorpay payment', WALLETS_EXECUTE_PAYMENT_VERIFY_DESCRIPTION, walletsExecutePaymentVerifyInputSchema, walletsExecutePaymentVerifyOutputSchema, true, executeWalletPaymentVerifyForCaller, 'Payment verification failed.'],
    ];
    for (const [name, title, description, inputSchema, outputSchema, idempotent, call, fallback] of walletSetupTools) {
      registerResultTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: idempotent,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('wallets:setup'),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: ['wallets:setup'] }],
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            return {
              content: [{ type: 'text', text: walletsSetupText(output, title) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: walletsSetupError(err, fallback) }],
            };
          }
        },
      );
    }
    registerResultTool(
      'entities_list',
      {
        title: 'List departments',
        description: ENTITIES_LIST_DESCRIPTION,
        inputSchema: entitiesListInputSchema,
        outputSchema: entitiesListOutputSchema,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        scopeChallenge: requireScopes('entities:read'),
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: ['entities:read'] }],
        },
      },
      async (args, ctx) => {
        try {
          const output = await listEntitiesForCaller(ctx, args);
          return {
            content: [{ type: 'text', text: entitiesListText(output) }],
            structuredContent: output,
          };
        } catch (err) {
          logger.error({ errName: err?.name, errCode: err?.code }, 'MCP entities_list failed');
          return {
            isError: true,
            content: [{ type: 'text', text: entitiesReadError(err, 'Department list failed.') }],
          };
        }
      },
      entitiesListCard,
    );
    const entityTools = [
      ['entities_prepare_setup', 'Prepare department setup', ENTITIES_PREPARE_SETUP_DESCRIPTION, entitiesPrepareSetupInputSchema, entitiesPrepareSetupOutputSchema, false, prepareEntitySetupForCaller, 'Department preview failed.', entitiesSetupText],
      ['entities_execute_setup', 'Set up departments', ENTITIES_EXECUTE_SETUP_DESCRIPTION, entitiesExecuteSetupInputSchema, entitiesExecuteSetupOutputSchema, true, executeEntitySetupForCaller, 'Department setup failed.', entitiesSetupText],
      ['entities_prepare_assign_manager', 'Prepare department manager', ENTITIES_PREPARE_ASSIGN_DESCRIPTION, entitiesPrepareAssignInputSchema, entitiesPrepareAssignOutputSchema, false, prepareAssignManagerForCaller, 'Manager preview failed.', entitiesAssignText],
      ['entities_execute_assign_manager', 'Assign department manager', ENTITIES_EXECUTE_ASSIGN_DESCRIPTION, entitiesExecuteAssignInputSchema, entitiesExecuteAssignOutputSchema, true, executeAssignManagerForCaller, 'Manager assignment failed.', entitiesAssignText],
    ];
    for (const [name, title, description, inputSchema, outputSchema, idempotent, call, fallback, textFor] of entityTools) {
      registerResultTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: name === 'entities_execute_setup' || name === 'entities_execute_assign_manager',
            idempotentHint: idempotent,
            openWorldHint: name === 'entities_execute_setup' || name === 'entities_execute_assign_manager',
          },
          scopeChallenge: requireScopes('entities:write'),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: ['entities:write'] }],
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            return {
              content: [{ type: 'text', text: textFor(output, title) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: entitiesSetupError(err, fallback) }],
            };
          }
        },
        name === 'entities_prepare_setup' || name === 'entities_execute_setup' ? entitiesSetupCard : undefined,
      );
    }
    const campaignSendTools = [
      ['campaigns_prepare_credit_allocation', 'Prepare reward credits', CREDIT_PREPARE_DESCRIPTION, creditPrepareInputSchema, creditPrepareOutputSchema, false, prepareCreditAllocationForCaller, 'Credit preview failed.'],
      ['campaigns_execute_credit_allocation', 'Allocate reward credits', CREDIT_EXECUTE_DESCRIPTION, creditExecuteInputSchema, creditExecuteOutputSchema, true, executeCreditAllocationForCaller, 'Credit allocation failed.'],
      ['campaigns_prepare_launch', 'Prepare campaign launch', LAUNCH_PREPARE_DESCRIPTION, launchPrepareInputSchema, launchPrepareOutputSchema, false, prepareLaunchForCaller, 'Launch preview failed.'],
      ['campaigns_execute_launch', 'Launch campaign', LAUNCH_EXECUTE_DESCRIPTION, launchExecuteInputSchema, launchExecuteOutputSchema, true, executeLaunchForCaller, 'Campaign launch failed.'],
    ];
    for (const [name, title, description, inputSchema, outputSchema, idempotent, call, fallback] of campaignSendTools) {
      registerResultTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: name === 'campaigns_execute_launch',
            idempotentHint: idempotent,
            openWorldHint: name === 'campaigns_execute_launch',
          },
          scopeChallenge: requireScopes('campaigns:send'),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: ['campaigns:send'] }],
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            return {
              content: [{ type: 'text', text: campaignSendText(output, title) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: campaignSendError(err, fallback) }],
            };
          }
        },
      );
    }
    const kitReadTools = [
      ['kits_list', 'List workspace kits', KITS_LIST_DESCRIPTION, kitsListInputSchema, kitsListOutputSchema, listKitsForCaller, 'Kit list failed.', 'campaigns:read'],
      ['kits_get', 'Get workspace kit', KITS_GET_DESCRIPTION, kitsGetInputSchema, kitsGetOutputSchema, getKitForCaller, 'Kit lookup failed.', 'campaigns:read'],
      ['kits_list_curated', 'List curated kits', KITS_LIST_CURATED_DESCRIPTION, kitsListCuratedInputSchema, kitsListCuratedOutputSchema, listCuratedKitsForCaller, 'Curated kit list failed.', 'catalog:read'],
      ['kits_get_curated', 'Get curated kit', KITS_GET_CURATED_DESCRIPTION, kitsGetCuratedInputSchema, kitsGetCuratedOutputSchema, getCuratedKitForCaller, 'Curated kit lookup failed.', 'catalog:read'],
    ];
    for (const [name, title, description, inputSchema, outputSchema, call, fallback, scope] of kitReadTools) {
      server.registerTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes(scope),
          _meta: {
            ...kitCatalogCardToolMeta(),
            securitySchemes: [{ type: 'oauth2', scopes: [scope] }],
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            return {
              content: [{ type: 'text', text: kitsText(output, title, { cardVisible: catalogCardVisibleFromContext(ctx) }) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: kitsError(err, fallback) }],
            };
          }
        },
      );
    }
    const pickerTools = [
      ['collections_prepare_product_picker', 'Open collection product picker', COLLECTION_PICKER_PREPARE_DESCRIPTION, collectionPickerPrepareInputSchema, collectionPickerOutputSchema, false, prepareCollectionProductPickerForCaller, 'Product picker failed.'],
      ['collections_get_product_picker', 'Read collection product picker', COLLECTION_PICKER_GET_DESCRIPTION, collectionPickerGetInputSchema, collectionPickerOutputSchema, true, getCollectionProductPickerForCaller, 'Product picker status failed.'],
    ];
    for (const [name, title, description, inputSchema, outputSchema, idempotent, call, fallback] of pickerTools) {
      server.registerTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: name.includes('_get_'),
            destructiveHint: false,
            idempotentHint: idempotent,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('shops:publish'),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: ['shops:publish'] }],
            ...(name === 'collections_prepare_product_picker' ? collectionPickerToolMeta() : {}),
            ...(conversationalSwag ? { 'openai/visibility': 'private' } : {}),
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            const cardVisible = name === 'collections_prepare_product_picker' && catalogCardVisibleFromContext(ctx);
            let picker = null;
            if (cardVisible) {
              try {
                picker = await pickerAppMetaForCaller(ctx, output);
              } catch (err) {
                logger.error({ errName: err?.name, errCode: err?.code }, 'MCP product picker view failed');
                picker = {
                  pickerPageUrl: output.pickerPageUrl || '',
                  products: [],
                  pagination: { page: 1, limit: 24, total: output.matchCount || 0, totalPages: 0 },
                  shops: [],
                  shopLocked: Boolean(output.shopId),
                  shopDeferred: false,
                  productLimit: 50,
                  collectionName: output.collectionName || '',
                  shopId: output.shopId || '',
                  shopName: output.shopName || '',
                };
              }
            }
            return collectionPickerToolResult(output, { cardVisible, picker });
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: collectionPickerError(err, fallback) }],
            };
          }
        },
      );
    }
    const pickerAppTools = [
      ['collections_list_picker_products', 'List picker products', COLLECTION_PICKER_LIST_DESCRIPTION, collectionPickerListInputSchema, collectionPickerListOutputSchema, true, listPickerProductsForCaller, collectionPickerListText, 'Product list failed.'],
      ['collections_stage_picker_selection', 'Review picker selection', COLLECTION_PICKER_STAGE_DESCRIPTION, collectionPickerStageInputSchema, collectionPickerStageOutputSchema, false, stagePickerSelectionForCaller, collectionPickerStageText, 'Product review failed.'],
      ['collections_confirm_picker_draft', 'Save picker draft', COLLECTION_PICKER_CONFIRM_DESCRIPTION, collectionPickerConfirmInputSchema, collectionPickerConfirmOutputSchema, true, confirmPickerDraftForCaller, collectionPickerConfirmText, 'Draft save failed.'],
    ];
    for (const [name, title, description, inputSchema, outputSchema, idempotent, call, textFor, fallback] of pickerAppTools) {
      server.registerTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: name.includes('_list_'),
            destructiveHint: false,
            idempotentHint: idempotent,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('shops:publish'),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: ['shops:publish'] }],
            ...collectionPickerAppToolMeta(),
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            return {
              content: [{ type: 'text', text: textFor(output) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: collectionPickerError(err, fallback) }],
            };
          }
        },
      );
    }
    const swagWorkflowTools = [
      ['collections_get_swag_workflow', 'Read swag collection workflow', [SWAG_WORKFLOW_GET_DESCRIPTION, freshSwagGuidance].filter(Boolean).join(' '), swagWorkflowGetInputSchema, swagWorkflowOutputSchema, true, getSwagWorkflowForCaller, 'Swag workflow status failed.'],
      ['collections_continue_swag_workflow', 'Continue swag collection workflow', SWAG_WORKFLOW_CONTINUE_DESCRIPTION, swagWorkflowContinueInputSchema, swagWorkflowOutputSchema, false, continueSwagWorkflowForCaller, 'Swag workflow update failed.'],
    ];
    for (const [name, title, description, inputSchema, outputSchema, idempotent, call, fallback] of swagWorkflowTools) {
      server.registerTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: idempotent,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('shops:publish'),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: ['shops:publish'] }],
            ...(name === 'collections_continue_swag_workflow'
              ? { ui: { visibility: ['model', 'app'] }, 'openai/widgetAccessible': true }
              : {}),
            ...(conversationalSwag ? { 'openai/visibility': 'private' } : {}),
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            return {
              content: [{ type: 'text', text: swagWorkflowText(output) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: swagWorkflowError(err, fallback) }],
            };
          }
        },
      );
    }
    const merchandiseTools = [
      ['campaigns_prepare_merchandise_draft', 'Prepare kit campaign', MERCHANDISE_PREPARE_DRAFT_DESCRIPTION, merchandisePrepareDraftInputSchema, merchandisePrepareDraftOutputSchema, false, prepareMerchandiseDraftForCaller, 'Kit preview failed.', 'campaigns:merchandise', merchandiseText, merchandiseError],
      ['campaigns_execute_merchandise_draft', 'Save kit campaign', MERCHANDISE_EXECUTE_DRAFT_DESCRIPTION, merchandiseExecuteDraftInputSchema, merchandiseExecuteDraftOutputSchema, true, executeMerchandiseDraftForCaller, 'Kit save failed.', 'campaigns:merchandise', merchandiseText, merchandiseError],
      ['campaigns_prepare_merchandise_launch', 'Prepare kit launch', MERCHANDISE_PREPARE_LAUNCH_DESCRIPTION, merchandisePrepareLaunchInputSchema, merchandisePrepareLaunchOutputSchema, false, prepareMerchandiseLaunchForCaller, 'Kit launch preview failed.', 'campaigns:merchandise', merchandiseText, merchandiseError],
      ['campaigns_execute_merchandise_launch', 'Launch kit campaign', MERCHANDISE_EXECUTE_LAUNCH_DESCRIPTION, merchandiseExecuteLaunchInputSchema, merchandiseExecuteLaunchOutputSchema, true, executeMerchandiseLaunchForCaller, 'Kit launch failed.', 'campaigns:merchandise', merchandiseText, merchandiseError],
      ['shops_prepare_collection_draft', 'Prepare collection draft', COLLECTION_PREPARE_DRAFT_DESCRIPTION, collectionPrepareDraftInputSchema, collectionPrepareDraftOutputSchema, false, prepareCollectionDraftForCaller, 'Collection preview failed.', 'shops:publish', collectionText, collectionError],
      ['shops_execute_collection_draft', 'Save collection draft', COLLECTION_EXECUTE_DRAFT_DESCRIPTION, collectionExecuteDraftInputSchema, collectionExecuteDraftOutputSchema, true, executeCollectionDraftForCaller, 'Collection save failed.', 'shops:publish', collectionText, collectionError],
      ['shops_prepare_collection_publish', 'Prepare collection publish', COLLECTION_PREPARE_PUBLISH_DESCRIPTION, collectionPreparePublishInputSchema, collectionPreparePublishOutputSchema, false, prepareCollectionPublishForCaller, 'Publish preview failed.', 'shops:publish', collectionText, collectionError],
      ['shops_execute_collection_publish', 'Publish collection', COLLECTION_EXECUTE_PUBLISH_DESCRIPTION, collectionExecutePublishInputSchema, collectionExecutePublishOutputSchema, true, executeCollectionPublishForCaller, 'Collection publish failed.', 'shops:publish', collectionText, collectionError],
      ['products_prepare_design', 'Prepare product artwork design', PRODUCT_ARTWORK_PREPARE_DESIGN_DESCRIPTION, productArtworkPrepareDesignInputSchema, productArtworkPrepareDesignOutputSchema, false, prepareProductArtworkDesignForCaller, 'Product artwork preview failed.', 'shops:publish', productArtworkText, productArtworkError],
      ['products_execute_design', 'Save product artwork design', PRODUCT_ARTWORK_EXECUTE_DESIGN_DESCRIPTION, productArtworkExecuteDesignInputSchema, productArtworkExecuteDesignOutputSchema, true, executeProductArtworkDesignForCaller, 'Product artwork save failed.', 'shops:publish', productArtworkText, productArtworkError],
    ];
    for (const [name, title, description, inputSchema, outputSchema, idempotent, call, fallback, scope, textFor, errorFor] of merchandiseTools) {
      const legacySwagTool = conversationalSwag && scope === 'shops:publish';
      registerResultTool(
        name,
        {
          title,
          description,
          inputSchema,
          outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: name === 'campaigns_execute_merchandise_launch',
            idempotentHint: idempotent,
            openWorldHint: name === 'campaigns_execute_merchandise_launch',
          },
          scopeChallenge: requireScopes(scope),
          _meta: {
            securitySchemes: [{ type: 'oauth2', scopes: [scope] }],
            ...(legacySwagTool ? { 'openai/visibility': 'private' } : {}),
          },
        },
        async (args, ctx) => {
          try {
            const output = await call(ctx, args);
            return {
              content: [{ type: 'text', text: textFor(output, title) }],
              structuredContent: output,
            };
          } catch (err) {
            logger.error({ errName: err?.name, errCode: err?.code }, `MCP ${name} failed`);
            return {
              isError: true,
              content: [{ type: 'text', text: errorFor(err, fallback) }],
            };
          }
        },
      );
    }
    return server;
  },
  { responseMode: 'json', maxSubscriptions: 0 },
);

const nodeHandler = toNodeHandler(shelfMerchMcpHandler);

export function handleShelfMerchMcp(req, res, next) {
  Promise.resolve(nodeHandler(req, res, req.body)).catch((err) => {
    if (!res.headersSent) next(err);
  });
}
