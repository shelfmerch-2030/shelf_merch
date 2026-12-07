import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getStoredUser } from "@/services/auth-store";
import { canAccessArea } from "@/services/platform-access";
import { fetchDecorationRateCard, saveDecorationRateCard } from "@/services/platform-api";
import {
  DECORATION_METHODS,
  type DecorationMethod,
  type PricingBasis,
  type RateCard,
} from "@/lib/decorationPricing";
import { useLoad } from "../../../useLoad";

export const MAX_TIERS = 8;

/** Plain-language size hint for a tier bound, e.g. 16 → "≈ 4×4 in". */
export function squareHint(maxSqIn: number | null): string {
  if (maxSqIn == null) return "anything larger";
  const side = Math.sqrt(maxSqIn);
  const r = Math.round(side * 10) / 10;
  return `≈ ${r}×${r} in`;
}

function validate(card: RateCard): string {
  if (!DECORATION_METHODS.some((m) => card.methods[m].enabled)) return "Turn on at least one decoration method.";
  if (!card.methods[card.defaultMethod]?.enabled) return "The default method must be turned on.";
  if (card.pricingBasis === "per_sq_in") return "";
  const bounds = card.sizeTiers.slice(0, -1).map((t) => t.maxSqIn);
  if (card.sizeTiers.some((t) => !t.label.trim())) return "Every size tier needs a name.";
  if (bounds.some((b) => b == null || !(b > 0))) return "Every size tier except the last needs a max size above 0.";
  for (let i = 1; i < bounds.length; i++) {
    if ((bounds[i] as number) <= (bounds[i - 1] as number)) return "Size tiers must get larger from top to bottom.";
  }
  if (!DECORATION_METHODS.some((m) => card.methods[m].enabled)) return "Turn on at least one decoration method.";
  if (!card.methods[card.defaultMethod]?.enabled) return "The default method must be turned on.";
  return "";
}

export function useDecorationPricingController() {
  const [reloadKey, setReloadKey] = useState(0);
  const load = useLoad(() => fetchDecorationRateCard(), [reloadKey]);
  const queryClient = useQueryClient();
  const canWrite = canAccessArea(getStoredUser()?.role, "settings", "write");
  const [draft, setDraft] = useState<RateCard | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [savedAt, setSavedAt] = useState<Date | null>(null);

  useEffect(() => {
    if (load.data) setDraft(structuredClone(load.data));
  }, [load.data]);

  const dirty = useMemo(
    () => Boolean(draft && load.data && JSON.stringify(stripLabels(draft)) !== JSON.stringify(stripLabels(load.data))),
    [draft, load.data],
  );

  function update(fn: (card: RateCard) => void) {
    setDraft((prev) => {
      if (!prev) return prev;
      const next = structuredClone(prev);
      fn(next);
      return next;
    });
    setErr("");
  }

  return {
    ...load,
    draft,
    canWrite,
    saving,
    err,
    dirty,
    savedAt,
    setEnabled: (enabled: boolean) => update((c) => void (c.enabled = enabled)),
    setBasis: (basis: PricingBasis) => update((c) => void (c.pricingBasis = basis)),
    setRate: (m: DecorationMethod, value: string) =>
      update((c) => {
        const n = Number(value);
        c.methods[m].ratePerSqIn = Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
      }),
    setMin: (m: DecorationMethod, value: string) =>
      update((c) => {
        const n = Number(value);
        c.methods[m].minInr = Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
      }),
    setDefaultMethod: (m: DecorationMethod) => update((c) => void (c.defaultMethod = m)),
    setMethodEnabled: (m: DecorationMethod, enabled: boolean) =>
      update((c) => void (c.methods[m].enabled = enabled)),
    setPrice: (m: DecorationMethod, tier: number, value: string) =>
      update((c) => {
        const n = Number(value);
        c.methods[m].prices[tier] = Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
      }),
    setTierLabel: (tier: number, label: string) => update((c) => void (c.sizeTiers[tier].label = label)),
    setTierMax: (tier: number, value: string) =>
      update((c) => {
        const n = Number(value);
        c.sizeTiers[tier].maxSqIn = value === "" ? null : Number.isFinite(n) ? n : null;
      }),
    /** Insert a tier before the open-ended last one, copying its neighbour's prices. */
    addTier: () =>
      update((c) => {
        if (c.sizeTiers.length >= MAX_TIERS) return;
        const at = c.sizeTiers.length - 1;
        const prevMax = c.sizeTiers[at - 1]?.maxSqIn ?? 0;
        c.sizeTiers.splice(at, 0, { label: `Tier ${at + 1}`, maxSqIn: prevMax ? prevMax * 2 : 16 });
        for (const m of DECORATION_METHODS) c.methods[m].prices.splice(at, 0, c.methods[m].prices[at] ?? 0);
      }),
    removeTier: (tier: number) =>
      update((c) => {
        if (c.sizeTiers.length <= 1) return;
        c.sizeTiers.splice(tier, 1);
        for (const m of DECORATION_METHODS) c.methods[m].prices.splice(tier, 1);
        c.sizeTiers[c.sizeTiers.length - 1].maxSqIn = null;
      }),
    reset: () => {
      if (load.data) setDraft(structuredClone(load.data));
      setErr("");
    },
    save: async () => {
      if (!draft) return;
      const problem = validate(draft);
      if (problem) {
        setErr(problem);
        return;
      }
      setSaving(true);
      setErr("");
      try {
        await saveDecorationRateCard(stripLabels(draft) as RateCard);
        // Editors read the public rate card through react-query — refresh it.
        await queryClient.invalidateQueries({ queryKey: ["decoration-rate-card"] });
        setSavedAt(new Date());
        setReloadKey((k) => k + 1);
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Could not save the rate card");
      } finally {
        setSaving(false);
      }
    },
  };
}

/** The API adds display labels on read; never send them back. */
function stripLabels(card: RateCard & { methodLabels?: unknown }) {
  const { methodLabels: _labels, ...rest } = card;
  return rest;
}

export type DecorationPricingVm = ReturnType<typeof useDecorationPricingController>;
