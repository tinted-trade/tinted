/**
 * Phoenix's market list and latest stats, fetched on the server and shared by every visitor,
 * so a page load never asks Phoenix directly and the per-IP rate limit stays away from users.
 */

const API = "https://perp-api.phoenix.trade";
const FRESH_MS = 5_000;

type Entry = { at: number; markets: unknown[]; stats: unknown | null };
let cache: Entry | null = null;
let inflight: Promise<Entry> | null = null;

async function getJson(path: string, timeoutMs: number) {
  const res = await fetch(`${API}${path}`, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`phoenix ${path} ${res.status}`);
  return res.json();
}

async function upstream(timeoutMs: number): Promise<Entry> {
  const [markets, stats] = await Promise.all([
    getJson("/v1/view/exchange/markets", timeoutMs),
    getJson("/v1/markets/stats/latest", timeoutMs).catch(() => null),
  ]);
  if (!Array.isArray(markets) || !markets.length) throw new Error("phoenix markets empty");
  // Keep the previous stats if only that call failed.
  return { at: Date.now(), markets, stats: stats ?? cache?.stats ?? null };
}

/** At most a few seconds old; a stale copy when Phoenix says no; null only if there has never been one. */
export async function getMarkets(timeoutMs = 4_000): Promise<Entry | null> {
  if (cache && Date.now() - cache.at < FRESH_MS) return cache;
  if (!inflight) inflight = upstream(timeoutMs).finally(() => (inflight = null));
  try {
    cache = await inflight;
    return cache;
  } catch {
    return cache;
  }
}
