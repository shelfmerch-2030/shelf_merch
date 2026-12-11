/** Worker process entry — run separately from the API: `npm run worker`. */
import { connectDb } from '../config/db.js';
import { logger } from '../config/logger.js';
import { startCsvImportWorker } from './csvImport.worker.js';
import { startShopifyImportWorker } from './shopifyImport.worker.js';
import { startNotificationWorker } from './notification.worker.js';
import { startAnalyticsWorker } from './analytics.worker.js';
import { startScheduledCampaignWorker } from './scheduledCampaign.worker.js';
import { startMergeHrisSyncWorker } from './mergeHrisSync.worker.js';
import { startSeoGrowthWorker } from './seoGrowth.worker.js';
import { startWebhookDeliveryWorker } from './webhookDelivery.worker.js';
import { startLegacyQueueDrainWorkers } from './legacyDrain.js';

async function main() {
  await connectDb();
  const workers = [
    startCsvImportWorker(),
    startShopifyImportWorker(),
    startNotificationWorker(),
    await startAnalyticsWorker(),
    await startScheduledCampaignWorker(),
    startMergeHrisSyncWorker(),
    await startSeoGrowthWorker(),
    startWebhookDeliveryWorker({ label: 'worker' }),
    ...startLegacyQueueDrainWorkers(),
  ];
  logger.info(
    'Background workers running (csv-import, shopify-import, notifications, analytics, scheduled-campaigns, merge-hris-sync, seo-growth, webhook-delivery)',
  );

  const shutdown = async () => {
    await Promise.all(workers.map((w) => w.close()));
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  logger.error({ err }, 'Worker startup failed');
  process.exit(1);
});
