import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, Link } from "react-router";
import { ArrowRight, ArrowUpRight, CirclePlay, Globe2, Package, Tag } from "lucide-react";
import { ALL_PRODUCTS } from "../types";
import type { CatalogVm } from "../controllers/useCatalogController";
import { ProductCard } from "./ProductCard";
import { FeaturedCatalogProducts } from "./FeaturedCatalogProducts";
import { CategoryCarousel, type CategoryTile } from "./CategoryCarousel";
import { CatalogMarketingFooter } from "./CatalogMarketingFooter";
import { catalogHomePath } from "../catalogPaths";
import { buildCatalogOverviewTiles } from "./catalog-navigation";
import { TRUST_LOGOS } from "../../../components/landing/TrustBar";
import "./catalog-view.css";
import "./catalog-hero-showcase.css";
import apparelImg from "../../../../assets/catalog/apparel-shelfmerch.png";
import overviewCorporateGiftsImg from "../../../../assets/catalog-overview/corporate-gifts.png";
import premiumUnbrandedMerchBannerImg from "../../../../assets/catalog-overview/premium-unbranded-merch-banner.png";
import overviewSustainableImg from "../../../../assets/catalog-overview/sustainability-new.png";
import overviewBuiltForImpactImg from "../../../../assets/catalog-overview/bag-generated.png";
import overviewGlobalReachImg from "../../../../assets/catalog-overview/global-reach.png";
import informaticaLogoImg from "../../../../assets/catalog-brands/informatica.svg";
import styleDrinkwareImg from "../../../../assets/catalog-style-spotlight/drinkware.png";
import styleToteImg from "../../../../assets/catalog-style-spotlight/tote.png";
import styleNotebookImg from "../../../../assets/catalog-style-spotlight/notebook.png";
import styleKitsImg from "../../../../assets/catalog-style-spotlight/kits.png";
import styleGiveawaysImg from "../../../../assets/catalog-style-spotlight/giveaways.png";
import styleSocksImg from "../../../../assets/catalog-style-spotlight/socks.png";
import dtfImg from "../../../../assets/catalog-print-methods/dtf.png";
import sublimationImg from "../../../../assets/catalog-print-methods/sublimation.png";
import laserEngravingImg from "../../../../assets/catalog-print-methods/laser-engraving.png";
import uvDtfStickerImg from "../../../../assets/catalog-print-methods/uv-dtf-sticker.png";
import worldDotsImg from "../../../../assets/catalog/world-dots.svg";
import australiaGourmetHamperImg from "../../../../assets/catalog/worldwide/australia-gourmet-hamper.jpg";
import mexicoCoffeeChocolateImg from "../../../../assets/catalog/worldwide/mexico-coffee-chocolate.jpg";
import canadaMapleTreatsImg from "../../../../assets/catalog/worldwide/canada-maple-treats.jpg";
import japanTeaSweetsImg from "../../../../assets/catalog/worldwide/japan-tea-sweets.jpg";
import singaporeGiftHamperImg from "../../../../assets/catalog/worldwide/singapore-gift-hamper.jpg";
import austriaConfectioneryImg from "../../../../assets/catalog/worldwide/austria-confectionery.jpg";
import brandsBannerImg from "../../../../assets/catalog/one-platform-brands-banner.jpg";
import impactPeopleImg from "../../../../assets/catalog/impact-people.jpg";
import priyaSharmaImg from "../../../../assets/catalog/priya-sharma-avatar.jpg";

const STYLE_SPOTLIGHT_TSHIRT = "/images/catalog/style-spotlight/tshirt.png";
const STYLE_SPOTLIGHT_NOTEBOOK = "/images/catalog/style-spotlight/notebook.png";
const STYLE_SPOTLIGHT_BOTTLE = "/images/catalog/style-spotlight/bottle.png";

const STYLE_SPOTLIGHT_WORDS = [
  { label: "Style", className: "sm-style-spotlight__copy--style" },
  { label: "Fit", className: "sm-style-spotlight__copy--fit" },
  { label: "Occasion", className: "sm-style-spotlight__copy--occasion" },
];

/** Spotlight collage: Apparel as category, other roots expand to subcategories. */
// function buildSpotlightTiles(
//   nodes: readonly CatalogCategoryNode[],
//   products: readonly UiProduct[],
// ): CategoryTile[] {
//   return buildStyleTaxonomyTiles(nodes).map((tile) => ({
//     label: tile.label,
//     category: tile.browseKey,
//     imageAlt: tile.label,
//     image: pickStyleTileImage(products, tile.browseKey, apparelImg, nodes),
//   }));
// }

const PRINT_TYPES = [
  {
    label: "DTF",
    description: "Full-color transfers on cotton and blends, with a soft hand-feel.",
    image: dtfImg,
    imageAlt: "DTF print transfer on apparel",
  },
  {
    label: "Sublimation",
    description: "Vibrant, all-over prints that dye into polyester and coated surfaces.",
    image: sublimationImg,
    imageAlt: "Sublimation printed bottle and mug",
  },
  {
    label: "Laser Engraving",
    description: "Permanent marks on metal, wood, and hard goods. No ink, no fade.",
    image: laserEngravingImg,
    imageAlt: "Laser engraving on wood and metal products",
  },
  {
    label: "UV DTF sticker",
    description: "Durable, high-detail stickers for bottles, tech, and hard surfaces.",
    image: uvDtfStickerImg,
    imageAlt: "UV DTF sticker application on bottle",
  },
] as const;

