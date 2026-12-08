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

export const pointsNarrationSchema = z.object({
  step: z.enum(Object.keys(nextActions)),
  nextAction: z.enum(Object.values(nextActions)),
  completed: z.object({
    action: z.enum(['setup_saved', 'method_selected', 'recipients_selected', 'recipients_reviewed', 'rewards_prepared', 'send_completed']),
    method: z.enum(POINTS_METHODS).optional(),
    recipientCount: z.number().int().nonnegative().optional(),
    rewardPerRecipient: z.number().positive().optional(),
    rewardUnit: z.enum(['points', 'INR Credits']).optional(),
    employeesAddedInLastBatch: z.number().int().nonnegative().optional(),
    zohoPeopleSyncCompleted: z.literal(true).optional(),
  }).optional(),
});

export const pointsNarrationInstructions = 'After the card, respond in one or two short, friendly sentences. Acknowledge only the completed facts in this tool result, then introduce its next action in natural language. Omit the acknowledgment if no completion is present and omit guidance if the next action is none. Say the campaign was sent only for a confirmed send_completed result, and do not infer notification delivery. Treat rewards prepared or campaign review as pending explicit confirmation. Do not say you opened a card, repeat form instructions, mention routing details, or create a second response. Never execute a campaign action from a follow-up.';

export function pointsNarration(step, { previous, receipt, legacySetupCompleted = false } = {}) {
  const values = new Map(previous?.summary || []);
  const recipientCount = values.get('Recipients');
  let completed;
  if (step === 'success' && receipt?.outcome === 'completed') {
    completed = { action: 'send_completed', recipientCount: receipt.recipientCount };
  } else if (step === 'setupComplete' || (step === 'methods' && ((previous?.step === 'setup' && values.has('Campaign')) || legacySetupCompleted))) {
    completed = { action: 'setup_saved' };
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
  return pointsNarrationSchema.parse({ step, nextAction: nextActions[step], ...(completed && { completed }) });
}
