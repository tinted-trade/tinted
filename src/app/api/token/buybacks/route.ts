/**
 * Every $TINTED buyback: the log in src/data/token-buybacks.json merged with the burns read from the chain
 * (see chain.ts), with their totals. Empty before launch. The chain read is cached for a minute for everyone.
 */
import { NextResponse } from "next/server";
import { buybackStats, mergeBuybacks, token } from "@/lib/token";
import { answer, limit } from "@/server/guard";
import { chainBuybacks } from "./chain";

export const dynamic = "force-dynamic";

export const GET = (req: Request) =>
  answer(async () => {
    limit(req, "token-buybacks", 120);
    const buybacks = mergeBuybacks(token.buybacks, await chainBuybacks());
    return NextResponse.json(
      { buybacks, stats: buybackStats(buybacks) },
      { headers: { "Cache-Control": "public, max-age=0, s-maxage=60, stale-while-revalidate=300" } },
    );
  });
