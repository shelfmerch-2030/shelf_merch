import { ApiError } from '../../utils/errors.js';
import { Campaign } from '../campaigns/campaign.model.js';

const STATUS_PHRASE = {
  draft: 'still a draft',
  recipients_uploaded: 'awaiting credits',
  credits_allocated: 'already allocated',
  approved: 'approved and ready to launch',
  launched: 'already launched',
  redemption_open: 'open for redemption',
  redemption_closed: 'closed for redemption',
  fulfilled: 'already fulfilled',
};

const EXPECTED_SETUP_ERRORS = {
  VALIDATION: 'Check the highlighted details and try again.',
  NO_RECIPIENTS: 'Select at least one recipient before continuing.',
  INSUFFICIENT_FUNDS: 'The selected wallet does not have enough available budget for this send.',
  INSUFFICIENT_ENTITY_BUDGET: 'The department budget does not have enough remaining balance for this send.',
  BUDGET_TOO_LOW: 'Use a whole amount of at least INR 250 per recipient.',
  CONFIRMATION_EXPIRED: 'This campaign confirmation expired. Review the campaign again before sending.',
  CONFIRMATION_INVALID: 'Review the campaign again before confirming the send.',
  CONFIRMATION_REUSED: 'This confirmation was already used. Open a fresh campaign review if you need to send again.',
  CONFIRMATION_STALE: 'Campaign details changed. Review the campaign again before sending.',
  UPLOAD_EXPIRED: 'The spreadsheet upload expired. Upload the file again.',
  STALE_CARD: 'This Send Points step changed. Open the latest step to continue.',
  SETUP_COMPLETED: 'This setup step is already complete.',
  CARD_ALREADY_OPEN: 'This Send Points step is already open.',
  SEND_POINTS_IN_PROGRESS: 'This campaign send is already in progress. Check its status before trying again.',
  INVALID_FILE: 'Check the spreadsheet format and include name and work email headers.',
  RECIPIENT_DUPLICATE: 'Recipients contain duplicate identities. Review the list and try again.',
  CAMPAIGN_ALREADY_EXISTS: 'A campaign with this name already exists. Choose a different name to continue this setup.',
};

/** Expected business outcomes the widget can recover from without marking the MCP tool as failed. */
export const RECOVERABLE_POINTS_SETUP_ERRORS = new Set([
  'CAMPAIGN_ALREADY_EXISTS',
  'VALIDATION',
  'NO_RECIPIENTS',
  'INSUFFICIENT_FUNDS',
  'INSUFFICIENT_ENTITY_BUDGET',
  'BUDGET_TOO_LOW',
  'CONFIRMATION_EXPIRED',
  'CONFIRMATION_INVALID',
  'CONFIRMATION_REUSED',
  'CONFIRMATION_STALE',
  'UPLOAD_EXPIRED',
  'INVALID_FILE',
  'RECIPIENT_DUPLICATE',
  'SEND_POINTS_IN_PROGRESS',
]);

export function isRecoverablePointsSetupError(error) {
  return error instanceof ApiError
    && error.status < 500
    && RECOVERABLE_POINTS_SETUP_ERRORS.has(error.code);
}

