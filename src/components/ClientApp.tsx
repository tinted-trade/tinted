"use client";

import dynamic from "next/dynamic";
import { brand } from "@/brand";
import { prefetchCandles, seedCandles, type Bar } from "@/lib/perps/candle-cache";
import { useMarkets } from "@/lib/perps/market-store";
import type { Timeframe } from "@/lib/perps/types";

export type CandleSeed = { symbol: string; tf: Timeframe; at: number; bars: Bar[] };

// Wallets, the desk key and live streams only exist in the browser.
const Terminal = dynamic(() => import("./Terminal").then((m) => m.Terminal), {
  ssr: false,
  loading: () => (
    <div className="flex h-screen items-center justify-center text-muted">
      <span className="tracking-[0.3em] uppercase">{brand.name}</span>
    </div>
  ),
});

let started = false;

/** Put the server's candles in place and start loading the chart's market while the terminal's code downloads. */
function warm(seed: CandleSeed | null | undefined) {
  if (started || typeof window === "undefined") return;
  started = true;
  if (seed?.bars.length) seedCandles(seed.symbol, seed.tf, seed.bars, seed.at);
  const sym = useMarkets.getState().selected || "SOL";
  if (!seed || seed.symbol !== sym) prefetchCandles(sym, "15m");
}

export function ClientApp({ seed }: { seed?: CandleSeed | null }) {
  warm(seed);
  return <Terminal />;
}
