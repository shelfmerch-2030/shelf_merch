import { describe, it, expect, afterEach } from 'vitest';
import { env } from '../src/config/env.js';
import {
  appEnv,
  mcpConversationalPointsEnabled,
  mcpGuidedSwagEnabled,
  mcpWalletTopupEnabled,
} from '../src/config/deployment.js';
import { shelfMerchMcpHandler } from '../src/modules/mcp/createShelfMerchMcp.js';
import { directPdfOrigin } from '../src/modules/mcp/walletsDirectUpload.js';
import { directPointsUploadOrigin } from '../src/modules/mcp/pointsDirectUpload.js';
import { CHAT_UPLOADS } from '../src/modules/mcp/chatFileUpload.js';
import { uploadWidgetConfig } from '../src/modules/mcp/chatFileUploadApp.js';

const saved = {};
function setEnv(patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in saved)) saved[k] = env[k];
    env[k] = v;
  }
}

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) env[k] = v;
  for (const k of Object.keys(saved)) delete saved[k];
});

async function listToolsInCurrentEnv() {
  const response = await shelfMerchMcpHandler.fetch(
    new Request('https://shelfmerch.io/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    }),
  );
  expect(response.status).toBe(200);
  const raw = await response.text();
  const dataLine = raw
    .split(/\r?\n/)
    .find((line) => line.startsWith('data:'));
  const body = JSON.parse(dataLine ? dataLine.slice(5).trim() : raw);
  return body?.result?.tools ?? [];
}

describe('MCP production-profile workflow & feature-flag readiness', () => {
  it('enables guided Swag Collection, conversational Send Points, and Wallet Top-Up tools in APP_ENV=production by default', async () => {
    setEnv({
      APP_ENV: 'production',
      APP_URL: 'https://shelfmerch.io',
      CLIENT_URL: 'https://shelfmerch.io',
      MCP_GUIDED_SWAG_ENABLED: 'true',
      MCP_CONVERSATIONAL_POINTS_ENABLED: 'true',
      MCP_WALLET_TOPUP_ENABLED: 'true',
      MCP_S3_PDF_UPLOAD_ENABLED: 'false',
      MCP_S3_POINTS_IMPORT_ENABLED: 'false',
    });

    expect(appEnv()).toBe('production');
    expect(mcpGuidedSwagEnabled()).toBe(true);
    expect(mcpConversationalPointsEnabled()).toBe(true);
    expect(mcpWalletTopupEnabled()).toBe(true);

    const tools = await listToolsInCurrentEnv();
    const byName = new Map(tools.map((t) => [t.name, t]));

    // Guided Swag Collection tools registered in production
    expect(byName.has('collections_open_swag_setup')).toBe(true);
    expect(byName.has('collections_open_swag_products')).toBe(true);

    // Conversational Send Points enabled in production
    const pointsSetup = byName.get('campaigns_open_points_setup');
    expect(pointsSetup).toBeDefined();
    expect(pointsSetup.description).toContain('campaigns_open_points_step');

    // Wallet Top-Up + recovery tools registered in production
    expect(byName.has('wallets_open_topup')).toBe(true);
    expect(byName.has('wallets_start_topup_purchase_order')).toBe(true);
    expect(byName.get('wallets_get_topup_status')?._meta?.['openai/widgetAccessible']).toBe(true);
    expect(byName.has('wallets_recover_document_type')).toBe(true);
    expect(byName.get('wallets_prepare_topup')?._meta?.['openai/widgetAccessible']).toBe(true);
    expect(byName.get('wallets_execute_topup')?._meta?.['openai/widgetAccessible']).toBe(true);

    // Widget config uses production CLIENT_URL/APP_URL, enables manual verification, and omits staging-only diagnostics
    const docCfg = uploadWidgetConfig(CHAT_UPLOADS.document);
    expect(docCfg.topupOrigin).toBe('https://shelfmerch.io');
    expect(docCfg.manualVerification).toBe(true);
    expect(docCfg.pdfDiagnostic).toBeUndefined();
    expect(docCfg.directOrigin).toBeUndefined();
  });

  it('respects explicit false kill-switches for guided Swag, conversational Points, and Wallet Top-Up', async () => {
    setEnv({
      APP_ENV: 'production',
      MCP_GUIDED_SWAG_ENABLED: 'false',
      MCP_CONVERSATIONAL_POINTS_ENABLED: 'false',
      MCP_WALLET_TOPUP_ENABLED: 'false',
    });

    const tools = await listToolsInCurrentEnv();
    const byName = new Map(tools.map((t) => [t.name, t]));

    expect(byName.has('collections_open_swag_setup')).toBe(false);
    expect(byName.get('campaigns_open_points_setup')?.description).not.toContain('campaigns_open_points_step');
    expect(byName.has('wallets_open_topup')).toBe(false);
    expect(byName.has('wallets_start_topup_purchase_order')).toBe(false);
    expect(byName.has('wallets_get_topup_status')).toBe(false);
    expect(byName.has('wallets_recover_document_type')).toBe(false);
    expect(byName.get('wallets_prepare_topup')?._meta?.['openai/widgetAccessible']).toBeUndefined();
  });

  it('keeps private PDF and Points S3 direct uploads disabled in production unless flags AND secure private bucket config are satisfied', () => {
    setEnv({
      APP_ENV: 'production',
      AWS_ACCESS_KEY_ID: 'AKIAEXAMPLE1234567890',
      AWS_SECRET_ACCESS_KEY: 'secret-example-key',
      S3_BUCKET_NAME: 'shelfmerch.io',
      MCP_PRIVATE_S3_BUCKET: 'shelfmerch-mcp-private-prod',
      MCP_PRIVATE_S3_REGION: 'ap-south-1',
      MCP_S3_PDF_UPLOAD_ENABLED: 'false',
      MCP_S3_POINTS_IMPORT_ENABLED: 'false',
    });

    // Flags off → disabled
    expect(directPdfOrigin()).toBeNull();
    expect(directPointsUploadOrigin()).toBeNull();

    // Flags on, but bucket matches public bucket → fails closed
    setEnv({
      MCP_S3_PDF_UPLOAD_ENABLED: 'true',
      MCP_S3_POINTS_IMPORT_ENABLED: 'true',
      MCP_PRIVATE_S3_BUCKET: 'shelfmerch.io',
    });
    expect(directPdfOrigin()).toBeNull();
    expect(directPointsUploadOrigin()).toBeNull();

    // Flags on, dedicated private bucket + AWS creds → enabled in production
    setEnv({ MCP_PRIVATE_S3_BUCKET: 'shelfmerch-mcp-private-prod' });
    expect(directPdfOrigin()).toBe('https://shelfmerch-mcp-private-prod.s3.ap-south-1.amazonaws.com');
    expect(directPointsUploadOrigin()).toBe('https://shelfmerch-mcp-private-prod.s3.ap-south-1.amazonaws.com');
  });
});
