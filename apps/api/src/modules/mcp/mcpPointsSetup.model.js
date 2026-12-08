import mongoose from 'mongoose';
import { tenantScopePlugin } from '../../plugins/tenantScope.plugin.js';

const spreadsheetUpload = new mongoose.Schema({
  id: { type: String, required: true },
  key: { type: String, required: true },
  name: { type: String, required: true },
  mime: { type: String, required: true },
  size: { type: Number, required: true },
  expiresAt: { type: Date, required: true },
  review: mongoose.Schema.Types.Mixed,
}, { _id: false });

const schema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true },
  name: { type: String, default: '' },
  shopId: { type: String, default: '' },
  currency: { type: String, default: '' },
  conversational: { type: Boolean, default: false },
  conversation: { type: mongoose.Schema.Types.Mixed, default: null },
  setupCompletion: {
    type: new mongoose.Schema({ name: String, storeName: String, currency: String, recipientsEditKey: String,
      reference: String, recipientsOpened: Boolean }, { _id: false }),
    default: null,
  },
  recipientIds: { type: [String], default: [] },
  employeeReview: { type: mongoose.Schema.Types.Mixed, default: null },
  spreadsheetUpload: { type: spreadsheetUpload, default: null },
  hrisHandoff: { type: mongoose.Schema.Types.Mixed, default: null },
  sendReview: { type: mongoose.Schema.Types.Mixed, default: null },
  sendStarted: { type: Boolean, default: false },
  expiresAt: { type: Date, required: true },
}, { optimisticConcurrency: true });
schema.plugin(tenantScopePlugin);
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
schema.index({ tenantId: 1, userId: 1, expiresAt: 1 });

export const McpPointsSetup = mongoose.model('McpPointsSetup', schema);
