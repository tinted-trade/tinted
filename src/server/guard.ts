import { NextResponse } from "next/server";

/** Something the caller got wrong or cannot do, as opposed to an upstream failing. */
export class Refusal extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** Server secrets that must never appear in a response, even when a library echoes a URL. */
const SECRETS = () =>
  [process.env.HELIUS_API_KEY, process.env.JUPITER_API_KEY, process.env.SOLANA_RPC_URL?.trim()].filter((s): s is string => !!s && s.length > 6);

export const scrub = (text: string) => SECRETS().reduce((out, secret) => out.split(secret).join("[key]"), text);

const HEADERS = { "cache-control": "no-store" };

/** Runs a handler and turns anything it throws into a JSON error with secrets cut out. */
export async function answer<T>(run: () => Promise<T | Response>): Promise<Response> {
  try {
    const result = await run();
    return result instanceof Response ? result : NextResponse.json(result, { headers: HEADERS });
  } catch (e) {
    const status = e instanceof Refusal ? e.status : 502;
    if (!(e instanceof Refusal)) console.error("[api]", scrub(e instanceof Error ? e.stack ?? e.message : String(e)));
    return NextResponse.json({ error: scrub(e instanceof Error ? e.message : String(e)).slice(0, 300) }, { status, headers: HEADERS });
  }
}

const MINUTE = 60_000;
const windows = new Map<string, { start: number; count: number }>();

/** The client's IP as the host's proxy reports it. Vercel sets x-forwarded-for itself; behind another proxy, make sure it does too. */
const caller = (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";

/** Refuses a caller that used `name` more than `max` times in a minute. In memory, per server process. */
export function limit(req: Request, name: string, max: number) {
  // Browsers mark requests from other sites; only this site's own pages use these routes.
  if (req.headers.get("sec-fetch-site") === "cross-site") throw new Refusal("Not allowed.", 403);
  const now = Date.now();
  const key = `${name}:${caller(req)}`;
  const seen = windows.get(key);
  if (seen && now - seen.start < MINUTE) {
    if (++seen.count > max) throw new Refusal("Too many requests. Try again in a minute.", 429);
    return;
  }
  if (windows.size > 20_000) for (const [k, w] of windows) if (now - w.start >= MINUTE) windows.delete(k);
  windows.set(key, { start: now, count: 1 });
}
