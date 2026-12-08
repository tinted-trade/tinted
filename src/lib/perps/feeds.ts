"use client";

import { useEffect } from "react";
import { useMarkets } from "./market-store";
import type { BookLevel, MarketMeta, MarketStat, TapeTrade } from "./types";

/*
 * The Phoenix SDK loads on first use, so pages that only show prices (the landing) do not carry it in their first
 * scripts. The terminal imports it elsewhere anyway, so there this resolves at once.
 */
const client = () => import("./client");

/** A stream opened once the Phoenix SDK has loaded. Errors surface on the first read, where `consume` catches them. */
async function* lazily<T>(open: (c: Awaited<ReturnType<typeof client>>) => AsyncIterable<T>): AsyncIterable<T> {
  yield* open(await client());
}

/** Runs an async stream until aborted, restarting it after errors. */
export function consume<T>(
  open: (signal: AbortSignal) => AsyncIterable<T>,
  onItem: (item: T) => void,
  signal: AbortSignal,
  onState?: (live: boolean) => void,
) {
  (async () => {
    let backoff = 1000;
    while (!signal.aborted) {
      try {
        for await (const item of open(signal)) {
          if (signal.aborted) return;
          backoff = 1000;
          onItem(item);
        }
      } catch (e) {
        if (signal.aborted) return;
        console.warn("stream error", e);
        onState?.(false);
      }
      if (signal.aborted) return;
      await new Promise((r) => setTimeout(r, backoff));
      backoff = Math.min(backoff * 2, 15_000);
    }
  })();
}

const decimalsOf = (step: number) => Math.max(0, Math.round(-Math.log10(step)));

type RawMarket = {
  symbol: string;
  marketStatus: string;
  tickSize: number;
  baseLotsDecimals: number;
  takerFee: number;
  makerFee: number;
  leverageTiers?: { maxLeverage: number }[];
  metadata?: {
    name?: string;
    logoUri?: string | null;
    assetClass?: string | null;
    classifications?: string[];
  } | null;
};

export function toMarketMeta(m: RawMarket): MarketMeta {
  // Rounded so float noise (0.009999999) doesn't leak into price formatting and axis labels.
  const priceTick = Number((m.tickSize * 1e-6 * 10 ** m.baseLotsDecimals).toPrecision(10));
  const sizeStep = 10 ** -m.baseLotsDecimals;
  return {
    symbol: m.symbol,
    name: m.metadata?.name ?? m.symbol,
    logoUri: m.metadata?.logoUri ?? null,
    assetClass: m.metadata?.assetClass ?? null,
    status: m.marketStatus,
    tickSize: m.tickSize,
    baseLotsDecimals: m.baseLotsDecimals,
    priceTick,
    priceDecimals: decimalsOf(priceTick),
    sizeStep,
    sizeDecimals: m.baseLotsDecimals,
    maxLeverage: Math.max(1, ...(m.leverageTiers ?? []).map((t) => t.maxLeverage)),
    takerFee: m.takerFee,
    makerFee: m.makerFee,
    featured: (m.metadata?.classifications ?? []).includes("featured"),
  };
}

type RawStat = {
  markPrice: number;
  oraclePrice: number;
  prevDayMarkPrice: number;
  dayVolumeUsd: number;
  openInterest: number;
  currentFundingRate: number;
  midPrice?: number;
};

const toStat = (s: RawStat): MarketStat => ({
  markPrice: s.markPrice,
  oraclePrice: s.oraclePrice,
  prevDayMarkPrice: s.prevDayMarkPrice,
  dayVolumeUsd: s.dayVolumeUsd,
  openInterest: s.openInterest,
  fundingRate: s.currentFundingRate,
  midPrice: s.midPrice,
});

