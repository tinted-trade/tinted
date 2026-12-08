/**
 * Phoenix candles through this site, cached for everyone: the chart loads from
 * here (and the CDN) instead of every browser asking Phoenix itself.
 */
import { NextResponse } from "next/server";
import { getCandles, getOlderCandles, isSymbol, isTimeframe } from "@/lib/perps/candles-server";
import { limit } from "@/server/guard";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const symbol = url.searchParams.get("symbol") ?? "";
  const tf = url.searchParams.get("tf") ?? "";
  if (!isSymbol(symbol) || !isTimeframe(tf)) return NextResponse.json({ error: "bad request" }, { status: 400 });

  // Older history, page by page, as the chart scrolls back.
  const before = url.searchParams.get("before");
  if (before != null) {
    const t = Number(before);
    if (!Number.isSafeInteger(t) || t <= 0) return NextResponse.json({ error: "bad request" }, { status: 400 });
    try {
      limit(req, "candles-older", 120);
      const bars = await getOlderCandles(symbol, tf, t);
      return NextResponse.json({ symbol, tf, bars }, { headers: { "Cache-Control": "public, max-age=3600, s-maxage=86400" } });
    } catch (e) {
      const status = (e as { status?: number }).status ?? 503;
      return NextResponse.json({ error: "unavailable" }, { status, headers: { "Cache-Control": "no-store" } });
    }
  }

  const got = await getCandles(symbol, tf);
  if (!got) return NextResponse.json({ error: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });

  return NextResponse.json(
    { symbol, tf, at: got.at, bars: got.bars },
    { headers: { "Cache-Control": "public, max-age=0, s-maxage=4, stale-while-revalidate=60" } },
  );
}
