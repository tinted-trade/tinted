/**
 * Phoenix candles fetched on the server, shared by every visitor. One upstream
 * request per symbol and timeframe every few seconds keeps Phoenix's per-IP rate
 * limit away from users, and a stale copy is served when Phoenix says no.
 */

const API = "https://perp-api.phoenix.trade";

export const TIMEFRAMES = ["1m", "5m", "15m", "1h", "4h", "1d"] as const;
export type ServerTimeframe = (typeof TIMEFRAMES)[number];

const TF_MS: Record<ServerTimeframe, number> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
};

export const BARS = 400;
const FRESH_MS = 4_000;

export type ServerBar = {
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

type Entry = { at: number; bars: ServerBar[] };
const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<ServerBar[]>>();

export const isTimeframe = (v: string): v is ServerTimeframe => (TIMEFRAMES as readonly string[]).includes(v);
export const isSymbol = (v: string) => /^[A-Za-z0-9]{1,24}$/.test(v);

async function upstream(symbol: string, tf: ServerTimeframe, timeoutMs: number): Promise<ServerBar[]> {
  const now = Date.now();
  const url = `${API}/v1/candles_v2/${encodeURIComponent(symbol)}?timeframe=${tf}&from=${now - TF_MS[tf] * BARS}&to=${now}&limit=1000&includePartial=true`;
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`phoenix candles ${res.status}`);
  const body = (await res.json()) as { bars?: ServerBar[] };
  return (body.bars ?? [])
    .map((b) => ({
      time: b.time,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      markOpen: b.markOpen,
      markHigh: b.markHigh,
      markLow: b.markLow,
      markClose: b.markClose,
      volumeQuote: b.volumeQuote,
    }))
    .sort((a, b) => a.time - b.time);
}

/** Candles for one market, at most a few seconds old; a stale copy if Phoenix is unavailable. */
export async function getCandles(symbol: string, tf: ServerTimeframe, timeoutMs = 4_000): Promise<{ bars: ServerBar[]; at: number } | null> {
  const key = `${symbol}:${tf}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit;
  let p = inflight.get(key);
  if (!p) {
    p = upstream(symbol, tf, timeoutMs).finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  try {
    const bars = await p;
    const entry = { at: Date.now(), bars };
    if (bars.length) cache.set(key, entry);
    return entry;
  } catch {
    return hit ?? null;
  }
}
