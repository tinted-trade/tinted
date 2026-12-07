/** Jupiter's raw shapes in the terminal's terms: prices 0..1, dollars as numbers, times in ms. */
import type { RawEvent, RawMarket, RawPosition } from "./api";
import type { PredictionEvent, PredictionMarket, PredictionPosition, PredictionQuote, PredictionSide } from "./types";

const micro = (v: string | number | null | undefined): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n / 1_000_000 : null;
};

const secondsToMs = (v: number | null | undefined) => (typeof v === "number" && v > 0 ? v * 1000 : null);

export function toMarket(m: RawMarket): PredictionMarket {
  return {
    id: m.marketId,
    title: m.title ?? m.marketId,
    status: m.result ? "resolved" : m.status === "open" && m.lifecycleStatus !== "resolving" && m.lifecycleStatus !== "settled" ? "open" : "closed",
    yesPrice: micro(m.pricing?.buyYesPriceUsd),
    noPrice: micro(m.pricing?.buyNoPriceUsd),
    volumeUsd: typeof m.pricing?.volume === "number" ? m.pricing.volume : null,
    closeTime: m.closeTime ? m.closeTime * 1000 : null,
    result: m.result ?? null,
  };
}

/** Kalshi markets are legacy on Jupiter and refuse new buys, so they are left out. */
export const buyable = (m: RawMarket) => m.provider !== "kalshi";

export function toEvent(e: RawEvent): PredictionEvent {
  const close = e.metadata?.closeTime ? Date.parse(e.metadata.closeTime) : NaN;
  return {
    id: e.eventId,
    title: e.metadata?.title ?? e.eventId,
    category: e.category ?? null,
    imageUrl: e.metadata?.imageUrl ?? null,
    closeTime: Number.isFinite(close) ? close : null,
    volumeUsd: micro(e.volumeUsd),
    markets: (e.markets ?? []).filter(buyable).map(toMarket),
  };
}

export function toPosition(p: RawPosition): PredictionPosition {
  const contracts = Number(p.contractsDecimal ?? p.contracts);
  return {
    id: p.pubkey,
    marketId: p.marketId,
    eventTitle: p.eventMetadata?.title ?? p.eventId ?? "",
    marketTitle: p.marketMetadata?.title ?? p.marketId,
    side: p.isYes ? "yes" : "no",
    contracts: Number.isFinite(contracts) ? contracts : 0,
    avgPrice: micro(p.avgPriceUsd),
    markPrice: micro(p.markPriceUsd),
    valueUsd: micro(p.valueUsd),
    pnlUsd: micro(p.pnlUsd),
    claimable: p.claimable && !p.claimed,
    costUsd: micro(p.totalCostUsd),
    feesUsd: micro(p.feesPaidUsd),
    payoutUsd: micro(p.payoutUsd),
    eventId: p.eventId ?? null,
    imageUrl: p.eventMetadata?.imageUrl ?? null,
    closeTime: secondsToMs(p.settlementDate ?? p.marketMetadata?.closeTime ?? p.eventMetadata?.closeTime),
    marketStatus: p.marketMetadata?.result ? "resolved" : p.marketMetadata?.status === "open" ? "open" : "closed",
    result: p.marketMetadata?.result === "yes" || p.marketMetadata?.result === "no" ? p.marketMetadata.result : null,
    openedAt: secondsToMs(p.openedAt),
  };
}

/**
 * Fees grow with size and with uncertainty: contracts x price x (1 - price) times a rate. Jupiter's docs table fits a
 * rate of 0.07; real Polymarket orders built on mainnet (Dec 2026) came to about 0.04, which is used here. Only for a
 * quote when no funded wallet is given; a quote for a funded wallet comes from Jupiter itself.
 */
const FEE_RATE = 0.04;
export function estimateQuote(market: RawMarket, side: PredictionSide, amountUsdc: number): PredictionQuote {
  const price = micro(side === "yes" ? market.pricing?.buyYesPriceUsd : market.pricing?.buyNoPriceUsd);
  if (!price || price <= 0 || price >= 1) throw new Error("This market has no price for that side right now.");
  const feeFor = (contracts: number) => Math.ceil(FEE_RATE * contracts * price * (1 - price) * 100) / 100;
  let contracts = amountUsdc / price;
  for (let i = 0; i < 4; i++) contracts = Math.max(0, (amountUsdc - feeFor(contracts)) / price);
  contracts = Math.floor(contracts * 100) / 100;
  return { contracts, avgPrice: price, feeUsd: feeFor(contracts) };
}

export const sideOf = (isYes: boolean): PredictionSide => (isYes ? "yes" : "no");
