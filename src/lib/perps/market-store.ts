"use client";

import { create } from "zustand";
import type { Book, MarketMeta, MarketStat, TapeTrade } from "./types";

interface MarketState {
  markets: Record<string, MarketMeta>;
  order: string[];
  stats: Record<string, MarketStat>;
  selected: string;
  book: Book | null;
  tape: TapeTrade[];
  connected: boolean;
  lastUpdate: number;
  setMarkets(list: MarketMeta[]): void;
  mergeStats(stats: Record<string, MarketStat>): void;
  select(symbol: string): void;
  setBook(book: Book): void;
  pushTrades(trades: TapeTrade[]): void;
  setConnected(v: boolean): void;
}

export const useMarkets = create<MarketState>((set) => ({
  markets: {},
  order: [],
  stats: {},
  selected: "SOL",
  book: null,
  tape: [],
  connected: false,
  lastUpdate: 0,
  setMarkets: (list) =>
    set({
      markets: Object.fromEntries(list.map((m) => [m.symbol, m])),
      order: list.map((m) => m.symbol),
    }),
  mergeStats: (stats) =>
    set((s) => ({ stats: { ...s.stats, ...stats }, lastUpdate: Date.now(), connected: true })),
  select: (symbol) =>
    set((s) => (s.selected === symbol ? s : { selected: symbol, book: null, tape: [] })),
  setBook: (book) => set({ book, lastUpdate: Date.now(), connected: true }),
  pushTrades: (trades) =>
    set((s) => {
      const seen = new Set(s.tape.map((t) => t.id));
      const fresh = trades.filter((t) => !seen.has(t.id));
      if (fresh.length === 0) return s;
      return { tape: [...fresh, ...s.tape].sort((a, b) => b.ts - a.ts).slice(0, 80) };
    }),
  setConnected: (v) => set({ connected: v }),
}));
