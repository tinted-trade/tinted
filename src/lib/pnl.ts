/**
 * One place for position arithmetic and its formatting, shared by the portfolio, the perps ledger and the
 * predictions ledger. Every figure is derived from what Phoenix and Jupiter report; nothing is estimated.
 *
 * Perps
 *   entry value   |size| x entry price: the notional when the position was opened
 *   value now     |size| x mark price: the notional at the current mark
 *   P&L           size x (mark - entry), signed size (Phoenix's unrealized P&L), less Tinted's Flight fee on the
 *                 opening of the size still held; before Phoenix's fees and funding
 *   on margin     P&L / margin posted (the return on the cash at risk)
 *   on notional   P&L / entry value (the move of the market itself, in the position's direction)
 *   leverage      value now / (margin + unrealized P&L): how many times the position's equity the exposure is
 *                 (Phoenix's equity, which the Flight fee already left when it was paid)
 *
 * Predictions
 *   cost          what the contracts cost, as Jupiter reports it (fees not included)
 *   value now     contracts x current price, as Jupiter reports it
 *   P&L           value now - cost - Tinted's fee on the buys still held; return is P&L / cost
 *   pays if right 1 USDC per contract
 */
import type { Position } from "@/lib/perps/trader";
import type { PredictionPosition } from "@/lib/predictions/types";
import { tintedFeesFor } from "@/lib/predictions/tinted-fee";

export interface PerpFigures {
  long: boolean;
  size: number;
  entry: number;
  mark: number;
  entryValue: number;
  value: number;
  /** Tinted's Flight fee on the size still held, already taken out of `pnl`. */
  tintedFee: number;
  pnl: number;
  onNotional: number | null;
  onMargin: number | null;
  margin: number | null;
  leverage: number | null;
  funding: number;
}

/** `tintedFee`: Tinted's Flight fee on the size still held (see `tintedOpenFee` in src/lib/portfolio.ts), 0 when none. */
export function perpFigures(p: Position, mark: number | null | undefined, tintedFee = 0): PerpFigures {
  const m = mark && Number.isFinite(mark) && mark > 0 ? mark : p.entry;
  const size = Math.abs(p.size);
  const entryValue = size * p.entry;
  const value = size * m;
  const unrealized = p.size * (m - p.entry);
  const pnl = unrealized - tintedFee;
  const margin = p.margin != null && p.margin > 0 ? p.margin : null;
  const equity = margin != null ? margin + unrealized : null;
  return {
    long: p.size > 0,
    size,
    entry: p.entry,
    mark: m,
    entryValue,
    value,
    tintedFee,
    pnl,
    onNotional: entryValue > 0 ? pnl / entryValue : null,
    onMargin: margin != null ? pnl / margin : null,
    margin,
    leverage: equity != null && equity > 0 ? value / equity : null,
    funding: p.funding ?? 0,
  };
}

export interface PredictionFigures {
  /** Tinted's fee on the buys of the contracts still held, already taken out of `pnl`. */
  tintedFees: number;
  cost: number | null;
  value: number | null;
  pnl: number | null;
  ret: number | null;
  payout: number;
  status: "open" | "closed" | "won" | "lost" | "claimable";
}

export function predictionFigures(p: PredictionPosition): PredictionFigures {
  const cost = p.costUsd ?? (p.avgPrice != null ? p.avgPrice * p.contracts : null);
  const value = p.valueUsd ?? (p.markPrice != null ? p.markPrice * p.contracts : null);
  const t = tintedFeesFor(p.id);
  const tintedFees = t.buy * (t.bought > 0 ? Math.min(1, p.contracts / t.bought) : 1);
  const gross = p.pnlUsd ?? (cost != null && value != null ? value - cost : null);
  const pnl = gross == null ? null : gross - tintedFees;
  const won = p.result != null && p.result === p.side;
  const status: PredictionFigures["status"] = p.claimable
    ? "claimable"
    : p.marketStatus === "resolved"
      ? won
        ? "won"
        : "lost"
      : p.marketStatus === "closed"
        ? "closed"
        : "open";
  return {
    tintedFees,
    cost,
    value,
    pnl,
    ret: cost && pnl != null ? pnl / cost : null,
    payout: p.payoutUsd ?? p.contracts,
    status,
  };
}

export const STATUS_LABEL: Record<PredictionFigures["status"], string> = {
  open: "Open",
  closed: "Waiting for result",
  won: "Won",
  lost: "Lost",
  claimable: "Ready to claim",
};

/** Tailwind text colour for a signed amount. Zero and unknown stay muted. */
export const toneOf = (v: number | null | undefined) => (v == null || !Number.isFinite(v) || Math.abs(v) < 1e-9 ? "text-muted" : v > 0 ? "text-up" : "text-down");

/**
 * Price in cents for prediction contracts: 0.62 is 62¢, 0.006 is 0.6¢, 0.997 is 99.7¢ (never a rounded 100¢,
 * which would read as a sure thing). The landing's example card uses the same rule.
 */
export const cents = (p: number | null | undefined) =>
  p == null || !Number.isFinite(p) ? "-" : `${(p * 100).toFixed(p < 0.1 || (p > 0.99 && p < 1) ? 1 : 0)}¢`;

/** A signed percentage: plus for gains, minus for losses, fewer decimals as it grows. */
export function fmtReturn(v: number | null | undefined, decimals = 2): string {
  if (v == null || !Number.isFinite(v)) return "-";
  const abs = Math.abs(v * 100);
  const d = abs >= 1000 ? 0 : abs >= 100 ? 1 : decimals;
  return `${v > 0 ? "+" : v < 0 ? "-" : ""}${abs.toFixed(d)}%`;
}

export const fmtLeverage = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? "-" : `${v >= 10 ? v.toFixed(0) : v.toFixed(1)}x`);

/** "4h", "3d": how long ago, short. */
export function fmtAge(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return "-";
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export function fmtDay(ms: number | null | undefined): string {
  if (!ms) return "-";
  return new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}
