import type { Metadata } from "next";
import { brand } from "@/brand";
import { ClientApp, type CandleSeed } from "@/components/ClientApp";
import { getCandles } from "@/lib/perps/candles-server";

export const metadata: Metadata = {
  title: { default: `Trade | ${brand.name}`, template: `%s | ${brand.name}` },
  description: brand.description,
  alternates: { canonical: "/trade" },
  openGraph: {
    title: `Trade | ${brand.name}`,
    description: brand.description,
    url: "/trade",
    siteName: brand.name,
    type: "website",
    images: [{ url: "/brand/og-trade.png", width: 1200, height: 630, alt: `${brand.name} terminal` }],
  },
  twitter: {
    card: "summary_large_image",
    site: brand.x.handle,
    creator: brand.x.handle,
    title: `Trade | ${brand.name}`,
    description: brand.description,
    images: ["/brand/og-trade.png"],
  },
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
      <h1 className="sr-only">{brand.name} terminal</h1>
      <ClientApp seed={await seed()} />
      {children}
    </>
  );
}
