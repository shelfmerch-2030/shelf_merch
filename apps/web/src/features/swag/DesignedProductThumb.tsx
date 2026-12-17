import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { resolveMediaUrl } from "@/lib/mediaUrl";
import { hasSingleCatalogColor } from "@/lib/variantColors";
import { canTintSavedMockup, TintedGarment } from "@/components/store/TintedGarment";
import type { UiProduct } from "@/services/mappers";
import { DEFAULT_MOCKUP_TINT_HEX, isDefaultMockupTint } from "./colors";
import {
  bakeTintedMockupLayers,
  defaultPlacement,
  designImgUrl,
  listProductViews,
  mockupPrintLayout,
  pickPrintArea,
  printAreaViewKey,
  productThumbUrl,
  resolveProductArtworkLayers,
  TINTED_PRINT_BLEND,
  type Placement,
  type ProductViewKey,
  isPhotoProductImage,
} from "./mockup-bake";

function placementStyle(pl: Placement, artAspect: number): CSSProperties {
  return {
    position: "absolute",
    left: `${pl.xPct}%`,
    top: `${pl.yPct}%`,
    width: `${pl.wPct}%`,
    height: "auto",
    maxWidth: "none",
    maxHeight: "none",
    aspectRatio: `${1 / Math.max(artAspect, 0.01)}`,
    transform: `translate(-50%, -50%) rotate(${pl.rot || 0}deg)`,
    transformOrigin: "center center",
    objectFit: "contain",
    pointerEvents: "none",
    zIndex: 2,
  };
}

/** Square stage matching Konva / bakeMockup — placement % is of this box. */
function MockupStage({
  isolation,
  children,
}: {
  isolation?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className="img img-mockup img-mockup-stage"
      style={{
        position: "relative",
        width: "100%",
        aspectRatio: "1 / 1",
        overflow: "hidden",
        ...(isolation ? { isolation: "isolate" as const } : null),
      }}
    >
      {children}
    </div>
  );
}

/** Garment fills the square stage the same way bakeMockup letterboxes the mask. */
const STAGE_GARMENT_STYLE: CSSProperties = {
  position: "absolute",
  inset: 0,
  width: "100%",
  height: "100%",
  objectFit: "contain",
  display: "block",
  margin: 0,
};

/** Live mask + one or more artworks on the full square stage (Konva / bake coordinate system). */
function LiveArtworkComposite({
  product,
  base,
  layers,
}: {
  product: UiProduct;
  base: string;
  layers: Array<{ artUrl: string; placement: Placement; areaKey: string }>;
}) {
  return (
    <MockupStage>
      <img src={base} alt={product.nm} loading="lazy" style={STAGE_GARMENT_STYLE} />
      {layers.map((layer) => (
        <ArtworkOverlay key={layer.areaKey} src={layer.artUrl} placement={layer.placement} product={product} />
      ))}
    </MockupStage>
  );
}

function ArtworkOverlay({
  src,
  placement: savedPlacement,
  product,
  opacity = 1,
}: {
  src: string;
  placement: Placement;
  product: UiProduct;
  opacity?: number;
}) {
  const [artAspect, setArtAspect] = useState(1);
  const placement = useMemo(
    () => savedPlacement ?? defaultPlacement(product, artAspect),
    [savedPlacement, product, artAspect],
  );
  return (
    <img
      className="art-overlay-img"
      src={src}
      alt="Artwork"
      style={{
        ...placementStyle(placement, artAspect),
        opacity,
      }}
      onLoad={(e) => {
        const img = e.currentTarget;
        const aspect = (img.naturalHeight || 1) / (img.naturalWidth || 1);
        if (aspect > 0) setArtAspect(aspect);
      }}
    />
  );
}

