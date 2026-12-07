import { formatInrWhole, type DecorationQuoteLine } from "@/lib/decorationPricing";
import { netPriceExGst } from "@/features/send/money";

const fmtIn = (n: number) => String(Math.round(n * 10) / 10);

/**
 * Ex-GST figures, matching every catalog/swag price label. Rate card amounts are
 * GST-inclusive (like basePriceInr), so each is shown net of the product's GST.
 */
function netFigures(productPriceInr: number | undefined, decorationInr: number, category?: string) {
  const base = Math.max(0, Number(productPriceInr) || 0);
  const productNet = netPriceExGst(base, category);
  const totalNet = netPriceExGst(base + decorationInr, category);
  return { productNet, totalNet, decorationNet: totalNet - productNet };
}

/**
 * Per-unit price breakdown for a branded product: product price, each
 * decorated location (method · printed size), and the total.
 */
export function DecorationEstimate({
  productPriceInr,
  category,
  lines,
  totalInr,
}: {
  /** Catalog price, GST-inclusive (UiProduct.basePriceInr). */
  productPriceInr?: number;
  category?: string;
  lines: DecorationQuoteLine[];
  totalInr: number;
}) {
  const { productNet, totalNet } = netFigures(productPriceInr, totalInr, category);
  const hasProductPrice = productNet > 0;
  return (
    <div className="sw-deco-estimate" aria-live="polite">
      <div className="sw-deco-estimate__title">Price per unit</div>
      <table className="sw-deco-estimate__table">
        <tbody>
          {hasProductPrice ? (
            <tr>
              <td>Product</td>
              <td className="sw-deco-estimate__amt">{formatInrWhole(productNet)}</td>
            </tr>
          ) : null}
          {lines.map((l) => (
            <tr key={l.key}>
              <td>
                <div>
                  {l.label} · {l.methodLabel}
                </div>
                <div className="mut3 sw-deco-estimate__sub">
                  {fmtIn(l.widthIn)}×{fmtIn(l.heightIn)} in
                </div>
              </td>
              <td className="sw-deco-estimate__amt">+{formatInrWhole(netPriceExGst(l.priceInr, category))}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td>{hasProductPrice ? "Total" : "Decoration"}</td>
            <td className="sw-deco-estimate__amt">
              {formatInrWhole(hasProductPrice ? totalNet : netPriceExGst(totalInr, category))}
            </td>
          </tr>
        </tfoot>
      </table>
      <p className="mut3 sw-deco-estimate__note">
        Excl. GST. Bigger artwork and extra print locations cost more.
      </p>
    </div>
  );
}

/** One-line price: "₹559 / unit · was ₹390 · +₹169 decoration" (ex-GST). */
export function DecorationPriceLine({
  productPriceInr,
  category,
  totalInr,
}: {
  productPriceInr?: number;
  category?: string;
  totalInr: number;
}) {
  const { productNet, totalNet, decorationNet } = netFigures(productPriceInr, totalInr, category);
  return (
    <div className="mut3 sw-deco-line">
      {productNet > 0 ? (
        <>
          <strong>{formatInrWhole(totalNet)}</strong> / unit · {formatInrWhole(productNet)} +{" "}
          {formatInrWhole(decorationNet)} decoration
        </>
      ) : (
        <>+{formatInrWhole(netPriceExGst(totalInr, category))} decoration / unit</>
      )}
    </div>
  );
}

/** Saved-design price note for cards and detail views: "incl. ₹169 decoration". */
export function SavedDecorationNote({
  productPriceInr,
  decorationPriceInr,
  category,
}: {
  productPriceInr?: number;
  decorationPriceInr?: number;
  category?: string;
}) {
  if (!decorationPriceInr) return null;
  const { decorationNet, productNet } = netFigures(productPriceInr, decorationPriceInr, category);
  return (
    <div className="mut3 sw-deco-line">
      {productNet > 0 ? `${formatInrWhole(productNet)} + ` : ""}
      {formatInrWhole(productNet > 0 ? decorationNet : netPriceExGst(decorationPriceInr, category))} decoration
    </div>
  );
}
