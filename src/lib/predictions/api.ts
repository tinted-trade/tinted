/**
 * Jupiter Prediction Market API (https://api.jup.ag/prediction/v1), raw. Works in the browser against this site's
 * relay (`/api/predictions`, which adds JUPITER_API_KEY on the server) and in Node against Jupiter directly.
 *
 * Money and prices are micro USD (1,000,000 = $1). Contract quantities come as `*Micro` strings (1,000,000 = one
 * contract) and must be parsed with BigInt. Runtime imports are none, so scripts can load this file directly.
 */

export const JUPITER_PREDICTION_URL = "https://api.jup.ag/prediction/v1";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const JUPUSD_MINT = "JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD";
/** Jupiter refuses buys under $5. */
export const MIN_ORDER_MICRO_USD = 5_000_000n;
/** The Prediction API caps Jupiter Forecast (bisonfi) orders at $1,000. */
export const FORECAST_MAX_MICRO_USD = 1_000_000_000n;

export type Provider = "polymarket" | "kalshi" | "bisonfi";

export type RawPricing = {
  buyYesPriceUsd: number | null;
  buyNoPriceUsd: number | null;
  sellYesPriceUsd: number | null;
  sellNoPriceUsd: number | null;
  volume?: number;
};

export type RawMarket = {
  marketId: string;
  eventId?: string;
  provider?: Provider;
  title?: string;
  status: "open" | "closed" | "cancelled";
  result: "yes" | "no" | null;
  openTime: number;
  closeTime: number;
  resolveAt: string | number | null;
  imageUrl?: string | null;
  rulesPrimary?: string;
  outcomes?: string[];
  marketOptions?: { label: string; buyYes: boolean }[];
  isTeamMarket?: boolean;
  outcomeMint?: string | null;
  tradable?: boolean;
  lifecycleStatus?: "open" | "resolving" | "settled";
  pricing?: RawPricing;
};

export type RawEvent = {
  eventId: string;
  isActive: boolean;
  isLive: boolean;
  category: string;
  subcategory: string;
  tags?: string[];
  metadata?: { title?: string; subtitle?: string; imageUrl?: string; closeTime?: string; slug?: string; series?: string };
  markets?: RawMarket[];
  volumeUsd: string;
  volume24hr?: string;
  closeCondition: string;
  beginAt: string | null;
  rulesPdf: string;
};

export type Page<T> = { data: T[]; pagination?: { start: number; end: number; total: number; hasNext: boolean } };

export type RawOrderBuild = {
  /** Base64 version 0 transaction. Jupiter has already signed its own slot; the owner signs the rest. */
  transaction: string | null;
  txMeta: { blockhash: string; lastValidBlockHeight: number } | null;
  externalOrderId: string | null;
  requiredSigners?: string[];
  execution?: { endpoint: string; context: Record<string, unknown> };
  executionModel?: "atomic_swap" | null;
  settlement?: "auto" | null;
  order: {
    orderPubkey: string | null;
    positionPubkey: string;
    marketId: string;
    isBuy: boolean;
    isYes: boolean;
    contractsMicro?: string;
    contractsDecimal?: string;
    maxBuyPriceUsd: string | null;
    minSellPriceUsd: string | null;
    orderCostUsd: string;
    newAvgPriceUsd: string;
    newPayoutUsd: string;
    estimatedTotalFeeUsd: string;
    slippageBps?: number;
  };
};

export type RawClaimBuild = {
  transaction: string;
  txMeta: { blockhash: string; lastValidBlockHeight: number };
  position: { positionPubkey: string; payoutAmountUsd: string; contractsMicro?: string };
};

export type RawPosition = {
  pubkey: string;
  ownerPubkey: string;
  marketId: string;
  isYes: boolean;
  contractsMicro?: string;
  contractsDecimal?: string;
  contracts: string;
  totalCostUsd: string;
  valueUsd: string | null;
  avgPriceUsd: string;
  markPriceUsd: string | null;
  sellPriceUsd: string | null;
  pnlUsd: string | null;
  pnlUsdAfterFees: string | null;
  openOrders: number;
  claimed: boolean;
  claimable: boolean;
  payoutUsd: string;
  eventId: string;
  feesPaidUsd?: string;
  openedAt?: number;
  settlementDate?: number | null;
  claimableAt?: number | null;
  eventMetadata?: { title?: string; imageUrl?: string; closeTime?: number };
  marketMetadata?: { title?: string; status?: string; result?: string | null; closeTime?: number };
};