function normalizedCampaignName(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function campaignStatusPhrase(status) {
  if (typeof status !== 'string' || !status) return 'already in use';
  return STATUS_PHRASE[status] || status.replaceAll('_', ' ');
}

/** Existing Campaign records cannot be continued from the Send Points create/send setup. */
export function canContinueExistingCampaignFromSetup() {
  return false;
}

export function campaignAlreadyExistsMessage(conflict, { canContinue = canContinueExistingCampaignFromSetup() } = {}) {
  const name = conflict?.name || conflict?.campaignName || 'this name';
  const phrase = campaignStatusPhrase(conflict?.status || conflict?.campaignStatus);
  const base = `A campaign with this name already exists and is ${phrase}.`;
  return canContinue
    ? `${base} You can continue with the existing campaign or choose a different name.`
    : `${base} Choose a different name to continue this setup.`;
}

export function campaignAlreadyExistsDetails(conflict, { canContinue = canContinueExistingCampaignFromSetup() } = {}) {
  return {
    code: 'CAMPAIGN_ALREADY_EXISTS',
    campaignName: conflict?.name || conflict?.campaignName,
    campaignStatus: conflict?.status || conflict?.campaignStatus,
    ...(conflict?._id ? { campaignId: String(conflict._id) } : {}),
    canContinue,
    recoveryActions: canContinue ? ['continue_existing_campaign', 'choose_different_name'] : ['choose_different_name'],
  };
}

export function campaignAlreadyExistsError(conflict) {
  const canContinue = canContinueExistingCampaignFromSetup(conflict?.status);
  return new ApiError(
    409,
    campaignAlreadyExistsMessage(conflict, { canContinue }),
    'CAMPAIGN_ALREADY_EXISTS',
    campaignAlreadyExistsDetails(conflict, { canContinue }),
  );
}

export async function findConflictingPointsCampaign(tenantId, name, {
  assignedEntityIds,
  excludeCampaignId,
} = {}) {
  const wanted = normalizedCampaignName(name);
  if (!wanted) return null;
  const rows = await Campaign.find({
    tenantId,
    type: 'points',
    ...(assignedEntityIds ? { entityId: { $in: assignedEntityIds } } : {}),
  }).select('name status');
  return rows.find(row => String(row._id) !== String(excludeCampaignId || '')
    && normalizedCampaignName(row.name) === wanted) || null;
}

export async function assertUniquePointsCampaignName(tenantId, name, options = {}) {
  const conflict = await findConflictingPointsCampaign(tenantId, name, options);
  if (conflict) throw campaignAlreadyExistsError(conflict);
  return null;
}

function isTechnicalMessage(message) {
  return /RuntimeException|INVALID_ARGUMENT|stack|at\s+\S+\s+\(/i.test(String(message || ''));
}

export function pointsSetupError(error, fallback = 'ShelfMerch could not complete this step. Try reopening the setup.') {
  if (error?.code === 'CAMPAIGN_ALREADY_EXISTS') {
    const details = error.details || {};
    return campaignAlreadyExistsMessage({
      name: details.campaignName,
      status: details.campaignStatus,
      ...(details.campaignName ? {} : parseLegacyCampaignExistsMessage(error.message)),
    }, { canContinue: details.canContinue === true });
  }
  if (error?.code === 'VALIDATION' && error instanceof ApiError && error.status < 500
    && error.message && !isTechnicalMessage(error.message)) {
    return error.message;
  }
  if (error?.code === 'BUDGET_TOO_LOW' && error instanceof ApiError && error.status < 500
    && error.message && !isTechnicalMessage(error.message)) {
    return error.message;
  }
  if (error instanceof ApiError && error.status < 500 && EXPECTED_SETUP_ERRORS[error.code]) {
    return EXPECTED_SETUP_ERRORS[error.code];
  }
  if (error instanceof ApiError && error.status < 500 && error.message && !isTechnicalMessage(error.message)) {
    return error.message;
  }
  return fallback;
}

function parseLegacyCampaignExistsMessage(message) {
  const match = String(message || '').match(/Campaign\s+"([^"]+)"\s+already exists\s+\(([^)]+)\)/i);
  return match ? { name: match[1], status: match[2] } : {};
}

function pointsSetupFailureDetails(error) {
  if (error?.code === 'CAMPAIGN_ALREADY_EXISTS') {
    return {
      ...campaignAlreadyExistsDetails({
        name: error.details?.campaignName,
        status: error.details?.campaignStatus,
        _id: error.details?.campaignId,
        ...(error.details?.campaignName ? {} : parseLegacyCampaignExistsMessage(error.message)),
      }, { canContinue: error.details?.canContinue === true }),
      ...(error.details || {}),
    };
  }
  return {
    code: error instanceof ApiError && error.code ? error.code : 'POINTS_SETUP_ACTION_FAILED',
    ...(error?.details && typeof error.details === 'object' ? error.details : {}),
  };
}

export function pointsSetupErrorPayload(error, fallback) {
  const text = pointsSetupError(error, fallback);
  const details = pointsSetupFailureDetails(error);
  if (isRecoverablePointsSetupError(error)) {
    const outcome = {
      success: false,
      recoverable: true,
      message: text,
      ...details,
    };
    return {
      structuredContent: outcome,
      _meta: { setupResult: outcome },
      content: [{ type: 'text', text }],
    };
  }
  return {
    isError: true,
    structuredContent: details,
    content: [{ type: 'text', text }],
  };
}
