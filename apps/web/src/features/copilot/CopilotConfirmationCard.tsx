import { useEffect, useRef, useState } from "react";
import { CheckCircle2, CircleAlert, Clock3, Info, LoaderCircle } from "lucide-react";
import type { CopilotConfirmationArtifact, CopilotSuccessArtifact } from "./api";
import {
  cancelCopilotWriteApi,
  executeCopilotWriteApi,
  persistCopilotWriteArtifactApi,
  resolveCopilotWriteApi,
} from "./api";
import { buildWriteSuccessArtifact } from "./writeSuccess";
import { sendPointsOutcomeMessage } from "./sendPointsOutcomeMessage";
import { isVerifiedSwagPublication, swagRows, swagPresentation, swagCompactRows, swagWarnings, swagPublishFacts, swagPublishWarnings } from "./swagPresentation";
import { SwagSavedPreviews } from "./SwagSavedPreviews";
import { swagApprovalAction } from "./swagTimeline";
import { amountLabel, completedPresentation, isSendPointsWorkflow, operationLabel, previewRows, sendPointsRows } from "./actionPresentation";
import { shopStorefrontHref } from "@/lib/shopRedeemUrl";
import { tenantPath } from "@/lib/workspaceSlug";
import { openRazorpayCheckout } from "@/lib/razorpay";
import { createRazorpayOrderApi, verifyRazorpayPaymentApi } from "@/services/mutations-api";
import { rememberCopilotOnlineTopup } from "./copilotOnlineTopupReturn";
import {
  CopilotWalletReceipt,
  onlineTopupPreviewRows,
  onlineTopupResultRows,
} from "./CopilotWalletReceipt";
import {
  CopilotStoreReceipt,
  storeCreatePreviewRows,
  storeCreateResultRows,
} from "./CopilotStoreReceipt";

const budgetAndFundingOperations = new Set([
  "budget.allocate", "wallets.allocate", "wallets.topup", "wallets.online_topup", "wallets.payment_order", "wallets.payment_verify",
]);

function errorCode(err: unknown) {
  return err && typeof err === "object" && "code" in err ? String((err as { code?: string }).code || "") : "";
}

