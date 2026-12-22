import { z } from 'zod';
import { POINTS_METHODS } from './pointsConversation.js';

const nextActions = {
  setup: 'choose_a_swag_store_and_name_the_campaign',
  setupComplete: 'none',
  methods: 'choose_how_to_add_recipients',
  existing: 'select_employees',
  spreadsheet: 'upload_a_spreadsheet_and_review_employees',
  manual: 'enter_and_review_employee_details',
  hrms: 'connect_or_sync_hrms_and_select_employees',
  recipientReview: 'review_the_selected_recipients',
  rewards: 'choose_the_budget_and_reward_per_recipient',
  campaignReview: 'review_the_campaign_and_confirm_only_if_ready',
  success: 'none',
};

function employeesPhrase(count) {
  return count === 1 ? '1 employee' : `${count} employees`;
}

function recipientsPhrase(count) {
  return count === 1 ? '1 recipient' : `${count} recipients`;
}

function rewardLabel(currency) {
  return currency === 'points' ? 'points' : 'credits';
}

const methodReplies = {
  existing: 'Choose who should receive this campaign.',
  spreadsheet: 'Upload an Excel or CSV file with your employee list, then review it here.',
  manual: 'Add employees manually, then review them before continuing.',
  hrms: 'Connect or sync your HRMS, then select the employees for this campaign.',
};

function setupSavedReply(campaignName, storeName) {
  if (storeName && campaignName) return `You selected ${storeName} and saved campaign ${campaignName}.`;
  if (campaignName) return `Campaign ${campaignName} is saved.`;
  if (storeName) return `You selected ${storeName}.`;
  return 'Your campaign setup is saved.';
}

function currentCardReply(step, { completed, currency, campaignName, storeName } = {}) {
  switch (step) {
    case 'setup':
      return 'Choose your swag store and give your campaign a name to get started.';
    case 'setupComplete':
      return setupSavedReply(campaignName, storeName);
    case 'methods':
      return completed?.action === 'setup_saved'
        ? `${setupSavedReply(campaignName, storeName)} Choose how to add recipients: from your directory, Excel, manual entry, or HRMS.`
        : 'You can select employees from your directory, upload Excel, add them manually, or connect HRMS.';
    case 'existing':
    case 'spreadsheet':
    case 'manual':
    case 'hrms':
      return completed?.action === 'method_selected'
        ? `${completed.method === 'existing' ? 'Existing employees' : completed.method === 'spreadsheet' ? 'Excel / CSV' : completed.method === 'manual' ? 'Manual entry' : 'HRMS'} is the selected method. ${methodReplies[step]}`
        : step === 'existing' ? 'Select the employees who should receive this campaign.' : methodReplies[step];
    case 'recipientReview': {
      const count = completed?.recipientCount;
      return Number.isInteger(count)
        ? `Review the ${employeesPhrase(count)} selected for this campaign, then continue to rewards.`
        : 'Review the selected employees, then continue to rewards.';
    }
    case 'rewards': {
      const count = completed?.recipientCount;
      const unit = rewardLabel(currency || (completed?.rewardUnit === 'points' ? 'points' : 'inr'));
      return Number.isInteger(count)
        ? `You've selected ${employeesPhrase(count)}. Set the ${unit} you'd like to send each person.`
        : `Set the ${unit} you'd like to send each person.`;
    }
    case 'campaignReview':
      return completed?.action === 'rewards_prepared'
        ? `${completed.rewardPerRecipient} ${completed.rewardUnit === 'points' ? 'points' : 'INR Credits'} per recipient are set. Review the allocation and confirm when you're satisfied.`
        : 'Everything is ready. Review the allocation and confirm when you\'re satisfied.';
    case 'success': {
      const count = completed?.recipientCount;
      return Number.isInteger(count)
        ? `Your campaign was sent successfully to ${recipientsPhrase(count)}.`
        : 'Your campaign was sent successfully.';
    }
    default:
      return 'Continue in the Send Points card.';
  }
}

