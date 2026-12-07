import type { Metadata } from "next";
import { brand } from "@/brand";
import { ClientApp, type CandleSeed } from "@/components/ClientApp";
import { getCandles } from "@/lib/perps/candles-server";

export const metadata: Metadata = {
  title: `Trade | ${brand.name}`,
  description: brand.description,
};

/** The default market's candles ride along in the page, so the chart draws on the first frame. */
async function seed(): Promise<CandleSeed | null> {
  try {
    const got = await getCandles("SOL", "15m", 900);
    return got?.bars.length ? { symbol: "SOL", tf: "15m", at: got.at, bars: got.bars } : null;
  } catch {
    return null;
  }
}

/** The terminal lives in the layout so switching Perps / Predictions keeps streams and state. */
export default async function TradeLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <ClientApp seed={await seed()} />
      {children}
    </>
  );
}
