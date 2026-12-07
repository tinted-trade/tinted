/** Phoenix markets and stats through this site, cached for everyone (see markets-server.ts). */
import { NextResponse } from "next/server";
import { getMarkets } from "@/lib/perps/markets-server";

export async function GET() {
  const got = await getMarkets();
  if (!got) return NextResponse.json({ error: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  return NextResponse.json(got, {
    headers: { "Cache-Control": "public, max-age=0, s-maxage=5, stale-while-revalidate=60" },
  });
}
