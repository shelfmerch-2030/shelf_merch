import mongoose from 'mongoose';
import { tenantScopePlugin } from '../../plugins/tenantScope.plugin.js';

const STATUSES = ['pending', 'ready', 'expired', 'consumed'];
export const WALLET_DOCUMENT_TRANSFER_METHODS = ['direct_s3', 'chatgpt_fallback'];
export const WALLET_DOCUMENT_TYPES = ['Purchase Order', 'Agreement', 'Work Order'];

const mcpWalletDocumentTicketSchema = new mongoose.Schema(
  {
    ticketId: { type: String, required: true },
    tokenHash: { type: String, required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    status: { type: String, enum: STATUSES, default: 'pending' },
    documentUrl: { type: String, default: '' },
    docType: { type: String, enum: WALLET_DOCUMENT_TYPES },
    transferMethod: { type: String, enum: WALLET_DOCUMENT_TRANSFER_METHODS },
    topup: { type: new mongoose.Schema({
      walletId: String, walletName: String, amount: Number, description: String,
    }, { _id: false }), default: undefined },
    mimeType: { type: String, default: '' },
    originalName: { type: String, default: '' },
    directUpload: { type: new mongoose.Schema({
      id: String, key: String, size: Number, originalName: String, expiresAt: Date,
    }, { _id: false }), default: null, select: false },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

mcpWalletDocumentTicketSchema.plugin(tenantScopePlugin);
mcpWalletDocumentTicketSchema.index({ tenantId: 1, ticketId: 1 }, { unique: true });
mcpWalletDocumentTicketSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const McpWalletDocumentTicket = mongoose.model(
  'McpWalletDocumentTicket',
  mcpWalletDocumentTicketSchema,
);
