import mongoose from 'mongoose';
import { tenantScopePlugin } from '../../plugins/tenantScope.plugin.js';

const STATUSES = ['pending', 'ready', 'consumed', 'expired'];

const mcpCollectionPickerTicketSchema = new mongoose.Schema(
  {
    ticketId: { type: String, required: true },
    tokenHash: { type: String, required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    swagWorkflowId: mongoose.Schema.Types.ObjectId,
    swagStageRevision: Number,
    status: { type: String, enum: STATUSES, default: 'pending' },
    categories: { type: [String], required: true },
    categoryMatch: mongoose.Schema.Types.Mixed,
    collectionName: { type: String, default: '' },
    shopId: { type: mongoose.Schema.Types.ObjectId, default: null },
    shopName: { type: String, default: '' },
    deferShop: { type: Boolean, default: false },
    selectedProductIds: { type: [String], default: [] },
    draftPayload: { type: mongoose.Schema.Types.Mixed, default: undefined },
    confirmationId: { type: String, default: '' },
    idempotencyKey: { type: String, default: '' },
    collectionId: { type: mongoose.Schema.Types.ObjectId, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

mcpCollectionPickerTicketSchema.plugin(tenantScopePlugin);
mcpCollectionPickerTicketSchema.index({ tenantId: 1, ticketId: 1 }, { unique: true });
mcpCollectionPickerTicketSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const McpCollectionPickerTicket = mongoose.model(
  'McpCollectionPickerTicket',
  mcpCollectionPickerTicketSchema,
);
