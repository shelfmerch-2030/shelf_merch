import { PrintingAreas } from "./PrintingAreas";
import * as Select from "@radix-ui/react-select";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { ChevronDown, ChevronUp } from "lucide-react";
import { resolveMediaUrl } from "@/lib/mediaUrl";
import type { UiProduct } from "@/services/mappers";
import { productSwatches } from "../types";
import { CatalogPrice } from "./CatalogPrice";
import { ProductInfoTabs } from "./ProductInfoTabs";
import { ProductImageMagnifier } from "./ProductImageMagnifier";

type GalleryItem = { key: string; label: string; url: string };

function defaultColorIndex(swatches: { name: string }[]): number {
  const whiteIdx = swatches.findIndex((c) => c.name.toLowerCase().trim() === "white");
  return whiteIdx >= 0 ? whiteIdx : 0;
}

function distinctSizes(
  variants: UiProduct["variants"],
  colorName?: string,
): string[] {
  if (!variants?.length) return [];
  const seen = new Set<string>();
  const sizes: string[] = [];
  for (const v of variants) {
    const size = v.size?.trim();
    if (!size) continue;
    if (colorName) {
      const vColor = (v.color || "").trim().toLowerCase();
      if (vColor && vColor !== colorName.toLowerCase()) continue;
    }
    if (seen.has(size)) continue;
    seen.add(size);
    sizes.push(size);
  }
  return sizes;
}

/** Dedupe by path so Shopify primary + gallery rows with ?v= params collapse once. */
function galleryUrlKey(url: string): string {
  if (url.startsWith("http://") || url.startsWith("https://")) {
    try {
      const { origin, pathname } = new URL(url);
      return `${origin}${pathname}`;
    } catch {
      return url;
    }
  }
  return url;
}

/** Stage + marketing photos only — never production mask PNGs. */
function catalogGalleryItems(product: UiProduct): GalleryItem[] {
  const items: GalleryItem[] = [];
  const seen = new Set<string>();
  const add = (key: string, label: string, raw?: string) => {
    const url = resolveMediaUrl(raw);
    if (!url) return;
    const norm = galleryUrlKey(url);
    if (seen.has(norm)) return;
    seen.add(norm);
    items.push({ key, label, url });
  };

  add("front", "Front", product.baseImageUrl || product.mockupUrl);
  add("back", "Back", product.baseBackImageUrl || product.mockupBackUrl);
  add("left", "Left", product.baseLeftImageUrl);
  add("right", "Right", product.baseRightImageUrl);

  const marketing = [product.photoUrl, ...(product.imageUrls ?? [])].filter(Boolean);
  let photoIndex = 0;
  for (const raw of marketing) {
    const url = resolveMediaUrl(raw);
    if (!url) continue;
    const norm = galleryUrlKey(url);
    if (seen.has(norm)) continue;
    seen.add(norm);
    items.push({
      key: `photo-${photoIndex}`,
      label: marketing.length > 1 ? `Photo ${photoIndex + 1}` : "Photo",
      url,
    });
    photoIndex += 1;
  }

  if (!items.length) {
    add("fallback", "Photo", product.mockupUrl || product.photoUrl);
  }
  const primary = resolveMediaUrl(product.photoUrl);
  const index = primary ? items.findIndex(item => galleryUrlKey(item.url) === galleryUrlKey(primary)) : -1;
  if (index > 0) items.unshift(...items.splice(index, 1));
  return items;
}

