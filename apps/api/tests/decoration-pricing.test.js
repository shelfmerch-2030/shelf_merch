import { describe, it, expect } from 'vitest';
import {
  DEFAULT_RATE_CARD,
  allowedMethods,
  normalizeRateCard,
  placementPrintSize,
  quoteDesign,
  tierIndexForArea,
} from '../src/modules/decorationPricing/decorationPricing.js';
import { priceFor } from '../src/services/pricing.service.js';

const card = normalizeRateCard({ ...DEFAULT_RATE_CARD, enabled: true, pricingBasis: 'tiers' });
const perSqIn = normalizeRateCard({ ...DEFAULT_RATE_CARD, enabled: true });

const product = {
  basePriceInr: 499,
  customizationMethods: ['dtf', 'embroidery'],
  physicalDimensions: { width: 20, height: 24, length: 18 },
  printAreas: [
    { key: 'front', label: 'Front', xIn: 4, yIn: 4, widthIn: 12, heightIn: 14, methods: ['dtf', 'embroidery'] },
    { key: 'left', label: 'Left chest', xIn: 12, yIn: 5, widthIn: 4, heightIn: 4, methods: ['embroidery'] },
  ],
};

describe('normalizeRateCard', () => {
  it('sorts tiers, keeps prices with their tier and makes the last tier open-ended', () => {
    const n = normalizeRateCard({
      enabled: true,
      defaultMethod: 'dtf',
      sizeTiers: [
        { label: 'Big', maxSqIn: 100 },
        { label: 'Huge', maxSqIn: null },
        { label: 'Tiny', maxSqIn: 10 },
      ],
      methods: { dtf: { enabled: true, prices: [200, 300, 100] } },
    });
    expect(n.sizeTiers.map((t) => t.label)).toEqual(['Tiny', 'Big', 'Huge']);
    expect(n.sizeTiers.at(-1).maxSqIn).toBeNull();
    expect(n.methods.dtf.prices).toEqual([100, 200, 300]);
    expect(n.methods.embroidery).toEqual({ enabled: false, ratePerSqIn: 0, minInr: 0, prices: [0, 0, 0] });
    // Cards saved before per-sq-in pricing existed keep tier pricing.
    expect(n.pricingBasis).toBe('tiers');
  });

  it('falls back to an enabled default method and clamps prices', () => {
    const n = normalizeRateCard({
      enabled: true,
      defaultMethod: 'uv_print',
      sizeTiers: [{ label: 'Any', maxSqIn: null }],
      methods: { embroidery: { enabled: true, prices: [-5] } },
    });
    expect(n.defaultMethod).toBe('embroidery');
    expect(n.methods.embroidery.prices).toEqual([0]);
  });

  it('defaults to disabled so existing prices never change silently', () => {
    expect(normalizeRateCard(undefined).enabled).toBe(false);
  });
});

describe('quoting', () => {
  it('picks the size tier by imprint area', () => {
    expect(tierIndexForArea(card, 16)).toBe(0);
    expect(tierIndexForArea(card, 16.1)).toBe(1);
    expect(tierIndexForArea(card, 5000)).toBe(card.sizeTiers.length - 1);
  });

  it('clamps artwork size to the print area', () => {
    expect(placementPrintSize({ widthIn: 4, heightIn: 4 }, { artWidthIn: 9, artHeightIn: 2 })).toEqual({
      widthIn: 4,
      heightIn: 2,
    });
    // No explicit size: width from printWPct, square imprint assumed.
    expect(placementPrintSize({ widthIn: 12, heightIn: 14 }, { printWPct: 50 })).toEqual({ widthIn: 6, heightIn: 6 });
  });

  it('offers every enabled method, catalog suggestion first', () => {
    // Default card enables dtf, embroidery, engraving, sublimation.
    expect(allowedMethods(card, product, { methods: ['embroidery'] })).toEqual(['embroidery', 'dtf', 'engraving', 'sublimation']);
    expect(allowedMethods(card, product, { methods: [] })).toEqual(['dtf', 'embroidery', 'engraving', 'sublimation']);
    // A suggestion that is switched off falls back to the card default.
    expect(allowedMethods(card, { customizationMethods: [] }, { methods: ['uv_print'] })[0]).toBe('dtf');
  });

  it('sums every decorated location by method × size tier', () => {
    const ref = {
      placements: [
        { key: 'front', artworkUrl: '/a.png', method: 'dtf', artWidthIn: 10, artHeightIn: 10 }, // 100 sq in → Large
        { key: 'left', artworkUrl: '/b.png', method: 'embroidery', artWidthIn: 3.5, artHeightIn: 3 }, // Small
        { key: 'front', artworkUrl: '/c.png', method: 'uv_print' }, // duplicate area ignored
      ],
    };
    const q = quoteDesign(card, product, ref);
    expect(q.lines.map((l) => [l.key, l.method, l.tierLabel, l.priceInr])).toEqual([
      ['front', 'dtf', 'Large', 170],
      ['left', 'embroidery', 'Small', 120],
    ]);
    expect(q.totalInr).toBe(290);
  });

  it('honours the customer choice and ignores switched-off methods', () => {
    const pick = (method) => quoteDesign(card, product, { placements: [{ key: 'left', artworkUrl: '/b.png', method, artWidthIn: 3, artHeightIn: 3 }] }).lines[0];
    expect([pick('engraving').method, pick('engraving').priceInr]).toEqual(['engraving', 80]);
    expect(pick('uv_print').method).toBe('embroidery'); // off in the card → area suggestion
  });

  it('charges a legacy shared-logo design as one location and nothing when disabled', () => {
    const ref = { placements: [{ key: 'front', printWPct: 30 }] };
    // 30% of a 12 in area = 3.6 in, assumed square → 13 sq in → Small, first allowed method (DTF).
    expect(quoteDesign(card, product, ref, '/logo.png').totalInr).toBe(60);
    expect(quoteDesign({ ...card, enabled: false }, product, ref, '/logo.png').totalInr).toBe(0);
    expect(quoteDesign(card, product, { ...ref, inheritArtwork: false }, '/logo.png').lines).toEqual([]);
  });

  it('per-sq-in pricing follows the artwork size, with a minimum', () => {
    expect(perSqIn.pricingBasis).toBe('per_sq_in');
    const price = (w, h) => quoteDesign(perSqIn, product, { placements: [{ key: 'front', artworkUrl: '/a.png', method: 'dtf', artWidthIn: w, artHeightIn: h }] }).totalInr;
    expect(price(10, 10)).toBe(200); // ₹2 × 100 sq in
    expect(price(8, 8)).toBe(128);   // scaled down → cheaper
    expect(price(11, 12)).toBe(264); // scaled up → dearer
    expect(price(3, 3)).toBe(40);    // below the ₹40 minimum
  });

  it('adds decoration in priceFor except over a fixed mapping price', () => {
    expect(priceFor({ product, decorationInr: 120 })).toBe(619);
    expect(priceFor({ product, variant: { priceOverrideInr: 549 }, decorationInr: 120 })).toBe(669);
    expect(priceFor({ product, mapping: { unitPriceInr: 700 }, decorationInr: 120 })).toBe(700);
  });
});