const INDUSTRY_CATEGORIES: CategoryTile[] = [
  {
    label: "Healthcare",
    image: "/images/landing/categories/wellness.png",
    imageAlt: "Healthcare merch",
  },
  {
    label: "Education",
    image: "/images/shops/products/jersey.jpg",
    imageAlt: "Campus apparel",
  },
  {
    label: "Food & Beverages",
    image: "/images/shops/products/bottle.jpg",
    imageAlt: "Food and beverage merch",
  },
  {
    label: "IT & Technology",
    image: "/images/shops/products/sleeve.jpg",
    imageAlt: "Tech accessories",
    category: "Technology",
  },
  {
    label: "Construction",
    image: "/images/shops/products/jacket.jpg",
    imageAlt: "Workwear merch",
    category: "Apparel",
  },
  {
    label: "Health & Wellness",
    image: "/images/landing/categories/luxury.png",
    imageAlt: "Wellness products",
  },
  {
    label: "Sales & Marketing",
    image: "/images/landing/catalog/bags-travel.png",
    imageAlt: "Sales team merch",
    category: "Bags",
  },
  {
    label: "Events",
    image: "/images/landing/categories/experiences.png",
    imageAlt: "Event merch",
  },
];

const GLOBAL_DESTINATIONS = [
  { country: "Australia", flag: "au", image: australiaGourmetHamperImg },
  { country: "Mexico", flag: "mx", image: mexicoCoffeeChocolateImg },
  { country: "Canada", flag: "ca", image: canadaMapleTreatsImg },
  { country: "Japan", flag: "jp", image: japanTeaSweetsImg },
  { country: "Singapore", flag: "sg", image: singaporeGiftHamperImg },
  { country: "Austria", flag: "at", image: austriaConfectioneryImg },
] as const;

const IMPACT_POINTS = [
  {
    title: "Curated for Every Occasion",
    body: "Explore useful merchandise and ready-to-send kits for onboarding, events, recognition, and celebrations.",
    tone: "green",
    area: "carbon",
  },
  {
    title: "Made for Your Brand",
    body: "Add your logo, colors, and artwork to create merchandise that feels unmistakably yours.",
    tone: "pink",
    area: "packaging",
  },
  {
    title: "Flexible Ways to Order",
    body: "Choose individual products, build custom kits, or send gifts to one recipient or an entire team.",
    tone: "yellow",
    area: "underserved",
  },
  {
    title: "Delivery You Can Count On",
    body: "Manage recipients and shipments in one place, with clear updates from checkout through delivery.",
    tone: "blue",
    area: "wasted",
  },
] as const;

function ImpactPointIcon({ tone }: { tone: (typeof IMPACT_POINTS)[number]["tone"] }) {
  if (tone === "green") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path
          fill="currentColor"
          d="M3.5 20.5V10.2L12 4.2l8.5 6v10.3h-17zm2.1-1.8h2.6v-2.5H5.6v2.5zm0-4h2.6v-2.5H5.6V14.7zm4.5 4h2.8v-2.5h-2.8v2.5zm0-4h2.8v-2.5h-2.8V14.7zm4.6 4h2.7v-2.5h-2.7v2.5zm0-4h2.7v-2.5h-2.7V14.7z"
        />
      </svg>
    );
  }
  if (tone === "pink") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path
          fill="currentColor"
          d="M13.1 2.6c2.2.7 3.5 2.8 3.2 5-1.5-.7-2.8-1.8-3.4-3.2-.1 1.7.7 3.1 2.1 3.9-1.5 1.3-3.5 1.6-5.2.7 1.1-.8 1.6-1.9 1.4-3.2-1.3.7-2.4 1.6-3 2.8.2-2.6 1.8-4.6 4.2-5.4-.6-1-.4-1.5.7-1.6z"
        />
        <path
          fill="currentColor"
          d="M8.2 12.4c.3-1.1 1.4-1.6 2.3-1 .3-1 1.4-1.4 2.3-.7.4-.8 1.4-1 2.2-.3.5-.5 1.4-.3 1.7.4.3.9.1 2-.4 2.8-.9 1.6-2.5 4-5.1 4.4-2.8.5-4.9-.9-5.4-3.3-.2-.9 0-1.6.2-2.3.3-.2.7-.1.9.2.2-.9 1.1-1.3 1.8-.8z"
        />
      </svg>
    );
  }
  if (tone === "yellow") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path
          fill="currentColor"
          d="M8.2 5.1 3.6 8.1l2.3 3.6 2.1-1.4v9.2h7.9V10.3l2.2 1.4 2.3-3.6-4.6-3c-.9 1.5-2.4 2.3-4 2.3s-3.1-.8-4-2.3z"
        />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
        d="M8.2 5.1 3.6 8.1l2.3 3.6 2.1-1.4v9.2h7.9V10.3l2.2 1.4 2.3-3.6-4.6-3c-.9 1.5-2.4 2.3-4 2.3s-3.1-.8-4-2.3z"
      />
    </svg>
  );
}