function newIdempotencyKey() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `copilot-write-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function previewFields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function previewText(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function departmentInvitation(row: Record<string, unknown>) {
  switch (row.invitation) {
    case "link_existing": return { sendsEmail: false, label: "Existing manager account will be linked" };
    case "already_assigned": return { sendsEmail: false, label: "Manager is already assigned" };
    case "assign_without_invite": return { sendsEmail: false, label: "Manager will be assigned without email" };
    case "new_invitation":
    case "refresh_invitation":
      if (row.sendInvite === true) return { sendsEmail: true, label: row.invitation === "new_invitation" ? "New manager invitation" : "Existing invitation will be refreshed" };
      if (row.sendInvite === false) return { sendsEmail: false, label: "Manager will be assigned without email" };
      break;
  }
  return { sendsEmail: null, label: "Invitation setting unavailable" };
}

function DepartmentSetupPreview({ preview, request }: {
  preview: Record<string, unknown>;
  request?: Record<string, unknown>;
}) {
  const departments = Array.isArray(preview.departments) ? preview.departments.map(previewFields) : [];
  const preparedDepartments = Array.isArray(request?.departments) ? request.departments.map(previewFields) : [];
  const invitations = departments.map(departmentInvitation);
  const allSend = invitations.length > 0 && invitations.every(row => row.sendsEmail === true);
  const noneSend = invitations.length > 0 && invitations.every(row => row.sendsEmail === false);
  const money = (value: unknown) => amountLabel(value, preview.currency);
  const notices = Array.isArray(preview.notices) ? preview.notices.map(previewFields) : [];
  const warnings = Array.isArray(preview.warnings) ? preview.warnings : [];
  const notes = [...new Set([
    ...notices.filter(notice => notice.kind !== "manager_invitation").map(notice => previewText(notice.detail)),
    ...warnings.map(warning => previewText(warning) || previewText(previewFields(warning).message)),
    ...(preview.fundingPending === true && !notices.some(notice => notice.kind === "planned_budget" && previewText(notice.detail))
      ? ["Allocations will be applied after wallet funding is approved."] : []),
  ].filter(Boolean))];

  return <div className="sm-copilot-department-review">
    <dl className="sm-copilot-department-review__totals">
      <div><dt>Total allocation</dt><dd>{money(preview.totalAllocation)}</dd></div>
      <div><dt>{preview.fundingPending === true ? "Current unallocated" : "Remaining unallocated"}</dt><dd>{money(previewFields(preview.after).unallocatedAmount)}</dd></div>
    </dl>
    {departments.length ? <ul className="sm-copilot-department-review__list" aria-label="Departments">
      {departments.map((row, index) => {
        const name = previewText(row.name);
        const matching = preparedDepartments.filter(item => previewText(item.name) === name);
        const email = matching.length === 1 ? previewText(previewFields(matching[0].manager).email) : "";
        const manager = [previewText(row.managerName), previewText(row.managerTitle)].filter(Boolean).join(" · ");
        const invitation = invitations[index];
        return <li key={name || index}>
          <strong>{name || "Department name unavailable"} — {money(row.budget)}</strong>
          <p>{manager || "Manager details unavailable"}</p>
          {/^[^\s@?#]+@[^\s@?#]+$/.test(email)
            ? <a href={`mailto:${encodeURIComponent(email).replace("%40", "@")}`}>{email}</a>
            : <p>Work email unavailable</p>}
          <p className="sm-copilot-department-review__context">{invitation.label}
            {!allSend && !noneSend && invitation.sendsEmail !== null ? ` · ${invitation.sendsEmail ? "Email will be sent" : "No invitation email"}` : ""}
          </p>
        </li>;
      })}
    </ul> : <p>Department details are unavailable. Ask Copilot to prepare another preview.</p>}
    {allSend && <p><strong>Invitation emails</strong> · {departments.length === 1 ? "Will be sent" : departments.length === 2 ? "Enabled for both managers" : "Enabled for all managers"}</p>}
    {noneSend && <p><strong>Invitation emails</strong> · None will be sent</p>}
    {notes.length > 0 && <ul className="sm-copilot-department-review__notes" aria-label="Setup notes">
      {notes.map(note => <li key={note}>{note}</li>)}
    </ul>}
  </div>;
}

function allocationPreviewRows(preview: Record<string, unknown>) {
  const currency = String(preview.currency || "");
  const money = (value: unknown) => amountLabel(value, currency);
  const before = (preview.before || {}) as Record<string, unknown>;
  const after = (preview.after || {}) as Record<string, unknown>;
  const departments = Array.isArray(preview.departments) ? preview.departments as Record<string, unknown>[] : [];
  return [
    { label: "Funding source", value: String(preview.walletName || "Unavailable — prepare again") },
    { label: "Currency", value: currency || "Unavailable" },
    { label: "Net allocation", value: money(preview.netChange) },
    { label: "Wallet unallocated before → after", value: `${money(before.unallocatedAmount)} → ${money(after.unallocatedAmount)}` },
    ...departments.flatMap((department, index) => [
      { label: `Department ${index + 1}`, value: String(department.name || "Unavailable") },
      { label: `Allocation change ${index + 1}`, value: money(department.amount) },
      { label: `Allocated before → after ${index + 1}`, value: `${money(department.beforeAllocated)} → ${money(department.afterAllocated)}` },
      { label: `Unspent before → after ${index + 1}`, value: `${money(department.beforeUnspent)} → ${money(department.afterUnspent)}` },
    ]),
  ];
}

function toSuccessArtifact(
  workflow: string,
  result: Record<string, unknown> & { id?: string; name?: string; status?: string },
  artifact: CopilotConfirmationArtifact,
): CopilotSuccessArtifact {
  return {
    ...buildWriteSuccessArtifact(workflow, result, {
      preview: artifact.preview,
      request: artifact.request as Record<string, unknown> | undefined,
    }),
    confirmationId: artifact.confirmationId,
    status: "completed",
  };
}

export function CopilotConfirmationCard({
  artifact,
  conversationId,
  onChange,
  onEditSwag,
  readOnly = false,
}: {
  artifact: CopilotConfirmationArtifact;
  conversationId?: string | null;
  onChange: (next: CopilotConfirmationArtifact | CopilotSuccessArtifact) => void;
  onEditSwag?: () => void;
  readOnly?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fallbackKey] = useState(() => newIdempotencyKey());
  const idempotencyKey = artifact.operation === "campaigns.send_points" ? `send:${artifact.confirmationId}`
    : artifact.operation === "swag.collection" ? `swag:${artifact.confirmationId}` : fallbackKey;
  const recoveringRef = useRef(false);
  const actionRef = useRef(false);
  const preview = artifact.preview || {};
  const pending = artifact.status === "pending";
  const workflow = artifact.operation;
  const combined = workflow === "campaigns.send_points";
  const application = preview.application as { targets?: unknown[]; manual?: unknown[]; preserved?: unknown[]; requestedAll?: boolean } | undefined;
  const applyLabel = application?.manual?.length ? `Apply to ${application.targets?.length || 0} supported product${application.targets?.length === 1 ? '' : 's'} only`
    : application?.preserved?.length ? `Apply to ${application.targets?.length || 0} product${application.targets?.length === 1 ? '' : 's'}; keep existing designs`
      : 'Confirm Apply';
  const swagUnverified = workflow === "swag.collection" && artifact.status === "consumed";
  const resumable = combined && artifact.canResume === true && artifact.status === "failed";
  const departmentSetup = workflow === "entities.setup";
  const rows = departmentSetup ? [] : workflow === "swag.collection" ? swagRows(preview) : workflow === "budget.allocate" ? allocationPreviewRows(preview) : isSendPointsWorkflow(workflow) ? sendPointsRows(preview) : previewRows(preview);
  const processing = combined && artifact.progress?.outcome === "in_progress";
  function partialOutcome(resolved: { progress?: Record<string, unknown>; canResume?: boolean }): CopilotConfirmationArtifact {
    const running = resolved.progress?.outcome === "in_progress";
    return { ...artifact, status: running ? "consumed" : "failed", progress: resolved.progress, canResume: resolved.canResume,
      message: running ? "This confirmed send is still processing. Check status; do not confirm it again."
        : resolved.canResume ? "The original confirmed send can safely resume while its approval remains valid."
          : "This send requires review. Do not create another campaign or resend uncertain invitations." };
  }

  async function persistOutcome(next: CopilotConfirmationArtifact | CopilotSuccessArtifact) {
    if (!conversationId || !artifact.confirmationId) return;
    try {
      await persistCopilotWriteArtifactApi(conversationId, {
        confirmationId: artifact.confirmationId,
        artifact: next,
      });
    } catch {
      // Local UI state still updates; persistence is best-effort for reload recovery.
    }
  }

  async function applyOutcome(next: CopilotConfirmationArtifact | CopilotSuccessArtifact) {
    onChange(next);
    await persistOutcome(next);
  }

  useEffect(() => {
    if (readOnly || (!pending && !combined) || artifact.status === "cancelled" || artifact.status === "completed" || busy || recoveringRef.current) return;
    if (!artifact.confirmationId) return;
    recoveringRef.current = true;
    let cancelled = false;
    (async () => {
      try {
        const resolved = await resolveCopilotWriteApi(workflow, {
          ...(artifact.request || {}),
          confirmationId: artifact.confirmationId,
          idempotencyKey: `reconcile:${artifact.confirmationId}`,
        });
        if (cancelled) return;
        if (resolved.status === "completed" && resolved.result) {
          await applyOutcome(toSuccessArtifact(workflow, resolved.result, artifact));
          return;
        }
        if (resolved.status === "cancelled") {
          await applyOutcome({ ...artifact, status: "cancelled" });
        }
        if (resolved.status === "expired" || resolved.status === "consumed" || resolved.status === "failed") {
          if (combined && resolved.progress) {
            await applyOutcome(partialOutcome(resolved));
            return;
          }
          const message = resolved.status === "expired" ? "This confirmation expired. Ask Copilot to prepare it again."
            : resolved.status === "failed" ? "Execution failed. Check the operation status before preparing again."
              : "This confirmation was consumed, but completion is not verified. Check status before preparing again.";
          await applyOutcome({ ...artifact, status: workflow === "swag.collection" && resolved.status === "consumed" ? "consumed" : "failed", message });
        }
      } catch {
        // Leave the pending card so the user can confirm or cancel explicitly.
      } finally {
        recoveringRef.current = false;
      }
    })();
    return () => {
      cancelled = true;
    };
    // Recover once per mounted pending confirmation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artifact.confirmationId, pending, readOnly]);

  async function recordOnlineTopup() {
    const result = await executeCopilotWriteApi(workflow, {
      ...(artifact.request || {}),
      confirmationId: artifact.confirmationId,
      idempotencyKey,
    });
    await applyOutcome(toSuccessArtifact(workflow, result, artifact));
  }

  async function onConfirmOnlineTopup() {
    const walletId = String(artifact.request?.walletId || preview.walletId || "");
    const amount = Number(artifact.request?.amount ?? preview.amount);
    const walletName = String(preview.walletName || "organization wallet");
    if (!walletId || !Number.isFinite(amount) || amount < 1) {
      throw new Error("This online top-up preview is incomplete. Ask Copilot to prepare it again.");
    }
    try {
      const order = await createRazorpayOrderApi(walletId, amount, "wallet_funding", { checkoutReturn: "copilot" });
      if (order.callbackUrl) {
        if (conversationId) {
          rememberCopilotOnlineTopup({
            conversationId,
            confirmationId: artifact.confirmationId,
          });
        }
        await openRazorpayCheckout({
          order,
          walletName,
          confirmClose: true,
          callbackUrl: order.callbackUrl,
          redirect: true,
          onSuccess: async () => {},
        });
        return;
      }
      await openRazorpayCheckout({
        order,
        walletName,
        confirmClose: true,
        onSuccess: async (response) => {
          if (response.razorpay_order_id !== order.orderId) {
            throw new Error("Payment does not match this checkout");
          }
          const verified = await verifyRazorpayPaymentApi({
            razorpay_order_id: response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_signature: response.razorpay_signature,
          });
          if (!verified.verified || verified.walletId !== walletId) {
            throw new Error("Payment verification failed");
          }
        },
      });
      await recordOnlineTopup();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Payment could not be started";
      if (message === "Payment cancelled") {
        setError("Payment cancelled");
        return;
      }
      if (errorCode(err) === "FUNDING_PENDING" || /pending finance approval/i.test(message)) {
        await recordOnlineTopup();
        return;
      }
      throw err;
    }
  }

  async function onConfirm() {
    if (readOnly || (!pending && !resumable) || busy || actionRef.current) return;
    actionRef.current = true;
    setBusy(true);
    setError(null);
    try {
      if (workflow === "wallets.online_topup") {
        await onConfirmOnlineTopup();
        return;
      }
      const result = await executeCopilotWriteApi(workflow, {
        ...(artifact.request || {}),
        confirmationId: artifact.confirmationId,
        idempotencyKey,
      });
      await applyOutcome(toSuccessArtifact(workflow, result, artifact));
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not confirm";
      // Ambiguous client failure after a possible server success: reconcile without a new WRITE.
      try {
        const resolved = await resolveCopilotWriteApi(workflow, {
          ...(artifact.request || {}),
          confirmationId: artifact.confirmationId,
          idempotencyKey: `reconcile:${artifact.confirmationId}`,
        });
        if (resolved.status === "completed" && resolved.result) {
          await applyOutcome(toSuccessArtifact(workflow, resolved.result, artifact));
          return;
        }
        if (combined && resolved.progress) {
          await applyOutcome(partialOutcome(resolved));
          return;
        }
        if (workflow === "swag.collection" && resolved.status === "consumed") {
          await applyOutcome({ ...artifact, status: "consumed", message: "Publication completion is not verified. Check status before preparing again; this action will not automatically retry." });
          return;
        }
      } catch {
        // Fall through to the original error.
      }
      setError(message);
      if (workflow !== "wallets.online_topup") {
        await applyOutcome({ ...artifact, status: "failed" });
      }
    } finally {
      actionRef.current = false;
      setBusy(false);
    }
  }

  async function onCancel() {
    if (readOnly || !pending || busy || actionRef.current) return;
    actionRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await cancelCopilotWriteApi(workflow, artifact.confirmationId);
      await applyOutcome({ ...artifact, status: "cancelled" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel");
    } finally {
      actionRef.current = false;
      setBusy(false);
    }
  }

  async function onCheckStatus() {
    if (busy || actionRef.current) return;
    actionRef.current = true; setBusy(true);
    try {
      const resolved = await resolveCopilotWriteApi(workflow, { confirmationId: artifact.confirmationId });
      if (resolved.status === "completed" && resolved.result) await applyOutcome(toSuccessArtifact(workflow, resolved.result, artifact));
      else if (resolved.progress) await applyOutcome(partialOutcome(resolved));
      else if (workflow === 'swag.collection' && preview.action === 'apply' && ['failed', 'cancelled', 'expired'].includes(resolved.status)) {
        await applyOutcome({ ...artifact, status: resolved.status, message: 'Artwork application did not complete. Review the saved design before preparing another application.' });
      }
    } catch (err) { setError(err instanceof Error ? err.message : "Could not check status"); }
    finally { actionRef.current = false; setBusy(false); }
  }

  const terminal = !pending;
  const departments = departmentSetup && Array.isArray(preview.departments) ? preview.departments : [];
  const departmentTitle = departments.length ? `${departments.every(row => previewFields(row).action === "create") ? "Create" : "Set up"} ${departments.length} ${departments.length === 1 ? "department" : "departments"}` : "Review department setup";
  const title = departmentSetup ? departmentTitle : workflow === "swag.collection" ? preview.action === "publish" ? "Publish your collection?" : preview.action === "apply" ? "Apply your logo?" : "Save for later?" : operationLabel(workflow);
  const stateLabel = processing ? "Processing" : artifact.status === "cancelled" ? "Cancelled"
    : artifact.status === "completed" ? "Completed"
      : artifact.status === "expired" || (artifact.status === "failed" && /expired/i.test(artifact.message || "")) ? "Expired"
        : ["consumed", "unverified"].includes(artifact.status || "") || (artifact.status === "failed" && /not verified|unavailable|cannot be verified/i.test(artifact.message || "")) ? "Unverified"
          : artifact.status === "failed" ? "Failed" : pending ? "Review & confirm" : "Status unavailable";
  const tone = stateLabel === "Failed" ? "failure" : terminal ? "neutral" : "pending";
  const previewContent = departmentSetup ? <DepartmentSetupPreview preview={preview} request={artifact.request} /> : rows.length ? <dl className="sm-copilot-confirm__preview">
    {rows.map((row, index) => <div key={`${row.label}-${index}`}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
  </dl> : <p className="sm-copilot-confirm__note">Preview details are unavailable.</p>;
  if (workflow === "shops.create") {
    const failed = Boolean(error) || artifact.status === "failed";
    const note = pending
      ? "Default categories and banner are included automatically. Confirm to publish your store live."
      : error || artifact.message || (artifact.status === "cancelled" ? "This confirmation was cancelled."
        : artifact.status === "completed" ? "The backend reports this confirmation as completed."
          : "Check the operation status before preparing another change.");
    return <div className="sm-copilot-store-receipt-wrap" data-tone={tone} aria-busy={busy} role="group" aria-label={`${pending ? "Confirm" : stateLabel} Review & publish store`}>
      <CopilotStoreReceipt
        title="Review & publish store"
        subtitle="Default categories and banner are included automatically. Confirm to publish your store live."
        status={pending ? undefined : stateLabel}
        statusTone={failed ? "failure" : pending ? undefined : "neutral"}
        rows={storeCreatePreviewRows(preview)}
        note={pending ? undefined : note}
        noteRole={failed ? "alert" : pending ? undefined : "status"}
      >
        {error && pending ? <p className="sm-copilot-attach-error" role="alert">{error}</p> : null}
        {pending && !readOnly ? <div className="sm-copilot-store-receipt__actions">
          <button type="button" className="sm-copilot-store-receipt__cancel" onClick={() => void onCancel()} disabled={busy}>Cancel</button>
          <button type="button" className="sm-copilot-store-receipt__ok" onClick={() => void onConfirm()} disabled={busy}>
            {busy ? <LoaderCircle size={16} className="sm-copilot-spin" aria-hidden="true" /> : null}{busy ? "Publishing store…" : "Confirm & publish store"}
          </button>
        </div> : null}
      </CopilotStoreReceipt>
    </div>;
  }
  if (terminal && workflow === "wallets.online_topup") {
    const failed = Boolean(error) || artifact.status === "failed";
    return <div className="sm-copilot-financial-result">
      <CopilotWalletReceipt
        title="Review top-up request"
        walletName={String(preview.walletName || "Organisation wallet")}
        amount={preview.amount}
        currency={preview.currency}
        status={stateLabel}
        statusTone={failed ? "failure" : "neutral"}
        rows={onlineTopupPreviewRows(preview)}
        source={preview}
        showBar
        note={error || artifact.message || (artifact.status === "cancelled" ? "This confirmation was cancelled."
          : artifact.status === "completed" ? "The backend reports this confirmation as completed."
            : "Check the operation status before preparing another change.")}
        noteRole={failed ? "alert" : "status"}
      />
    </div>;
  }
  if (terminal && budgetAndFundingOperations.has(workflow)) {
    return <div className="sm-copilot-md sm-copilot-financial-result">
      <p role={error || artifact.status === "failed" ? "alert" : "status"}>
        <strong>{title} · {stateLabel}.</strong>{" "}
        {error || artifact.message || (artifact.status === "cancelled" ? "This confirmation was cancelled."
          : artifact.status === "completed" ? "The backend reports this confirmation as completed."
            : "Check the operation status before preparing another change.")}
      </p>
      {rows.length ? <details><summary>Original preview · proposed values</summary>{previewContent}</details> : null}
    </div>;
  }
  if (workflow === 'swag.collection' && artifact.status === 'completed') return <SwagCompletedApproval artifact={artifact} />;
  if (workflow === 'swag.collection' && preview.action === 'publish') {
    const { name, destination, productLabel, stores } = swagPublishFacts(preview);
    const warnings = swagPublishWarnings(preview);
    const liveStores = stores.filter(store => store.status === 'live').map(store => store.name);
    const draftStores = stores.filter(store => store.status === 'draft').map(store => store.name);
    return <div className="sm-copilot-confirm sm-swag-publish" data-tone={tone} aria-busy={busy} role="group" aria-label={`Publish ${name}?`}>
      <div className="sm-swag-publish__heading"><strong>Publish {name}?</strong><p>{productLabel}{destination && ` · ${destination}`}</p></div>
      <SwagSavedPreviews source={preview} publish />
      {(liveStores.length > 0 || draftStores.length > 0) && <div className="sm-swag-publish__visibility">
        {liveStores.length > 0 && <p>Products will be listed in {liveStores.join(', ')} under the store’s existing visibility rules.</p>}
        {draftStores.length > 0 && <p>{draftStores.join(', ')} {draftStores.length === 1 ? 'is a draft store' : 'are draft stores'}. Products added there won’t be publicly available while {draftStores.length === 1 ? 'the store is' : 'the stores are'} in draft.</p>}
      </div>}
      {warnings.length > 0 && <ul className="sm-swag-publish__warnings">{warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>}
      {typeof preview.variantPolicy === 'string' && <p className="sm-copilot-confirm__note">All enabled product options are included.</p>}
      {!pending && <p role={artifact.status === 'failed' ? 'alert' : 'status'} className="sm-copilot-confirm__note">{error || artifact.message || (artifact.status === 'cancelled' ? 'Publication was cancelled.' : `Publication status: ${stateLabel.toLowerCase()}.`)}</p>}
      {pending && error && <p className="sm-copilot-attach-error" role="alert">{error}</p>}
      {pending && !readOnly && <div className="sm-copilot-confirm__actions sm-swag-publish__actions">
        {onEditSwag && <button type="button" className="sm-copilot-confirm__cancel" disabled={busy} onClick={onEditSwag}>Edit</button>}
        <button type="button" className="sm-copilot-confirm__cancel" disabled={busy} onClick={() => void onCancel()}>Cancel</button>
        <button type="button" className="sm-copilot-confirm__ok" disabled={busy} onClick={() => void onConfirm()}>
          {busy && <LoaderCircle size={16} className="sm-copilot-spin" aria-hidden="true" />} {busy ? 'Processing…' : 'Confirm & Publish'}
        </button>
      </div>}
      {!readOnly && swagUnverified && <button type="button" className="sm-copilot-confirm__cancel" disabled={busy} onClick={() => void onCheckStatus()}>Check publication status</button>}
    </div>;
  }
  if (workflow === "wallets.online_topup") {
    return <div className="sm-copilot-wallet-receipt-wrap" data-tone={tone} aria-busy={busy} role="group" aria-label={`${pending ? "Confirm" : stateLabel} Review top-up request`}>
      <CopilotWalletReceipt
        title="Review top-up request"
        walletName={String(preview.walletName || "Organisation wallet")}
        amount={preview.amount}
        currency={preview.currency}
        rows={onlineTopupPreviewRows(preview)}
        source={preview}
        showBar
        note="Confirm & pay opens Razorpay checkout. The wallet balance stays unchanged until finance approval."
      >
        {error ? <p className="sm-copilot-attach-error" role="alert">{error}</p> : null}
        {pending && !readOnly ? <div className="sm-copilot-wallet-receipt__actions">
          <button type="button" className="sm-copilot-wallet-receipt__cancel" onClick={() => void onCancel()} disabled={busy}>Cancel</button>
          <button type="button" className="sm-copilot-wallet-receipt__ok" onClick={() => void onConfirm()} disabled={busy}>
            {busy ? <LoaderCircle size={16} className="sm-copilot-spin" aria-hidden="true" /> : null}{busy ? "Opening checkout…" : "Confirm & pay"}
          </button>
        </div> : null}
      </CopilotWalletReceipt>
    </div>;
  }
  return (
    <>
    {combined && !pending && artifact.progress ? <p className="sm-copilot-confirm__summary sm-copilot-send-outcome" aria-label="Send Points outcome">{sendPointsOutcomeMessage(artifact.progress)}</p> : null}
    <div className="sm-copilot-confirm" data-tone={tone} aria-busy={busy} role="group" aria-label={`${pending ? "Confirm" : stateLabel} ${title}`}>
      <div className="sm-copilot-confirm__head">
        <strong>{title}</strong><span className="sm-copilot-state">{busy ? combined ? "Sending Points…" : "Processing?" : stateLabel}</span>
      </div>
      {pending ? workflow === 'swag.collection' ? <>
        <dl className="sm-swag-facts">{swagCompactRows(preview).map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl>
        {swagWarnings(preview).map(warning => <p className="sm-swag-warning" key={warning}>{warning}</p>)}
        {preview.action !== 'apply' && <details className="sm-copilot-confirm__original"><summary>Design details</summary>{previewContent}</details>}
      </> : previewContent : null}
      {pending && workflow === "swag.collection" ? <>
        {preview.action === 'apply' && Array.isArray(preview.designs) && preview.designs.some((row: Record<string, unknown>) => row.mockupUrl) ? <p>Existing saved designs are shown for comparison. Your new logo has not been applied yet.</p> : null}
        <SwagSavedPreviews source={preview} inline={preview.action === 'publish'} />
      </> : null}
      {pending && combined && Array.isArray(preview.recipientIdentities) ? <details className="sm-copilot-confirm__original">
        <summary>Verified recipients ({preview.recipientIdentities.length})</summary>
        <ul>{(preview.recipientIdentities as Array<{ name: string; email: string }>).map(recipient =>
          <li key={recipient.email}>{recipient.name} · {recipient.email}</li>)}</ul>
      </details> : null}
      {combined && artifact.progress ? <dl className="sm-copilot-confirm__preview" aria-label="Recorded send progress">
        {sendPointsRows(artifact.progress, true).map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
      </dl> : null}
      {pending ? <>
        {workflow !== 'swag.collection' && !departmentSetup ? <p className="sm-copilot-confirm__note">{workflow === "wallets.online_topup" ? "Confirm & pay opens Razorpay checkout. The wallet balance stays unchanged until finance approval." : "Review these details before confirming. Cancel dismisses this request."}</p> : null}
        {workflow === "shops.create" ? <p className="sm-copilot-confirm__note">Confirming creates and publishes this new store as Live.</p> : null}
        {workflow === "campaigns.points_draft" ? <p className="sm-copilot-confirm__note">Saving this draft does not debit funds or send invitations. Credit allocation and launch require separate confirmations.</p> : null}
        {workflow === "campaigns.allocate_credits" ? <p className="sm-copilot-confirm__note">This confirms INR-backed campaign credits. The wallet is debited only at launch, which requires a separate confirmation.</p> : null}
        {workflow === "campaigns.launch" ? <p className="sm-copilot-confirm__note">Confirming submits this launch. Review the funding debit and delivery schedule above.</p> : null}
      </> : artifact.status !== "failed" ? <p className="sm-copilot-confirm__note" role="status">{artifact.message || (artifact.status === "cancelled" ? "This confirmation was cancelled." : artifact.status === "completed" ? "The backend reports this confirmation as completed." : "Check the operation status before preparing another change.")}</p> : null}
      {pending && workflow === 'swag.collection' && preview.action === 'apply' ? <p className="sm-copilot-confirm__note">This saves artwork only. {application?.manual?.length ? 'The named manual products will remain unchanged. Clicking the supported-products action explicitly approves partial application.' : null}</p> : null}
      {error ? <p className="sm-copilot-attach-error" role="alert">{error}</p> : artifact.status === "failed" ? <p className="sm-copilot-attach-error" role="alert">{artifact.message || "Confirmation failed. Check the operation status before preparing again."}</p> : null}
      {terminal && (rows.length || departments.length) ? <details className="sm-copilot-confirm__original"><summary>Original preview · proposed values</summary>{previewContent}</details> : null}
      {pending && !readOnly ? <div className="sm-copilot-confirm__actions">
        {workflow === 'swag.collection' && preview.action !== 'apply' && onEditSwag ? <button type="button" className="sm-copilot-confirm__cancel" disabled={busy} onClick={onEditSwag}>Back / Edit</button> : null}
        <button type="button" className="sm-copilot-confirm__cancel" onClick={() => void onCancel()} disabled={busy}>Cancel</button>
        <button type="button" className="sm-copilot-confirm__ok" onClick={() => void onConfirm()} disabled={busy}>
          {busy ? <LoaderCircle size={16} className="sm-copilot-spin" aria-hidden="true" /> : null}{workflow === "swag.collection" ? preview.action === "publish" ? "Confirm & Publish" : preview.action === "apply" ? applyLabel : "Confirm & Save Design" : combined ? "Confirm & Send Points" : workflow === "wallets.online_topup" ? "Confirm & pay" : "Confirm"}
        </button>
      </div> : null}
      {resumable && !readOnly ? <div className="sm-copilot-confirm__actions">
        <button type="button" className="sm-copilot-confirm__ok" onClick={() => void onConfirm()} disabled={busy}>
          {busy ? "Resuming…" : "Resume confirmed send"}
        </button>
      </div> : null}
      {!readOnly && (processing || swagUnverified) ? <div className="sm-copilot-confirm__actions">
        <button type="button" className="sm-copilot-confirm__cancel" onClick={() => void onCheckStatus()} disabled={busy}>{swagUnverified ? preview.action === "apply" ? "Check artwork status" : "Check publication status" : "Check send status"}</button>
      </div> : null}
    </div>
    </>
  );
}

export function SwagCompletedApproval({ artifact }: { artifact: CopilotConfirmationArtifact }) {
  const action = swagApprovalAction(artifact);
  const label = action === 'apply' ? 'Artwork application completed'
    : action === 'save' ? 'Design saved for later'
      : action === 'publish' ? 'Collection publication completed' : 'Swag operation completed';
  return <p className="sm-swag-completed-approval"><CheckCircle2 size={15} aria-hidden="true" /> {label}</p>;
}

export function CopilotWriteSuccess({ artifact, onContinueSwag, onApplyLogo }: { artifact: CopilotSuccessArtifact; onContinueSwag?: () => void; onApplyLogo?: () => void }) {
  const entity = artifact.result || artifact.shop || {};
  if (artifact.operation === 'swag.collection' && entity.action === 'publish') return <SwagPublicationResult result={entity} />;
  const productCount = entity.productCount ?? (Array.isArray(entity.products) ? entity.products.length : 'Unknown');
  const presentation = artifact.operation === "swag.collection" ? swagPresentation(entity) : completedPresentation(artifact.operation, entity);
  const shopId = typeof entity.id === "string" ? entity.id : "";
  const isStore = artifact.operation.startsWith("shops.");
  const live = entity.status === "live";
  const storefront = isStore && live ? typeof entity.storefrontUrl === "string" && entity.storefrontUrl ? entity.storefrontUrl
    : shopId ? shopStorefrontHref({ id: shopId, slug: typeof entity.slug === "string" ? entity.slug : undefined }) : "" : "";
  const actions = artifact.operation === "swag.collection" ? [
    ...(typeof entity.editorPath === "string" && /^\/swag\/new\?edit=[a-f\d]{24}$/i.test(entity.editorPath) && entity.published === false && entity.action !== 'apply'
      ? [{ label: "Edit design", href: tenantPath(entity.editorPath) }] : []),
    ...(entity.collectionPath === "/swag" ? [{ label: "View collection", href: tenantPath(entity.collectionPath) }] : []),
    ...(Array.isArray(entity.stores) ? entity.stores.flatMap(store => store && typeof store.id === "string" && /^[a-f\d]{24}$/i.test(store.id)
      ? [{ label: `Manage ${String(store.name || "Store")}`, href: tenantPath(`/shops/${store.id}`) }] : []) : []),
  ] : artifact.actions?.length ? artifact.actions.filter(action => action.label !== "View Store" || live) : [
    ...(storefront ? [{ label: "View Store", href: storefront, external: true }] : []),
    ...(isStore && shopId ? [{ label: "Manage Store", href: tenantPath(`/shops/${shopId}`) }] : []),
  ];
  if (artifact.operation === "shops.create") {
    const live = String(entity.status || "").toLowerCase() === "live";
    const result = {
      ...entity,
      storefrontUrl: storefront || (typeof entity.storefrontUrl === "string" ? entity.storefrontUrl : ""),
    };
    return <div className="sm-copilot-financial-result" data-tone={presentation.tone} role="status">
      <CopilotStoreReceipt
        title="Store published"
        subtitle={live ? "Published successfully" : presentation.message}
        published={live}
        rows={storeCreateResultRows(result)}
        note={live ? (String(entity.name || "").trim() ? `${String(entity.name).trim()} is now Live.` : "Your store is now Live.") : presentation.message}
      >
        {actions.length ? <div className="sm-copilot-store-receipt__actions">
          {actions.map(action => <a key={action.label} className={action.external ? "sm-copilot-store-receipt__ok" : "sm-copilot-store-receipt__cancel"} href={action.href}
            target={action.external ? "_blank" : undefined} rel={action.external ? "noreferrer noopener" : undefined}>{action.label}</a>)}
        </div> : null}
      </CopilotStoreReceipt>
    </div>;
  }
  if (artifact.operation === "wallets.online_topup") {
    const pendingApproval = entity.fundingPending === true
      || entity.fundingApprovalStatus === "pending"
      || entity.nextStep === "finance_approval"
      || String(entity.status || "").toLowerCase() === "pending_approval";
    return <div className="sm-copilot-financial-result" data-tone={pendingApproval ? "pending" : presentation.tone} role="status">
      <CopilotWalletReceipt
        title={pendingApproval ? "Payment received" : presentation.title}
        walletName={String(entity.name || entity.walletName || "Organisation wallet")}
        amount={entity.requestedAmount ?? entity.amount}
        currency={entity.currency}
        status={pendingApproval ? String(entity.fundingApprovalStatus || "pending") : undefined}
        statusTone={pendingApproval ? "pending" : undefined}
        rows={onlineTopupResultRows(entity)}
        source={entity}
        showBar
        note={pendingApproval
          ? "Finance approval is pending. The wallet balance stays unchanged until finance approval."
          : presentation.message}
      />
      {actions.length ? <div className="sm-copilot-wallet-receipt__actions">
        {actions.map(action => <a key={action.label} className="sm-copilot-wallet-receipt__cancel" href={action.href}
          target={action.external ? "_blank" : undefined} rel={action.external ? "noreferrer noopener" : undefined}>{action.label}</a>)}
      </div> : null}
    </div>;
  }
  if (budgetAndFundingOperations.has(artifact.operation)) {
    return <div className="sm-copilot-md sm-copilot-financial-result" data-tone={presentation.tone} role="status">
      <p><strong>{presentation.title}.</strong> {presentation.message}</p>
      {presentation.rows.length ? <ul>
        {presentation.rows.map(row => <li key={row.label}><strong>{row.label}:</strong> {row.value}</li>)}
      </ul> : null}
      {actions.length ? <ul>
        {actions.map(action => <li key={action.label}><a href={action.href}
          target={action.external ? "_blank" : undefined} rel={action.external ? "noreferrer noopener" : undefined}>{action.label}</a></li>)}
      </ul> : null}
    </div>;
  }
  const Icon = presentation.tone === "pending" ? Clock3 : presentation.tone === "failure" ? CircleAlert : presentation.tone === "neutral" ? Info : CheckCircle2;
  if (artifact.operation === 'swag.collection' && entity.action === 'apply') {
    const application = entity.application as { targets?: Array<{ productId: string }> } | undefined;
    const targets = new Set(application?.targets?.map(target => String(target.productId)) || []);
    const designs = Array.isArray(entity.designs) ? entity.designs.filter(design => targets.has(String(design.productId))) : [];
    const missing = Array.isArray(entity.products) ? entity.products.filter(product => !designs.some(design => design.productId === product.id && design.mockupUrl)) : [];
    return <div className="sm-swag-full sm-swag-applied-previews">
      <SwagSavedPreviews source={{ ...entity, designs }} inline />
      {missing.length > 0 && <p className="sm-swag-warning">No new branded preview: {missing.map(product => product.name).join(', ')}.</p>}
    </div>;
  }
  return (
    <>
    {artifact.operation === "campaigns.send_points" && artifact.result ? <p className="sm-copilot-confirm__summary sm-copilot-send-outcome" aria-label="Send Points outcome">{sendPointsOutcomeMessage(artifact.result)}</p> : null}
    <div className="sm-copilot-confirm sm-copilot-confirm--success" data-tone={presentation.tone} role="status">
      <Icon size={18} aria-hidden="true" />
      <div className="sm-copilot-confirm__content">
        <strong>{presentation.title}</strong>
        <p className="sm-copilot-confirm__summary">{presentation.message}</p>
        {artifact.operation === "swag.collection" ? <SwagSavedPreviews source={entity} snapshot /> : null}
        {artifact.operation === 'swag.collection' ? <>
          <p className="sm-swag-meta">{String(productCount)} product{productCount === 1 ? '' : 's'} · {entity.published === true ? (Array.isArray(entity.stores) ? entity.stores.map(store => String(store.name)).join(', ') || 'Review required' : 'Review required') : entity.action === 'apply' ? 'Design saved' : 'Draft'}</p>
          {swagWarnings(entity).map(warning => <p className="sm-swag-warning" key={warning}>{warning}</p>)}
          {onContinueSwag ? <button type="button" className="sm-copilot-confirm__cancel" onClick={onContinueSwag}>{entity.action === 'apply' ? 'Review current design' : 'Continue designing'}</button> : null}
          {onApplyLogo && entity.action === 'save' && /upload|logo saved/i.test(String(entity.artworkStatus)) ? <button type="button" className="sm-copilot-confirm__cancel" onClick={onApplyLogo}>Apply logo</button> : null}
          <details className="sm-copilot-confirm__original"><summary>Saved operation details</summary><dl className="sm-copilot-confirm__preview">{presentation.rows.map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl></details>
        </> : presentation.rows.length ? <dl className="sm-copilot-confirm__preview">
          {presentation.rows.map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
        </dl> : <p className="sm-copilot-confirm__note">Completion details are unavailable.</p>}
        {actions.length ? <div className="sm-copilot-confirm__actions">
          {actions.map(action => <a key={action.label} className={action.external ? "sm-copilot-confirm__ok" : "sm-copilot-confirm__cancel"} href={action.href} target={action.external ? "_blank" : undefined} rel={action.external ? "noreferrer noopener" : undefined}>{action.label}</a>)}
        </div> : null}
      </div>
    </div>
    </>
  );
}

function SwagPublicationResult({ result }: { result: Record<string, unknown> }) {
  const { name, stores, destination, productLabel } = swagPublishFacts(result);
  if (!isVerifiedSwagPublication(result)) return <p role="status">Publication details could not be verified. Check the recorded result.</p>;
  const drafts = stores.filter(store => store.status === 'draft');
  const live = stores.filter(store => store.status === 'live');
  return <div className="sm-swag-publication-result">
    <div role="status"><p>Your <strong>{name}</strong> collection {live.length === stores.length
      ? <>has been published to <strong>{destination}</strong> successfully.</>
      : <>has been added to <strong>{destination}</strong>.</>}</p><p className="sm-swag-publication-result__meta">{productLabel}</p>
      {drafts.length > 0 && <p>{drafts.map(store => store.name).join(', ')} {drafts.length === 1 ? 'is still in draft and isn’t publicly available yet.' : 'are still in draft and aren’t publicly available yet.'}</p>}
    </div>
    <div className="sm-copilot-confirm__actions">
      {result.collectionPath === '/swag' && <a className="sm-copilot-confirm__cancel" href={tenantPath(result.collectionPath)}>View collection</a>}
      {stores.map(store => typeof store.id === 'string' && /^[a-f\d]{24}$/i.test(store.id) && (store.status === 'live' || store.status === 'draft')
        ? <a key={store.id} className="sm-copilot-confirm__cancel" href={store.status === 'live' ? shopStorefrontHref({ id: store.id }) : tenantPath(`/shops/${store.id}`)}>{stores.length === 1 ? 'View store' : `View ${store.name}`}</a> : null)}
    </div>
  </div>;
}