/** This site's shared copy first; Phoenix directly only if the site's route is unavailable. */
async function fetchMarkets(): Promise<[unknown, unknown]> {
  try {
    const res = await fetch("/api/perps/markets");
    if (res.ok) {
      const body = (await res.json()) as { markets: unknown[]; stats: unknown };
      if (Array.isArray(body.markets) && body.markets.length) return [body.markets, body.stats];
    }
  } catch {
    // fall through to Phoenix
  }
  const api = (await client()).phoenix().api;
  return Promise.all([api.markets().getMarkets(), api.markets().getLatestMarketsStats().catch(() => null)]);
}

async function loadMarkets() {
  const [markets, latest] = await fetchMarkets();
  const metas = (markets as unknown as RawMarket[])
    .filter((m) => m.marketStatus === "active" || m.marketStatus === "postOnly")
    .map(toMarketMeta);
  const st = useMarkets.getState();
  st.setMarkets(metas);
  if (latest) {
    const rows = (latest as unknown as { markets: Record<string, number | string>[] }).markets;
    const stats: Record<string, MarketStat> = {};
    for (const r of rows) {
      stats[String(r.symbol)] = {
        markPrice: Number(r.mark_price),
        oraclePrice: Number(r.oracle_price),
        prevDayMarkPrice: Number(r.prev_day_mark_price),
        dayVolumeUsd: Number(r.day_volume_usd),
        openInterest: Number(r.open_interest),
        fundingRate: Number(r.current_funding_rate),
      };
    }
    st.mergeStats(stats);
  }
}

/** Market list and live stats for every market. Mount once. */
export function useMarketFeeds() {
  useEffect(() => {
    const ac = new AbortController();
    // Positions cannot be read without the market list, so a failed load (rate limit, network) is retried.
    let tries = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      loadMarkets().catch((e) => {
        console.warn("markets", e);
        if (!ac.signal.aborted && ++tries < 6) retry = setTimeout(load, 1500 * tries);
      });
    load();
    consume(
      (signal) => lazily((c) => c.streams().marketStatsV2(undefined, signal)),
      (u) => {
        const stats: Record<string, MarketStat> = {};
        for (const row of (u as unknown as { stats: { symbol: string; stats: RawStat }[] }).stats) {
          stats[row.symbol] = toStat(row.stats);
        }
        useMarkets.getState().mergeStats(stats);
      },
      ac.signal,
      (live) => useMarkets.getState().setConnected(live),
    );
    return () => {
      ac.abort();
      clearTimeout(retry);
    };
  }, []);
}

/** Order book and trade tape for the selected market. */
export function useSymbolFeeds(symbol: string) {
  useEffect(() => {
    const ac = new AbortController();
    const st = useMarkets.getState();

    client()
      .then((c) => c.phoenix().api.trades().getMarketFills(symbol))
      .then((res) => {
        // A slow answer for the market just left must not land in the new market's tape.
        if (ac.signal.aborted) return;
        const rows = (res as unknown as { data: RawFill[] }).data ?? [];
        st.pushTrades(rows.map(toTape));
      })
      .catch(() => {});

    consume(
      (signal) => lazily((c) => c.streams().orderbook(symbol, signal)),
      (u) => {
        const b = u as unknown as { market: string; bids: BookLevel[]; asks: BookLevel[]; ts: number };
        if (b.market !== symbol) return;
        useMarkets.getState().setBook({ bids: b.bids, asks: b.asks, ts: b.ts });
      },
      ac.signal,
    );
    consume(
      (signal) => lazily((c) => c.streams().fills(symbol, signal)),
      (u) => {
        const f = (u as unknown as { fill: RawFill }).fill;
        if (f) useMarkets.getState().pushTrades([toTape(f)]);
      },
      ac.signal,
    );
    return () => ac.abort();
  }, [symbol]);
}

type RawFill = {
  baseQty: string;
  price: string;
  timestamp: number;
  timestampMs?: number;
  transactionSignature: string;
};

function toTape(f: RawFill): TapeTrade {
  const q = Number(f.baseQty);
  return {
    id: `${f.transactionSignature}:${f.price}:${f.baseQty}`,
    price: Number(f.price),
    size: Math.abs(q),
    side: q < 0 ? "sell" : "buy",
    ts: f.timestampMs ?? f.timestamp,
  };
}
