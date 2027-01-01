import type { CatalogVm } from "../controllers/useCatalogController";
import { catalogCategorySlug, productMatchesLevel, type CatalogCategoryChild } from "../types";
import { resolveMediaUrl } from "@/lib/mediaUrl";

const collections = [
  { label: "Bottle", names: ["Bottles", "Water Bottles", "Bottle"] },
  { label: "Caps", names: ["Caps", "Cap"] },
  { label: "Hoodies", names: ["Hoodies & Sweatshirts", "Hoodies"] },
  { label: "Notebooks & Diaries", names: ["Notebooks & Diaries", "Diaries", "Notebooks"] },
  { label: "Polo", names: ["Polo", "Polo Shirts", "Polo T-Shirts"] },
  { label: "Keychain", names: ["Keychains", "Key Chains", "Keychain", "Key Chain"] },
];

function flatten(nodes: readonly CatalogCategoryChild[]): CatalogCategoryChild[] {
  return nodes.flatMap(node => [node, ...flatten(node.children ?? [])]);
}

export function BestCollections({ nodes, products, onSelect }: {
  products: CatalogVm["stylePreviewProducts"];
  nodes: CatalogVm["categoryNodes"];
  onSelect: (name: string) => void;
}) {
  const categories = flatten(nodes);
  const available = products.filter(product =>
    /^shelf[ -]?merch$/i.test(product.brand?.trim() ?? "") &&
    (product.photoUrl || product.imageUrls?.[0])
  );
  const preferred = ["Sustainable Zipper Hoodie", "Executive Magnetic Cardholder", "Premium Rounded Edge Rectangular Stainless Steel Keychain"];
  function tileFor({ label, names }: typeof collections[number]) {
    for (const name of names) {
      const slug = catalogCategorySlug(name);
      const category = categories.find(node => catalogCategorySlug(node.name) === slug || node.slug === slug);
      if (!category) continue;
      const matches = available.filter(item => productMatchesLevel(item, "category", category.name));
      const product = matches.find(item => preferred.includes(item.nm)) ?? matches[0];
      if (!product) continue;
      const image = resolveMediaUrl(product.photoUrl || product.imageUrls?.[0]);
      if (image) return { label, category: category.name, image };
    }
    return undefined;
  }
  const tiles = collections.flatMap(collection => {
    const tile = tileFor(collection) ?? (collection.label === "Notebooks & Diaries"
      ? tileFor({ label: "Card Holders", names: ["Card Holders", "Cardholders"] })
      : undefined);
    return tile ? [tile] : [];
  });
  if (!tiles.length) return null;
  return (
    <section className="sm-cat-section sm-best-collections" aria-labelledby="sm-cat-style-title">
      <div className="sm-best-collections__inner">
        <h2 id="sm-cat-style-title" className="sm-best-collections__title">Best Collections</h2>
        <div className="sm-best-collections__grid">
          {tiles.map(({ label, category, image }) => (
              <button key={label} type="button" className="sm-best-collections__item"
                onClick={() => onSelect(category)}>
                <span className="sm-best-collections__thumb"><img src={image} alt="" loading="lazy" /></span>
                <span className="sm-best-collections__label">{label}</span>
              </button>
          ))}
        </div>
      </div>
    </section>
  );
}