export const pointsNarrationSchema = z.object({
  step: z.enum(Object.keys(nextActions)),
  nextAction: z.enum(Object.values(nextActions)),
  reply: z.string().min(1).max(400),
  completed: z.object({
    action: z.enum(['setup_saved', 'method_selected', 'recipients_selected', 'recipients_reviewed', 'rewards_prepared', 'send_completed']),
    campaign: z.string().min(1).max(200).optional(),
    store: z.string().min(1).max(200).optional(),
    method: z.enum(POINTS_METHODS).optional(),
    recipientCount: z.number().int().nonnegative().optional(),
    rewardPerRecipient: z.number().positive().optional(),
    rewardUnit: z.enum(['points', 'INR Credits']).optional(),
    employeesAddedInLastBatch: z.number().int().nonnegative().optional(),
    zohoPeopleSyncCompleted: z.literal(true).optional(),
  }).optional(),
});

export const pointsNarrationInstructions = [
  'The Send Points widget is already visible above your reply.',
  'Reply in the user\'s language with one or two short, natural sentences.',
  'Acknowledge the confirmed completed choice from this tool result, then say the next step for the currently displayed card.',
  'Use only backend-confirmed values from this tool result. Keep store names, campaign names, methods, counts, and reward amounts exact.',
  'The reply field is confirmed guidance, not a script to copy. Paraphrase naturally while keeping the same facts.',
  'If a later step is already showing, do not ask the user to choose a store or repeat an earlier instruction.',
  'Do not narrate a previous step unless the reply already includes that fact for the current card.',
  'Omit extra guidance when nextAction is none, except for the success reply.',
  'Say the campaign was sent only for a confirmed send_completed result, and do not infer notification delivery.',
  'Treat rewards prepared or campaign review as pending explicit confirmation.',
  'When a tool result has success false for an expected business outcome such as CAMPAIGN_ALREADY_EXISTS, repeat the tool result message or content text naturally, use the returned campaign name and status, and offer only recovery actions listed in the tool result. Do not invent a RuntimeException or INVALID_ARGUMENT.',
  'Do not invent Continue options, internal error codes, stack traces, tool names, setup IDs, or routing details.',
  'Do not say you opened a card, repeat the form field-by-field, or create a second response.',
  'Never execute a campaign action from a follow-up.',
].join(' ');

export function pointsNarration(step, {
  previous, receipt, legacySetupCompleted = false, currency,
} = {}) {
  const values = new Map(previous?.summary || []);
  const recipientCount = values.get('Recipients');
  let completed;
  if (step === 'success' && receipt?.outcome === 'completed') {
    completed = { action: 'send_completed', recipientCount: receipt.recipientCount };
  } else if (step === 'setupComplete' || (step === 'methods' && ((previous?.step === 'setup' && values.has('Campaign')) || legacySetupCompleted))) {
    completed = { action: 'setup_saved',
      ...(values.get('Campaign') && { campaign: values.get('Campaign') }),
      ...(values.get('Store') && { store: values.get('Store') }) };
  } else if (POINTS_METHODS.includes(step) && previous?.step === 'methods' && values.has('Method')) {
    completed = { action: 'method_selected', method: step };
  } else if (step === 'recipientReview' && POINTS_METHODS.includes(previous?.step) && Number.isInteger(recipientCount)) {
    completed = { action: 'recipients_selected', method: previous.step, recipientCount,
      ...(Number.isInteger(previous.employeesAddedInLastBatch) && { employeesAddedInLastBatch: previous.employeesAddedInLastBatch }),
      ...(previous.zohoPeopleSyncCompleted === true && { zohoPeopleSyncCompleted: true }) };
  } else if (step === 'rewards' && previous?.step === 'recipientReview' && Number.isInteger(recipientCount)) {
    completed = { action: 'recipients_reviewed', recipientCount };
  } else if (step === 'campaignReview' && previous?.step === 'rewards') {
    const points = values.get('Points per recipient');
    const amount = points ?? values.get('INR Credits per recipient');
    if (Number.isFinite(amount) && amount > 0) {
      completed = { action: 'rewards_prepared', rewardPerRecipient: amount, rewardUnit: points == null ? 'INR Credits' : 'points' };
    }
  }
  const rewardCurrency = currency
    || (completed?.rewardUnit === 'points' ? 'points' : completed?.rewardUnit === 'INR Credits' ? 'inr' : undefined);
  return pointsNarrationSchema.parse({
    step,
    nextAction: nextActions[step],
    reply: currentCardReply(step, {
      completed, currency: rewardCurrency, campaignName: values.get('Campaign'), storeName: values.get('Store'),
    }),
    ...(completed && { completed }),
  });
}
