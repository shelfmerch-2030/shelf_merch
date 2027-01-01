import { CardStock, inStock } from "./CardStock";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { ChevronDown, LayoutGrid, List, SlidersHorizontal } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { UiProduct } from "../model";
import { CardGallery } from "./CardGallery";
import { CatalogPrice } from "./CatalogPrice";
import { CategoryBreadcrumb } from "./CategoryHeader";
import { CatalogKitPreview, CatalogKitsGrid } from "./CatalogKitsGrid";
import type { CatalogKitsVm, CatalogKitCard } from "../controllers/useCatalogKitsController";
import "./category-collection.css";
import { newestProducts } from "../newestProducts";


function amount(product: UiProduct) {
  return product.basePriceInr ?? (Number(product.price.replace(/[^\d.]/g, "")) || 0);
}

function values(product: UiProduct, field: "brand" | "color" | "size" | "material") {
  if (field === "brand") return product.brand ? [product.brand] : [];
  const variants = (product.variants ?? []).map((variant) => variant[field]).filter(Boolean) as string[];
  return Array.from(new Set(field === "color" ? [...(product.colors ?? []), ...variants] : variants));
}

const FACETS = [
  { field: "brand", label: "Brands" },
  { field: "color", label: "Colors" },
  { field: "size", label: "Sizes" },
  { field: "material", label: "Materials" },
] as const;

