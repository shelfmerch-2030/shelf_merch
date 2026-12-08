import { randomBytes } from 'node:crypto';
import { ApiError } from '../../utils/errors.js';

export const POINTS_METHODS = ['existing', 'spreadsheet', 'manual', 'hrms'];
export const POINTS_METHOD_LABELS = {
  existing: 'Existing employees', spreadsheet: 'Excel / CSV', manual: 'Manual entry', hrms: 'HRMS',
};
const methods = new Set(POINTS_METHODS);
const actions = {
  setup: ['configure', 'renameCampaign'], methods: ['chooseMethod', 'configure', 'renameCampaign'],
  existing: ['renameCampaign'], spreadsheet: ['import', 'saveEmployees', 'renameCampaign'],
  manual: ['reviewEmployees', 'saveEmployees', 'renameCampaign'],
  hrms: ['hris', 'connectHris', 'checkHris', 'cancelHris', 'syncHris', 'renameCampaign'],
  recipientReview: ['setRewards', 'changeMethod', 'renameCampaign'],
  rewards: ['wallets', 'reviewSend', 'backToRecipients', 'renameCampaign'],
  campaignReview: ['send', 'backToRewards', 'renameCampaign'], success: [],
};
const methodActions = ['directory', 'selection', 'configure', 'renameCampaign', 'reviewRecipients', 'changeMethod'];

function card(step, opened = false) {
  return { id: randomBytes(16).toString('hex'), reference: newPointsReference(), step, opened };
}

export function newPointsReference() {
  return 'sp_' + randomBytes(16).toString('hex');
}

export function newPointsConversation() {
  return { cards: [card('setup', true)] };
}

export function activePointsCard(row) {
  return row.conversation?.cards.at(-1);
}

function publicCard(item) {
  return { id: item.id, step: item.step, summary: item.summary, directoryReady: item.directoryReady };
}

export function pointsCardStatus(row, id) {
  const item = row.conversation?.cards.find(entry => entry.id === id);
  if (!item) throw new ApiError(404, 'This Send Points card is unavailable.', 'CARD_NOT_FOUND');
  return { flowCard: publicCard(item) };
}

export function requirePointsCard(row, id, action) {
  const current = activePointsCard(row);
  if (!current) return;
  const permitted = actions[current.step].includes(action) || (methods.has(current.step) && methodActions.includes(action));
  if (current.id !== id || !current.opened || !permitted) {
    throw new ApiError(409, 'This action is unavailable on this Send Points card. Use the latest step.', 'STALE_CARD');
  }
  return current;
}

export function advancePointsCard(row, step, summary) {
  const current = activePointsCard(row);
  current.summary = summary;
  const next = card(step);
  row.conversation.cards.push(next);
  row.markModified('conversation');
  return { flowCard: publicCard(current), nextCard: { id: next.id, reference: next.reference, step } };
}

export function claimPointsCard(row, { cardId, resume }) {
  const current = activePointsCard(row);
  if (!current || current.step === 'setup' || (cardId && cardId !== current.id)) {
    throw new ApiError(409, 'This Send Points step is no longer available.', 'STALE_CARD');
  }
  if (current.opened) {
    if (!resume) throw new ApiError(409, 'This Send Points step is already open.', 'CARD_ALREADY_OPEN');
    if (current.step === 'success') return publicCard(current);
    advancePointsCard(row, current.step, [['Status', 'Continued in a newer card']]);
    const next = activePointsCard(row);
    next.opened = true;
    next.directoryReady = current.directoryReady;
    return publicCard(next);
  }
  current.opened = true;
  row.markModified('conversation');
  return publicCard(current);
}
