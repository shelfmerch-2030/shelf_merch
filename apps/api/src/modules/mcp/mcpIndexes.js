import { McpSwagWorkflow } from './mcpSwagWorkflow.model.js';
import { McpCollectionPickerTicket } from './mcpCollectionPickerTicket.model.js';
import { McpWriteConfirmation } from './mcpWriteConfirmation.model.js';
import { McpWriteIdempotency } from './mcpWriteIdempotency.model.js';
import { McpShopAssetTicket } from './mcpShopAssetTicket.model.js';
import { McpWalletDocumentTicket } from './mcpWalletDocumentTicket.model.js';
import { McpShopClaim } from './mcpShopClaim.model.js';
import { McpCollectionClaim } from './mcpCollectionClaim.model.js';
import { McpPointsDraftClaim } from './mcpPointsDraftClaim.model.js';
import { McpMerchandiseClaim } from './mcpMerchandiseClaim.model.js';
import { McpWalletClaim } from './mcpWalletClaim.model.js';
import { McpPointsSetup } from './mcpPointsSetup.model.js';

export const MCP_INDEXED_MODELS = [
  McpSwagWorkflow,
  McpCollectionPickerTicket,
  McpWriteConfirmation,
  McpWriteIdempotency,
  McpShopAssetTicket,
  McpWalletDocumentTicket,
  McpShopClaim,
  McpCollectionClaim,
  McpPointsDraftClaim,
  McpMerchandiseClaim,
  McpWalletClaim,
  McpPointsSetup,
];

let ready;

/**
 * Create missing MCP indexes once at database startup (non-destructive).
 * Avoids running Mongoose syncIndexes() on the live MCP request hot path.
 */
export function ensureMcpIndexes() {
  ready ??= Promise.all(MCP_INDEXED_MODELS.map((model) => model.createIndexes())).catch((err) => {
    ready = undefined;
    throw err;
  });
  return ready;
}

export function resetMcpIndexesCache() {
  ready = undefined;
}