function MaskArtworkComposite({
  product,
  mask,
  layers,
  tintHex,
}: {
  product: UiProduct;
  mask: string;
  layers: Array<{ artUrl: string; placement: Placement; areaKey: string }>;
  tintHex: string;
}) {
  // Use a 100-unit square so the contained image and print bounds are CSS percentages.
  const [aspect, setAspect] = useState(1);
  const width = 100 * Math.min(1, aspect);
  const height = 100 * Math.min(1, 1 / aspect);
  return (
    <MockupStage isolation>
      <TintedGarment
        src={mask}
        hex={tintHex}
        alt={product.nm}
        style={STAGE_GARMENT_STYLE}
        onAspectRatioChange={setAspect}
      />
      {layers.map(({ areaKey, placement, artUrl }) => {
        const { printRect, rel } = mockupPrintLayout(product, areaKey, placement, width, height);
        return (
          <span
            key={areaKey}
            style={{
              position: "absolute",
              left: `${(100 - width) / 2 + printRect.x}%`,
              top: `${(100 - height) / 2 + printRect.y}%`,
              width: `${printRect.w}%`,
              height: `${printRect.h}%`,
              overflow: "hidden",
              transformOrigin: "top left",
              transform: `rotate(${printRect.rotationDeg}deg)`,
              pointerEvents: "none",
            }}
          >
            <ArtworkOverlay
              src={artUrl}
              placement={{ xPct: rel.cx * 100, yPct: rel.cy * 100, wPct: rel.w * 100, rot: rel.rot }}
              product={product}
              opacity={TINTED_PRINT_BLEND.alpha}
            />
          </span>
        );
      })}
    </MockupStage>
  );
}

/**
 * Live realistic tinted mockup. Whenever the colour swatch changes it bakes the
 * recoloured garment mask plus all print-area artworks — same path as the
 * saved multi-area bake. Falls back to the DOM composite while baking.
 */
function TintedMockupImage({
  product,
  layers,
  tintHex,
  maskUrl,
  fallback,
}: {
  product: UiProduct;
  layers: Array<{ artUrl: string; placement: Placement; areaKey: string }>;
  tintHex: string;
  /** View-specific garment mask (front/back/side) — required so back tint uses the back asset. */
  maskUrl?: string;
  fallback: ReactElement;
}) {
  const [src, setSrc] = useState("");
  const [failed, setFailed] = useState(false);
  const reqRef = useRef(0);
  const layersKey = JSON.stringify(layers);
  const productId = product.id;

  useEffect(() => {
    const req = ++reqRef.current;
    setFailed(false);
    setSrc("");
    bakeTintedMockupLayers(product, layers, tintHex, 1000, maskUrl)
      .then((url) => {
        if (req !== reqRef.current) return;
        if (url) setSrc(url);
        else setFailed(true);
      })
      .catch(() => {
        if (req === reqRef.current) setFailed(true);
      });
    // product/layers are read from this render; identity changes every parent render.
  }, [productId, layersKey, tintHex, maskUrl]);

  if (failed || !src) return fallback;
  return (
    <div className="img img-mockup">
      <img
        src={src}
        alt={product.nm}
        style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
      />
    </div>
  );
}

/**
 * Saved-design thumbnail. The baked Konva mockup (uploaded at the artwork step)
 * is the source of truth for the default look — it is preferred whenever
 * present. Live compositing remains for tinted colour variants (using every
 * saved print-area artwork) and for products that never got a bake.
 */
