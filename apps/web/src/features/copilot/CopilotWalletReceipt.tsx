import type { ReactNode } from "react";
import { amountLabel, readable } from "./actionPresentation";

export type WalletReceiptRow = { label: string; value: string };

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function money(value: unknown, currency: unknown) {
  return amountLabel(value, currency);
}

export function walletReceiptBalances(source: Record<string, unknown>) {
  const balance = finite(source.currentBalance) ? source.currentBalance : finite(source.balance) ? source.balance : undefined;
  const unallocated = finite(source.unallocatedAmount) ? source.unallocatedAmount : undefined;
  const allocated = finite(source.allocatedAmount)
    ? source.allocatedAmount
    : finite(balance) && finite(unallocated)
      ? balance - unallocated
      : undefined;
  return { balance, allocated, unallocated };
}

export function onlineTopupPreviewRows(preview: Record<string, unknown>): WalletReceiptRow[] {
  const currency = preview.currency;
  const { balance, unallocated } = walletReceiptBalances(preview);
  const rows: WalletReceiptRow[] = [];
  if (finite(balance)) rows.push({ label: "Current wallet balance", value: money(balance, currency) });
  if (finite(unallocated)) rows.push({ label: "Available budget", value: money(unallocated, currency) });
  if (typeof preview.fundingMethod === "string" && preview.fundingMethod) {
    rows.push({ label: "Payment method", value: readable(preview.fundingMethod) });
  }
  if (preview.financeApprovalRequired === true) {
    rows.push({ label: "Approval", value: "Finance approval required" });
  }
  return rows;
}

export function onlineTopupResultRows(result: Record<string, unknown>): WalletReceiptRow[] {
  const currency = result.currency;
  const { balance, allocated, unallocated } = walletReceiptBalances(result);
  const rows: WalletReceiptRow[] = [];
  if (finite(balance)) rows.push({ label: "Current wallet balance", value: money(balance, currency) });
  if (finite(allocated)) rows.push({ label: "Allocated budget", value: money(allocated, currency) });
  if (finite(unallocated)) rows.push({ label: "Available budget", value: money(unallocated, currency) });
  return rows;
}

export function CopilotWalletReceipt({
  title,
  walletName,
  amount,
  currency,
  status,
  statusTone,
  amountCaption = "Top-up amount",
  rows,
  note,
  noteRole,
  showBar = false,
  source,
  children,
}: {
  title: string;
  walletName: string;
  amount: unknown;
  currency: unknown;
  status?: string;
  statusTone?: string;
  amountCaption?: string;
  rows: WalletReceiptRow[];
  note?: string;
  noteRole?: "status" | "alert";
  showBar?: boolean;
  source?: Record<string, unknown>;
  children?: ReactNode;
}) {
  const { balance, allocated, unallocated } = walletReceiptBalances(source || {});
  const canBar = showBar && finite(balance) && balance > 0 && finite(allocated) && finite(unallocated);
  const allocatedPct = canBar ? Math.max(0, Math.min(100, (allocated / balance) * 100)) : 0;
  const availablePct = canBar ? Math.max(0, Math.min(100, (unallocated / balance) * 100)) : 0;
  const percent = (value: number) => `${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}%`;

  return (
    <section className="sm-copilot-wallet-receipt" aria-label={title}>
      <h2 className="sm-copilot-wallet-receipt__title">{title}</h2>
      <div className="sm-copilot-wallet-receipt__wallet">
        <h3>{walletName || "Organisation wallet"}</h3>
        {status ? (
          <span className="sm-copilot-wallet-receipt__status" data-tone={statusTone || ""}>
            {status}
          </span>
        ) : null}
      </div>
      <span className="sm-copilot-wallet-receipt__muted">{amountCaption}</span>
      <strong className="sm-copilot-wallet-receipt__amount">{money(amount, currency)}</strong>
      {canBar ? (
        <>
          <div className="sm-copilot-wallet-receipt__bar" aria-hidden="true">
            <span className="allocated" style={{ width: `${allocatedPct}%` }} />
            <span className="available" style={{ width: `${availablePct}%` }} />
          </div>
          <div className="sm-copilot-wallet-receipt__wallet sm-copilot-wallet-receipt__muted">
            <span>{percent(allocatedPct)} allocated</span>
            <span>{percent(availablePct)} available</span>
          </div>
        </>
      ) : null}
      {rows.length ? (
        <dl className="sm-copilot-wallet-receipt__rows">
          {rows.map((row) => (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {note ? (
        <p className="sm-copilot-wallet-receipt__note" role={noteRole}>
          {note}
        </p>
      ) : null}
      {children}
    </section>
  );
}
