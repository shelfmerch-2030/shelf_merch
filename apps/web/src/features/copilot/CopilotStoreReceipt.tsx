import type { ReactNode } from "react";
import { Check, ClipboardList } from "lucide-react";
import { CREDITS_PER_RUPEE, POINTS_PER_RUPEE } from "@/lib/storeCurrency";

export type StoreReceiptRow = { label: string; value: string; badge?: boolean; href?: string };

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function storeCurrencyLabel(mode: unknown, locked = false) {
  if (mode === "points") {
    return locked
      ? `Points (₹1 = ${POINTS_PER_RUPEE} Points · locked)`
      : `Points (₹1 = ${POINTS_PER_RUPEE} Points)`;
  }
  if (mode === "inr") {
    return locked
      ? `INR (₹1 = ${CREDITS_PER_RUPEE} Credit · locked)`
      : `INR (₹1 = ${CREDITS_PER_RUPEE} Credit)`;
  }
  return "Unavailable";
}

export function storeLogoLabel(source: Record<string, unknown>, skipped: string) {
  if (source.hasLogo === true) return "Uploaded";
  if (text(source.logoUrl) || text(source.logoTicketId)) return "Uploaded";
  return skipped;
}

export function storeCreatePreviewRows(preview: Record<string, unknown>): StoreReceiptRow[] {
  return [
    { label: "Store name", value: text(preview.name) || "Unavailable" },
    { label: "Currency", value: storeCurrencyLabel(preview.currencyMode, true) },
    { label: "Logo", value: storeLogoLabel(preview, "Skipped (can add later)") },
    { label: "Default setup", value: "Default categories & dark pattern banner" },
    { label: "Status after confirm", value: "Live immediately", badge: true },
  ];
}

export function storeCreateResultRows(result: Record<string, unknown>): StoreReceiptRow[] {
  const status = text(result.status).toLowerCase();
  const rows: StoreReceiptRow[] = [
    { label: "Store name", value: text(result.name) || "Unavailable" },
    {
      label: "Status",
      value: status === "live" ? "Live" : status ? status : "Unavailable",
      badge: status === "live",
    },
    { label: "Currency", value: storeCurrencyLabel(result.currencyMode) },
    { label: "Logo", value: storeLogoLabel(result, "None (can add later)") },
  ];
  const href = text(result.storefrontUrl);
  if (href) rows.push({ label: "Storefront", value: href, href });
  return rows;
}

export function CopilotStoreReceipt({
  title,
  subtitle,
  published = false,
  status,
  statusTone,
  rows,
  note,
  noteRole,
  children,
}: {
  title: string;
  subtitle: string;
  published?: boolean;
  status?: string;
  statusTone?: string;
  rows: StoreReceiptRow[];
  note?: string;
  noteRole?: "status" | "alert";
  children?: ReactNode;
}) {
  return (
    <section className={`sm-copilot-store-receipt${published ? " is-published" : ""}`} aria-label={title}>
      <header className={`sm-copilot-store-receipt__heading${published ? " is-success" : ""}`}>
        <span className="sm-copilot-store-receipt__icon" aria-hidden="true">
          {published ? <Check size={20} strokeWidth={2.5} /> : <ClipboardList size={20} strokeWidth={1.8} />}
        </span>
        <div className="sm-copilot-store-receipt__copy">
          <h2>{title}</h2>
          <p className={published ? "is-positive" : undefined}>{subtitle}</p>
        </div>
        {status ? (
          <span className="sm-copilot-store-receipt__status" data-tone={statusTone || ""}>
            {status}
          </span>
        ) : null}
      </header>
      {rows.length ? (
        <dl className="sm-copilot-store-receipt__rows">
          {rows.map((row) => (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd>
                {row.href ? (
                  <a href={row.href} target="_blank" rel="noopener noreferrer">
                    {row.value}
                  </a>
                ) : row.badge ? (
                  <span className="sm-copilot-store-receipt__badge">{row.value}</span>
                ) : (
                  row.value
                )}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {note ? (
        <p className="sm-copilot-store-receipt__note" role={noteRole}>
          {note}
        </p>
      ) : null}
      {children}
    </section>
  );
}
