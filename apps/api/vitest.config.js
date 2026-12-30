import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    env: {
      NODE_ENV: 'test',
      APP_ENV: 'local',
      // Existing MCP Inspector tests still present a ShelfMerch access JWT.
      // Production ignores this flag.
      MCP_ALLOW_LEGACY_JWT: 'true',
      RAZORPAY_KEY_ID: 'rzp_test_key',
      RAZORPAY_KEY_SECRET: 'rzp_test_secret',
      RAZORPAY_WEBHOOK_SECRET: 'test-webhook-secret',
      // Force stub email so the suite never hangs on real SMTP from root .env.
      EMAIL_USER: '',
      EMAIL_PASSWORD: '',
      EMAIL_FROM: '',
      // Mutation regressions must never use SMS credentials from a developer .env.
      MSG91_AUTH_KEY: '',
      MSG91_OTP_TEMPLATE_ID: '',
      // Keep public order quotes and checkout tests independent of live shipping credentials.
      DELHIVERY_API_TOKEN: '',
      DELHIVERY_PICKUP_LOCATION: '',
      // Keep synthetic PO uploads on disk; never write to a configured cloud bucket.
      STORAGE_DRIVER: 'local',
      MCP_S3_PDF_UPLOAD_ENABLED: 'false',
      MCP_S3_POINTS_IMPORT_ENABLED: 'false',
      MCP_PRIVATE_S3_BUCKET: '',
      MCP_OAUTH_ISSUER: '',
      BASE_URL: 'http://127.0.0.1:3001',
      APP_URL: 'http://127.0.0.1:3001',
    },
    // Files share one DB — run sequentially. One worker avoids MongoMemory
    // replica-set respawn/OOM mid-suite. super-admin-layer is a second vitest
    // process (see package.json) because it still kills a long-lived fork.
    fileParallelism: false,
    pool: 'forks',
    maxWorkers: 1,
    globalSetup: './tests/globalSetup.js',
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
});
