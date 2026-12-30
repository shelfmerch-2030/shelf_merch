import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { mediaUrlForCanvas, resolveMediaUrl } from "@/lib/mediaUrl";
import { canTintSavedMockup, TintedGarment } from "@/components/store/TintedGarment";
import {
  defaultPlacement,
  designImgUrlForView,
  mockupPrintLayout,
  pickPrintArea,
  printAreaStableKey,
  printAreaViewKey,
  type ProductViewKey,
  type Placement,
} from "@/features/swag/mockup-bake";
import { hasPrintRelativePlacement } from "@/lib/printCoords";
import type { UiProduct } from "@/services/mappers";
import { methodLabel } from "@/lib/decorationPricing";
import type { OrderItemProduct, PrintArea, ProductVariant } from "../model";

/** Physical spec stored when a client placed the artwork in inches (public API print_areas). */
export type PlacedSpec = {
  widthIn?: number;
  heightIn?: number;
  leftIn?: number;
  topIn?: number;
  /** Clockwise rotation about the artwork centre, degrees. */
  rot?: number;
  effectiveDpi?: number | null;
  /** Under 150 DPI at the printed size: accepted, but it will print soft/blurry. */
  lowResolution?: boolean;
  artworkWidthPx?: number | null;
  artworkHeightPx?: number | null;
  /** Decoration method the customer chose and paid for (branded designs). */
  method?: string;
  /** Printed artwork size the decoration was priced at (branded designs). */
  artWidthIn?: number;
  artHeightIn?: number;
};

type AssetPreview = {
  title: string;
  downloadUrl?: string;
  downloadName: string;
  downloadLabel?: string;
  /** Full-size preview rendered in the modal. */
  body: ReactNode;
};

export type OrderItem = {
  name?: string;
  sku?: string;
  qty?: number;
  unitPriceInr?: number;
  /** Per-unit decoration charge included in unitPriceInr. */
  decorationInr?: number;
  /** Public API: decoration priced per print area (method × printed size). */
  decoration?: Array<{ key?: string; method?: string; widthIn?: number; heightIn?: number; priceInr?: number; sizedBy?: string }>;
  imageUrl?: string;
  mockupBackUrl?: string;
  clientMockup?: { frontUrl?: string; backUrl?: string };
  artworkUrl?: string;
  /** Saved Konva placement from the design wizard (collection/kit productRef). */
  placement?: Placement | null;
  /** What an API client sent for this line, before resolution (public API orders). */
  requested?: { sku?: string; productId?: string; variantId?: string; size?: string; color?: string } | null;
  /** The client's own line reference (public API). */
  reference?: string;
  /** Per print-area artwork/placements snapshotted from the selected listing. */
  placements?: AreaPlacement[];
  variant?: { size?: string; color?: string };
  product?: OrderItemProduct | null;
};

type AreaPlacement = { key?: string; artworkUrl?: string } & Partial<Placement> & PlacedSpec;

export function mediaAssetKey(url: string) {
  const resolved = resolveMediaUrl(url);
  if (!resolved) return "";
  try {
    const parsed = new URL(resolved, "https://local.invalid");
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return resolved;
  }
}

export function matchVariantHex(
  product: OrderItemProduct | null | undefined,
  variant?: { size?: string; color?: string },
) {
  if (!product?.variants?.length || !variant) return undefined;
  const match = product.variants.find(
    (v: ProductVariant) =>
      (!variant.size || v.size === variant.size) &&
      (!variant.color || v.color?.toLowerCase() === variant.color.toLowerCase()),
  );
  return match?.colorHex;
}

/** Infer a safe download filename that keeps the uploaded file extension. */
export function artworkDownloadFilename(url: string, fallbackBase: string, blobType?: string) {
  const base = (fallbackBase || "artwork").replace(/\.[^.]+$/, "") || "artwork";
  try {
    const pathOnly = new URL(url, "https://local.invalid").pathname;
    const fromUrl = pathOnly.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
    if (fromUrl && fromUrl !== "bin") return `${base}.${fromUrl}`;
  } catch {
    /* ignore */
  }
  const mime = (blobType || "").toLowerCase();
  if (mime.includes("png")) return `${base}.png`;
  if (mime.includes("jpeg") || mime.includes("jpg")) return `${base}.jpg`;
  if (mime.includes("webp")) return `${base}.webp`;
  if (mime.includes("gif")) return `${base}.gif`;
  if (mime.includes("svg")) return `${base}.svg`;
  if (mime.includes("pdf")) return `${base}.pdf`;
  return `${base}.png`;
}

function DownloadIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

/** Polished download control used under fulfilment asset tiles and in the lightbox. */
export function DownloadAssetButton({
  url,
  filename,
  block = false,
  stopPropagation = false,
  label = "Download",
}: {
  url: string;
  filename: string;
  block?: boolean;
  stopPropagation?: boolean;
  label?: string;
}) {
  const [busy, setBusy] = useState(false);

  return (
    <button
      type="button"
      className={`pf-asset-download${block ? " pf-asset-download--block" : ""}`}
      disabled={busy || !url}
      aria-busy={busy}
      onClick={(e) => {
        if (stopPropagation) e.stopPropagation();
        if (busy || !url) return;
        setBusy(true);
        void downloadArtwork(url, filename).finally(() => setBusy(false));
      }}
    >
      {busy ? (
        <span className="pf-asset-download-spinner" aria-hidden="true" />
      ) : (
        <DownloadIcon />
      )}
      <span>{busy ? "Downloading…" : label}</span>
    </button>
  );
}

/** Triggers a real file download (uses same-origin media proxy for remote assets). */
export async function downloadArtwork(url: string, filename: string) {
  const resolved = resolveMediaUrl(url);
  if (!resolved) return;

  const candidates: string[] = [];
  const proxied = mediaUrlForCanvas(resolved);
  // Prefer proxy for remote URLs so CORS cannot block the blob download.
  if (proxied && proxied !== resolved) candidates.push(proxied);
  candidates.push(resolved);

  let lastError: unknown;
  for (const fetchUrl of candidates) {
    try {
      const res = await fetch(fetchUrl, {
        credentials: fetchUrl.startsWith("/") ? "same-origin" : "omit",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (!blob || blob.size === 0) throw new Error("Empty file");
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = artworkDownloadFilename(resolved, filename, blob.type);
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Revoke after the browser has started the download.
      window.setTimeout(() => URL.revokeObjectURL(href), 2_000);
      return;
    } catch (err) {
      lastError = err;
    }
  }

  console.warn("Artwork download failed; opening in a new tab", lastError);
  window.open(resolved, "_blank", "noopener,noreferrer");
}

/** Catalog inputs shared by the wizard and fulfillment mockup renderers. */
export function toUiProduct(product: OrderItemProduct | null | undefined, areas = product?.printAreas ?? []): UiProduct {
  return {
    ...product,
    id: product?._id,
    g: "",
    brand: "",
    nm: product?.name ?? "",
    price: "",
    sw: 0,
    placement: product?.placement ?? undefined,
    photoUrl: product?.primaryImageUrl,
    printAreas: areas,
  };
}

/** Artwork position as % of the square stage — same coords as Konva / bakeMockup. */
function artworkPlacementStyle(pl: Placement, artAspect: number): CSSProperties {
  return {
    position: "absolute",
    left: `${pl.xPct}%`,
    top: `${pl.yPct}%`,
    width: `${pl.wPct}%`,
    height: "auto",
    aspectRatio: `${1 / Math.max(artAspect, 0.01)}`,
    transform: `translate(-50%, -50%) rotate(${pl.rot || 0}deg)`,
    transformOrigin: "center center",
    objectFit: "contain",
    pointerEvents: "none",
    zIndex: 2,
    opacity: 1,
  };
}

function hexToRgbTuple(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function artworkFabricFx(tintHex?: string): {
  opacity: number;
  mixBlendMode: CSSProperties["mixBlendMode"];
} {
  if (!tintHex || !/^#?[0-9a-f]{3}([0-9a-f]{3})?$/i.test(tintHex)) {
    return { opacity: 1, mixBlendMode: "normal" };
  }
  const [r, g, b] = hexToRgbTuple(tintHex);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const warm = (r - b) / 255 > 0.1;
  if (lum >= 0.62) return { opacity: 0.96, mixBlendMode: "multiply" };
  return { opacity: warm ? 0.94 : 0.92, mixBlendMode: "normal" };
}

function artworkPlacement(value: AreaPlacement, area?: PrintArea): Placement | null {
  if (hasPrintRelativePlacement(value) && value.printWPct > 0) return value;
  if (Number.isFinite(value.xPct) && Number.isFinite(value.yPct) && Number(value.wPct) > 0) {
    return value as Placement;
  }
  // Older API records can have the physical placement without mirrored canvas coordinates.
  const { widthIn, heightIn, leftIn, topIn, rot } = value;
  if (!area?.widthIn || !area.heightIn || !widthIn || !heightIn) return null;
  return {
    xPct: 0, yPct: 0, wPct: 0, rot: rot ?? 0,
    printCxPct: leftIn == null ? 50 : ((leftIn + widthIn / 2) / area.widthIn) * 100,
    printCyPct: topIn == null ? 50 : ((topIn + heightIn / 2) / area.heightIn) * 100,
    printWPct: (widthIn / area.widthIn) * 100,
  };
}

type PreviewArea = { key: string; area: PrintArea };
type ArtworkEntry = { key: string; label: string; artworkUrl: string; placement: Placement | null; area?: PreviewArea };
type ReferenceView = { angle: ProductViewKey; url: string; baked: string; areas: PreviewArea[] };

function areaArtworkEntries(
  placements: AreaPlacement[],
  areas: PreviewArea[],
  primary: PreviewArea | undefined,
  artworkUrl: string,
  placement: Placement | null,
): ArtworkEntry[] {
  const hasAreaArtwork = placements.some((entry) => entry.artworkUrl);
  const primaryPlacement = placement ? artworkPlacement(placement, primary?.area) : null;
  const entries = placements.flatMap((entry, index) => {
    const area = entry.key
      ? areas.find((candidate) => candidate.key.toLowerCase() === entry.key?.toLowerCase())
      : areas[index];
    const url = resolveMediaUrl(entry.artworkUrl) ||
      (!hasAreaArtwork && (area === primary || placements.length === 1) ? artworkUrl : "");
    if (!url) return [];
    const key = area?.key ?? entry.key ?? `area_${index + 1}`;
    return [{
      key,
      label: area?.area.label || key.replace(/_/g, " "),
      artworkUrl: url,
      placement: artworkPlacement(entry, area?.area) ?? (area && area === primary ? primaryPlacement : null),
      area,
    }];
  });
  if (entries.length || !artworkUrl) return entries;
  return [{ key: primary?.key || "artwork", label: "to print", artworkUrl, placement: primaryPlacement, area: primary }];
}

function referenceViews(
  product: UiProduct,
  areas: PreviewArea[],
  front: string,
  bakedFront: string,
  bakedBack: string,
) {
  const views = new Map<string, ReferenceView>();
  const register = (angle: ProductViewKey, url: string) => {
    const baked = angle === "front" ? bakedFront : angle === "back" ? bakedBack : "";
    if (!url && !baked) return undefined;
    const key = `${angle}:${mediaAssetKey(baked || url)}`;
    const existing = views.get(key);
    if (existing) return existing;
    const view: ReferenceView = { angle, url, baked, areas: [] };
    views.set(key, view);
    return view;
  };
  const mainView = register("front", front);
  if (bakedBack) register("back", designImgUrlForView(product, "back"));
  const byArea = new Map<string, ReferenceView>();
  for (const area of areas) {
    const inferred = printAreaViewKey(product, area.area);
    const dedicated = designImgUrlForView(product, inferred);
    const explicit = resolveMediaUrl(area.area.mockupImageUrl);
    const angle = (inferred === "left" || inferred === "right") && !dedicated && !explicit ? "front" : inferred;
    const url = explicit || (angle === "front" ? front : dedicated);
    const view = register(angle, url);
    if (!view) continue;
    view.areas.push(area);
    byArea.set(area.key, view);
  }
  return { views: [...views.values()], byArea, mainView };
}

/** Draw on the same print-area geometry used by the design wizard's bake. */
function ArtworkOverlay({
  area, entry, product, width, height, tintHex, guides,
}: {
  area: PreviewArea;
  entry?: ArtworkEntry;
  product: UiProduct;
  width: number;
  height: number;
  tintHex?: string;
  guides?: boolean;
}) {
  const [aspect, setAspect] = useState(1);
  const placement = entry?.placement ?? defaultPlacement(product, aspect, area.key);
  const { printRect, rel } = mockupPrintLayout(product, area.key, placement, width, height);
  return (
    <div
      style={{
        position: "absolute",
        left: `${(100 - width) / 2 + printRect.x}%`,
        top: `${(100 - height) / 2 + printRect.y}%`,
        width: `${printRect.w}%`,
        height: `${printRect.h}%`,
        transform: `rotate(${printRect.rotationDeg}deg)`,
        transformOrigin: "top left",
        outline: guides ? "1.5px dashed rgba(46,160,103,.85)" : undefined,
        pointerEvents: "none",
      }}
    >
      {entry && (
        <div style={{ position: "absolute", inset: 0, overflow: "hidden", ...artworkFabricFx(tintHex) }}>
          <img
            src={entry.artworkUrl}
            alt={`${area.area.label} artwork`}
            style={artworkPlacementStyle({ xPct: rel.cx * 100, yPct: rel.cy * 100, wPct: rel.w * 100, rot: rel.rot }, aspect)}
            onLoad={({ currentTarget: image }) => {
              if (image.naturalWidth && image.naturalHeight) setAspect(image.naturalHeight / image.naturalWidth);
            }}
          />
        </div>
      )}
      {guides && (
        <span style={{
          position: "absolute", bottom: "100%", left: 0, marginBottom: 2,
          fontSize: 10, fontWeight: "var(--font-weight-bold)", color: "var(--ink)",
          background: "rgba(255,255,255,.92)", padding: "1px 5px", borderRadius: 4, whiteSpace: "nowrap",
        }}>
          {area.area.label}
        </span>
      )}
    </div>
  );
}

function PrintAreaPreview({
  view, artwork, product, tintHex, guides, large,
}: {
  view: ReferenceView;
  artwork: ArtworkEntry[];
  product: UiProduct;
  tintHex?: string;
  guides?: boolean;
  large?: boolean;
}) {
  const [aspect, setAspect] = useState(1);
  const [knockoutSrc, setKnockoutSrc] = useState("");
  useEffect(() => {
    if (!view.baked || !tintHex) return;
    let active = true;
    void canTintSavedMockup(view.baked).then((result) => {
      if (active && result) setKnockoutSrc(view.baked);
    });
    return () => { active = false; };
  }, [view.baked, tintHex]);

  const alt = `${view.angle[0].toUpperCase()}${view.angle.slice(1)} mockup`;
  const width = 100 * Math.min(1, aspect);
  const height = 100 * Math.min(1, 1 / aspect);
  const style = { width: "100%", height: "100%", objectFit: "contain", display: "block" } as const;
  return (
    <div style={{ position: "relative", width: "100%", aspectRatio: 1, maxWidth: large ? 560 : undefined, isolation: "isolate" }}>
      {view.baked ? (
        <img src={view.baked} alt={alt} style={{ ...style, backgroundColor: knockoutSrc === view.baked ? tintHex : undefined }} />
      ) : (
        <>
          <div style={{ position: "absolute", inset: 0 }}>
            <TintedGarment src={view.url} hex={tintHex} alt={alt} style={style} onAspectRatioChange={setAspect} />
          </div>
          {view.areas.map((area) => {
            const entry = artwork.find((candidate) => candidate.area === area);
            if (!entry && !guides) return null;
            return <ArtworkOverlay key={area.key} area={area} entry={entry} product={product}
              width={width} height={height} tintHex={tintHex} guides={guides} />;
          })}
        </>
      )}
    </div>
  );
}

/** Small rounded pill for order/line-item metadata. */
export function Chip({ children, mono }: { children: ReactNode; mono?: boolean }) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        fontSize: 12,
        fontWeight: "var(--font-weight-semibold)",
        color: "var(--ink-2)",
        background: "var(--surface)",
        border: "1px solid var(--line)",
        borderRadius: 999,
        padding: "3px 9px",
        whiteSpace: "nowrap",
        fontFamily: mono ? "var(--font-family-code)" : undefined,
      }}
    >
      {children}
    </span>
  );
}

