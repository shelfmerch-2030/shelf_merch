import { PlatformError, PlatformModal } from "../../../platform-ui";
import type { ProductVariant } from "../model";

export function VariantEditModalView({
  variant,
  busy,
  error,
  onChange,
  onSave,
  onClose,
}: {
  variant: ProductVariant;
  busy: boolean;
  error: string;
  onChange: (variant: ProductVariant) => void;
  onSave: () => void;
  onClose: () => void;
}) {
  return (
    <PlatformModal title="Edit variant" onClose={onClose} closeDisabled={busy}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSave();
        }}
      >
        {error && <PlatformError message={error} />}
        <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <div className="field">
            <label className="lbl" htmlFor="edit-variant-sku">SKU</label>
            <input
              id="edit-variant-sku"
              className="inp"
              required
              value={variant.sku}
              onChange={(event) => onChange({ ...variant, sku: event.target.value })}
            />
          </div>
          <div className="field">
            <label className="lbl" htmlFor="edit-variant-size">Size</label>
            <input
              id="edit-variant-size"
              className="inp"
              value={variant.size ?? ""}
              onChange={(event) => onChange({ ...variant, size: event.target.value })}
            />
          </div>
          <div className="row" style={{ gap: 12, alignItems: "flex-end" }}>
            <div className="field" style={{ flex: 1 }}>
              <label className="lbl" htmlFor="edit-variant-color">Color</label>
              <input
                id="edit-variant-color"
                className="inp"
                value={variant.color ?? ""}
                onChange={(event) => onChange({ ...variant, color: event.target.value })}
              />
            </div>
            <div className="field">
              <label className="lbl" htmlFor="edit-variant-hex">Hex</label>
              <input
                id="edit-variant-hex"
                type="color"
                value={variant.colorHex || "#ffffff"}
                onChange={(event) => onChange({ ...variant, colorHex: event.target.value })}
                style={{ width: 44, height: 38, padding: 2, border: "1px solid var(--line)", borderRadius: 8 }}
              />
            </div>
          </div>
          <div className="field">
            <label className="lbl" htmlFor="edit-variant-stock">Stock</label>
            <input
              id="edit-variant-stock"
              className="inp"
              type="number"
              min={0}
              step={1}
              required
              value={Number.isFinite(variant.stock) ? variant.stock : ""}
              onChange={(event) => onChange({ ...variant, stock: event.target.valueAsNumber })}
            />
          </div>
          <div className="row" style={{ gap: 8, justifyContent: "flex-end", marginTop: 18 }}>
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-brand">
              {busy ? "Saving…" : "Save changes"}
            </button>
          </div>
        </fieldset>
      </form>
    </PlatformModal>
  );
}
