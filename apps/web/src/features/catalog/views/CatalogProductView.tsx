import { CardStock } from "./CardStock";
import { Link, useLocation } from "react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState, useRef } from "react";
import { useCatalogProductHead } from "@/seo/useCatalogProductHead";
import { LoadingState } from "@/components/LoadingState";
import type { CatalogProductVm } from "../controllers/useCatalogProductController";
import { catalogHomePath } from "../catalogPaths";
import { ProductDetail } from "./ProductDetail";
import { CatalogPrice } from "./CatalogPrice";
import { CardGallery } from "./CardGallery";
import "./catalog-product-detail.css";

/** Catalog product detail page: loading/error/not-found states + product detail. */
export function CatalogProductView(vm: CatalogProductVm) {
  const historyKey = "sm.catalog.recent";
  const [recent, setRecent] = useState<string[]>([]);
  const id = vm.product?.id;
  useEffect(() => {
    if (!id) return;
    try {
      const data = JSON.parse(localStorage.getItem(historyKey) || "[]");
      const ids = Array.isArray(data) ? data.filter(x => typeof x === "string" && x !== id).slice(0, 10) : [];
      setRecent(ids);
      localStorage.setItem(historyKey, JSON.stringify([id, ...ids]));
    } catch { setRecent([]); }
  }, [id]);
  const location = useLocation();
  const { pathname } = location;
  const catalogHome = catalogHomePath(pathname);
  const catalogProduct = /^\/(?:apps|app)\/catalog\/(?!category(?:\/|$))[^/]+/.test(pathname);
  const headMode = pathname.startsWith("/apps/catalog/") && catalogProduct
    ? "public"
    : catalogProduct
      ? "title"
      : "off";
  useCatalogProductHead(
    vm.product?.id && vm.product.nm
      ? {
          id: vm.product.id,
          name: vm.product.nm,
          description: vm.product.description,
          brand: vm.product.brand,
          category: vm.product.category,
          image: vm.product.photoUrl || vm.product.imageUrls?.[0] || "",
        }
      : null,
    headMode,
  );
  const backTarget =
    typeof location.state === "object" &&
    location.state &&
    "fromCatalog" in location.state &&
    typeof location.state.fromCatalog === "string"
      ? location.state.fromCatalog
      : `${catalogHome}/category/all-products`;

  if (vm.isLoading) {
    return <LoadingState message="Loading product…" fullScreen={false} />;
  }

  if (vm.errorMessage) {
    return (
      <div className="card" style={{ padding: 16, color: "var(--danger)" }}>
        {vm.errorMessage}
      </div>
    );
  }

  if (!vm.product) {
    return (
      <div className="card empty" style={{ padding: 48 }}>
        <h3>Product not found</h3>
        <p>This product may have been removed from the catalog.</p>
        <Link to={catalogHome} className="btn btn-soft" style={{ marginTop: 14 }}>
          Back to catalog
        </Link>
      </div>
    );
  }

  return (
    <div className="catalog-pdp-page">
      <nav className="pd-path" aria-label="Breadcrumb">
        <Link to={catalogHome}>Home</Link> <ChevronRight size={14}/>
        <Link to={backTarget}>{vm.product.childCategory || vm.product.subcategory || vm.product.category || "Catalog"}</Link>
        <ChevronRight size={14}/> {vm.product.nm}
      </nav>

      <div className="catalog-pdp-card">
        <ProductDetail key={id} product={vm.product} index={vm.index} />
      </div>

      <ProductRecommendations
        key={id}
        items={vm.suggestions}
        loading={vm.catalogLoading}
        catalogHome={catalogHome}
        backTarget={backTarget}
      />
      <ProductRecommendations
        items={recent.flatMap(key => vm.catalogProducts.filter(item => item.id === key))}
        loading={vm.catalogLoading}
        catalogHome={catalogHome}
        backTarget={backTarget}
        clear={() => {
          setRecent([]);
          try { localStorage.setItem(historyKey, JSON.stringify([id])); } catch { /* storage unavailable */ }
        }}
      />
    </div>
  );
}

function ProductRecommendations({
  loading,
  clear,
  items,
  catalogHome,
  backTarget,
}: {
  loading: boolean;
  clear?: () => void;
  items: CatalogProductVm["suggestions"];
  catalogHome: string;
  backTarget: string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const measure = () => setOverflow(track.scrollWidth > track.clientWidth + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    return () => observer.disconnect();
  }, [items.length]);

  const scroll = (direction: number) => {
    const track = trackRef.current;
    if (!track) return;
    const [first, second] = track.children;
    if (!second) return;
    const step = second.getBoundingClientRect().left - first.getBoundingClientRect().left;
    const end = track.scrollWidth - track.clientWidth;
    const left = direction < 0 && track.scrollLeft <= 1 ? end
      : direction > 0 && track.scrollLeft >= end - 1 ? 0
      : track.scrollLeft + direction * step;
    track.scrollTo({ left, behavior: "smooth" });
  };

  return (
    <section className="catalog-pdp-recs" aria-label={clear ? "Recently viewed products" : "You May Also Like"}>
      <div className="catalog-pdp-recs__inner">
        <div className="catalog-pdp-recs__head">
          <h2>{clear ? "Recently viewed products" : "You May Also Like"}</h2>
        </div>
        {clear && items.length > 0 && <button className="pd-clear" onClick={clear}>Clear history</button>}
        {!items.length && (
          <p style={{ textAlign: "center" }}>
            {loading ? "Loading products..." : clear
              ? "Other products you view will appear here."
              : <Link to={catalogHome + "/category/all-products"}>Browse all products</Link>}
          </p>
        )}
        <div className="pd-carousel">
          <div className="catalog-pdp-recs__track" ref={trackRef}>
            {items.map(item => {
              return (
                <Link key={item.id} className="pd-tile" to={catalogHome + "/" + item.id}
                  state={{ fromCatalog: backTarget }} aria-label={"View " + item.nm}>
                  <CardGallery item={item} />
                  <strong>{item.nm}</strong>
                  <CatalogPrice size="detail" price={item.price} basePriceInr={item.basePriceInr} />
                  <CardStock product={item} />
                </Link>
              );
            })}
          </div>
          {overflow && <>
            <button type="button" className="pd-arrow pd-prev" aria-label="Scroll left" onClick={() => scroll(-1)}>
              <ChevronLeft />
            </button>
            <button type="button" className="pd-arrow pd-next" aria-label="Scroll right" onClick={() => scroll(1)}>
              <ChevronRight />
            </button>
          </>}
        </div>
      </div>
    </section>
  );
}