function ReferenceCatalogContent({
  categories,
  onSelect,
  onSelectProduct,
  onViewAllCategories,
  catalog,
}: {
  categories: readonly CategoryTile[];
  onSelect: (category?: string) => void;
  onSelectProduct: (productId: string) => void;
  onViewAllCategories: () => void;
  catalog: Pick<CatalogVm, "stylePreviewProducts" | "stylePreviewLoading" | "stylePreviewError">;
}) {
  const [glanceTab, setGlanceTab] = useState<"bags" | "stationery" | "travel">("travel");
  return (
    <div className="sm-ref-catalog">
      <section className="sm-cat-section sm-best-collections" aria-labelledby="sm-cat-style-title">
        <div className="sm-best-collections__inner">
          <h2 id="sm-cat-style-title" className="sm-best-collections__title">
            Best Collections
          </h2>
          <div className="sm-best-collections__grid" role="list">
            {categories
              .filter((item) => !["Coffee", "Snacks", "Chocolates"].includes(item.label))
              .slice(0, 10)
              .map((item) => (
                <button
                  key={item.label}
                  type="button"
                  role="listitem"
                  className="sm-best-collections__item"
                  onClick={() => onSelect(item.category ?? ALL_PRODUCTS)}
                >
                  <span className="sm-best-collections__thumb">
                    <img src={item.image} alt={item.label} loading="lazy" />
                  </span>
                  <span className="sm-best-collections__label">{item.label}</span>
                </button>
              ))}
          </div>
        </div>
      </section>


      <section className="sm-cat-section sm-sale-carousel" aria-labelledby="sm-sale-carousel-title">
        <div className="sm-best-collections__inner">
          <h2 id="sm-sale-carousel-title" className="sm-sale-carousel__title">
            What&apos;s On Sale?
          </h2>
          <div className="sm-sale-carousel__wrap">
            <button
              type="button"
              className="sm-sale-carousel__arrow sm-sale-carousel__arrow--prev"
              aria-label="Previous products"
              onClick={(e) => {
                const track = e.currentTarget.parentElement?.querySelector(".sm-sale-carousel__grid");
                track?.scrollBy({ left: -420, behavior: "smooth" });
              }}
            >
              ‹
            </button>
            <div className="sm-sale-carousel__grid" role="list">
              {(() => {
                const allProducts = catalog.stylePreviewProducts ?? [];
                const apparel = allProducts.filter(
                  (p) => p.category?.toLowerCase() === "apparel",
                );
                const saleProducts = (apparel.length ? apparel : allProducts).slice(0, 12);
                const items = saleProducts.length
                  ? saleProducts.map((product) => ({
                      key: product.id || product.nm,
                      productId: product.id,
                      brand: product.brand || "Shelf Merch",
                      name: product.nm,
                      image: product.photoUrl || product.imageUrls?.[0] || product.imgUrl,
                      hoverImage: product.imageUrls?.[1] || null,
                      price: product.price || (typeof product.basePriceInr === "number" ? `₹ ${product.basePriceInr.toFixed(2)}` : null),
                      category: product.category ?? "Apparel",
                    }))
                  : categories
                      .filter((item) => !["All Products", "Coffee", "Snacks", "Chocolates"].includes(item.label))
                      .slice(0, 6)
                      .map((item) => ({
                        key: item.label,
                        productId: undefined,
                        brand: "Shelf Merch",
                        name: item.label,
                        image: item.image,
                        hoverImage: null,
                        price: null,
                        category: item.category ?? ALL_PRODUCTS,
                      }));
                return items.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    role="listitem"
                    className="sm-sale-carousel__card"
                    onClick={() => (item.productId ? onSelectProduct(item.productId) : onSelect(item.category))}
                  >
                    <div className="sm-sale-carousel__media">
                      {item.image ? (
                        <img className="sm-sale-carousel__img-main" src={item.image} alt={item.name} loading="lazy" />
                      ) : null}
                      {item.hoverImage ? (
                        <img className="sm-sale-carousel__img-hover" src={item.hoverImage} alt="" aria-hidden="true" loading="lazy" />
                      ) : null}
                      <span className="sm-sale-carousel__cart" aria-hidden="true">
                        <Package size={16} />
                      </span>
                    </div>
                    <div className="sm-sale-carousel__meta">
                      <span className="sm-sale-carousel__brand">{item.brand}</span>
                      <span className="sm-sale-carousel__name">{item.name}</span>
                      {item.price ? (
                        <span className="sm-sale-carousel__price">{item.price}</span>
                      ) : null}
                      <span className="sm-sale-carousel__stock">
                        <i aria-hidden="true" /> In stock
                      </span>
                    </div>
                  </button>
                ));
              })()}
            </div>
            <button
              type="button"
              className="sm-sale-carousel__arrow sm-sale-carousel__arrow--next"
              aria-label="Next products"
              onClick={(e) => {
                const track = e.currentTarget.parentElement?.querySelector(".sm-sale-carousel__grid");
                track?.scrollBy({ left: 420, behavior: "smooth" });
              }}
            >
              ›
            </button>
          </div>
        </div>
      </section>

      <section className="sm-cat-section sm-special-promos" aria-labelledby="sm-special-promos-title">
        <div className="sm-best-collections__inner">
          <h2 id="sm-special-promos-title" className="sm-sale-carousel__title">
            Special Promotions!
          </h2>
          <div className="sm-special-promos__grid">
            <button
              type="button"
              className="sm-special-promos__card sm-special-promos__card--hero"
              onClick={() => onSelect("Apparel")}
            >
              <img src="/images/catalog/promo-apparel-tees.jpg" alt="Custom branded corporate t-shirts" loading="lazy" />
              <span className="sm-special-promos__tag">APPAREL</span>
            </button>
            <button
              type="button"
              className="sm-special-promos__card sm-special-promos__card--wide"
              onClick={() => onSelect("Drinkware")}
            >
              <img src="/images/catalog/promo-drinkware-mugs.jpg" alt="Custom branded corporate coffee mugs" loading="lazy" />
              <span className="sm-special-promos__tag">MUGS</span>
            </button>
            <button
              type="button"
              className="sm-special-promos__card"
              onClick={() => onSelect("Drinkware")}
            >
              <img src="/images/catalog/promo-drinkware-bottles.jpg" alt="Custom branded insulated water bottles" loading="lazy" />
              <span className="sm-special-promos__tag">BOTTLES</span>
            </button>
            <button
              type="button"
              className="sm-special-promos__card"
              onClick={() => onSelect("Electronics & Gadgets")}
            >
              <img src="/images/catalog/promo-tech-essentials.jpg" alt="Custom branded tech and travel essentials" loading="lazy" />
              <span className="sm-special-promos__tag">ESSENTIALS</span>
            </button>
          </div>
        </div>
      </section>

      <section className="sm-cat-section sm-drinkware-strip" aria-label="Drinkware collection">
        <div className="sm-best-collections__inner">
          <div className="sm-sale-carousel__wrap">
            <button
              type="button"
              className="sm-sale-carousel__arrow sm-sale-carousel__arrow--prev"
              aria-label="Previous drinkware products"
              onClick={(e) => {
                const track = e.currentTarget.parentElement?.querySelector(".sm-drinkware-strip__grid");
                track?.scrollBy({ left: -420, behavior: "smooth" });
              }}
            >
              ‹
            </button>
            <div className="sm-drinkware-strip__grid" role="list">
              {(() => {
                const allProducts = catalog.stylePreviewProducts ?? [];
                const drinkwareRe = /drinkware|bottle|mug|tumbler|sipper|flask/i;
                const drinkware = allProducts.filter(
                  (p) =>
                    drinkwareRe.test(p.category || "") ||
                    drinkwareRe.test(p.subcategory || "") ||
                    drinkwareRe.test(p.nm || "") ||
                    (p.categoryLabels || []).some((l) => drinkwareRe.test(l)),
                );
                const items = (drinkware.length ? drinkware : allProducts).slice(0, 12);
                return items.map((product) => {
                  const img = product.photoUrl || product.imageUrls?.[0] || product.imgUrl;
                  const hoverImg = product.imageUrls?.[1] || null;
                  const price =
                    product.price ||
                    (typeof product.basePriceInr === "number" ? `₹ ${product.basePriceInr.toFixed(2)}` : null);
                  return (
                    <button
                      key={product.id || product.nm}
                      type="button"
                      role="listitem"
                      className="sm-sale-carousel__card"
                      onClick={() => (product.id ? onSelectProduct(product.id) : onSelect(product.category ?? "Drinkware"))}
                    >
                      <div className="sm-sale-carousel__media">
                        {img ? (
                          <img className="sm-sale-carousel__img-main" src={img} alt={product.nm} loading="lazy" />
                        ) : null}
                        {hoverImg ? (
                          <img className="sm-sale-carousel__img-hover" src={hoverImg} alt="" aria-hidden="true" loading="lazy" />
                        ) : null}
                        <span className="sm-sale-carousel__cart" aria-hidden="true">
                          <Package size={16} />
                        </span>
                      </div>
                      <div className="sm-sale-carousel__meta">
                        <span className="sm-sale-carousel__name">{product.nm}</span>
                        {price ? <span className="sm-sale-carousel__price">{price}</span> : null}
                        <span className="sm-sale-carousel__stock">
                          <i aria-hidden="true" /> In stock
                        </span>
                      </div>
                    </button>
                  );
                });
              })()}
            </div>
            <button
              type="button"
              className="sm-sale-carousel__arrow sm-sale-carousel__arrow--next"
              aria-label="Next drinkware products"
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

      <section className="sm-best-collections__inner sm-ref-story-wrap" aria-labelledby="sm-ref-story-title">
        <div className="sm-ref-story">
          <img src={premiumUnbrandedMerchBannerImg} alt="An assortment of premium unbranded desk and travel gifts" />
          <div className="sm-ref-story__shade" />
          <div className="sm-ref-story__copy">
            <p>Premium merch. Stronger connections.</p>
            <h2 id="sm-ref-story-title">
              Give branded merch<br />that people <span>actually love.</span>
            </h2>
            <div>From everyday essentials to premium gift kits, explore a collection that helps you build stronger teams, happier clients, and memorable brands.</div>
            <button type="button" onClick={onViewAllCategories}>
              Explore the catalog <ArrowRight aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>

      <section className="sm-cat-section sm-drinkware-strip" aria-labelledby="sm-kits-strip-title">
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
              {(() => {
                const allProducts = catalog.stylePreviewProducts ?? [];
                const kitsRe = /kit|combo|bundle|gift\s*box|welcome/i;
                const kits = allProducts.filter(
                  (p) =>
                    kitsRe.test(p.category || "") ||
                    kitsRe.test(p.subcategory || "") ||
                    kitsRe.test(p.nm || "") ||
                    (p.categoryLabels || []).some((l) => kitsRe.test(l)),
                );
                const items = (kits.length ? kits : allProducts).slice(0, 12);
                return items.map((product) => {
                  const img = product.photoUrl || product.imageUrls?.[0] || product.imgUrl;
                  const hoverImg = product.imageUrls?.[1] || null;
                  const price =
                    product.price ||
                    (typeof product.basePriceInr === "number" ? `₹ ${product.basePriceInr.toFixed(2)}` : null);
                  return (
                    <button
                      key={product.id || product.nm}
                      type="button"
                      role="listitem"
                      className="sm-sale-carousel__card"
                      onClick={() => onSelect(product.category ?? "Kits")}
                    >
                      <div className="sm-sale-carousel__media">
                        {img ? (
                          <img className="sm-sale-carousel__img-main" src={img} alt={product.nm} loading="lazy" />
                        ) : null}
                        {hoverImg ? (
                          <img className="sm-sale-carousel__img-hover" src={hoverImg} alt="" aria-hidden="true" loading="lazy" />
                        ) : null}
                        <span className="sm-sale-carousel__cart" aria-hidden="true">
                          <Package size={16} />
                        </span>
                      </div>
                      <div className="sm-sale-carousel__meta">
                        <span className="sm-sale-carousel__name">{product.nm}</span>
                        {price ? <span className="sm-sale-carousel__price">{price}</span> : null}
                        <span className="sm-sale-carousel__stock">
                          <i aria-hidden="true" /> In stock
                        </span>
                      </div>
                    </button>
                  );
                });
              })()}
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

      <section className="sm-cat-section sm-offer-banners" aria-labelledby="sm-offer-banners-title">
        <div className="sm-best-collections__inner">
          <h2 id="sm-offer-banners-title" className="sm-sale-carousel__title">
            Hurry, Offer Ends Soon!
          </h2>
          <div className="sm-offer-banners__grid">
            <button
              type="button"
              className="sm-offer-banners__card"
              onClick={() => onSelect("Apparel")}
            >
              <img src="/images/catalog/promo-apparel-tees.jpg" alt="Unisex corporate apparel collection" loading="lazy" />
              <div className="sm-offer-banners__shade" aria-hidden="true" />
              <div className="sm-offer-banners__copy">
                <span className="sm-offer-banners__eyebrow">UNISEX</span>
                <strong className="sm-offer-banners__label">COLLECTION</strong>
              </div>
            </button>
            <button
              type="button"
              className="sm-offer-banners__card"
              onClick={() => onSelect("Kits")}
            >
              <img src="/images/catalog/corporate-gifting-showcase.png" alt="Corporate gifting kits collection" loading="lazy" />
              <div className="sm-offer-banners__shade" aria-hidden="true" />
              <div className="sm-offer-banners__copy">
                <span className="sm-offer-banners__eyebrow">CORPORATE</span>
                <strong className="sm-offer-banners__label">GIFT KITS</strong>
              </div>
            </button>
          </div>
        </div>
      </section>

      <section className="sm-cat-section sm-glance" aria-labelledby="sm-glance-title">
        <div className="sm-best-collections__inner">
          <h2 id="sm-glance-title" className="sm-sale-carousel__title">
            Just a glance...
          </h2>
          <div className="sm-glance__layout">
            <div className="sm-glance__tabs" role="tablist" aria-label="Featured product groups">
              {[
                { id: "travel" as const, label: "Hoodies", image: categories.find((c) => c.label === "Apparel")?.image },
                { id: "bags" as const, label: "Bags & Backpacks", image: categories.find((c) => c.label === "Bags")?.image },
                { id: "stationery" as const, label: "Stationery", image: categories.find((c) => c.label === "Stationery")?.image },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={glanceTab === tab.id}
                  className={`sm-glance__tab${glanceTab === tab.id ? " is-active" : ""}`}
                  onClick={() => setGlanceTab(tab.id)}
                >
                  <span className="sm-glance__tab-thumb">
                    {tab.image ? <img src={tab.image} alt="" aria-hidden="true" /> : null}
                  </span>
                  <span className="sm-glance__tab-label">{tab.label}</span>
                  <span className="sm-glance__tab-chevron" aria-hidden="true">›</span>
                </button>
              ))}
            </div>
            <div className="sm-sale-carousel__wrap sm-glance__carousel">
              <button
                type="button"
                className="sm-sale-carousel__arrow sm-sale-carousel__arrow--prev"
                aria-label="Previous glance products"
                onClick={(e) => {
                  const track = e.currentTarget.parentElement?.querySelector(".sm-glance__grid");
                  track?.scrollBy({ left: -420, behavior: "smooth" });
                }}
              >
                ‹
              </button>
              <div className="sm-glance__grid" role="list">
                {(() => {
                  const all = catalog.stylePreviewProducts ?? [];
                  const filtered =
                    glanceTab === "bags"
                      ? all.filter((p) => /bag|backpack|tote|duffel|sleeve|pouch/i.test(`${p.category || ""} ${p.subcategory || ""} ${p.nm || ""}`))
                      : glanceTab === "stationery"
                        ? all.filter((p) => /stationery|notebook|diary|pen|journal|pad/i.test(`${p.category || ""} ${p.subcategory || ""} ${p.nm || ""}`))
                        : all.filter((p) => /hoodie|sweatshirt|jacket|pullover/i.test(`${p.category || ""} ${p.subcategory || ""} ${p.nm || ""}`));
                  const items = (filtered.length ? filtered : all).slice(0, 10);
                  return items.map((product) => {
                    const img = product.photoUrl || product.imageUrls?.[0] || product.imgUrl;
                    const hoverImg = product.imageUrls?.[1] || null;
                    const price =
                      product.price ||
                      (typeof product.basePriceInr === "number" ? `₹ ${product.basePriceInr.toFixed(2)}` : null);
                    return (
                      <button
                        key={product.id || product.nm}
                        type="button"
                        role="listitem"
                        className="sm-sale-carousel__card"
                        onClick={() => (product.id ? onSelectProduct(product.id) : onSelect(product.category ?? ALL_PRODUCTS))}
                      >
                        <div className="sm-sale-carousel__media">
                          {img ? (
                            <img className="sm-sale-carousel__img-main" src={img} alt={product.nm} loading="lazy" />
                          ) : null}
                          {hoverImg ? (
                            <img className="sm-sale-carousel__img-hover" src={hoverImg} alt="" aria-hidden="true" loading="lazy" />
                          ) : null}
                          <span className="sm-sale-carousel__cart" aria-hidden="true">
                            <Package size={16} />
                          </span>
                        </div>
                        <div className="sm-sale-carousel__meta">
                          <span className="sm-sale-carousel__name">{product.nm}</span>
                          {price ? <span className="sm-sale-carousel__price">{price}</span> : null}
                          <span className="sm-sale-carousel__stock">
                            <i aria-hidden="true" /> In stock
                          </span>
                        </div>
                      </button>
                    );
                  });
                })()}
              </div>
              <button
                type="button"
                className="sm-sale-carousel__arrow sm-sale-carousel__arrow--next"
                aria-label="Next glance products"
                onClick={(e) => {
                  const track = e.currentTarget.parentElement?.querySelector(".sm-glance__grid");
                  track?.scrollBy({ left: 420, behavior: "smooth" });
                }}
              >
                ›
              </button>
            </div>
          </div>
        </div>
      </section>



    </div>
  );
}

