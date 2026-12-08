"use client";

import { useEffect, useSyncExternalStore } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { brand } from "@/brand";
import type { PredictionEvent } from "@/lib/predictions/types";

/** The search palette (markets on /trade, events on /trade/predictions). */
export const usePalette = create<{ open: boolean; setOpen(v: boolean): void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

/** Starred markets, kept in this browser. */
export const useFavs = create<{ favs: string[]; toggle(symbol: string): void }>()(
  persist(
    (set) => ({
      favs: [],
      toggle: (symbol) => set((s) => ({ favs: s.favs.includes(symbol) ? s.favs.filter((x) => x !== symbol) : [...s.favs, symbol] })),
    }),
    { name: `${brand.storagePrefix}.favourites` },
  ),
);

/** How the market list is sorted, remembered between visits. */
export type MarketSort = "volume" | "gainers" | "losers" | "movers" | "oi" | "name";
export const useMarketSort = create<{ sort: MarketSort; setSort(sort: MarketSort): void }>()(
  persist((set) => ({ sort: "volume", setSort: (sort) => set({ sort }) }), { name: `${brand.storagePrefix}.market-sort` }),
);

/** Cmd+K or Ctrl+K anywhere, and "/" outside text fields, open the palette. */
export function usePaletteHotkey() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        usePalette.getState().setOpen(!usePalette.getState().open);
      } else if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        usePalette.getState().setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** True while the window is at least `px` wide. */
export function useMinWidth(px: number): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(`(min-width: ${px}px)`);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    () => window.matchMedia(`(min-width: ${px}px)`).matches,
    () => true,
  );
}

/**
 * Predictions view state shared by the strip, the palette and the page: the category,
 * the event in focus (opened from the strip or the palette), and the busiest events.
 */
export const usePredictionsUi = create<{
  cat: string;
  focus: PredictionEvent | null;
  top: PredictionEvent[];
  setCat(c: string): void;
  setFocus(e: PredictionEvent | null): void;
  setTop(list: PredictionEvent[]): void;
}>((set) => ({
  cat: "",
  focus: null,
  top: [],
  setCat: (cat) => set({ cat, focus: null }),
  setFocus: (focus) => set({ focus }),
  setTop: (top) => set({ top }),
}));

/** On phones the order slip lives in a bottom sheet. */
export const useSlipSheet = create<{ open: boolean; setOpen(v: boolean): void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));
