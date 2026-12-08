"use client";

import type { Timeframe } from "./types";

/**
 * Candles for the chart, ready before the chart is. Three sources, fastest first:
 *  1. the copy the server put in the page (SOL, 15m) or one already fetched in this tab,
 *  2. the copy kept in this browser from the last visit,
 *  3. this site's cached candle route, then Phoenix directly as a last resort.
 * The chart draws whatever is there at once and swaps in fresh bars when they land.
 */

export type Bar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  markOpen?: number;
  markHigh?: number;
  markLow?: number;
  markClose?: number;
  volumeQuote?: number;
};

const TF_MS: Record<Timeframe, number> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
};

const STORE = "tinted.candles.v1:";
const KEEP_MS = 12 * 3_600_000;
const memory = new Map<string, { at: number; bars: Bar[] }>();
const inflight = new Map<string, Promise<Bar[]>>();

const keyOf = (symbol: string, tf: Timeframe) => `${symbol}:${tf}`;

function remember(key: string, bars: Bar[], at = Date.now()) {
  if (!bars.length) return;
  memory.set(key, { at, bars });
  try {
    localStorage.setItem(STORE + key, JSON.stringify({ at, bars: bars.slice(-400) }));
  } catch {
    // storage full or blocked; memory still has it
  }
}

/** The server's copy, put in the page so the first chart needs no request. */
export function seedCandles(symbol: string, tf: Timeframe, bars: Bar[], at: number) {
  const key = keyOf(symbol, tf);
  const have = memory.get(key);
  if (!have || have.at < at) remember(key, bars, at);
}

/** Whatever is on hand right now, without waiting. */
export function cachedCandles(symbol: string, tf: Timeframe): Bar[] | null {
  const key = keyOf(symbol, tf);
  const hit = memory.get(key);
  if (hit) return hit.bars;
  try {
    const raw = localStorage.getItem(STORE + key);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { at: number; bars: Bar[] };
    if (Date.now() - saved.at > KEEP_MS || !Array.isArray(saved.bars)) return null;
    memory.set(key, saved);
    return saved.bars;
  } catch {
    return null;
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fromRoute(symbol: string, tf: Timeframe): Promise<Bar[]> {
  const res = await fetch(`/api/perps/candles?symbol=${encodeURIComponent(symbol)}&tf=${tf}`);
  if (!res.ok) throw new Error(`candles ${res.status}`);
  const body = (await res.json()) as { bars: Bar[] };
  return body.bars ?? [];
}

async function fromPhoenix(symbol: string, tf: Timeframe): Promise<Bar[]> {
  const now = Date.now();
  // Last resort only, so the Phoenix SDK is loaded here rather than with the page.
  const { phoenix } = await import("./client");
  const page = await phoenix().api.candles().getCandlesV2(symbol, {
    timeframe: tf,
    from: now - TF_MS[tf] * 400,
    to: now,
    limit: 1000,
    includePartial: true,
  });
  return ((page as unknown as { bars: Bar[] }).bars ?? []).sort((a, b) => a.time - b.time);
}

/** Fresh candles, retried with backoff; one request per market and timeframe at a time. */
export function fetchCandles(symbol: string, tf: Timeframe): Promise<Bar[]> {
  const key = keyOf(symbol, tf);
  let p = inflight.get(key);
  if (p) return p;
  p = (async () => {
    let last: unknown;
    for (let i = 0; i < 4; i++) {
      try {
        const bars = await fromRoute(symbol, tf).catch(() => fromPhoenix(symbol, tf));
        remember(key, bars);
        return bars;
      } catch (e) {
        last = e;
        await wait(600 * 2 ** i);
      }
    }
    throw last;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Up to a thousand bars that closed before `before` (ms), oldest first; empty when there is no more history. */
export async function fetchOlderCandles(symbol: string, tf: Timeframe, before: number): Promise<Bar[]> {
  const res = await fetch(`/api/perps/candles?symbol=${encodeURIComponent(symbol)}&tf=${tf}&before=${before}`);
  if (!res.ok) throw new Error(`candles ${res.status}`);
  const body = (await res.json()) as { bars?: Bar[] };
  return (body.bars ?? []).filter((b) => b.time < before).sort((a, b) => a.time - b.time);
}

/** Start loading before anything asks, e.g. as soon as the terminal's first script runs. */
export function prefetchCandles(symbol: string, tf: Timeframe) {
  fetchCandles(symbol, tf).catch(() => {});
}