/** A labelled square asset tile used in the fulfilment image strip. */
export function FulfillmentTile({
  label,
  children,
  footer,
  onOpen,
}: {
  label: string;
  children: ReactNode;
  footer?: ReactNode;
  /** Opens a full-view lightbox when the preview is clicked. */
  onOpen?: () => void;
}) {
  return (
    <div>
      <div className="lbl" style={{ marginBottom: 6, fontSize: 10.5, letterSpacing: ".05em" }}>
        {label}
      </div>
      <div
        role={onOpen ? "button" : undefined}
        tabIndex={onOpen ? 0 : undefined}
        onClick={onOpen}
        onKeyDown={
          onOpen
            ? (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onOpen();
                }
              }
            : undefined
        }
        aria-label={onOpen ? `Open ${label} full view` : undefined}
        style={{
          aspectRatio: "1 / 1",
          background: "var(--surface-2)",
          border: "1px solid var(--line)",
          borderRadius: 8,
          overflow: "hidden",
          display: "grid",
          placeItems: "center",
          cursor: onOpen ? "zoom-in" : undefined,
        }}
      >
        {children}
      </div>
      {footer && <div style={{ marginTop: 8 }}>{footer}</div>}
    </div>
  );
}

/** Full-view lightbox for a fulfilment asset — preview + download. */
export function FulfillmentAssetModal({
  title,
  downloadUrl,
  downloadName,
  downloadLabel,
  onClose,
  children,
}: {
  title: string;
  downloadUrl?: string;
  downloadName: string;
  downloadLabel?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,.5)",
        display: "grid",
        placeItems: "center",
        zIndex: 50,
        padding: 20,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="card"
        style={{
          padding: 20,
          maxWidth: 720,
          width: "100%",
          maxHeight: "92vh",
          overflowY: "auto",
        }}
      >
        <div
          className="row"
          style={{ justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}
        >
          <h3 style={{ fontSize: 17, margin: 0 }}>{title}</h3>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div
          style={{
            background: "var(--surface-2)",
            border: "1px solid var(--line)",
            borderRadius: 10,
            padding: 16,
            minHeight: 280,
            display: "grid",
            placeItems: "center",
          }}
        >
          {children}
        </div>
        <div className="row" style={{ gap: 8, marginTop: 14, justifyContent: "flex-end" }}>
          {downloadUrl ? (
            <DownloadAssetButton url={downloadUrl} filename={downloadName} label={downloadLabel} />
          ) : null}
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

/** Production asset strip: artwork / base / mask / reference mockup with lightbox. */
export function FulfillmentAssetStrip({
  artworkUrl,
  baseImg,
  maskUrl,
  tintHex,
  variantColor,
  mockup,
  printAreas,
  placement,
  placements,
  product,
  clientMockup,
  designedMockupUrl,
  designedBackMockupUrl,
  sku,
  decoration,
}: {
  artworkUrl: string;
  baseImg: string;
  maskUrl: string;
  tintHex?: string;
  variantColor?: string;
  mockup: string;
  printAreas: PrintArea[];
  placement?: Placement | null;
  placements?: AreaPlacement[];
  product?: OrderItemProduct | null;
  clientMockup?: OrderItem["clientMockup"];
  designedMockupUrl?: string;
  designedBackMockupUrl?: string;
  sku?: string;
  /** API lines priced without a placement (artwork_url only): the method charged per area. */
  decoration?: OrderItem["decoration"];
}) {
  const [preview, setPreview] = useState<AssetPreview | null>(null);
  const fileBase = sku || "asset";
  const resolvedMask = maskUrl ? resolveMediaUrl(maskUrl) : "";
  const uiProduct = toUiProduct(product, printAreas);
  const areas = printAreas.map((area, index) => ({ key: printAreaStableKey(area, index, printAreas), area }));
  const primaryArea = pickPrintArea(uiProduct);
  const { views, byArea, mainView } = referenceViews(
    uiProduct, areas, mockup, resolveMediaUrl(designedMockupUrl), resolveMediaUrl(designedBackMockupUrl),
  );
  const artworkTiles = areaArtworkEntries(
    placements ?? [], areas, areas.find(({ area }) => area === primaryArea),
    resolveMediaUrl(artworkUrl), placement ?? product?.placement ?? null,
  );
  const viewFor = (entry: ArtworkEntry) =>
    entry.area ? byArea.get(entry.area.key) : mainView?.baked ? mainView : undefined;
  const placementUnspecified = artworkTiles.some((entry) => {
    const view = viewFor(entry);
    return view && !view.baked && !entry.placement;
  });
  const renderView = (view: ReferenceView, artwork: ArtworkEntry[], large = false, guides = false) => (
    <PrintAreaPreview
      key={view.baked || view.url}
      view={view}
      artwork={artwork}
      product={uiProduct}
      tintHex={tintHex}
      large={large}
      guides={guides}
    />
  );

  return (
    <>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
          gap: 14,
          marginBottom: printAreas.length ? 16 : 0,
        }}
      >
        {(["front", "back"] as const).map((side) => {
          const url = resolveMediaUrl(side === "front" ? clientMockup?.frontUrl : clientMockup?.backUrl);
          if (!url) return null;
          const label = side === "front" ? "Client mockup: Front" : "Client mockup: Back";
          const downloadName = `${fileBase}-client-${side}-mockup`;
          return (
            <FulfillmentTile
              key={side}
              label={label}
              onOpen={() => setPreview({
                title: label,
                downloadUrl: url,
                downloadName,
                body: <img src={url} alt={label} style={{ maxWidth: "100%", maxHeight: "70vh", objectFit: "contain" }} />,
              })}
              footer={<DownloadAssetButton url={url} filename={downloadName} block stopPropagation />}
            >
              <img src={url} alt={label} style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }} />
            </FulfillmentTile>
          );
        })}
        {artworkTiles.map((entry) => {
          const label = entry.label === "to print" ? "Logo / artwork to print" : `Logo / artwork: ${entry.label}`;
          const downloadName = `${fileBase}-${entry.key}-logo`;
          const renderArtwork = (large: boolean) => (
            <img
              src={entry.artworkUrl}
              alt="Artwork"
              style={{ maxWidth: large ? "100%" : "82%", maxHeight: large ? "70vh" : "82%", objectFit: "contain" }}
            />
          );
          return (
            <FulfillmentTile
              key={entry.key}
              label={label}
              onOpen={() => setPreview({
                title: label, downloadUrl: entry.artworkUrl, downloadName, body: renderArtwork(true),
              })}
              footer={<DownloadAssetButton url={entry.artworkUrl} filename={downloadName} block stopPropagation />}
            >
              {renderArtwork(false)}
            </FulfillmentTile>
          );
        })}
        {mockup && printAreas.length === 0 && (
          <FulfillmentTile
            label={variantColor ? `Variant: ${variantColor}` : "Variant image"}
            onOpen={() =>
              setPreview({
                title: variantColor ? `Variant: ${variantColor}` : "Variant image",
                downloadUrl: mockup,
                downloadName: `${fileBase}-variant`,
                body: (
                  <img
                    src={mockup}
                    alt="Selected variant"
                    style={{ maxWidth: "100%", maxHeight: "70vh", objectFit: "contain" }}
                  />
                ),
              })
            }
            footer={
              <DownloadAssetButton
                url={mockup}
                filename={`${fileBase}-variant`}
                block
                stopPropagation
              />
            }
          >
            <img
              src={mockup}
              alt="Selected variant"
              style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }}
            />
          </FulfillmentTile>
        )}
        <FulfillmentTile
          label="Base production"
          onOpen={
            baseImg
              ? () =>
                  setPreview({
                    title: "Base production",
                    downloadUrl: baseImg,
                    downloadName: `${fileBase}-base`,
                    body: (
                      <img
                        src={baseImg}
                        alt="Base"
                        style={{ maxWidth: "100%", maxHeight: "70vh", objectFit: "contain" }}
                      />
                    ),
                  })
              : undefined
          }
        >
          {baseImg ? (
            <img
              src={baseImg}
              alt="Base"
              style={{ width: "100%", height: "100%", objectFit: "contain" }}
            />
          ) : (
            <span className="mut3" style={{ fontSize: 12 }}>
              Not available
            </span>
          )}
        </FulfillmentTile>
        <FulfillmentTile
          label="Mask tinted"
          onOpen={
            resolvedMask
              ? () =>
                  setPreview({
                    title: "Mask tinted",
                    downloadUrl: resolvedMask,
                    downloadName: `${fileBase}-mask`,
                    body: (
                      <div style={{ width: "min(100%, 480px)", aspectRatio: "1 / 1" }}>
                        <TintedGarment
                          src={maskUrl}
                          hex={tintHex}
                          alt={`${variantColor ?? "Garment"} mask`}
                        />
                      </div>
                    ),
                  })
              : undefined
          }
        >
          <TintedGarment
            src={maskUrl || undefined}
            hex={tintHex}
            alt={`${variantColor ?? "Garment"} mask`}
          />
        </FulfillmentTile>
        {views.filter((view) => view.angle !== "front" || printAreas.length > 0).map((view) => {
          const artwork = artworkTiles.filter((entry) => viewFor(entry) === view);
          const hasDesign = artwork.length > 0 || Boolean(view.baked);
          const usesDefaultPlacement = !view.baked && artwork.some((entry) => !entry.placement);
          const viewLabel = view === mainView ? "" : view.areas.map(({ area }) => area.label).join(", ") || "Back";
          const title = `${hasDesign ? "Reference mockup" : "Print areas"}${viewLabel ? `: ${viewLabel}` : ""}${usesDefaultPlacement ? " · default placement" : ""}`;
          const sourceArtwork = !view.baked && artwork.length === 1 ? artwork[0] : undefined;
          return (
            <FulfillmentTile
              key={`${view.angle}:${view.baked || view.url}`}
              label={title}
              onOpen={() => setPreview({
                title,
                downloadUrl: view.baked || sourceArtwork?.artworkUrl || (!artwork.length ? view.url : undefined),
                downloadName: sourceArtwork ? `${fileBase}-${sourceArtwork.key}-logo` : `${fileBase}-${view.angle}-mockup`,
                downloadLabel: sourceArtwork ? "Download artwork" : undefined,
                body: renderView(view, artwork, true, true),
              })}
            >
              {renderView(view, artwork, false, !hasDesign)}
            </FulfillmentTile>
          );
        })}
      </div>

      {printAreas.length > 0 && placementUnspecified && (
        <p className="mut3" style={{ fontSize: 12.5, margin: "0 0 8px", color: "var(--warning, #b45309)" }}>
          Artwork without a saved position uses a default centred placement. Confirm its print size
          and position before production.
        </p>
      )}
      {printAreas.length > 0 && (
        <PrintSpecTable
          areas={printAreas}
          placements={[
            ...(placements ?? []),
            // Method-only entries: show the charged method; they carry no size, so no placement is implied.
            ...(decoration ?? []).filter((d) => d.sizedBy === "full_area").map((d) => ({ key: d.key, method: d.method })),
          ]}
        />
      )}

      {preview && (
        <FulfillmentAssetModal
          title={preview.title}
          downloadUrl={preview.downloadUrl}
          downloadName={preview.downloadName}
          downloadLabel={preview.downloadLabel}
          onClose={() => setPreview(null)}
        >
          {preview.body}
        </FulfillmentAssetModal>
      )}
    </>
  );
}