export function DesignedProductThumb({
  product,
  artworkUrl,
  tintHex,
  preferBakedMockup = true,
  view: viewProp,
  onViewChange,
  /** Show back on hover instead of Front/Back buttons (Swag collection cards). */
  hoverSwapViews = false,
  /** Force front view and hide Front/Back chips (e.g. Send Kit recipient table). */
  frontOnly = false,
  /** Place view switcher on the image (default) or in a row below it (order detail). */
  viewTogglePlacement = "overlay",
  className,
  style,
}: {
  product: UiProduct;
  artworkUrl?: string;
  /** Garment colour for mask-based previews (store colour picker). Omit for baked default. */
  tintHex?: string;
  /** When true, prefer the saved baked mockup unless a non-white tint is set. */
  preferBakedMockup?: boolean;
  /** Controlled garment view (shop PDP gallery). */
  view?: ProductViewKey;
  onViewChange?: (view: ProductViewKey) => void;
  /** Hover swaps to back when a back asset exists; hides Front/Back chips. */
  hoverSwapViews?: boolean;
  frontOnly?: boolean;
  viewTogglePlacement?: "overlay" | "below";
  className?: string;
  style?: CSSProperties;
}) {
  const bakedFront = resolveMediaUrl(product.mockupUrl);
  const bakedBack = resolveMediaUrl(product.mockupBackUrl);
  const availableViews = listProductViews(product);
  const canShowBack = availableViews.includes("back");
  const canShowFront = availableViews.includes("front");
  const [uncontrolledView, setUncontrolledView] = useState<ProductViewKey>("front");
  const view = frontOnly ? "front" : (viewProp ?? uncontrolledView);
  const setView = (next: ProductViewKey) => {
    if (frontOnly) return;
    onViewChange?.(next);
    if (viewProp == null) setUncontrolledView(next);
  };
  const useHoverSwap = !frontOnly && hoverSwapViews && canShowBack && canShowFront && viewProp == null;

  // Only use the bake that matches the active view — never fall back to the other side.
  const viewBaked = view === "back" ? bakedBack : view === "front" ? bakedFront : "";
  const sharedArtworkUrl = product.inheritArtwork === false ? undefined : artworkUrl;
  const allLayers = resolveProductArtworkLayers(product, sharedArtworkUrl);
  const layers =
    availableViews.length > 1
      ? allLayers.filter((l) => {
          const area = pickPrintArea(product, l.areaKey);
          return printAreaViewKey(product, area) === view;
        })
      : allLayers;
  const overlay =
    layers[0]?.artUrl ||
    // Shared collection artwork is front-only; never overlay it onto non-front views.
    (view !== "front"
      ? ""
      : sharedArtworkUrl
        ? resolveMediaUrl(sharedArtworkUrl)
        : "");
  const printAreaBase = resolveMediaUrl(pickPrintArea(product, layers[0]?.areaKey)?.mockupImageUrl);
  // Never fall back to the opposite garment view — that made "Back" look like Front on the shop.
  const stageBase =
    view === "back"
      ? resolveMediaUrl(product.baseBackImageUrl)
      : view === "left"
        ? resolveMediaUrl(product.baseLeftImageUrl)
        : view === "right"
          ? resolveMediaUrl(product.baseRightImageUrl)
          : resolveMediaUrl(product.baseImageUrl);
  const resolvedMask =
    view === "back"
      ? resolveMediaUrl(product.maskBackImageUrl)
      : view === "left"
        ? resolveMediaUrl(product.maskLeftImageUrl)
        : view === "right"
          ? resolveMediaUrl(product.maskRightImageUrl)
          : resolveMediaUrl(product.maskImageUrl);
  /** Garment image for live colour tinting — mask/stage first, then Shopify primary. */
  const tintMask =
    resolvedMask ||
    stageBase ||
    printAreaBase ||
    (view === "front"
      ? resolveMediaUrl(product.photoUrl) || resolveMediaUrl(product.imageUrls?.[0])
      : undefined);
  const maskStage = tintMask || resolveMediaUrl(designImgUrl(product, layers[0]?.areaKey));
  const base =
    maskStage ||
    resolveMediaUrl(product.photoUrl) ||
    productThumbUrl(product, false) ||
    productThumbUrl(product, true);

  const singleCatalogColor = hasSingleCatalogColor(product);
  const effectiveTintHex = singleCatalogColor ? undefined : tintHex;
  const isDefaultTint = isDefaultMockupTint(effectiveTintHex);
  const useMaskTint = Boolean(!singleCatalogColor && resolvedMask && !isPhotoProductImage(product, resolvedMask));
  const photoCompositeBase =
    stageBase ||
    resolveMediaUrl(product.photoUrl) ||
    resolveMediaUrl(product.imageUrls?.[0]) ||
    (resolvedMask && !useMaskTint ? resolvedMask : "") ||
    base;
  // Keep the saved view visible while checking its alpha. Old shop listings
  // may have both saved images but only a single front placement.
  const tintCandidate = preferBakedMockup && !isDefaultTint ? viewBaked : "";
  const [checked, setChecked] = useState<{ src: string; knockout: boolean }>();
  useEffect(() => {
    if (!tintCandidate) return;
    let cancelled = false;
    canTintSavedMockup(tintCandidate).then((knockout) => {
      if (!cancelled) setChecked({ src: tintCandidate, knockout });
    });
    return () => { cancelled = true; };
  }, [tintCandidate]);
  const knockout = checked?.src === tintCandidate ? checked.knockout : undefined;
  const showBaked = Boolean(viewBaked && preferBakedMockup && (isDefaultTint || knockout !== false));
  const liveTintHex = effectiveTintHex || DEFAULT_MOCKUP_TINT_HEX;
  const showViewToggle = !frontOnly && availableViews.length > 1 && viewProp == null && !hoverSwapViews;
  const embedViewToggle = showViewToggle && viewTogglePlacement !== "below";
  const viewLabel = (v: ProductViewKey) =>
    v === "front" ? "Front" : v === "back" ? "Back" : v === "left" ? "Left" : "Right";

  const viewToggle = showViewToggle ? (
    <div
      className={viewTogglePlacement === "below" ? "dpt-view-segment" : "dpt-view-segment dpt-view-segment--overlay"}
      role="group"
      aria-label="Product view"
    >
      {availableViews.map((v) => (
        <button
          key={v}
          type="button"
          className={`dpt-view-segment-btn${view === v ? " is-active" : ""}`}
          onClick={(e) => {
            e.stopPropagation();
            setView(v);
          }}
          aria-pressed={view === v}
        >
          {viewLabel(v)}
        </button>
      ))}
    </div>
  ) : null;

  const baked = viewBaked || "";
  const inner =
    showBaked ? (
      <div className="img img-mockup" style={{ position: "relative" }}>
        {embedViewToggle ? viewToggle : null}
        <img
          src={baked}
          alt={product.nm}
          loading="lazy"
          style={{
            width: "100%", height: "100%", objectFit: "contain", display: "block",
            backgroundColor: knockout ? effectiveTintHex : undefined,
          }}
        />
      </div>
    ) : !isDefaultTint && tintMask ? (
      // Tint the active view even when it has no print artwork (e.g. blank back).
      <div style={{ position: "relative", width: "100%", height: "100%" }}>
        {embedViewToggle ? viewToggle : null}
        <TintedMockupImage
          product={product}
          layers={layers}
          tintHex={liveTintHex}
          maskUrl={tintMask}
          fallback={
            <MaskArtworkComposite
              product={product}
              mask={tintMask}
              layers={layers}
              tintHex={liveTintHex}
            />
          }
        />
      </div>
    ) : layers.length && useMaskTint && resolvedMask ? (
      <div style={{ position: "relative", width: "100%", height: "100%" }}>
        {embedViewToggle ? viewToggle : null}
        <MaskArtworkComposite
          product={product}
          mask={resolvedMask}
          layers={layers}
          tintHex={liveTintHex}
        />
      </div>
    ) : layers.length && photoCompositeBase ? (
      <div style={{ position: "relative", width: "100%", height: "100%" }}>
        {embedViewToggle ? viewToggle : null}
        <LiveArtworkComposite product={product} base={photoCompositeBase} layers={layers} />
      </div>
    ) : layers.length && maskStage ? (
      <div style={{ position: "relative", width: "100%", height: "100%" }}>
        {embedViewToggle ? viewToggle : null}
        <LiveArtworkComposite product={product} base={maskStage} layers={layers} />
      </div>
    ) : overlay && useMaskTint && resolvedMask ? (
      <div style={{ position: "relative", width: "100%", height: "100%" }}>
        {embedViewToggle ? viewToggle : null}
        <MaskArtworkComposite
          product={product}
          mask={resolvedMask}
          layers={[
            {
              areaKey: layers[0]?.areaKey || "area_1",
              artUrl: overlay,
              placement: product.placement ?? defaultPlacement(product),
            },
          ]}
          tintHex={liveTintHex}
        />
      </div>
    ) : overlay && photoCompositeBase ? (
      <div style={{ position: "relative", width: "100%", height: "100%" }}>
        {embedViewToggle ? viewToggle : null}
        <LiveArtworkComposite
          product={product}
          base={photoCompositeBase}
          layers={[
            {
              areaKey: layers[0]?.areaKey || "area_1",
              artUrl: overlay,
              placement: product.placement ?? defaultPlacement(product),
            },
          ]}
        />
      </div>
    ) : baked ? (
      <div className="img img-mockup" style={{ position: "relative" }}>
        {embedViewToggle ? viewToggle : null}
        <img
          src={baked}
          alt={product.nm}
          loading="lazy"
          style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
        />
      </div>
    ) : (
      <div className={`img${base ? " img-mockup" : ""}`} style={{ position: "relative" }}>
        {embedViewToggle ? viewToggle : null}
        {base ? (
          <img
            src={base}
            alt={product.nm}
            loading="lazy"
            style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
          />
        ) : (
          <div
            className="sm-skeleton-img"
            aria-hidden="true"
            style={{ width: "100%", height: "100%" }}
          />
        )}
      </div>
    );

  if (!className && !style && !useHoverSwap && viewTogglePlacement !== "below") return inner;

  if (viewTogglePlacement === "below" && showViewToggle) {
    return (
      <div
        className={className ? `dpt-stack ${className}` : "dpt-stack"}
        style={style}
      >
        <div className="dpt-stack-image">{inner}</div>
        {viewToggle}
      </div>
    );
  }

  if (viewTogglePlacement === "below") {
    return (
      <div
        className={className ? `dpt-stack ${className}` : "dpt-stack"}
        style={style}
      >
        <div className="dpt-stack-image">{inner}</div>
      </div>
    );
  }

  return (
    <div
      className={className}
      style={{
        position: "relative",
        width: "100%",
        ...(className === "sf-pdp-thumb" ? {} : { height: "100%" }),
        ...style,
      }}
      onMouseEnter={useHoverSwap ? () => setUncontrolledView("back") : undefined}
      onMouseLeave={useHoverSwap ? () => setUncontrolledView("front") : undefined}
    >
      {inner}
    </div>
  );
}

