import mongoose from 'mongoose';
import { tenantScopePlugin } from '../../plugins/tenantScope.plugin.js';

const cardSchema = new mongoose.Schema({
  id: { type: String, required: true },
  step: { type: String, required: true },
  revision: { type: Number, required: true },
  reference: String,
  referenceExpiresAt: Date,
  opened: { type: Boolean, required: true },
  summary: { type: Map, of: String, default: undefined },
}, { _id: false });

const publishAttemptSchema = new mongoose.Schema({
  collectionId: String,
  shopId: String,
  manifestHash: String,
  idempotencyKey: String,
  confirmationId: String,
  status: { type: String, enum: ['prepared', 'publishing', 'published', 'uncertain', 'failed'] },
  result: { type: mongoose.Schema.Types.Mixed, default: undefined },
  updatedAt: Date,
}, { _id: false });

const conversationSchema = new mongoose.Schema({
  reference: { type: String, required: true },
  expiresAt: { type: Date, required: true },
  draftId: { type: mongoose.Schema.Types.ObjectId, required: true },
  cards: [cardSchema],
  operation: {
    type: new mongoose.Schema({ action: String, fingerprint: String, retryAfter: Date }, { _id: false }),
    default: undefined,
  },
  publishAttempt: { type: publishAttemptSchema, default: undefined },
}, { _id: false });

const mcpSwagWorkflowSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    name: { type: String, default: '' },
    categories: { type: [String], default: [] },
    categoryIds: { type: [String], default: undefined },
    pickerTicketId: { type: String, default: '' },
    collectionId: { type: mongoose.Schema.Types.ObjectId, default: null },
    artworkTicketId: { type: String, default: '' },
    reviewed: { type: Boolean, default: false },
    destinationShopId: { type: mongoose.Schema.Types.ObjectId, default: null },
    contextShopId: { type: mongoose.Schema.Types.ObjectId, default: null },
    lastError: { type: String, default: '' },
    status: { type: String, enum: ['active', 'published'], default: 'active' },
    conversation: { type: conversationSchema, default: undefined },
  },
  { timestamps: true, optimisticConcurrency: ['conversation'] },
);

mcpSwagWorkflowSchema.plugin(tenantScopePlugin);
mcpSwagWorkflowSchema.index({ tenantId: 1, userId: 1, updatedAt: -1 });
mcpSwagWorkflowSchema.index({ tenantId: 1, userId: 1, 'conversation.reference': 1 }, {
  unique: true, partialFilterExpression: { 'conversation.reference': { $exists: true } },
});
mcpSwagWorkflowSchema.index({ tenantId: 1, 'conversation.draftId': 1 }, {
  unique: true, partialFilterExpression: { 'conversation.draftId': { $exists: true } },
});

export const McpSwagWorkflow = mongoose.model('McpSwagWorkflow', mcpSwagWorkflowSchema);