/** Read-only catalog product detail (description / key features / size guide). */
export function ProductDetail({ product }: { product: UiProduct; index: number }) {
  const gallery = useMemo(() => catalogGalleryItems(product), [product]);
  const swatches = useMemo(() => productSwatches(product), [product]);
  const [activeKey, setActiveKey] = useState(gallery[0]?.key || "");
  const [selColor, setSelColor] = useState(() => defaultColorIndex(swatches));
  const [selSize, setSelSize] = useState<string | undefined>();
  const detailsRef = useRef<HTMLDivElement>(null);
  const [activeTab, setActiveTab] = useState<"info" | "features" | "size" | "printing" | null>(
    null,
  );

  useEffect(() => {
    if (!gallery.some((item) => item.key === activeKey)) {
      setActiveKey(gallery[0]?.key || "");
    }
  }, [activeKey, gallery]);

  useEffect(() => {
    if (selColor >= swatches.length) setSelColor(defaultColorIndex(swatches));
  }, [selColor, swatches]);

  const active = gallery.find((item) => item.key === activeKey) || gallery[0];
  const showThumbs = gallery.length > 1;
  const productTitle = product.nm?.trim() || product.brand?.trim() || "Shelf Merch Product";
  const selectedColor = swatches[selColor];
  const sizes = useMemo(
    () => distinctSizes(product.variants, selectedColor?.name),
    [product.variants, selectedColor?.name],
  );
  const allSizes = useMemo(() => distinctSizes(product.variants), [product.variants]);
  const displaySizes = sizes.length ? sizes : allSizes;

  useEffect(() => {
    setSelSize((cur) => {
      if (displaySizes.length === 1) return displaySizes[0];
      if (cur && displaySizes.includes(cur)) return cur;
      return displaySizes[0];
    });
  }, [displaySizes]);

  const [floating, setFloating] = useState(false);
  useEffect(() => {
    const summary = document.querySelector(".catalog-pdp-summary");
    if (!summary || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setFloating(entry.boundingClientRect.bottom < 0));
    observer.observe(summary);
    return () => observer.disconnect();
  }, []);
  const inquiry = (subject: string) => "mailto:support@shelfmerch.com?subject=" +
    encodeURIComponent(subject + " - " + productTitle) + "&body=" +
    encodeURIComponent([productTitle, selectedColor?.name, selSize, window.location.href].filter(Boolean).join("\n"));
  return (
    <div className="catalog-pdp">
      <div className="catalog-pdp-layout">
        <div className="sf-pdp-gallery">
          {showThumbs ? (
            <div className="sf-pdp-thumbs" role="tablist" aria-label="Product views">
              {gallery.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={active?.key === item.key}
                  aria-label={item.label}
                  className={`sf-pdp-thumb-btn${active?.key === item.key ? " sf-pdp-thumb-btn--on" : ""}`}
                  onClick={() => setActiveKey(item.key)}
                >
                  <div className="sf-pdp-thumb-mini">
                    <img
                      src={item.url}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      style={{ width: "100%", height: "100%", objectFit: "contain" }}
                    />
                  </div>
                </button>
              ))}
            </div>
          ) : null}

          <div className="catalog-pdp-main-media">
            {active?.url ? (
              <ProductImageMagnifier
                key={active.url}
                src={active.url}
                alt={`${product.nm} — ${active.label}`}
              />
            ) : (
              <span className="mut3">No image</span>
            )}
          </div>
        </div>

        <div className="catalog-pdp-info">
          <div className="catalog-pdp-summary">
            <h1 className="catalog-pdp-brand">{productTitle}</h1>
            <div className="pd-row"><CatalogPrice
              price={product.price}
              basePriceInr={product.basePriceInr}
              size="detail"
            /><a href={inquiry("Bulk Pricing")}>Bulk Pricing</a></div>
            <Link className="pd-design" to={"/app/swag/new?product=" + encodeURIComponent(product.id || "")}>Start Designing</Link>
            <p>{!!product.basePriceInr && "Tax included. "}Shipping costs depend on destination.</p>
            <a className="pd-stock" href={inquiry("Check availability")}>Check availability</a>
          </div>

          {swatches.length > 0 ? (
            <div className="catalog-pdp-colors">
              <div className="catalog-pdp-colour-label">
                Colour
              </div>
              <div className="pd-options" role="group" aria-label="Colour variants">
                {swatches.map((swatch, i) => (
                  <button
                    key={swatch.name}
                    type="button"

                    title={swatch.name}
                    aria-label={swatch.name}
                    aria-pressed={selColor === i}
                    onClick={() => setSelColor(i)}
                  >{swatch.name}</button>
                ))}
              </div>
            </div>
          ) : null}

          {displaySizes.length > 0 ? (
            <div className="catalog-pdp-sizes">
              <div className="catalog-pdp-size-head">
                <span>Size{selSize ? `: ${selSize}` : ""}</span>
                {product.sizeGuide?.trim() ? (
                  <button type="button" onClick={() => {
                    setActiveTab("size");
                    detailsRef.current?.scrollIntoView({ block: "start" });
                  }}>
                    Size Guide
                  </button>
                ) : null}
              </div>
              <div className="pd-options">
                {displaySizes.map((size) => (
                  <button
                    key={size}
                    type="button"
                    aria-pressed={selSize === size}
                    onClick={() => setSelSize(size)}
                  >
                    {size}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {swatches.length === 0 && displaySizes.length === 0 ? (
            <p className="muted" style={{ fontSize: 14, margin: 0 }}>
              No variants for this product
            </p>
          ) : null}

        </div>
      </div>
      <div ref={detailsRef} className="pd-details">
        <ProductInfoTabs product={product} variant="catalog" openSection={activeTab} onOpenSectionChange={setActiveTab} />
      </div>
      <PrintingAreas product={product} />
      {floating && <>
        <div className="pd-bar">
          <div><strong>{productTitle}</strong><CatalogPrice size="detail" price={product.price} basePriceInr={product.basePriceInr}/></div>
          {!!swatches.length && <VariantMenu label="Colour" options={swatches.map(c => c.name)}
            value={selectedColor?.name} onChange={name => setSelColor(swatches.findIndex(c => c.name === name))} />}
          {!!displaySizes.length && <VariantMenu label="Size" options={displaySizes}
            value={selSize || displaySizes[0]} onChange={setSelSize} />}
        </div>
        <button className="pd-up" aria-label="Back to top" onClick={e => e.currentTarget.closest(".catalog-pdp-page")?.scrollIntoView({behavior:"smooth"})}><ChevronUp/></button>
      </>}
    </div>
  );
}

function VariantMenu({ label, options, value, onChange }: {
  label: "Colour" | "Size";
  options: string[];
  value?: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select.Root value={value} onValueChange={onChange}>
      <Select.Trigger className="pd-trigger" aria-label={label}>
        <Select.Value />
        <Select.Icon asChild><ChevronDown size={18} strokeWidth={1.25} /></Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content className="pd-menu" position="popper" side="top" collisionPadding={8}>
          <Select.Viewport>
            {options.map(option => (
              <Select.Item className="pd-option" key={option} value={option}>
                <Select.ItemText>{option}</Select.ItemText>
              </Select.Item>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}
