import mongoose from 'mongoose';
import { tenantScopePlugin } from '../../plugins/tenantScope.plugin.js';

const schema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true },
  name: { type: String, default: '' },
  shopId: { type: String, default: '' },
  currency: { type: String, default: '' },
  recipientIds: { type: [String], default: [] },
  employeeReview: { type: mongoose.Schema.Types.Mixed, default: null },
  hrisHandoff: { type: mongoose.Schema.Types.Mixed, default: null },
  sendReview: { type: mongoose.Schema.Types.Mixed, default: null },
  sendStarted: { type: Boolean, default: false },
  expiresAt: { type: Date, required: true },
}, { optimisticConcurrency: true });
schema.plugin(tenantScopePlugin);
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
schema.index({ tenantId: 1, userId: 1, expiresAt: 1 });

export const McpPointsSetup = mongoose.model('McpPointsSetup', schema);
