import { CardGallery } from "./CardGallery";
import { useState } from "react";
import { Package } from "lucide-react";
import { resolveMediaUrl } from "@/lib/mediaUrl";
import { buildKitPreviewFromPlatform, KitPreviewDialog, type KitPreviewData } from "@/features/kits/KitPreviewDialog";
import { useCatalogKits, type UiProduct } from "../model";

export function CatalogKitStrip({ products }: { products: UiProduct[] }) {
  const { data, isLoading, isError } = useCatalogKits();
  const [preview, setPreview] = useState<KitPreviewData | null>(null);
  const kits = data?.slice(0, 12) ?? [];
  if (!kits.length) {
    return <section className="sm-cat-section sm-drinkware-strip sm-kits-strip">
      <div className="sm-best-collections__inner">
        <h2 className="sm-sale-carousel__title">Kits</h2>
        <p role="status">{isLoading ? "Loading kits..." : isError ? "Could not load kits." : "No kits available."}</p>
      </div>
    </section>;
  }
  return (
    <>
      <section className="sm-cat-section sm-drinkware-strip sm-kits-strip" aria-labelledby="sm-kits-strip-title">
        <div className="sm-best-collections__inner">
          <h2 id="sm-kits-strip-title" className="sm-sale-carousel__title">
            Kits
          </h2>
          <div className="sm-sale-carousel__wrap">
            <button
              type="button"
              className="sm-sale-carousel__arrow sm-sale-carousel__arrow--prev"
              aria-label="Previous kits"
              onClick={(e) => {
                const track = e.currentTarget.parentElement?.querySelector(".sm-drinkware-strip__grid");
                track?.scrollBy({ left: -420, behavior: "smooth" });
              }}
            >
              ‹
            </button>
            <div className="sm-drinkware-strip__grid" role="list">
              {kits.map(kit => {
                const image = resolveMediaUrl(kit.heroImage || kit.imageUrls?.[0]);
                const price = Number(kit.approxValueInr);
                return (
                  <div key={kit._id} role="listitem">
                    <button type="button" className="sm-sale-carousel__card"
                      onClick={() => setPreview(buildKitPreviewFromPlatform(kit, products, image))}>
                      <div className="sm-sale-carousel__media">
                        <CardGallery item={{ photoUrl: image, imageUrls: kit.imageUrls }} />
                        <span className="sm-sale-carousel__cart" aria-hidden="true"><Package size={16} /></span>
                      </div>
                      <div className="sm-sale-carousel__meta">
                        <span className="sm-sale-carousel__name">{kit.name}</span>
                        {price > 0 && <span className="sm-sale-carousel__price">Approx. &#8377;{Math.round(price).toLocaleString("en-IN")}</span>}
                      </div>
                    </button>
                  </div>
                );
              })}
            </div>
            <button
              type="button"
              className="sm-sale-carousel__arrow sm-sale-carousel__arrow--next"
              aria-label="Next kits"
              onClick={(e) => {
                const track = e.currentTarget.parentElement?.querySelector(".sm-drinkware-strip__grid");
                track?.scrollBy({ left: 420, behavior: "smooth" });
              }}
            >
              ›
            </button>
          </div>
        </div>
      </section>
      {preview && <KitPreviewDialog open data={preview} onOpenChange={open => { if (!open) setPreview(null); }} />}
    </>
  );
}