function CatalogSkeleton() {
  return (
    <div className="sm-skeleton-grid" aria-busy="true" aria-label="Loading products">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="sm-skeleton-card">
          <div className="sm-skeleton-img" />
          <div className="sm-skeleton-line" />
          <div className="sm-skeleton-line short" />
        </div>
      ))}
    </div>
  );
}

function scrollToProducts() {
  document.getElementById("catalog-products")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function StyleSpotlight({ onSelect }: { onSelect: (category: string) => void }) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const [activeWordIndex, setActiveWordIndex] = useState(0);
  const activeWord = STYLE_SPOTLIGHT_WORDS[activeWordIndex];

  useEffect(() => {
    function updateActiveWord() {
      const section = sectionRef.current;

      if (!section) {
        return;
      }

      const rect = section.getBoundingClientRect();
      const scrollableDistance = Math.max(1, rect.height - window.innerHeight);
      const progress = Math.min(1, Math.max(0, -rect.top / scrollableDistance));
      const nextIndex = Math.min(
        STYLE_SPOTLIGHT_WORDS.length - 1,
        Math.floor(progress * STYLE_SPOTLIGHT_WORDS.length),
      );

      setActiveWordIndex(nextIndex);
    }

    updateActiveWord();
    window.addEventListener("scroll", updateActiveWord, { passive: true });
    window.addEventListener("resize", updateActiveWord);

    return () => {
      window.removeEventListener("scroll", updateActiveWord);
      window.removeEventListener("resize", updateActiveWord);
    };
  }, []);

  return (
    <section ref={sectionRef} className="sm-style-spotlight" aria-labelledby="sm-style-spotlight-title">
      <div className="sm-cat-container sm-style-spotlight__inner">
        <div className="sm-style-spotlight__media">
          <button
            type="button"
            className="sm-style-spotlight__tile sm-style-spotlight__tile--bottle"
            onClick={() => onSelect("Drinkware")}
            aria-label="Browse drinkware"
          >
            <img src={STYLE_SPOTLIGHT_BOTTLE} alt="" />
            <span className="sm-style-spotlight__pill">
              On-demand <span><ArrowRight aria-hidden="true" /></span>
            </span>
          </button>

          <button
            type="button"
            className="sm-style-spotlight__tile sm-style-spotlight__tile--tshirt"
            onClick={() => onSelect("Apparel")}
            aria-label="Browse t-shirts"
          >
            <img src={STYLE_SPOTLIGHT_TSHIRT} alt="" />
            <span className="sm-style-spotlight__pill sm-style-spotlight__pill--bottom">
              Apparel <span><ArrowRight aria-hidden="true" /></span>
            </span>
          </button>

          <button
            type="button"
            className="sm-style-spotlight__tile sm-style-spotlight__tile--sustainable"
            onClick={() => onSelect("Office Supplies")}
            aria-label="Browse sustainable office supplies"
          >
            <img src={STYLE_SPOTLIGHT_NOTEBOOK} alt="" />
            <span className="sm-style-spotlight__pill sm-style-spotlight__pill--bottom">
              Sustainable <span><ArrowRight aria-hidden="true" /></span>
            </span>
          </button>

          <button
            type="button"
            className="sm-style-spotlight__tile sm-style-spotlight__tile--drinkware"
            onClick={() => onSelect("Drinkware")}
            aria-label="Browse orange tumblers"
          >
            <img src={styleDrinkwareImg} alt="" />
            <span className="sm-style-spotlight__pill sm-style-spotlight__pill--bottom">
              Drinkware <span><ArrowRight aria-hidden="true" /></span>
            </span>
          </button>

          <button
            type="button"
            className="sm-style-spotlight__tile sm-style-spotlight__tile--tote"
            onClick={() => onSelect("Bags")}
            aria-label="Browse tote bags"
          >
            <img src={styleToteImg} alt="" />
            <span className="sm-style-spotlight__pill sm-style-spotlight__pill--bottom">
              Carry kits <span><ArrowRight aria-hidden="true" /></span>
            </span>
          </button>

          <button
            type="button"
            className="sm-style-spotlight__tile sm-style-spotlight__tile--kits"
            onClick={() => onSelect("Kits")}
            aria-label="Browse swag kits"
          >
            <img src={styleKitsImg} alt="" />
            <span className="sm-style-spotlight__pill sm-style-spotlight__pill--bottom">
              Swag kits <span><ArrowRight aria-hidden="true" /></span>
            </span>
          </button>

          <button
            type="button"
            className="sm-style-spotlight__tile sm-style-spotlight__tile--notebook"
            onClick={() => onSelect("Office Supplies")}
            aria-label="Browse notebooks"
          >
            <img src={styleNotebookImg} alt="" />
            <span className="sm-style-spotlight__pill sm-style-spotlight__pill--bottom">
              Desk goods <span><ArrowRight aria-hidden="true" /></span>
            </span>
          </button>

          <button
            type="button"
            className="sm-style-spotlight__tile sm-style-spotlight__tile--giveaways"
            onClick={() => onSelect("Accessories")}
            aria-label="Browse event giveaways"
          >
            <img src={styleGiveawaysImg} alt="" />
            <span className="sm-style-spotlight__pill sm-style-spotlight__pill--bottom">
              Event giveaways <span><ArrowRight aria-hidden="true" /></span>
            </span>
          </button>

          <button
            type="button"
            className="sm-style-spotlight__tile sm-style-spotlight__tile--socks"
            onClick={() => onSelect("Apparel")}
            aria-label="Browse sock packs"
          >
            <img src={styleSocksImg} alt="" />
            <span className="sm-style-spotlight__pill sm-style-spotlight__pill--bottom">
              Best under ₹100 <span><ArrowRight aria-hidden="true" /></span>
            </span>
          </button>
        </div>

        <div className={`sm-style-spotlight__copy ${activeWord.className}`}>
          <p className="sm-style-spotlight__kicker">Swag for everyone</p>
          <h2 id="sm-style-spotlight-title">
            Choose your
            <span className="sm-style-spotlight__word">{activeWord.label}</span>
            <span className="sm-style-spotlight__heading-rest">from the biggest swag collection</span>
          </h2>
          <p>
            Let your swag speak volumes with premium products from the world's greatest catalog.
          </p>
          <button type="button" className="sm-style-spotlight__cta" onClick={() => onSelect(ALL_PRODUCTS)}>
            Browse swag
          </button>
        </div>
      </div>
    </section>
  );
}