/** Product controls are based on the current category's real product attributes. */
export function CatalogProductListing({ products: source, title, home, kitFilters, loading, error, banner, kits }: {
  products: UiProduct[];
  title: string;
  home: string;
  kitFilters?: ReactNode;
  loading: boolean;
  error: string | null;
  banner?: string;
  kits?: CatalogKitsVm;
}) {
  const [filters, setFilters] = useState(true);
  const [list, setList] = useState(false);
  const [stock, setStock] = useState(false);
  const products = useMemo<Array<UiProduct & { kit?: CatalogKitCard }>>(() => [
    ...(kits?.kits ?? []).map(kit => ({
      kit, id: "kit-" + kit.id, nm: kit.name, photoUrl: kit.image, description: kit.subtitle,
      basePriceInr: kit.pricePerKitInr, price: "", brand: "", g: "", sw: 0,
    })),
    ...source,
  ], [source, kits?.kits]);
  const inventory = products.some(p => p.variants?.some(v => typeof v.stock === "number"));
  const { pathname, search: locationSearch } = useLocation();
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState(() => new URLSearchParams(locationSearch).get("sort") === "newest" ? "newest" : "recommended");
  const [min, setMin] = useState("");
  const [max, setMax] = useState("");
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const facets = useMemo(() => FACETS.map((facet) => ({
    ...facet,
    options: Array.from(new Set(products.flatMap((product) => values(product, facet.field))))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
  })), [products]);
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    const items = products.filter((product) => {
      if (stock && !inStock(product)) return false;
      if (query && !`${product.nm} ${product.brand} ${product.description ?? ""}`.toLowerCase().includes(query)) return false;
      if (min !== "" && amount(product) < Number(min)) return false;
      if (max !== "" && amount(product) > Number(max)) return false;
      return FACETS.every(({ field }) => !selected[field]?.length || selected[field].some((value) => values(product, field).includes(value)));
    });
    if (sort === "price-asc") items.sort((a, b) => amount(a) - amount(b));
    if (sort === "price-desc") items.sort((a, b) => amount(b) - amount(a));
    if (sort === "name") items.sort((a, b) => a.nm.localeCompare(b.nm));
    if (sort === "newest") return newestProducts(items);
    return items;
  }, [products, search, min, max, selected, sort, stock]);
  const hasFilters = Boolean(stock || search || min || max || Object.values(selected).some((list) => list.length));

  function clear() {
    setStock(false); setSearch(""); setMin(""); setMax(""); setSelected({});
  }

  return <div className="rn-collection">
    <CategoryBreadcrumb title={title} home={home} />
    <section aria-label={title + " products"} id="category-products">
      <header><h1>{title}</h1></header>
    <div className="rn-tools">
      <button aria-expanded={filters} onClick={() => setFilters(!filters)}><SlidersHorizontal/>Filter</button>
      <span role="status">{loading || kits?.isLoading ? "Loading..." : filtered.length + (filtered.length === 1 ? " product" : " products")}</span>
      <div className="rn-sort">
        <span>Sort by:</span>
        <Select value={sort} onValueChange={setSort}>
          <SelectTrigger aria-label="Sort by"><SelectValue /></SelectTrigger>
          <SelectContent className="rn-sort-menu" align="end" sideOffset={4} collisionPadding={10}>
            <SelectItem value="recommended">Recommended</SelectItem>
            <SelectItem value="newest">Newest arrivals</SelectItem>
            <SelectItem value="price-asc">Price: low to high</SelectItem>
            <SelectItem value="price-desc">Price: high to low</SelectItem>
            <SelectItem value="name">Name: A&ndash;Z</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <button aria-label="List view" aria-pressed={list} onClick={() => setList(true)}><List/></button>
      <button aria-label="Grid view" aria-pressed={!list} onClick={() => setList(false)}><LayoutGrid/></button>
    </div>
    {filters && <div className="rn-filters">
      <details name="collection-filter">
        <summary>Price <ChevronDown size={16}/></summary>
        <div className="collection-prices">
          <label>Min<input type="number" min="0" value={min} onChange={e => setMin(e.target.value)}/></label>
          <label>Max<input type="number" min="0" value={max} onChange={e => setMax(e.target.value)}/></label>
        </div>
      </details>
      <button role="switch" aria-checked={stock} disabled={!inventory} title={inventory ? undefined : "Stock data unavailable"} onClick={() => setStock(!stock)}>In stock</button>

      <input type="search" aria-label="Search products" placeholder={"Search " + title} value={search} onChange={e => setSearch(e.target.value)} />
        {facets.filter((facet) => facet.options.length > 0).map(({ field, label, options }) => (
          <details key={field} name="collection-filter">
            <summary>{label} <ChevronDown size={16}/></summary>
            <div className="collection-options">
              {options.map((option) => (
                <label key={option}>
                  <input type="checkbox" checked={selected[field]?.includes(option) ?? false} onChange={(event) => {
                    const checked = event.target.checked;
                    setSelected((previous) => ({ ...previous, [field]: checked
                      ? [...(previous[field] ?? []), option]
                      : (previous[field] ?? []).filter((value) => value !== option) }));
                  }} />
                  {option}
                </label>
              ))}
            </div>
          </details>
        ))}

      {hasFilters && <button type="button" onClick={clear}>Clear filters</button>}
    </div>}
    {error && <p role="alert">{error}</p>}
    {kits?.errorMessage && <p role="alert">{kits.errorMessage}</p>}
    {!loading && !kits?.isLoading && !error && !kits?.errorMessage && !filtered.length &&
      <h2>{kits && !hasFilters ? "No kits in this category" : "No products found"}</h2>}
    <div className={list ? "rn-grid rn-list" : "rn-grid"} aria-busy={loading || kits?.isLoading}>
      {filtered.map(item => {
        const content = <>
          <CardGallery item={item}/>
          <div><strong>{item.nm}</strong><CatalogPrice size="detail" price={item.price} basePriceInr={item.basePriceInr}/><CardStock product={item}/></div>
        </>;
        if (item.kit && kits) return <CatalogKitsGrid key={item.id} vm={kits} kit={item.kit}>{content}</CatalogKitsGrid>;
        return <Link key={item.id} to={home + "/" + item.id} state={{ fromCatalog: pathname + locationSearch }} aria-label={"View " + item.nm}>
          {content}
        </Link>;
      })}
    </div>
    </section>
    {kits?.kitPreview && <CatalogKitPreview vm={kits} />}
    {(kitFilters || banner) && <footer className="collection-links">
      {kitFilters}
      {banner && <Link className="sm-cat-page__hero-visual" to={pathname + "?view=products#category-products"}
        onClick={() => document.getElementById("category-products")?.scrollIntoView?.()}>
        <img src={banner} alt="" loading="lazy"/>View all {title}
      </Link>}
    </footer>}
  </div>;
}
