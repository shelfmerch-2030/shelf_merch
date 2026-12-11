import mongoose from 'mongoose';
import { env } from './env.js';
import { logger } from './logger.js';
import { appEnv, assertDatabaseAllowed } from './deployment.js';

mongoose.set('strictQuery', true);

export async function connectDb(uri = env.MONGODB_URI) {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
  try {
    // A local process must not write into a shared (staging/production) database by accident.
    assertDatabaseAllowed(mongoose.connection.name);
  } catch (err) {
    await mongoose.disconnect();
    throw err;
  }
  logger.info({ db: mongoose.connection.name, appEnv: appEnv() }, 'MongoDB connected');
  // Drop the old tenantId+email unique index (no deletedAt filter) and apply the
  // partial unique index so soft-deleted contacts do not block re-add/import.
  try {
    const { Contact } = await import('../modules/contacts/contact.model.js');
    await Contact.syncIndexes();
  } catch (err) {
    logger.warn({ err }, 'Contact index sync failed');
  }
  try {
    const { ensureMcpIndexes } = await import('../modules/mcp/mcpIndexes.js');
    await ensureMcpIndexes();
  } catch (err) {
    logger.warn({ err }, 'MCP index initialization failed');
  }
  return mongoose.connection;
}

export async function disconnectDb() {
  await mongoose.disconnect();
}