/** Map storefront product rows onto the shared mockup thumbnail shape. */
export function storeProductAsUi(p: {
  _id?: string;
  catalogProductId?: string;
  name: string;
  brand?: string;
  group?: string;
  maskImageUrl?: string;
  baseImageUrl?: string;
  maskBackImageUrl?: string;
  baseBackImageUrl?: string;
  maskLeftImageUrl?: string;
  baseLeftImageUrl?: string;
  maskRightImageUrl?: string;
  baseRightImageUrl?: string;
  mockupUrl?: string;
  mockupBackUrl?: string;
  placement?: UiProduct["placement"];
  placements?: Array<
    NonNullable<UiProduct["placement"]> & { key: string; artworkUrl?: string }
  >;
  printAreas?: UiProduct["printAreas"];
  physicalDimensions?: UiProduct["physicalDimensions"];
  dpi?: UiProduct["dpi"];
  primaryImageUrl?: string;
  imageUrls?: string[];
  variants?: UiProduct["variants"];
  colors?: UiProduct["colors"];
}): UiProduct {
  const catalogId =
    p.catalogProductId || (p._id?.includes(":") ? p._id.split(":").pop() : p._id) || undefined;
  const photo = resolveMediaUrl(p.primaryImageUrl) || resolveMediaUrl(p.imageUrls?.[0]) || "";
  const mask = resolveMediaUrl(p.maskImageUrl);
  const base = resolveMediaUrl(p.baseImageUrl);

  const areaPlacements: NonNullable<UiProduct["areaPlacements"]> = {};
  if (Array.isArray(p.placements)) {
    for (const row of p.placements) {
      if (!row?.key) continue;
      const art = row.artworkUrl ? resolveMediaUrl(row.artworkUrl) || row.artworkUrl : "";
      areaPlacements[row.key] = {
        xPct: row.xPct,
        yPct: row.yPct,
        wPct: row.wPct,
        rot: row.rot,
        ...(Number.isFinite(row.printCxPct) ? { printCxPct: row.printCxPct } : {}),
        ...(Number.isFinite(row.printCyPct) ? { printCyPct: row.printCyPct } : {}),
        ...(Number.isFinite(row.printWPct) ? { printWPct: row.printWPct } : {}),
        ...(art ? { artworkUrl: art } : {}),
      };
    }
  }
  if (!Object.keys(areaPlacements).length && p.placement) {
    areaPlacements.area_1 = { ...p.placement };
  }

  return {
    id: catalogId,
    g: p.group || "tee",
    brand: p.brand || "",
    nm: p.name,
    price: "",
    sw: 4,
    variants: p.variants,
    colors: p.colors,
    maskImageUrl: mask,
    baseImageUrl: base,
    maskBackImageUrl: resolveMediaUrl(p.maskBackImageUrl),
    baseBackImageUrl: resolveMediaUrl(p.baseBackImageUrl),
    maskLeftImageUrl: resolveMediaUrl(p.maskLeftImageUrl),
    baseLeftImageUrl: resolveMediaUrl(p.baseLeftImageUrl),
    maskRightImageUrl: resolveMediaUrl(p.maskRightImageUrl),
    baseRightImageUrl: resolveMediaUrl(p.baseRightImageUrl),
    imgUrl: mask || base,
    photoUrl: photo,
    mockupUrl: p.mockupUrl,
    mockupBackUrl: p.mockupBackUrl,
    placement: p.placement,
    areaPlacements: Object.keys(areaPlacements).length ? areaPlacements : undefined,
    printAreas: p.printAreas,
    physicalDimensions: p.physicalDimensions,
    dpi: p.dpi,
  };
}
