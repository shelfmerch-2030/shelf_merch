import { randomBytes } from 'node:crypto';
import { ApiError } from '../../utils/errors.js';
import { McpSwagWorkflow } from './mcpSwagWorkflow.model.js';

const HANDOFF_MS = 10 * 60 * 1000;
const WORKFLOW_MS = 24 * 60 * 60 * 1000;
const SWAG_CARD_ALIASES = Object.freeze({
  name: 'setup',
  categories: 'setup',
  customize: 'artwork',
  review: 'artwork',
  store: 'publish',
  confirmPublish: 'publish',
});
export const swagCardActions = Object.freeze({
  setup: ['setName', 'setCategories'],
  products: ['preparePicker', 'listProducts', 'stageSelection', 'confirmDraft'],
  artwork: ['prepareArtwork', 'verifyArtwork', 'applyArtwork', 'recoverArtwork', 'reviewMockups'],
  publish: ['selectStore', 'reviewPublish', 'confirmPublish', 'cancelPublish'],
  published: ['verifyPublish'],
});

export function normalizeSwagCardStep(step) {
  return SWAG_CARD_ALIASES[step] || step;
}

export function swagCardStepMatches(actual, expected) {
  return !expected || normalizeSwagCardStep(actual) === normalizeSwagCardStep(expected);
}

export function migrateActiveSwagCard(row) {
  const card = row?.conversation?.cards?.at(-1);
  if (!card) return false;
  const step = normalizeSwagCardStep(card.step);
  if (step === card.step) return false;
  card.step = step;
  return true;
}

function newCard(step, revision, opened = false) {
  return {
    id: randomBytes(16).toString('hex'),
    step,
    revision,
    opened,
    ...(opened ? {} : {
      reference: 'sc_' + randomBytes(24).toString('hex'),
      referenceExpiresAt: new Date(Date.now() + HANDOFF_MS),
    }),
  };
}

export function newSwagConversation(draftId) {
  return {
    draftId,
    reference: 'sw_' + randomBytes(24).toString('hex'),
    expiresAt: new Date(Date.now() + WORKFLOW_MS),
    cards: [newCard('setup', 1, true)],
  };
}

export function activeSwagCard(row) {
  return row.conversation.cards.at(-1);
}

function staleCard() {
  return new ApiError(409, 'Use the current Swag Collection step.', 'STALE_CARD');
}

export function swagCardStatus(row, cardId = activeSwagCard(row).id) {
  migrateActiveSwagCard(row);
  const index = row.conversation.cards.findIndex(item => item.id === cardId);
  const card = row.conversation.cards[index];
  if (!card) throw new ApiError(404, 'This Swag Collection card is unavailable.', 'CARD_NOT_FOUND');
  const step = normalizeSwagCardStep(card.step);
  const completed = card.id !== activeSwagCard(row).id;
  const processing = !completed && Boolean(row.conversation.operation);
  return {
    id: card.id,
    step,
    revision: card.revision,
    completed,
    ...(normalizeSwagCardStep(row.conversation.cards[index + 1]?.step) === step && { superseded: true }),
    opened: card.opened,
    processing,
    summary: Object.fromEntries(card.summary || []),
    allowedActions: !completed && card.opened && !processing ? [...(swagCardActions[step] || [])] : [],
  };
}

export function requireSwagCard(row, { cardId, revision }, action) {
  migrateActiveSwagCard(row);
  const card = activeSwagCard(row);
  const step = normalizeSwagCardStep(card.step);
  if (card.id !== cardId || card.revision !== revision || !card.opened || !swagCardActions[step]?.includes(action)) {
    throw staleCard();
  }
  return card;
}

export function advanceSwagCard(row, step, summary) {
  const prior = activeSwagCard(row);
  prior.summary = summary;
  row.conversation.cards.push(newCard(normalizeSwagCardStep(step), prior.revision + 1));
}

export function refreshSwagHandoff(row, completedCardId) {
  migrateActiveSwagCard(row);
  const previous = row.conversation.cards.at(-2);
  const current = activeSwagCard(row);
  if (previous?.id !== completedCardId || current.opened
    || !['products', 'artwork', 'publish', 'published'].includes(normalizeSwagCardStep(current.step))) return false;
  if (current.referenceExpiresAt > new Date()) return false;
  current.reference = 'sc_' + randomBytes(24).toString('hex');
  current.referenceExpiresAt = new Date(Date.now() + HANDOFF_MS);
  return true;
}

export function resumeSwagCard(row, { renewWorkflow = true } = {}) {
  migrateActiveSwagCard(row);
  const card = activeSwagCard(row);
  if (row.conversation.operation && row.conversation.operation.retryAfter > new Date()) {
    throw new ApiError(409, 'This step is still processing.', 'CARD_BUSY');
  }
  if (renewWorkflow) {
    row.conversation.reference = 'sw_' + randomBytes(24).toString('hex');
    row.conversation.expiresAt = new Date(Date.now() + WORKFLOW_MS);
  }
  if (card.opened) {
    card.summary = { Status: 'Resumed in a newer card' };
    row.conversation.cards.push(newCard(normalizeSwagCardStep(card.step), card.revision + 1, true));
  } else {
    card.opened = true;
    card.reference = undefined;
    card.referenceExpiresAt = undefined;
  }
}

export function claimSwagCard(row, { cardReference, cardId, revision, reopen }) {
  migrateActiveSwagCard(row);
  const card = activeSwagCard(row);
  if (reopen) {
    if (card.id !== cardId || card.revision !== revision || cardReference) throw staleCard();
    if (row.conversation.operation) throw new ApiError(409, 'This step is still processing.', 'CARD_BUSY');
    card.summary = { Status: 'Continued in a newer card' };
    row.conversation.cards.push(newCard(normalizeSwagCardStep(card.step), card.revision + 1, true));
    return;
  }
  if (!cardReference || card.reference !== cardReference || card.referenceExpiresAt <= new Date()) {
    throw new ApiError(404, 'This Swag Collection handoff is invalid or expired.', 'HANDOFF_UNAVAILABLE');
  }
  if (card.opened) throw new ApiError(409, 'This Swag Collection step is already open.', 'CARD_ALREADY_OPEN');
  card.opened = true;
}

export async function requireSwagDraftAccess(tenantId, draftId, workflowId) {
  if (!draftId) return;
  const managed = await McpSwagWorkflow.findOne({ tenantId, 'conversation.draftId': draftId }).select('_id artworkTicketId');
  if (String(managed?._id || '') !== String(workflowId || '')) {
    throw new ApiError(409, 'Use the active Swag Collection card for this draft.', 'WORKFLOW_STEP');
  }
  return managed;
}
