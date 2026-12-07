import {
  DECORATION_METHODS,
  DECORATION_METHOD_LABELS,
  formatInrWhole,
  methodPrice,
} from "@/lib/decorationPricing";
import { PlatformError, PlatformLoading, PlatformPageHeader } from "../../../platform-ui";
import { MAX_TIERS, squareHint, type DecorationPricingVm } from "../controllers/useDecorationPricingController";

const cell = { padding: "8px 10px", verticalAlign: "top" } as const;
const numInput = { width: 84, textAlign: "right" } as const;

/**
 * Super-admin rate card: per-unit decoration price by method × imprint size.
 * Each decorated print location on a branded product is charged once; the
 * charges are added to the product price everywhere the design is sold.
 */
export function DecorationPricingView(vm: DecorationPricingVm) {
  const { draft, canWrite, loading, error } = vm;
  const ro = !canWrite || vm.saving;

  return (
    <>
      <PlatformPageHeader
        title="Decoration Pricing"
        subtitle="What branding costs per unit, by decoration method and artwork size. Added to the product price for every print location."
        actions={
          canWrite && draft ? (
            <>
              <button type="button" className="btn btn-ghost btn-sm" disabled={!vm.dirty || vm.saving} onClick={vm.reset}>
                Discard
              </button>
              <button type="button" className="btn btn-brand btn-sm" disabled={!vm.dirty || vm.saving} onClick={vm.save}>
                {vm.saving ? "Saving…" : "Save rate card"}
              </button>
            </>
          ) : null
        }
      />
      {loading && !draft && <PlatformLoading />}
      {error && <PlatformError message={error} />}
      {vm.err && <PlatformError message={vm.err} />}
      {vm.savedAt && !vm.dirty && (
        <p className="muted" style={{ fontSize: 13 }}>
          Saved. New prices apply to storefronts, checkouts and API orders right away.
        </p>
      )}

      {draft && (
        <>
          <div className="card" style={{ padding: 16, marginBottom: 16 }}>
            <label className="row" style={{ gap: 10, alignItems: "flex-start", cursor: ro ? "default" : "pointer" }}>
              <input
                type="checkbox"
                checked={draft.enabled}
                disabled={ro}
                onChange={(e) => vm.setEnabled(e.target.checked)}
                style={{ marginTop: 3 }}
              />
              <span>
                <strong>Charge for decoration</strong>
                <span className="muted" style={{ display: "block", fontSize: 13 }}>
                  When off, branded products sell at the catalog price and the editor shows no decoration
                  costs. Customers still pick a decoration method so production knows how to brand.
                </span>
              </span>
            </label>
          </div>

          <div className="card" style={{ padding: 16, marginBottom: 16 }}>
            <div style={{ fontWeight: 600, marginBottom: 8 }}>Price by</div>
            <div className="row" style={{ gap: 20, flexWrap: "wrap" }}>
              <label className="row" style={{ gap: 8, alignItems: "flex-start", maxWidth: 380 }}>
                <input
                  type="radio"
                  name="pricing-basis"
                  checked={draft.pricingBasis === "per_sq_in"}
                  disabled={ro}
                  onChange={() => vm.setBasis("per_sq_in")}
                  style={{ marginTop: 3 }}
                />
                <span>
                  <strong>Artwork area (per sq in)</strong>
                  <span className="muted" style={{ display: "block", fontSize: 13 }}>
                    Price rises and falls as the customer scales the logo. Rate × width × height, never below the
                    minimum.
                  </span>
                </span>
              </label>
              <label className="row" style={{ gap: 8, alignItems: "flex-start", maxWidth: 380 }}>
                <input
                  type="radio"
                  name="pricing-basis"
                  checked={draft.pricingBasis === "tiers"}
                  disabled={ro}
                  onChange={() => vm.setBasis("tiers")}
                  style={{ marginTop: 3 }}
                />
                <span>
                  <strong>Size tiers</strong>
                  <span className="muted" style={{ display: "block", fontSize: 13 }}>
                    One flat price per size band (Small, Medium, …). Price only changes when the logo crosses into
                    another band.
                  </span>
                </span>
              </label>
            </div>
          </div>

          {draft.pricingBasis === "per_sq_in" ? (
            <div className="card" style={{ padding: 0, overflowX: "auto" }}>
              <table className="tbl" style={{ margin: 0, minWidth: 640 }}>
                <thead>
                  <tr>
                    <th style={cell}>Method</th>
                    <th style={cell}>₹ per sq in</th>
                    <th style={cell}>Minimum per location</th>
                    <th style={cell}>4×4 in logo</th>
                    <th style={cell}>10×10 in print</th>
                    <th style={cell}>Default</th>
                  </tr>
                </thead>
                <tbody>
                  {DECORATION_METHODS.map((m) => {
                    const row = draft.methods[m];
                    return (
                      <tr key={m} style={row.enabled ? undefined : { opacity: 0.55 }}>
                        <td style={cell}>
                          <label className="row" style={{ gap: 8, alignItems: "center", whiteSpace: "nowrap" }}>
                            <input
                              type="checkbox"
                              checked={row.enabled}
                              disabled={ro}
                              onChange={(e) => vm.setMethodEnabled(m, e.target.checked)}
                            />
                            {DECORATION_METHOD_LABELS[m]}
                          </label>
                        </td>
                        <td style={cell}>
                          <div className="row" style={{ gap: 4, alignItems: "center" }}>
                            <span className="muted">₹</span>
                            <input
                              className="inp"
                              type="number"
                              min={0}
                              step={0.25}
                              aria-label={`${DECORATION_METHOD_LABELS[m]} price per square inch`}
                              value={row.ratePerSqIn ?? 0}
                              disabled={ro || !row.enabled}
                              onChange={(e) => vm.setRate(m, e.target.value)}
                              style={numInput}
                            />
                          </div>
                        </td>
                        <td style={cell}>
                          <div className="row" style={{ gap: 4, alignItems: "center" }}>
                            <span className="muted">₹</span>
                            <input
                              className="inp"
                              type="number"
                              min={0}
                              step={1}
                              aria-label={`${DECORATION_METHOD_LABELS[m]} minimum charge`}
                              value={row.minInr ?? 0}
                              disabled={ro || !row.enabled}
                              onChange={(e) => vm.setMin(m, e.target.value)}
                              style={numInput}
                            />
                          </div>
                        </td>
                        <td style={{ ...cell, fontVariantNumeric: "tabular-nums" }}>
                          {row.enabled ? formatInrWhole(methodPrice(draft, m, 16)) : "—"}
                        </td>
                        <td style={{ ...cell, fontVariantNumeric: "tabular-nums" }}>
                          {row.enabled ? formatInrWhole(methodPrice(draft, m, 100)) : "—"}
                        </td>
                        <td style={{ ...cell, textAlign: "center" }}>
                          <input
                            type="radio"
                            name="default-method"
                            aria-label={`Use ${DECORATION_METHOD_LABELS[m]} by default`}
                            checked={draft.defaultMethod === m}
                            disabled={ro || !row.enabled}
                            onChange={() => vm.setDefaultMethod(m)}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
          <div className="card" style={{ padding: 0, overflowX: "auto" }}>
            <table className="tbl" style={{ margin: 0, minWidth: 640 }}>
              <thead>
                <tr>
                  <th style={cell}>Method</th>
                  {draft.sizeTiers.map((t, i) => {
                    const last = i === draft.sizeTiers.length - 1;
                    return (
                      <th key={i} style={{ ...cell, minWidth: 130 }}>
                        <input
                          className="inp"
                          aria-label={`Size tier ${i + 1} name`}
                          value={t.label}
                          disabled={ro}
                          maxLength={40}
                          onChange={(e) => vm.setTierLabel(i, e.target.value)}
                          style={{ fontWeight: 600, marginBottom: 6 }}
                        />
                        {last ? (
                          <div className="muted" style={{ fontSize: 12, fontWeight: 400 }}>
                            Over {draft.sizeTiers[i - 1]?.maxSqIn ?? 0} sq in
                          </div>
                        ) : (
                          <div className="row" style={{ gap: 4, alignItems: "center", fontSize: 12, fontWeight: 400 }}>
                            <span className="muted">up to</span>
                            <input
                              className="inp"
                              type="number"
                              min={0.1}
                              step={1}
                              aria-label={`Size tier ${i + 1} max square inches`}
                              value={t.maxSqIn ?? ""}
                              disabled={ro}
                              onChange={(e) => vm.setTierMax(i, e.target.value)}
                              style={{ width: 64, textAlign: "right" }}
                            />
                            <span className="muted">sq in</span>
                          </div>
                        )}
                        <div className="muted" style={{ fontSize: 11.5, fontWeight: 400, marginTop: 2 }}>
                          {squareHint(t.maxSqIn)}
                          {!ro && draft.sizeTiers.length > 1 ? (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ marginLeft: 6, padding: "0 6px", fontSize: 11.5 }}
                              onClick={() => vm.removeTier(i)}
                            >
                              Remove
                            </button>
                          ) : null}
                        </div>
                      </th>
                    );
                  })}
                  <th style={cell}>Default</th>
                </tr>
              </thead>
              <tbody>
                {DECORATION_METHODS.map((m) => {
                  const row = draft.methods[m];
                  return (
                    <tr key={m} style={row.enabled ? undefined : { opacity: 0.55 }}>
                      <td style={cell}>
                        <label className="row" style={{ gap: 8, alignItems: "center", whiteSpace: "nowrap" }}>
                          <input
                            type="checkbox"
                            checked={row.enabled}
                            disabled={ro}
                            onChange={(e) => vm.setMethodEnabled(m, e.target.checked)}
                          />
                          {DECORATION_METHOD_LABELS[m]}
                        </label>
                      </td>
                      {draft.sizeTiers.map((_, i) => (
                        <td key={i} style={cell}>
                          <div className="row" style={{ gap: 4, alignItems: "center" }}>
                            <span className="muted">₹</span>
                            <input
                              className="inp"
                              type="number"
                              min={0}
                              step={1}
                              aria-label={`${DECORATION_METHOD_LABELS[m]} price, ${draft.sizeTiers[i].label}`}
                              value={row.prices[i] ?? 0}
                              disabled={ro || !row.enabled}
                              onChange={(e) => vm.setPrice(m, i, e.target.value)}
                              style={numInput}
                            />
                          </div>
                        </td>
                      ))}
                      <td style={{ ...cell, textAlign: "center" }}>
                        <input
                          type="radio"
                          name="default-method"
                          aria-label={`Use ${DECORATION_METHOD_LABELS[m]} by default`}
                          checked={draft.defaultMethod === m}
                          disabled={ro || !row.enabled}
                          onChange={() => vm.setDefaultMethod(m)}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {canWrite && draft.sizeTiers.length < MAX_TIERS ? (
              <div style={{ padding: "10px 12px", borderTop: "1px solid var(--line)" }}>
                <button type="button" className="btn btn-ghost btn-sm" disabled={ro} onClick={vm.addTier}>
                  + Add size tier
                </button>
              </div>
            ) : null}
          </div>
          )}

          <div className="card" style={{ padding: 16, marginTop: 16, fontSize: 13 }}>
            <h3 style={{ fontSize: 15, marginBottom: 6 }}>How prices are worked out</h3>
            <ul className="muted" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
              <li>
                Every print location with artwork (front, back, left chest, …) is charged once, per unit. Two
                locations = two charges.
              </li>
              <li>
                Size is the printed artwork (width × height, capped at the print area), not the print area itself —
                scaling the logo in the editor changes it.
              </li>
              <li>
                Customers can only choose methods that are both switched on here and allowed for that print area
                in the catalog. Otherwise the default method is used.
              </li>
              <li>Prices include GST, like catalog prices, and show in the editor, storefront and API.</li>
              {draft.methods[draft.defaultMethod]?.enabled ? (
                <li>
                  Example: a 4×4 in logo in {DECORATION_METHOD_LABELS[draft.defaultMethod]} adds{" "}
                  {formatInrWhole(methodPrice(draft, draft.defaultMethod, 16))} per unit.
                </li>
              ) : null}
            </ul>
          </div>
        </>
      )}
    </>
  );
}