function CatalogOverviewMosaic({ onSelect }: { onSelect: (category?: string) => void }) {
  return (
    <div className="sm-cat-container">
      <div className="sm-cat-overview">
        <article className="sm-cat-overview__intro">
          <p>
            We lead with sustainability, obsess over quality, curate bold collections, and deliver
            globally so your brand shows up at its best, everywhere.
          </p>
          <button type="button" className="sm-cat-overview__button" onClick={() => onSelect(ALL_PRODUCTS)}>
            About us <ArrowUpRight aria-hidden="true" />
          </button>
        </article>

        <button
          type="button"
          className="sm-cat-overview__card sm-cat-overview__card--wide"
          onClick={() => onSelect("Kits")}
        >
          <img src={overviewCorporateGiftsImg} alt="ShelfMerch corporate gifting products arranged as a branded kit" />
        </button>

        <button
          type="button"
          className="sm-cat-overview__card sm-cat-overview__card--large"
          onClick={() => onSelect("Wellness")}
        >
          <img src={overviewSustainableImg} alt="Sustainability centric candle and packaging" />
        </button>

        <button
          type="button"
          className="sm-cat-overview__card sm-cat-overview__card--medium"
          onClick={() => onSelect("Office Supplies")}
        >
          <img src={overviewBuiltForImpactImg} alt="Built for impact branded tote and pouch collection" />
        </button>

        <button
          type="button"
          className="sm-cat-overview__card sm-cat-overview__card--small"
          onClick={() => onSelect("Drinkware")}
        >
          <img src={overviewGlobalReachImg} alt="ShelfMerch global reach branded delivery box" />
        </button>
      </div>
    </div>
  );
}

