/**
 * Phoenix candles through this site, cached for everyone: the chart loads from
 * here (and the CDN) instead of every browser asking Phoenix itself.
 */
import { NextResponse } from "next/server";
import { getCandles, isSymbol, isTimeframe } from "@/lib/perps/candles-server";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const symbol = url.searchParams.get("symbol") ?? "";
  const tf = url.searchParams.get("tf") ?? "";
  if (!isSymbol(symbol) || !isTimeframe(tf)) return NextResponse.json({ error: "bad request" }, { status: 400 });

  const got = await getCandles(symbol, tf);
  if (!got) return NextResponse.json({ error: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });

  return NextResponse.json(
    { symbol, tf, at: got.at, bars: got.bars },
    { headers: { "Cache-Control": "public, max-age=0, s-maxage=4, stale-while-revalidate=60" } },
  );
}
