import type { CopilotConfirmationArtifact, CopilotMessage, CopilotSuccessArtifact } from "./api";
import { executeCopilotWriteApi, persistCopilotWriteArtifactApi } from "./api";
import { buildWriteSuccessArtifact } from "./writeSuccess";

const STORAGE_KEY = "sm-copilot-online-topup";

export type CopilotOnlineTopupReturn = {
  conversationId: string;
  confirmationId: string;
};

export function rememberCopilotOnlineTopup(value: CopilotOnlineTopupReturn) {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Redirect checkout can still settle through the callback if storage is unavailable.
  }
}

export function readRememberedCopilotOnlineTopup(): CopilotOnlineTopupReturn | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CopilotOnlineTopupReturn>;
    if (!parsed.conversationId || !parsed.confirmationId) return null;
    return { conversationId: parsed.conversationId, confirmationId: parsed.confirmationId };
  } catch {
    return null;
  }
}

export function clearRememberedCopilotOnlineTopup() {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage cleanup failures after the receipt is recorded.
  }
}

function pendingOnlineTopup(
  messages: Array<Pick<CopilotMessage, "artifacts">>,
  confirmationId: string,
): CopilotConfirmationArtifact | null {
  for (const message of messages) {
    for (const artifact of message.artifacts || []) {
      if (
        artifact.kind === "confirmation"
        && artifact.operation === "wallets.online_topup"
        && artifact.confirmationId === confirmationId
        && (artifact.status === "pending" || !artifact.status)
      ) {
        return artifact;
      }
    }
  }
  return null;
}

export async function completeReturnedCopilotOnlineTopup({
  conversationId,
  messages,
}: {
  conversationId: string;
  messages: Array<Pick<CopilotMessage, "artifacts">>;
}): Promise<{ confirmationId: string; artifact: CopilotSuccessArtifact } | null> {
  const remembered = readRememberedCopilotOnlineTopup();
  if (!remembered || remembered.conversationId !== conversationId) return null;
  const confirmation = pendingOnlineTopup(messages, remembered.confirmationId);
  if (!confirmation) return null;
  const result = await executeCopilotWriteApi("wallets.online_topup", {
    ...(confirmation.request || {}),
    confirmationId: confirmation.confirmationId,
    idempotencyKey: `return:${confirmation.confirmationId}`,
  });
  const artifact: CopilotSuccessArtifact = {
    ...buildWriteSuccessArtifact("wallets.online_topup", result, {
      preview: confirmation.preview,
      request: confirmation.request as Record<string, unknown> | undefined,
    }),
    confirmationId: confirmation.confirmationId,
    status: "completed",
  };
  try {
    await persistCopilotWriteArtifactApi(conversationId, {
      confirmationId: confirmation.confirmationId,
      artifact,
    });
  } catch {
    // Local UI still shows the receipt if persistence fails.
  }
  clearRememberedCopilotOnlineTopup();
  return { confirmationId: confirmation.confirmationId, artifact };
}
