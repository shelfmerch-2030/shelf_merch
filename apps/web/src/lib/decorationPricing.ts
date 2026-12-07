/**
 * Decoration (imprint) pricing — mirror of
 * apps/api/src/modules/decorationPricing/decorationPricing.js. Used for live
 * estimates in the artwork editor; the API computes the price actually charged.
 */
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/services/api";

export const DECORATION_METHODS = [
  "screen_print",
  "dtf",
  "embroidery",
  "engraving",
  "sublimation",
  "uv_print",
] as const;
export type DecorationMethod = (typeof DECORATION_METHODS)[number];

export const DECORATION_METHOD_LABELS: Record<DecorationMethod, string> = {
  screen_print: "Screen print",
  dtf: "DTF print",
  embroidery: "Embroidery",
  engraving: "Laser engraving",
  sublimation: "Sublimation",
  uv_print: "UV print",
};

export type SizeTier = { label: string; maxSqIn: number | null };

export type PricingBasis = "per_sq_in" | "tiers";

export type MethodRate = {
  enabled: boolean;
  /** per_sq_in basis: ₹ per square inch of printed artwork. */
  ratePerSqIn: number;
  /** per_sq_in basis: minimum charge per location. */
  minInr: number;
  /** tiers basis: one price per size tier. */
  prices: number[];
};

export type RateCard = {
  enabled: boolean;
  pricingBasis: PricingBasis;
  defaultMethod: DecorationMethod;
  sizeTiers: SizeTier[];
  methods: Record<DecorationMethod, MethodRate>;
};

export type DecorationArea = {
  key: string;
  label: string;
  widthIn: number;
  heightIn: number;
  methods?: string[];
};

export type DecorationQuoteLine = {
  key: string;
  label: string;
  method: DecorationMethod;
  methodLabel: string;
  widthIn: number;
  heightIn: number;
  sqIn: number;
  tierLabel: string;
  priceInr: number;
};

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const round1 = (n: number) => Math.round(n * 10) / 10;

export function isDecorationMethod(v: unknown): v is DecorationMethod {
  return typeof v === "string" && (DECORATION_METHODS as readonly string[]).includes(v);
}

export function methodLabel(m: string): string {
  return isDecorationMethod(m) ? DECORATION_METHOD_LABELS[m] : m;
}

export function tierIndexForArea(card: RateCard, sqIn: number): number {
  const i = card.sizeTiers.findIndex((t) => t.maxSqIn != null && sqIn <= t.maxSqIn + 1e-9);
  return i === -1 ? card.sizeTiers.length - 1 : i;
}

/**
 * Methods offered: every method enabled in the rate card, with the catalog's
 * suggestion for the area (else the product, else the card default) first.
 */
export function allowedMethods(
  card: RateCard,
  area: { methods?: string[] } | null | undefined,
  productMethods?: string[],
): DecorationMethod[] {
  const enabled = DECORATION_METHODS.filter((m) => card.methods[m]?.enabled);
  if (!enabled.length) return [card.defaultMethod];
  const suggested = [...(area?.methods ?? []), ...(productMethods ?? []), card.defaultMethod].find(
    (m): m is DecorationMethod => (enabled as string[]).includes(m),
  );
  return suggested ? [suggested, ...enabled.filter((m) => m !== suggested)] : enabled;
}

export function resolveMethod(
  card: RateCard,
  area: { methods?: string[] } | null | undefined,
  productMethods: string[] | undefined,
  requested?: string,
): DecorationMethod {
  const allowed = allowedMethods(card, area, productMethods);
  return requested && (allowed as string[]).includes(requested)
    ? (requested as DecorationMethod)
    : allowed[0];
}

/** Printed size clamped to the print area; square imprint when height is unknown. */
export function placementPrintSize(
  area: { widthIn: number; heightIn: number },
  placement: { artWidthIn?: number; artHeightIn?: number; printWPct?: number } = {},
) {
  const maxW = num(area.widthIn);
  const maxH = num(area.heightIn);
  let w = num(placement.artWidthIn);
  if (!(w > 0)) w = num(placement.printWPct) > 0 ? (num(placement.printWPct) / 100) * maxW : maxW;
  let h = num(placement.artHeightIn);
  if (!(h > 0)) h = w;
  return {
    widthIn: round1(Math.min(Math.max(w, 0), maxW || w)),
    heightIn: round1(Math.min(Math.max(h, 0), maxH || h)),
  };
}

/** Per-unit price of one location for a method — 0 when the method is off. */
export function methodPrice(card: RateCard, method: DecorationMethod, sqIn: number): number {
  const row = card.methods[method];
  if (!row?.enabled) return 0;
  const raw =
    card.pricingBasis === "per_sq_in"
      ? Math.max(num(row.minInr), num(row.ratePerSqIn) * sqIn)
      : num(row.prices[tierIndexForArea(card, sqIn)]);
  return Math.max(0, Math.round(raw));
}

export function quoteLocation(
  card: RateCard,
  area: DecorationArea,
  productMethods: string[] | undefined,
  placement: { method?: string; artWidthIn?: number; artHeightIn?: number; printWPct?: number } = {},
): DecorationQuoteLine {
  const method = resolveMethod(card, area, productMethods, placement.method);
  const { widthIn, heightIn } = placementPrintSize(area, placement);
  const sqIn = round1(widthIn * heightIn);
  const tierIndex = tierIndexForArea(card, sqIn);
  return {
    key: area.key,
    label: area.label,
    method,
    methodLabel: DECORATION_METHOD_LABELS[method],
    widthIn,
    heightIn,
    sqIn,
    tierLabel: card.pricingBasis === "per_sq_in" ? `${sqIn} sq in` : card.sizeTiers[tierIndex]?.label ?? "",
    priceInr: card.enabled ? methodPrice(card, method, sqIn) : 0,
  };
}

export function sumQuote(lines: DecorationQuoteLine[]): number {
  return lines.reduce((s, l) => s + l.priceInr, 0);
}

/** Rate card from the API (public read). Cached; null while loading or on error. */
export function useDecorationRateCard(): RateCard | null {
  const { data } = useQuery({
    queryKey: ["decoration-rate-card"],
    queryFn: () => apiFetch<RateCard>("/catalog/decoration-pricing", { auth: false }),
    staleTime: 60_000,
  });
  return data ?? null;
}

export function formatInrWhole(n: number): string {
  return `₹${Math.round(n).toLocaleString("en-IN")}`;
}