const fmtIn = (n: number) => String(Math.round(n * 100) / 100);

/**
 * Production print spec: one row per print area. When the client placed artwork in inches, the row
 * shows the artwork's own printed size, position and effective DPI (what to actually print).
 */
export function PrintSpecTable({
  areas,
  placements,
}: {
  areas: PrintArea[];
  placements?: Array<{ key?: string } & PlacedSpec>;
}) {
  const placedFor = (a: PrintArea, i: number) => {
    const key = printAreaStableKey(a, i, areas);
    return placements?.find((p) => p.key === key && Number(p.widthIn) > 0);
  };
  const anyPlaced = areas.some((a, i) => placedFor(a, i));
  const lowRes = (placements ?? []).filter((p) => p.lowResolution && Number(p.widthIn) > 0);
  return (
    <>
    {lowRes.length > 0 && (
      <p role="alert" style={{ fontSize: 12.5, margin: "0 0 8px", color: "var(--danger)" }}>
        Low-resolution artwork: {lowRes.map((p) => `${p.key} ${p.effectiveDpi} DPI`).join(", ")} at the printed size — it
        will print soft or blurry (150+ needed, 300 ideal). Ask the client for a larger file, or confirm before printing.
      </p>
    )}
    <div className="card" style={{ padding: 0, overflow: "hidden" }}>
      <table className="tbl" style={{ fontSize: 12.5, margin: 0 }}>
        <thead>
          <tr>
            <th>Print area</th>
            <th>Method</th>
            <th>Print area (max)</th>
            <th>Export px</th>
            <th>DPI</th>
            {anyPlaced && <th>Artwork (client placement)</th>}
          </tr>
        </thead>
        <tbody>
          {areas.map((a, i) => {
            const wIn = Number(a.widthIn) || 0;
            const hIn = Number(a.heightIn) || 0;
            const dpi = Number(a.dpi) || 300;
            const hasIn = wIn > 0 && hIn > 0;
            return (
              <tr key={a.key ?? i}>
                <td style={{ fontWeight: "var(--font-weight-semibold)" }}>{a.label}</td>
                <td style={{ textTransform: "uppercase", letterSpacing: ".03em" }}>
                  {(() => {
                    // The customer's chosen (and charged) method wins over the catalog's allowed list.
                    const chosen = placements?.find((p) => p.key === printAreaStableKey(a, i, areas) && p.method);
                    if (chosen?.method) {
                      const size =
                        Number(chosen.artWidthIn) > 0
                          ? ` · ${fmtIn(Number(chosen.artWidthIn))}×${fmtIn(Number(chosen.artHeightIn))} in`
                          : "";
                      return (
                        <strong style={{ textTransform: "none", letterSpacing: 0 }}>
                          {methodLabel(chosen.method)}
                          {size}
                        </strong>
                      );
                    }
                    return a.methods?.length ? a.methods.join(", ") : "N/A";
                  })()}
                </td>
                <td style={{ fontFamily: "var(--font-family-code)" }}>
                  {hasIn
                    ? `${wIn}×${hIn} in`
                    : a.maxWidthCm || a.maxHeightCm
                      ? `${a.maxWidthCm ?? "N/A"}×${a.maxHeightCm ?? "N/A"} cm`
                      : "N/A"}
                </td>
                <td style={{ fontFamily: "var(--font-family-code)" }}>
                  {hasIn ? `${Math.round(wIn * dpi)}×${Math.round(hIn * dpi)}` : "N/A"}
                </td>
                <td style={{ fontFamily: "var(--font-family-code)" }}>
                  {a.dpi ?? "N/A"}
                </td>
                {anyPlaced && (
                  <td style={{ fontFamily: "var(--font-family-code)" }}>
                    {(() => {
                      const p = placedFor(a, i);
                      if (!p) return "—";
                      const size = `${fmtIn(Number(p.widthIn))}×${fmtIn(Number(p.heightIn))} in`;
                      const at = `${fmtIn(Number(p.leftIn ?? 0))} in from left, ${fmtIn(Number(p.topIn ?? 0))} in from top`;
                      const px = p.artworkWidthPx && p.artworkHeightPx ? ` · file ${p.artworkWidthPx}×${p.artworkHeightPx} px` : "";
                      const rot = Number(p.rot) ? ` · rotated ${Number(p.rot)}°` : "";
                      const text = `${size} @ ${at}${rot}${px}`;
                      if (!p.effectiveDpi) return text;
                      return (
                        <>
                          {text} ·{" "}
                          <span style={p.lowResolution ? { color: "var(--danger)", fontWeight: 600 } : undefined}>
                            {p.effectiveDpi} DPI{p.lowResolution ? " — low resolution" : ""}
                          </span>
                        </>
                      );
                    })()}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    </>
  );
}
