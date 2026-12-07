/**
 * Relay to Jupiter's Prediction Market API. Adds JUPITER_API_KEY (optional: without it Jupiter allows about one
 * request every two seconds) and passes on only the documented endpoints. Public reads are cached briefly so many
 * tabs share one upstream call.
 *
 * Jupiter refuses buy orders from US, South Korean and Australian IP addresses with `unsupported_region`. Orders are
 * built here, so the server's own region is what Jupiter sees: run it outside those countries.
 */
import { JUPITER_PREDICTION_URL, RELAY_PATHS } from "@/lib/predictions/api";
import { Refusal, scrub } from "../guard";

const CACHEABLE = /^(events|events\/.+|markets\/.+|orderbook\/.+|trading-status|trades|leaderboards)$/;
const TTL_MS = 5_000;
const cache = new Map<string, { at: number; status: number; body: string }>();

export async function relayJupiter(method: "GET" | "POST" | "DELETE", path: string[], req: Request): Promise<Response> {
  const name = path.join("/");
  if (path.some((p) => p === "." || p === "..") || !RELAY_PATHS[method].some((re) => re.test(name))) throw new Refusal("Not available here.", 404);
  const url = new URL(`${JUPITER_PREDICTION_URL}/${name}`);
  for (const [k, v] of new URL(req.url).searchParams) url.searchParams.append(k, v);

  const key = `${method} ${url.pathname}${url.search}`;
  const hit = method === "GET" && CACHEABLE.test(name) ? cache.get(key) : undefined;
  if (hit && Date.now() - hit.at < TTL_MS) return json(hit.status, hit.body);

  const headers: Record<string, string> = { accept: "application/json" };
  const apiKey = process.env.JUPITER_API_KEY?.trim();
  if (apiKey) headers["x-api-key"] = apiKey;
  let body: string | undefined;
  if (method !== "GET") {
    body = await req.text();
    if (body.length > 64_000) throw new Refusal("Request too large.", 413);
    if (body) headers["content-type"] = "application/json";
  }
  const res = await fetch(url, { method, headers, body, cache: "no-store", signal: AbortSignal.timeout(30_000) });
  const text = scrub(await res.text());
  if (method === "GET" && CACHEABLE.test(name) && res.ok) {
    if (cache.size > 2_000) cache.clear();
    cache.set(key, { at: Date.now(), status: res.status, body: text });
  }
  return json(res.status, text);
}

const json = (status: number, body: string) => new Response(body, { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