function PrintingTypesSection() {
  return (
    <section className="sm-cat-print" aria-labelledby="sm-cat-print-title">
      <div className="sm-cat-container">
        <div className="sm-cat-head">
          <h2 className="sm-cat-title" id="sm-cat-print-title">
            Choose your print. Make it yours.
          </h2>
        </div>
        <div className="sm-cat-print-grid">
          {PRINT_TYPES.map((item) => (
            <article className="sm-cat-print-card" key={item.label}>
              <div className="sm-cat-print-card__media">
                <img src={item.image} alt={item.imageAlt} loading="lazy" />
              </div>
              <div className="sm-cat-print-card__body">
                <h3 className="sm-cat-print-card__title">{item.label}</h3>
                <p className="sm-cat-print-card__copy">{item.description}</p>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

function LovedTeamsSection() {
  return (
    <section className="sm-cat-teams" aria-labelledby="sm-cat-teams-title">
      <div className="sm-cat-container">
        <div className="sm-cat-teams__inner">
          <div className="sm-cat-teams__copy">
            <p>Trusted by teams at</p>
            <h2 id="sm-cat-teams-title">Built for{" "}<em className="sm-catalog-heading-accent">teams everywhere</em></h2>
          </div>
          <div className="sm-cat-teams__logos" aria-label="Teams using Shelf Merch">
            {TRUST_LOGOS.map((logo) => (
              <span className={`sm-cat-team-logo ${logo.className ?? ""}`} key={logo.alt}>
                {logo.alt === "J.P. Morgan" ? (
                  <span className="sm-cat-team-logo__jpmorgan" aria-label={logo.alt}>J.P. Morgan</span>
                ) : logo.alt === "Informatica" ? (
                  <img className="sm-cat-team-logo__informatica" src={informaticaLogoImg} alt={logo.alt} />
                ) : (
                  <img src={logo.src} alt={logo.alt} />
                )}
              </span>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

/** Catalog landing: category carousels, partner logos, product grid. */
export function CatalogView(vm: CatalogVm) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const isPublic = pathname.startsWith("/apps/catalog");

  const styleCategories = useMemo(
    () => buildCatalogOverviewTiles(vm.categoryNodes, vm.stylePreviewProducts).map((tile) => ({
      label: tile.name, category: tile.name, imageAlt: tile.name, image: tile.image,
    })),
    [vm.categoryNodes, vm.stylePreviewProducts],
  );

  function selectCategory(next = ALL_PRODUCTS) {
    vm.onCategory(next);
    scrollToProducts();
  }

  return (
    <div className={isPublic ? "sm-cat sm-cat--landing sm-cat--public" : "sm-cat sm-cat--landing"}>

      <section className="sm-cat-hero-banner" aria-label="Catalog hero">
        <img className="sm-cat-hero-banner__image" src="/images/catalog/corporate-gifting-showcase.png" alt="Branded corporate gifts including a backpack, bottle, mug, notebook and gift box" fetchPriority="high" />
        <div className="sm-cat-hero-banner__content">
          <p className="sm-cat-hero-banner__eyebrow">MERCH. GIFTING. CONNECTIONS.</p>
          <h1><span>Explore our</span><span>corporate gifting</span><em className="sm-catalog-heading-accent">catalog.</em></h1>
          <p className="sm-cat-hero-banner__description">
            Curated gifts, company swag, and welcome kits for teams, clients, and events. Discover premium, brandable products all in one place.
          </p>
          <div className="sm-cat-hero-banner__actions">
            <button type="button" className="sm-cat-hero-banner__button sm-cat-hero-banner__button--primary" onClick={() => navigate(`${catalogHomePath(pathname)}/browse`)}>
              Browse Catalog <ArrowRight aria-hidden="true" />
            </button>
            <button type="button" className="sm-cat-hero-banner__button sm-cat-hero-banner__button--secondary" onClick={() => navigate("/platform")}>
              <CirclePlay aria-hidden="true" /> How It Works
            </button>
          </div>
          <div className="sm-cat-hero-banner__features" aria-label="Catalog benefits">
            <div><Package aria-hidden="true" /><span>Curated Selection</span></div>
            <div><Tag aria-hidden="true" /><span>Brandable Products</span></div>
            <div><Globe2 aria-hidden="true" /><span>Global Fulfillment</span></div>
          </div>
        </div>
      </section>


      <ReferenceCatalogContent
        categories={styleCategories}
        catalog={vm}
        onSelect={selectCategory}
        onSelectProduct={(productId) => navigate(`${catalogHomePath(pathname)}/${productId}`, { state: { fromCatalog: pathname } })}
        onViewAllCategories={() => navigate(`${catalogHomePath(pathname)}/browse`)}
      />

      {isPublic ? <CatalogMarketingFooter onViewCatalog={scrollToProducts} /> : null}
    </div>
  );
}
