/**
 * Shareable P&L cards: what goes on a card, and the text for the post.
 *
 * A card carries the market, the side, leverage, entry and mark or exit, and the result. It never carries a
 * wallet address, a balance, a size, a time or anything else that could tie it to the trader's account. The
 * dollar figure is optional: with it off the card shows the return alone.
 * Drawing is in src/lib/share-card.ts; the dialog is src/components/share/ShareDialog.tsx.
 */
import { brand } from "@/brand";
import { fmtPrice, fmtSignedUsd } from "@/lib/format";
import type { Position } from "@/lib/perps/trader";
import { cents, fmtLeverage, fmtReturn, STATUS_LABEL, type PerpFigures, type PredictionFigures } from "@/lib/pnl";
import type { PerpRecord, PredictionOutcome } from "@/lib/portfolio";
import type { PredictionPosition } from "@/lib/predictions/types";
import { ASSET_ICONS } from "@/lib/asset-icons";

export interface ShareCard {
  kind: "perp" | "prediction";
  /** "SOL" for a perp, the event title for a prediction. */
  title: string;
  /** The outcome's own name under a prediction's event, when it differs. */
  subtitle: string | null;
  /**
   * The market's own icon for a perp. Predictions carry none: their pictures sit on other hosts without CORS,
   * which would taint the canvas, so the card leaves them out.
   */
  image: string | null;
  side: "long" | "short" | "yes" | "no";
  leverage: string | null;
  /** The return as a fraction, and what it is measured on ("on margin", "on cost"). */
  ret: number;
  retOn: string;
  /** Net P&L in USD; left off the card when the trader hides it. */
  pnl: number | null;
  figures: { k: string; v: string }[];
  status: string;
}

export const SIDE_LABEL: Record<ShareCard["side"], string> = { long: "Long", short: "Short", yes: "Yes", no: "No" };
export const isUp = (c: ShareCard) => c.ret > 0 || (c.ret === 0 && (c.pnl ?? 0) >= 0);

const perpIcon = (symbol: string) => (ASSET_ICONS.has(symbol) ? `/assets/markets/${encodeURIComponent(symbol)}.webp` : null);
const priceDecimals = (d: number | undefined) => (d == null ? undefined : Math.max(d, 2));

/** An open perp, from the same figures its row shows. */
export function perpCard(p: Position, f: PerpFigures, decimals?: number): ShareCard | null {
  const ret = f.onMargin ?? f.onNotional;
  if (ret == null || !Number.isFinite(ret)) return null;
  return {
    kind: "perp",
    title: p.symbol,
    subtitle: null,
    image: perpIcon(p.symbol),
    side: f.long ? "long" : "short",
    leverage: f.leverage != null ? fmtLeverage(f.leverage) : null,
    ret,
    retOn: f.onMargin != null ? "on margin" : "on notional",
    pnl: f.pnl,
    figures: [
      { k: "Entry price", v: fmtPrice(f.entry, priceDecimals(decimals)) },
      { k: "Mark price", v: fmtPrice(f.mark, decimals) },
    ],
    status: "Open",
  };
}

/** A closed perp, from Phoenix's position record (net of fees and funding). */
export function perpRecordCard(r: PerpRecord, reason: string, decimals?: number): ShareCard | null {
  const entryValue = r.entrySize * r.avgEntry;
  if (!entryValue) return null;
  return {
    kind: "perp",
    title: r.symbol,
    subtitle: null,
    image: perpIcon(r.symbol),
    side: r.side,
    leverage: null,
    ret: r.netPnl / entryValue,
    retOn: "on notional",
    pnl: r.netPnl,
    figures: [
      { k: "Entry price", v: fmtPrice(r.avgEntry, priceDecimals(decimals)) },
      { k: "Exit price", v: fmtPrice(r.avgExit, priceDecimals(decimals)) },
    ],
    status: reason,
  };
}

/** An open or resolved prediction, from the same figures its row shows. */
export function predictionCard(p: PredictionPosition, f: PredictionFigures): ShareCard | null {
  if (f.ret == null || !Number.isFinite(f.ret)) return null;
  const settled = f.status === "won" || f.status === "lost" || f.status === "claimable";
  return {
    kind: "prediction",
    title: p.eventTitle,
    subtitle: p.marketTitle && p.marketTitle !== p.eventTitle ? p.marketTitle : null,
    image: null,
    side: p.side === "yes" ? "yes" : "no",
    leverage: null,
    ret: f.ret,
    retOn: "on cost",
    pnl: f.pnl,
    figures: [
      { k: "Average price", v: cents(p.avgPrice) },
      settled ? { k: "Paid", v: f.status === "lost" ? "0¢" : "100¢" } : { k: "Price now", v: cents(p.markPrice) },
    ],
    status: f.status === "claimable" ? "Won" : STATUS_LABEL[f.status],
  };
}

/** A closed prediction: sold, won or lost. */
export function predictionOutcomeCard(r: PredictionOutcome): ShareCard | null {
  if (!r.cost || !r.contracts) return null;
  const exit = r.kind === "won" ? "100¢" : r.kind === "lost" ? "0¢" : cents(r.returned / r.contracts);
  return {
    kind: "prediction",
    title: r.eventTitle,
    subtitle: r.marketTitle && r.marketTitle !== r.eventTitle ? r.marketTitle : null,
    image: null,
    side: r.side,
    leverage: null,
    ret: r.realizedPnl / r.cost,
    retOn: "on cost",
    pnl: r.realizedPnl,
    figures: [
      { k: "Average price", v: cents(r.cost / r.contracts) },
      { k: r.kind === "sold" ? "Sold at" : "Paid", v: exit },
    ],
    status: r.kind === "sold" ? "Sold" : r.kind === "won" ? "Won" : "Lost",
  };
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Short text for the post. The image is attached by the trader. */
export function postText(c: ShareCard, showUsd: boolean): string {
  const ret = fmtReturn(c.ret);
  const usd = showUsd && c.pnl != null ? ` (${fmtSignedUsd(c.pnl)})` : "";
  const what =
    c.kind === "perp" ? `${c.title} ${c.side}${c.leverage ? ` ${c.leverage}` : ""}` : `${SIDE_LABEL[c.side]} on "${clip(c.title, 70)}"`;
  return `${what}, ${ret}${usd} on ${brand.name}\n\n${brand.url.replace(/^https?:\/\//, "")}`;
}

export function postUrl(c: ShareCard, showUsd: boolean): string {
  return `https://x.com/intent/post?text=${encodeURIComponent(postText(c, showUsd))}`;
}

/** A file name without anything personal in it: tinted-sol-long.png. */
export function fileName(c: ShareCard): string {
  const slug = (c.kind === "perp" ? c.title : "prediction").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${brand.storagePrefix}-${slug || "trade"}-${c.side}.png`;
}
