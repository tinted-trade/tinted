/**
 * Search over every active Jupiter prediction event.
 *
 * Jupiter's own /events/search ranks loosely ("MLS" puts four other leagues first) and returns events without their
 * markets, so nothing it finds can be traded from the list. Instead this keeps an in-memory index of all active
 * events with their markets (about 10k events, paged 100 at a time), refreshed in the background, and ranks matches
 * itself: whole words in the title and tags first, then prefixes, then market names, then volume.
 *
 * While the first index is still being built (a cold server), a search falls back to Jupiter's search and fetches
 * each hit's markets, so the first visitor still gets tradable results.
 */
import { JUPITER_PREDICTION_URL, type Page, type RawEvent } from "@/lib/predictions/api";

const PAGE = 100;
const MAX_EVENTS = 20_000;
const CONCURRENCY = 6;
const REFRESH_MS = 3 * 60_000;
const COLD_WAIT_MS = 2_500;

type Doc = {
  event: RawEvent;
  title: string[];
  tags: Set<string>;
  markets: string[];
  rest: string;
  volume: number;
};

let docs: Doc[] = [];
let builtAt = 0;
let building: Promise<void> | null = null;

const headers = () => {
  const h: Record<string, string> = { accept: "application/json" };
  const key = process.env.JUPITER_API_KEY?.trim();
  if (key) h["x-api-key"] = key;
  return h;
};

async function get<T>(path: string, params: Record<string, string | number | boolean>): Promise<T> {
  const url = new URL(`${JUPITER_PREDICTION_URL}/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: headers(), cache: "no-store", signal: AbortSignal.timeout(20_000) });
    if (res.ok) return (await res.json()) as T;
    if (res.status === 429 && attempt < 4) {
      await new Promise((r) => setTimeout(r, 1_500 * (attempt + 1)));
      continue;
    }
    throw new Error(`Jupiter ${path} answered ${res.status}`);
  }
}

/** Lowercase, accents removed, punctuation turned into spaces. */
export function normalize(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9.$%]+/g, " ")
    .trim();
}

const words = (text: string) => normalize(text).split(" ").filter(Boolean);

const tradable = (e: RawEvent) => e.isActive !== false && (e.markets ?? []).some((m) => m.status === "open");

function toDoc(event: RawEvent): Doc {
  const markets = (event.markets ?? []).filter((m) => m.status === "open");
  return {
    event,
    title: words(event.metadata?.title ?? ""),
    tags: new Set([...(event.tags ?? []), event.category, event.subcategory].filter(Boolean).flatMap((t) => words(t))),
    markets: markets.flatMap((m) => words([m.title, ...(m.outcomes ?? [])].filter(Boolean).join(" "))),
    rest: normalize([event.metadata?.subtitle, event.metadata?.series, event.eventId].filter(Boolean).join(" ")),
    volume: Number(event.volumeUsd ?? 0) / 1_000_000 || 0,
  };
}

async function build(): Promise<void> {
  const found: RawEvent[] = [];
  let next = 0;
  let done = false;
  const worker = async () => {
    while (!done && next < MAX_EVENTS) {
      const start = next;
      next += PAGE;
      const page = await get<Page<RawEvent>>("events", { start, end: start + PAGE, sortBy: "volume", sortDirection: "desc", includeMarkets: true });
      if (!page.data?.length) {
        done = true;
        return;
      }
      found.push(...page.data);
      if (page.data.length < PAGE) done = true;
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const seen = new Set<string>();
  docs = found.filter((e) => tradable(e) && !seen.has(e.eventId) && seen.add(e.eventId)).map(toDoc);
  builtAt = Date.now();
}

function refresh(): Promise<void> {
  if (!building) {
    building = build()
      .catch((e) => console.error("[predictions] index build failed:", e instanceof Error ? e.message : e))
      .finally(() => {
        building = null;
      });
  }
  return building;
}

/** Score one event against the query words; 0 means it doesn't match every word. */
function score(doc: Doc, terms: string[], phrase: string): number {
  let total = 0;
  for (const term of terms) {
    let best = 0;
    if (doc.title.includes(term)) best = 10;
    else if (doc.tags.has(term)) best = 8;
    else if (doc.title.some((w) => w.startsWith(term))) best = 6;
    else if (doc.markets.includes(term)) best = 4;
    else if ([...doc.tags].some((t) => t.startsWith(term))) best = 3;
    else if (doc.markets.some((w) => w.startsWith(term))) best = 2;
    else if (term.length >= 3 && doc.rest.includes(term)) best = 1;
    if (!best) return 0;
    total += best;
  }
  if (terms.length > 1 && doc.title.join(" ").includes(phrase)) total += 6;
  // Volume only orders equally good matches.
  return total + Math.log10(1 + doc.volume) / 100;
}

function rank(query: string, limit: number): RawEvent[] {
  const terms = words(query);
  if (!terms.length) return [];
  const phrase = terms.join(" ");
  return docs
    .map((doc) => ({ doc, s: score(doc, terms, phrase) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.doc.event);
}

/** Cold-start path: Jupiter's search, then each hit's markets, keeping only tradable events whose text matches. */
async function fallback(query: string, limit: number): Promise<RawEvent[]> {
  const hits = await get<Page<RawEvent>>("events/search", { query, limit: 20 });
  const full = await Promise.all(
    (hits.data ?? []).map((e) => get<RawEvent>(`events/${encodeURIComponent(e.eventId)}`, { includeMarkets: true }).catch(() => null)),
  );
  const pool = full.filter((e): e is RawEvent => !!e && tradable(e)).map(toDoc);
  const terms = words(query);
  const phrase = terms.join(" ");
  return pool
    .map((doc) => ({ doc, s: score(doc, terms, phrase) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.doc.event);
}

export async function searchEvents(query: string, limit = 40): Promise<Page<RawEvent>> {
  const n = Math.min(60, Math.max(1, limit));
  const stale = Date.now() - builtAt > REFRESH_MS;
  if (stale) {
    const pending = refresh();
    if (!docs.length) {
      const ready = await Promise.race([pending.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), COLD_WAIT_MS))]);
      if (!ready || !docs.length) {
        const data = await fallback(query, n);
        return { data };
      }
    }
  }
  return { data: rank(query, n) };
}

/** Starts a background rebuild when the index is missing or old; never waits. */
export function warmIndex(): void {
  if (Date.now() - builtAt > REFRESH_MS) void refresh();
}

/** For a health check: how many events the index holds and how old it is. */
export const indexState = () => ({ events: docs.length, ageMs: builtAt ? Date.now() - builtAt : null });
