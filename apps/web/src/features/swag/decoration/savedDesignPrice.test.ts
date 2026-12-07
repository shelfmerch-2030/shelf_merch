import { describe, expect, it } from "vitest";
import { mapCatalogProduct, mapCollection } from "@/services/mappers";

describe("saved design price", () => {
  const catalog = mapCatalogProduct({ _id: "p1", name: "Crew Neck", category: "Apparel", basePriceInr: 410 });

  it("adds the API's decoration charge to the product price", () => {
    const col = mapCollection(
      { _id: "c1", name: "Summer", productRefs: [{ catalogProductId: "p1", name: "Crew Neck", decorationPriceInr: 200 }] },
      "",
      new Map([["p1", catalog]]),
    );
    const p = col.products[0];
    expect(p.productPriceInr).toBe(410);
    expect(p.decorationPriceInr).toBe(200);
    expect(p.basePriceInr).toBe(610);
    // Labels stay ex-GST like the catalog: the decorated price is above the plain one.
    expect(p.price).not.toBe(catalog.price);
  });

  it("keeps the catalog price when there is no decoration charge", () => {
    const col = mapCollection(
      { _id: "c1", name: "Summer", productRefs: [{ catalogProductId: "p1", name: "Crew Neck" }] },
      "",
      new Map([["p1", catalog]]),
    );
    expect(col.products[0].price).toBe(catalog.price);
    expect(col.products[0].decorationPriceInr).toBeUndefined();
  });
});