/** One entry of /history: orders, fills, settlements and claims, newest first. Money and prices in micro USD. */
export type RawHistoryEvent = {
  id: number;
  eventType: string;
  signature: string;
  timestamp: number;
  /** The order account the event belongs to; empty for claims and settlements. */
  orderPubkey?: string | null;
  positionPubkey: string;
  marketId: string;
  isBuy: boolean;
  isYes: boolean;
  filledContractsDecimal?: string;
  contractsSettledDecimal?: string;
  avgFillPriceUsd?: string;
  totalCostUsd?: string;
  grossProceedsUsd?: string;
  netProceedsUsd?: string;
  feeUsd?: string | null;
  realizedPnl?: string | null;
  payoutAmountUsd?: string;
  eventId?: string;
  eventMetadata?: { title?: string; imageUrl?: string };
  marketMetadata?: { title?: string; result?: string | null };
};

export type RawOrderbook = { yes: [number, number][]; no: [number, number][]; yes_dollars: [string, number][]; no_dollars: [string, number][] } | null;

export type RawExecute = { status: "Success" | "Failed"; signature: string | null; error: string | null; requestId?: string };

export type RawOrderStatus = { status: "created" | "partiallyfilled" | "filled" | "failed" | string; latestEventType?: string; latestSignature?: string; history?: unknown[] };

/** A Jupiter error, with its machine code (`unsupported_region`, `kalshi_buys_disabled`, ...) when it gave one. */
export class PredictionsError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "PredictionsError";
    this.status = status;
    this.code = code;
  }
}

const READABLE: Record<string, string> = {
  unsupported_region: "Prediction market buys are not available from this region (Jupiter blocks the US, South Korea and Australia).",
  kalshi_buys_disabled: "This market no longer takes new buys.",
  simulation_failed_unknown: "Jupiter could not build this order for this wallet. Check that it holds enough USDC and a little SOL.",
};

export type Options = { base?: string; apiKey?: string; fetch?: typeof fetch };

