import { useEffect, useMemo, useState } from "react";
import type { UiProduct } from "@/services/mappers";
import {
  allowedMethods,
  quoteLocation,
  sumQuote,
  type DecorationMethod,
  type DecorationQuoteLine,
  type RateCard,
} from "@/lib/decorationPricing";
import {
  areaPlacementKey,
  artworkAspect,
  artworkPrintInches,
  listPrintAreas,
  printAreaKey,
  resolvePrintAreaStage,
  type Placement,
} from "../mockup-bake";

/** Width/height ratio for each artwork URL, loaded lazily (1 until known). */
export function useArtAspects(urls: string[]): Record<string, number> {
  const [aspects, setAspects] = useState<Record<string, number>>({});
  const key = [...new Set(urls.filter(Boolean))].sort().join("|");
  useEffect(() => {
    let cancelled = false;
    const missing = key ? key.split("|").filter((u) => !(u in aspects)) : [];
    if (!missing.length) return;
    Promise.all(missing.map(async (u) => [u, await artworkAspect(u)] as const)).then((rows) => {
      if (!cancelled) setAspects((prev) => ({ ...prev, ...Object.fromEntries(rows) }));
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` captures the URL set
  }, [key]);
  return aspects;
}

/** Print area geometry + allowed methods, keyed by the editor's stable area key. */
export function decorationAreaFor(product: UiProduct, areaKey: string) {
  const all = listPrintAreas(product);
  const area = all.find((a, i) => printAreaKey(product, a, i) === areaKey);
  const { ph } = resolvePrintAreaStage(product, {}, areaKey);
  return {
    key: areaKey,
    label: area?.label || areaKey,
    widthIn: ph.widthIn,
    heightIn: ph.heightIn,
    methods: area?.methods,
  };
}

export function methodsForArea(card: RateCard, product: UiProduct, areaKey: string): DecorationMethod[] {
  return allowedMethods(card, decorationAreaFor(product, areaKey), product.customizationMethods);
}

/**
 * Live decoration estimate for one product in the wizard: one line per print
 * area that has artwork, priced by method × printed size. Null when the rate
 * card is off or not loaded — the UI then shows no decoration pricing at all.
 */
export function useDecorationQuote(
  card: RateCard | null,
  product: UiProduct,
  idx: number,
  areaArts: Record<string, { preview: string }>,
  placements: Record<string, Placement>,
  methodOverrides?: Record<string, string>,
): { lines: DecorationQuoteLine[]; totalInr: number } | null {
  const filled = useMemo(
    () =>
      listPrintAreas(product)
        .map((a, i) => {
          const areaKey = printAreaKey(product, a, i);
          const draftKey = areaPlacementKey(product, idx, areaKey);
          return { areaKey, draftKey, art: areaArts[draftKey]?.preview || "" };
        })
        .filter((row) => row.art),
    [product, idx, areaArts],
  );
  const aspects = useArtAspects(filled.map((f) => f.art));

  return useMemo(() => {
    if (!card?.enabled || !filled.length) return null;
    const lines = filled.map(({ areaKey, draftKey, art }) => {
      const pl = placements[draftKey];
      const size = artworkPrintInches(product, areaKey, pl, aspects[art] ?? 1);
      return quoteLocation(card, decorationAreaFor(product, areaKey), product.customizationMethods, {
        method: methodOverrides?.[draftKey] ?? pl?.method,
        ...size,
      });
    });
    return { lines, totalInr: sumQuote(lines) };
  }, [card, filled, placements, methodOverrides, aspects, product]);
}
