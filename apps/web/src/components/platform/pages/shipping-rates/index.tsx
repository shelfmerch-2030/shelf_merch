import { useEffect, useMemo, useState } from "react";
import { getStoredUser } from "@/services/auth-store";
import { canAccessArea } from "@/services/platform-access";
import {
  fetchShippingRateCard,
  previewShippingRate,
  saveShippingRateCard,
  type ShippingPreview,
  type ShippingRateCard,
  type ShippingZone,
} from "@/services/platform-api";
import { PlatformError, PlatformLoading, PlatformPageHeader } from "../../platform-ui";
import { useLoad } from "../../useLoad";

const ZONES: ShippingZone[] = ["local", "regional", "metro", "rest_of_india", "special"];
const ZONE_HINT: Record<ShippingZone, string> = {
  local: "Same first 3 PIN digits as the dispatch PIN",
  regional: "Same state / postal circle",
  metro: "Delhi, Mumbai, Bengaluru, Chennai, Kolkata, Hyderabad, Pune, Ahmedabad",
  rest_of_india: "Everywhere else",
  special: "North-East, J&K, Ladakh, Andaman & Nicobar, Lakshadweep",
};
const cell = { padding: "8px 10px", verticalAlign: "top" } as const;
const numInput = { width: 90, textAlign: "right" } as const;
const strip = (c: ShippingRateCard) => {
  const { zoneLabels: _l, ...rest } = c;
  return rest;
};

function validate(c: ShippingRateCard): string {
  if (c.enabled && !/^[1-9]\d{5}$/.test(c.originPincode)) return "Set the dispatch PIN code before switching shipping charges on.";
  if (c.originPincode && !/^[1-9]\d{5}$/.test(c.originPincode)) return "Dispatch PIN code must be 6 digits.";
  if (!(c.firstSlabGrams > 0) || !(c.additionalSlabGrams > 0)) return "Weight slabs must be above 0 g.";
  if (!(c.defaultWeightGrams > 0)) return "Default product weight must be above 0 g.";
  return "";
}

/**
 * Platform → Shipping Rates: what ShelfMerch charges clients to ship API orders. Clients see the charge in
 * POST /orders/quote before ordering, and the order is charged the same amount.
 */
