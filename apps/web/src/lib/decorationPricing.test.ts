import { describe, expect, it } from "vitest";
import {
  allowedMethods,
  placementPrintSize,
  quoteLocation,
  tierIndexForArea,
  type RateCard,
} from "./decorationPricing";

// Same numbers as apps/api/tests/decoration-pricing.test.js — keep the two engines in step.
const card: RateCard = {
  enabled: true,
  pricingBasis: "tiers",
  defaultMethod: "dtf",
  sizeTiers: [
    { label: "Small", maxSqIn: 16 },
    { label: "Medium", maxSqIn: 64 },
    { label: "Large", maxSqIn: 144 },
    { label: "Oversized", maxSqIn: null },
  ],
  methods: {
    dtf: { enabled: true, ratePerSqIn: 2, minInr: 40, prices: [60, 110, 170, 240] },
    screen_print: { enabled: false, ratePerSqIn: 1.5, minInr: 40, prices: [50, 90, 140, 200] },
    embroidery: { enabled: true, ratePerSqIn: 6, minInr: 100, prices: [120, 220, 380, 550] },
    engraving: { enabled: true, ratePerSqIn: 3, minInr: 60, prices: [80, 140, 220, 300] },
    sublimation: { enabled: true, ratePerSqIn: 1.5, minInr: 30, prices: [50, 90, 140, 200] },
    uv_print: { enabled: false, ratePerSqIn: 2.5, minInr: 50, prices: [70, 120, 190, 260] },
  },
};

const front = { key: "front", label: "Front", widthIn: 12, heightIn: 14, methods: ["dtf", "embroidery"] };
const left = { key: "left", label: "Left chest", widthIn: 4, heightIn: 4, methods: ["embroidery"] };

describe("decoration pricing (web mirror)", () => {
  it("matches the server tiers and clamping", () => {
    expect(tierIndexForArea(card, 16)).toBe(0);
    expect(tierIndexForArea(card, 16.1)).toBe(1);
    expect(placementPrintSize(left, { artWidthIn: 9, artHeightIn: 2 })).toEqual({ widthIn: 4, heightIn: 2 });
    expect(placementPrintSize(front, { printWPct: 50 })).toEqual({ widthIn: 6, heightIn: 6 });
  });

  it("prices locations by method × size, honouring allowed methods", () => {
    expect(allowedMethods(card, left, ["dtf"])).toEqual(["embroidery", "dtf", "engraving", "sublimation"]);
    expect(quoteLocation(card, front, [], { method: "dtf", artWidthIn: 10, artHeightIn: 10 }).priceInr).toBe(170);
    const l = quoteLocation(card, left, [], { method: "engraving", artWidthIn: 3.5, artHeightIn: 3 });
    expect([l.method, l.tierLabel, l.priceInr]).toEqual(["engraving", "Small", 80]);
    expect(quoteLocation(card, left, [], { method: "uv_print" }).method).toBe("embroidery");
  });

  it("per-sq-in pricing rises and falls with the artwork size (same as the server)", () => {
    const sq = { ...card, pricingBasis: "per_sq_in" as const };
    const price = (w: number, h: number) => quoteLocation(sq, front, [], { method: "dtf", artWidthIn: w, artHeightIn: h }).priceInr;
    expect([price(10, 10), price(8, 8), price(11, 12), price(3, 3)]).toEqual([200, 128, 264, 40]);
  });

  it("charges nothing when the rate card is off", () => {
    expect(quoteLocation({ ...card, enabled: false }, front, [], { artWidthIn: 10 }).priceInr).toBe(0);
  });
});
