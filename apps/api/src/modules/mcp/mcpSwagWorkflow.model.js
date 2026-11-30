import mongoose from 'mongoose';
import { tenantScopePlugin } from '../../plugins/tenantScope.plugin.js';

const mcpSwagWorkflowSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    name: { type: String, default: '' },
    categories: { type: [String], default: [] },
    pickerTicketId: { type: String, default: '' },
    collectionId: { type: mongoose.Schema.Types.ObjectId, default: null },
    artworkTicketId: { type: String, default: '' },
    reviewed: { type: Boolean, default: false },
    destinationShopId: { type: mongoose.Schema.Types.ObjectId, default: null },
    contextShopId: { type: mongoose.Schema.Types.ObjectId, default: null },
    lastError: { type: String, default: '' },
    status: { type: String, enum: ['active', 'published'], default: 'active' },
  },
  { timestamps: true },
);

mcpSwagWorkflowSchema.plugin(tenantScopePlugin);
mcpSwagWorkflowSchema.index({ tenantId: 1, userId: 1, updatedAt: -1 });

export const McpSwagWorkflow = mongoose.model('McpSwagWorkflow', mcpSwagWorkflowSchema);