export function ShippingRatesPage() {
  const [reloadKey, setReloadKey] = useState(0);
  const load = useLoad(() => fetchShippingRateCard(), [reloadKey]);
  const canWrite = canAccessArea(getStoredUser()?.role, "settings", "write");
  const [draft, setDraft] = useState<ShippingRateCard | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [saved, setSaved] = useState(false);
  const [probe, setProbe] = useState({ pincode: "400001", weightGrams: 800, method: "standard" as "standard" | "express", subtotalInr: 500 });
  const [preview, setPreview] = useState<ShippingPreview | null>(null);
  const [previewErr, setPreviewErr] = useState("");

  useEffect(() => {
    if (load.data) setDraft(structuredClone(load.data));
  }, [load.data]);

  const dirty = useMemo(() => Boolean(draft && load.data && JSON.stringify(strip(draft)) !== JSON.stringify(strip(load.data))), [draft, load.data]);
  const problem = draft ? validate(draft) : "";
  const ro = !canWrite || saving;
  const labels = draft?.zoneLabels ?? load.data?.zoneLabels;

  const update = (fn: (c: ShippingRateCard) => void) =>
    setDraft((prev) => {
      if (!prev) return prev;
      const next = structuredClone(prev);
      fn(next);
      setSaved(false);
      return next;
    });

  // Live preview of the card being edited.
  useEffect(() => {
    if (!draft || !/^[1-9]\d{5}$/.test(probe.pincode)) {
      setPreview(null);
      return;
    }
    const t = setTimeout(() => {
      previewShippingRate(draft, probe)
        .then((p) => {
          setPreview(p);
          setPreviewErr("");
        })
        .catch((e) => setPreviewErr(e instanceof Error ? e.message : "Preview failed"));
    }, 300);
    return () => clearTimeout(t);
  }, [draft, probe]);

  async function save() {
    if (!draft || problem) return;
    setSaving(true);
    setErr("");
    try {
      await saveShippingRateCard(draft);
      setSaved(true);
      setReloadKey((k) => k + 1);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  const num = (v: string) => (v === "" ? 0 : Number(v));

  return (
    <>
      <PlatformPageHeader
        title="Shipping Rates"
        subtitle="What clients pay to ship API orders, by delivery zone and parcel weight. Shown in quotes before ordering and charged on the order."
        actions={
          canWrite && draft ? (
            <>
              <button type="button" className="btn btn-ghost btn-sm" disabled={!dirty || saving} onClick={() => load.data && setDraft(structuredClone(load.data))}>
                Discard
              </button>
              <button type="button" className="btn btn-brand btn-sm" disabled={!dirty || saving || Boolean(problem)} onClick={() => void save()}>
                {saving ? "Saving…" : "Save rates"}
              </button>
            </>
          ) : null
        }
      />
      {load.loading && !draft && <PlatformLoading />}
      {load.error && <PlatformError message={load.error} />}
      {(err || (dirty && problem)) && <PlatformError message={err || problem} />}
      {saved && !dirty && <p className="muted" style={{ fontSize: 13 }}>Saved. New quotes and orders use these rates right away; existing orders keep their charge.</p>}

      {draft && (
        <>
          <div className="card" style={{ padding: 16, marginBottom: 16 }}>
            <label className="row" style={{ gap: 10, alignItems: "flex-start", cursor: ro ? "default" : "pointer" }}>
              <input type="checkbox" checked={draft.enabled} disabled={ro} onChange={(e) => update((c) => void (c.enabled = e.target.checked))} style={{ marginTop: 3 }} />
              <span>
                <strong>Charge for shipping on API orders</strong>
                <span className="muted" style={{ display: "block", fontSize: 13 }}>
                  When off, shipping is ₹0. Switching on changes client totals: tell API clients first. Prices include 18% GST.
                </span>
              </span>
            </label>
          </div>

          <div className="card" style={{ padding: 16, marginBottom: 16 }}>
            <div style={{ fontWeight: 600, marginBottom: 8 }}>Price from</div>
            <div className="row" style={{ gap: 20, flexWrap: "wrap" }}>
              <label className="row" style={{ gap: 8, alignItems: "flex-start", maxWidth: 400 }}>
                <input type="radio" name="ship-source" checked={draft.source === "delhivery"} disabled={ro} onChange={() => update((c) => void (c.source = "delhivery"))} style={{ marginTop: 3 }} />
                <span>
                  <strong>Delhivery live rate + markup</strong>
                  <span className="muted" style={{ display: "block", fontSize: 13 }}>
                    Asks Delhivery for the real cost of each parcel (dispatch PIN → delivery PIN, weight, standard/express), then adds your
                    markup. If Delhivery doesn't answer, the zone table below is used instead.
                  </span>
                </span>
              </label>
              <label className="row" style={{ gap: 8, alignItems: "flex-start", maxWidth: 400 }}>
                <input type="radio" name="ship-source" checked={draft.source === "rate_card"} disabled={ro} onChange={() => update((c) => void (c.source = "rate_card"))} style={{ marginTop: 3 }} />
                <span>
                  <strong>Zone &amp; weight table</strong>
                  <span className="muted" style={{ display: "block", fontSize: 13 }}>Your own fixed prices below. Predictable and needs no courier call.</span>
                </span>
              </label>
            </div>
            {draft.source === "delhivery" && (
              <div className="row" style={{ gap: 14, marginTop: 12, flexWrap: "wrap" }}>
                <div className="field">
                  <label className="lbl" htmlFor="sr-mpct">Markup (%)</label>
                  <input id="sr-mpct" className="inp" style={{ width: 120 }} type="number" min={0} max={500} value={draft.markupPct} disabled={ro} onChange={(e) => update((c) => void (c.markupPct = num(e.target.value)))} />
                </div>
                <div className="field">
                  <label className="lbl" htmlFor="sr-minr">Plus per order (₹)</label>
                  <input id="sr-minr" className="inp" style={{ width: 120 }} type="number" min={0} value={draft.markupInr} disabled={ro} onChange={(e) => update((c) => void (c.markupInr = num(e.target.value)))} />
                </div>
                <span className="muted" style={{ fontSize: 12, alignSelf: "center" }}>Client pays: Delhivery cost × (1 + markup %) + ₹ per order.</span>
              </div>
            )}
          </div>

          <div className="card" style={{ padding: 16, marginBottom: 16, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))", gap: 14 }}>
            <div className="field">
              <label className="lbl" htmlFor="sr-origin">Dispatch PIN code</label>
              <input id="sr-origin" className="inp" inputMode="numeric" maxLength={6} value={draft.originPincode} disabled={ro} onChange={(e) => update((c) => void (c.originPincode = e.target.value.trim()))} />
              <span className="muted" style={{ fontSize: 12 }}>Where orders ship from; zones are measured from here.</span>
            </div>
            <div className="field">
              <label className="lbl" htmlFor="sr-first">First weight slab (g)</label>
              <input id="sr-first" className="inp" type="number" min={1} value={draft.firstSlabGrams} disabled={ro} onChange={(e) => update((c) => void (c.firstSlabGrams = num(e.target.value)))} />
            </div>
            <div className="field">
              <label className="lbl" htmlFor="sr-addl">Each additional slab (g)</label>
              <input id="sr-addl" className="inp" type="number" min={1} value={draft.additionalSlabGrams} disabled={ro} onChange={(e) => update((c) => void (c.additionalSlabGrams = num(e.target.value)))} />
            </div>
            <div className="field">
              <label className="lbl" htmlFor="sr-default">Default product weight (g)</label>
              <input id="sr-default" className="inp" type="number" min={1} value={draft.defaultWeightGrams} disabled={ro} onChange={(e) => update((c) => void (c.defaultWeightGrams = num(e.target.value)))} />
              <span className="muted" style={{ fontSize: 12 }}>Used when a product has no shipping weight set.</span>
            </div>
            <div className="field">
              <label className="lbl" htmlFor="sr-pack">Packaging per order (g)</label>
              <input id="sr-pack" className="inp" type="number" min={0} value={draft.packagingGrams} disabled={ro} onChange={(e) => update((c) => void (c.packagingGrams = num(e.target.value)))} />
            </div>
            <div className="field">
              <label className="lbl" htmlFor="sr-free">Free standard shipping from (₹)</label>
              <input
                id="sr-free"
                className="inp"
                type="number"
                min={0}
                placeholder="Never free"
                value={draft.freeAboveInr ?? ""}
                disabled={ro}
                onChange={(e) => update((c) => void (c.freeAboveInr = e.target.value === "" ? null : num(e.target.value)))}
              />
              <span className="muted" style={{ fontSize: 12 }}>Order value (items incl. decoration). Empty = never free.</span>
            </div>
            <label className="row" style={{ gap: 8, alignItems: "center" }}>
              <input type="checkbox" checked={draft.expressEnabled} disabled={ro} onChange={(e) => update((c) => void (c.expressEnabled = e.target.checked))} />
              <span>Offer express shipping</span>
            </label>
          </div>

          <div className="card" style={{ padding: 0, overflowX: "auto", marginBottom: 16 }}>
            <table className="tbl" style={{ margin: 0, minWidth: 720 }}>
              <thead>
                <tr>
                  <th style={cell}>Zone</th>
                  <th style={cell}>Standard: first {draft.firstSlabGrams} g</th>
                  <th style={cell}>+ each {draft.additionalSlabGrams} g</th>
                  <th style={cell}>Express: first {draft.firstSlabGrams} g</th>
                  <th style={cell}>+ each {draft.additionalSlabGrams} g</th>
                </tr>
              </thead>
              <tbody>
                {ZONES.map((z) => (
                  <tr key={z}>
                    <td style={cell}>
                      <strong>{labels?.[z] ?? z}</strong>
                      <span className="muted" style={{ display: "block", fontSize: 12 }}>{ZONE_HINT[z]}</span>
                    </td>
                    {(["standard", "express"] as const).flatMap((m) =>
                      (["firstInr", "additionalInr"] as const).map((f) => (
                        <td key={`${m}-${f}`} style={cell}>
                          ₹{" "}
                          <input
                            className="inp"
                            type="number"
                            min={0}
                            style={numInput}
                            aria-label={`${labels?.[z] ?? z} ${m} ${f === "firstInr" ? "first slab" : "additional slab"}`}
                            value={draft.zones[z][m][f]}
                            disabled={ro || (m === "express" && !draft.expressEnabled)}
                            onChange={(e) => update((c) => void (c.zones[z][m][f] = num(e.target.value)))}
                          />
                        </td>
                      )),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="card" style={{ padding: 16 }}>
            <div style={{ fontWeight: 600, marginBottom: 8 }}>Try it</div>
            <div className="row" style={{ gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
              <div className="field">
                <label className="lbl" htmlFor="sr-p-pin">Delivery PIN</label>
                <input id="sr-p-pin" className="inp" style={{ width: 120 }} maxLength={6} value={probe.pincode} onChange={(e) => setProbe((p) => ({ ...p, pincode: e.target.value.trim() }))} />
              </div>
              <div className="field">
                <label className="lbl" htmlFor="sr-p-w">Parcel weight (g)</label>
                <input id="sr-p-w" className="inp" style={{ width: 120 }} type="number" min={0} value={probe.weightGrams} onChange={(e) => setProbe((p) => ({ ...p, weightGrams: num(e.target.value) }))} />
              </div>
              <div className="field">
                <label className="lbl" htmlFor="sr-p-v">Order value (₹)</label>
                <input id="sr-p-v" className="inp" style={{ width: 120 }} type="number" min={0} value={probe.subtotalInr} onChange={(e) => setProbe((p) => ({ ...p, subtotalInr: num(e.target.value) }))} />
              </div>
              <div className="field">
                <label className="lbl" htmlFor="sr-p-m">Method</label>
                <select id="sr-p-m" className="inp" value={probe.method} onChange={(e) => setProbe((p) => ({ ...p, method: e.target.value as "standard" | "express" }))}>
                  <option value="standard">Standard</option>
                  <option value="express">Express</option>
                </select>
              </div>
              <div style={{ paddingBottom: 10 }}>
                {previewErr ? (
                  <span style={{ color: "var(--danger)" }}>{previewErr}</span>
                ) : preview ? (
                  <span>
                    <strong>₹{preview.amountInr}</strong>{" "}
                    <span className="muted">
                      · {labels?.[preview.zone] ?? preview.zone}
                      {preview.source === "delhivery"
                        ? ` · Delhivery ₹${preview.delhiveryCostInr} + markup`
                        : ` · zone table, charged as ${preview.chargeableWeightGrams} g`}
                      {preview.delhiveryUnavailable ? " · Delhivery unavailable, used the table" : ""}
                      {preview.free ? " · free shipping" : ""}
                    </span>
                  </span>
                ) : (
                  <span className="muted">Enter a 6-digit PIN</span>
                )}
              </div>
            </div>
            <p className="muted" style={{ fontSize: 12, margin: "10px 0 0" }}>
              Parcel weight on a real order = each product's shipping weight × quantity + packaging. Set product weights in Catalog → product → Details.
            </p>
          </div>
        </>
      )}
    </>
  );
}