export function createPredictionsApi({ base = JUPITER_PREDICTION_URL, apiKey, fetch: doFetch = fetch }: Options = {}) {
  async function call<T>(method: "GET" | "POST" | "DELETE", path: string, query?: Record<string, string | number | boolean | undefined>, body?: unknown): Promise<T> {
    const url = new URL(`${base.replace(/\/$/, "")}/${path}`, typeof window === "undefined" ? undefined : window.location.origin);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (apiKey) headers["x-api-key"] = apiKey;
    const res = await doFetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store" });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const err = (json ?? {}) as { message?: string; error?: string; code?: string };
      const code = err.code;
      throw new PredictionsError((code && READABLE[code]) || err.message || err.error || `Jupiter answered ${res.status}`, res.status, code);
    }
    return json as T;
  }

  return {
    events: (q: { provider?: Provider; category?: string; subcategory?: string; tags?: string; filter?: "new" | "live" | "trending" | "upcoming"; sortBy?: "volume" | "beginAt"; sortDirection?: "asc" | "desc"; start?: number; end?: number; includeMarkets?: boolean } = {}) =>
      call<Page<RawEvent>>("GET", "events", { includeMarkets: true, ...q }),
    search: (query: string, limit = 20, provider?: Provider) => call<Page<RawEvent>>("GET", "events/search", { query, limit: Math.min(60, Math.max(1, limit)), provider }),
    event: (eventId: string) => call<RawEvent>("GET", `events/${encodeURIComponent(eventId)}`, { includeMarkets: true }),
    market: (marketId: string) => call<RawMarket>("GET", `markets/${encodeURIComponent(marketId)}`),
    orderbook: (marketId: string) => call<RawOrderbook>("GET", `orderbook/${encodeURIComponent(marketId)}`),
    tradingStatus: () => call<{ trading_active: boolean }>("GET", "trading-status"),
    positions: (ownerPubkey: string, start = 0, end = 50) => call<Page<RawPosition>>("GET", "positions", { ownerPubkey, start, end }),
    orders: (ownerPubkey: string) => call<Page<Record<string, unknown>>>("GET", "orders", { ownerPubkey }),
    orderStatus: (orderPubkey: string) => call<RawOrderStatus>("GET", `orders/status/${encodeURIComponent(orderPubkey)}`),
    history: (ownerPubkey: string, start = 0, end = 100) => call<Page<RawHistoryEvent>>("GET", "history", { ownerPubkey, start, end }),
    /** An unsigned buy. `depositAmount` is in the mint's smallest unit (USDC: 6 decimals). */
    buildBuy: (p: { ownerPubkey: string; marketId: string; isYes: boolean; depositAmount: bigint; depositMint?: string }) =>
      call<RawOrderBuild>("POST", "orders", undefined, {
        ownerPubkey: p.ownerPubkey,
        marketId: p.marketId,
        isYes: p.isYes,
        isBuy: true,
        depositAmount: p.depositAmount.toString(),
        depositMint: p.depositMint ?? USDC_MINT,
      }),
    /** An unsigned sell of part of a position, in micro contracts. */
    buildSell: (p: { ownerPubkey: string; positionPubkey: string; isYes: boolean; contractsMicro: bigint }) =>
      call<RawOrderBuild>("POST", "orders", undefined, { ownerPubkey: p.ownerPubkey, positionPubkey: p.positionPubkey, isYes: p.isYes, isBuy: false, contractsMicro: p.contractsMicro.toString() }),
    /** An unsigned sell of a whole position. */
    buildClose: (positionPubkey: string, ownerPubkey: string) => call<RawOrderBuild>("DELETE", `positions/${encodeURIComponent(positionPubkey)}`, undefined, { ownerPubkey }),
    /** An unsigned claim of a resolved, winning position. Sent straight to Solana, not through `execute`. */
    buildClaim: (positionPubkey: string, ownerPubkey: string) => call<RawClaimBuild>("POST", `positions/${encodeURIComponent(positionPubkey)}/claim`, undefined, { ownerPubkey }),
    /** Hands a signed order to Jupiter, which lands it and starts the fill. */
    execute: (signedTransaction: string, context?: Record<string, unknown>) => call<RawExecute>("POST", "execute", undefined, { signedTransaction, ...(context ? { context } : {}) }),
  };
}

export type PredictionsApi = ReturnType<typeof createPredictionsApi>;

/** The paths the server relay passes on, by method. Everything else is refused there. */
export const RELAY_PATHS: Record<"GET" | "POST" | "DELETE", RegExp[]> = {
  GET: [
    /^events$/,
    /^events\/search$/,
    /^events\/scores$/,
    /^events\/suggested\/[1-9A-HJ-NP-Za-km-z]{32,44}$/,
    /^events\/[A-Za-z0-9_.:-]{1,120}$/,
    /^events\/[A-Za-z0-9_.:-]{1,120}\/(markets|score)$/,
    /^events\/[A-Za-z0-9_.:-]{1,120}\/markets\/[A-Za-z0-9_.:-]{1,120}$/,
    /^markets\/[A-Za-z0-9_.:-]{1,120}$/,
    /^orderbook\/[A-Za-z0-9_.:-]{1,120}$/,
    /^trading-status$/,
    /^positions$/,
    /^positions\/[1-9A-HJ-NP-Za-km-z]{32,44}$/,
    /^orders$/,
    /^orders\/(status\/)?[1-9A-HJ-NP-Za-km-z]{32,44}$/,
    /^history$/,
    /^trades$/,
    /^forecast$/,
    /^profiles\/[1-9A-HJ-NP-Za-km-z]{32,44}(\/pnl-history)?$/,
    /^leaderboards$/,
  ],
  POST: [/^orders$/, /^execute$/, /^positions\/[1-9A-HJ-NP-Za-km-z]{32,44}\/claim$/],
  DELETE: [/^positions$/, /^positions\/[1-9A-HJ-NP-Za-km-z]{32,44}$/],
};
