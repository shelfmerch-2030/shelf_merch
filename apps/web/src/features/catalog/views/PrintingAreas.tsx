import type { UiProduct } from "../model";
import { printAreaViewKey, type ProductViewKey } from "../../swag/mockup-bake";

const sides: ProductViewKey[] = ["front", "left", "right", "back"];

function Shirt({ side, labels }: { side: ProductViewKey; labels: string[] }) {
  const sleeve = side === "left" || side === "right";
  const chest = labels.filter(label => /chest|pocket/.test(label));
  return (
    <svg viewBox="0 0 180 180" role="img" aria-label={side + " print placement"}
      fill="none" stroke="#aaa" strokeWidth="0.9" strokeLinejoin="round">
      {sleeve ? (
        <g transform={side === "right" ? "translate(180 0) scale(-1 1)" : undefined}>
          <path d="M72 19 Q86 9 105 7 L107 13 Q114 26 114 55 L115 172 Q90 175 65 172 L66 79 Q66 39 74 24Z"/>
          <path d="M74 24 Q89 15 107 13 M65 168 Q90 171 115 168 M94 76 V173"/>
          <path d="M92 23 Q78 26 80 74 Q94 78 109 74 Q111 29 96 24 M80 74 Q95 70 109 74"/>
          <rect x="83" y="46" width="23" height="23" fill="#8d8d8d" stroke="none"/>
        </g>
      ) : (
        <>
          <path d="M67 7 Q90 15 113 7 L139 18 L170 55 L145 81 L140 76 L141 174 H39 L40 76 L35 81 L10 55 L41 18Z"/>
          <path d="M41 18 L40 76 M139 18 L140 76 M13 52 L38 78 M167 52 L142 78 M39 171 H141"/>
          {side === "front" ? <path d="M67 7 C74 35 106 35 113 7 M71 9 C79 29 101 29 109 9 M87 11 V17 H93 V11"/>
            : <path d="M63 9 Q90 20 117 9"/>}
          {chest.length > 0 && chest.length === labels.length ? chest.map((label, i) =>
            <rect key={i} x={label.includes("right") ? 58 : 99} y="40" width="23" height="23" fill="#8d8d8d" stroke="none"/>
          ) : <rect x="48" y="39" width="84" height="103" fill="#8d8d8d" stroke="none"/>}
        </>
      )}
    </svg>
  );
}

export function PrintingAreas({ product }: { product: UiProduct }) {
  const title = [product.nm, product.subcategory, product.childCategory].join(" ");
  if (!/\b(t[- ]?shirts?|tees?|crew[ -]?neck|round[ -]?neck|polo)\b/i.test(title)) return null;
  const locations = (product.printAreas ?? []).map(area => {
    const label = [area.key, area.label].join(" ").toLowerCase().replace(/[_-]/g, " ");
    const numbered = label.match(/side *(\d)/);
    const side = /chest|pocket/.test(label) ? "front" :
      (numbered && sides[Number(numbered[1]) - 1]) || printAreaViewKey(product, { ...area, label });
    return { side, label };
  });
  return (
    <section className="pd-printing" aria-label="Printing areas">
      <h2>Printing areas</h2>
      <p>{locations.length ? "Customize your product with our printing options" : "Example print placements. Available options may vary."}</p>
      <div>
        {sides.map((side, index) => {
          const labels = locations.filter(area => area.side === side).map(area => area.label);
          if (locations.length && !labels.length) return null;
          return (
            <figure key={side}>
              <Shirt side={side} labels={labels} />
              <figcaption>Side {index + 1}</figcaption>
            </figure>
          );
        })}
      </div>
    </section>
  );
}
