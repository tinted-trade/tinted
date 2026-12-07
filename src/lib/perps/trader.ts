"use client";

import { useEffect } from "react";
import { create } from "zustand";
import { phoenix, streams } from "./client";
import { consume } from "./feeds";
import { routedSince, tintedPerpFee } from "./flight";
import { useMarkets } from "./market-store";

export interface Position {
  key: string;
  symbol: string;
  subaccountIndex: number;
  isolated: boolean;
  /** Signed base units: positive long, negative short. */
  size: number;
  entry: number;
  liqPrice: number | null;
  /**
   * USDC behind the position: the cash posted to its isolated subaccount, or for a cross position its initial
   * margin requirement. Null when Phoenix did not report it.
   */
  margin: number | null;
  /** Funding settled and still owed on this position, signed: positive was received, negative was paid. */
  funding: number;
  tp: number | null;
  sl: number | null;
}

export interface OpenOrder {
  key: string;
  symbol: string;
  subaccountIndex: number;
  side: "buy" | "sell";
  price: number;
  size: number;
  initialSize: number;
  reduceOnly: boolean;
  priceTicks: string;
  orderSequenceNumber: string;
  kind: string;
}

export interface Fill {
  key: string;
  symbol: string;
  side: "buy" | "sell";
  size: number;
  price: number;
  fee: number;
  realizedPnl: number;
  ts: number;
  signature: string | null;
}

export interface TraderAccount {
  authority: string;
  exists: boolean;
  /** Cross balance (subaccount 0) in USDC. */
  cash: number;
  /** Sum of every subaccount's portfolio value. */
  equity: number;
  withdrawable: number;
  unrealizedPnl: number;
  riskState: string | null;
  positions: Position[];
  orders: OpenOrder[];
  updatedAt: number;
}

interface TraderStore {
  account: TraderAccount | null;
  fills: Fill[];
  loading: boolean;
  error: string | null;
  set(p: Partial<TraderStore>): void;
}

export const useTrader = create<TraderStore>((set) => ({
  account: null,
  fills: [],
  loading: false,
  error: null,
  set: (p) => set(p),
}));

type Amount = { ui: string } | undefined;
const ui = (a: Amount) => (a ? Number(a.ui) : 0);

type Trig = { trigger?: { triggerPriceTicks?: string } ; status?: string };

/* eslint-disable @typescript-eslint/no-explicit-any */
function parse(authority: string, res: any): TraderAccount {
  const markets = useMarkets.getState().markets;
  const subs: any[] = res?.snapshot?.subaccounts ?? [];
  const positions: Position[] = [];
  const orders: OpenOrder[] = [];
  let equity = 0;
  let withdrawable = 0;
  let upnl = 0;
  let cash = 0;
  let riskState: string | null = null;

  for (const sub of subs) {
    const idx: number = sub.subaccountIndex;
    const collateral = Number(sub.collateral ?? 0) / 1e6;
    if (idx === 0) {
      cash = collateral;
      riskState = sub.margin?.riskState ?? null;
      withdrawable = ui(sub.margin?.withdrawableQuoteCollateral);
    }
    equity += sub.margin ? ui(sub.margin.portfolioValue) : collateral;
    upnl += ui(sub.margin?.unrealizedPnl);

    const trigBySymbol = new Map<string, any>();
    for (const t of sub.triggers ?? []) trigBySymbol.set(t.symbol, t);

    for (const p of sub.positions ?? []) {
      const m = markets[p.symbol];
      const step = m?.sizeStep ?? 1;
      const tick = m?.priceTick ?? 1;
      const size = p.basePositionUnits != null ? Number(p.basePositionUnits) : Number(p.basePositionLots) * step;
      if (!size) continue;
      // Phoenix rounds entryPriceUsd to a tick; the virtual quote position holds the exact cost basis.
      const vq = p.virtualQuotePositionLots != null ? Number(p.virtualQuotePositionLots) / 1e6 : NaN;
      const tickEntry = p.entryPriceUsd != null ? Number(p.entryPriceUsd) : Number(p.entryPriceTicks) * tick;
      const exact = Math.abs(vq) / Math.abs(size);
      const entry = Number.isFinite(exact) && exact > 0 && Math.abs(exact - tickEntry) <= tick ? exact : tickEntry;
      const mp = sub.margin?.positions?.[p.symbol];
      const liqRaw = mp?.liquidationPrice;
      const liq = liqRaw ? Number(liqRaw.ui) : NaN;
      const t = trigBySymbol.get(p.symbol) ?? p;
      const pick = (list: Trig[] | undefined) => {
        const live = (list ?? []).find((x) => x?.trigger?.triggerPriceTicks && x.status !== "cancelled");
        return live ? Number(live.trigger!.triggerPriceTicks) * tick : null;
      };
      const tp = pick(t.conditionalTakeProfitTriggers) ?? pick(t.takeProfitTriggers);
      const sl = pick(t.conditionalStopLossTriggers) ?? pick(t.stopLossTriggers);
      positions.push({
        key: `${idx}:${p.symbol}`,
        symbol: p.symbol,
        subaccountIndex: idx,
        isolated: idx > 0,
        size,
        entry,
        liqPrice: Number.isFinite(liq) && liq > 0 ? liq : null,
        margin: idx > 0 ? collateral : mp?.positionInitialMargin ? ui(mp.positionInitialMargin) : null,
        funding: (Number(p.accumulatedFundingQuoteLots ?? 0) + Number(p.unsettledFundingQuoteLots ?? 0)) / 1e6,
        tp,
        sl,
      });
    }

    for (const group of sub.orders ?? []) {
      const m = markets[group.symbol];
      const step = m?.sizeStep ?? 1;
      for (const o of group.orders ?? []) {
        if (o.change === "closed") continue;
        const remaining = o.sizeRemainingUnits != null ? Number(o.sizeRemainingUnits) : Number(o.sizeRemainingLots) * step;
        if (!remaining) continue;
        orders.push({
          key: `${idx}:${group.symbol}:${o.orderSequenceNumber}`,
          symbol: group.symbol,
          subaccountIndex: idx,
          side: o.side === "bid" ? "buy" : "sell",
          price: Number(o.priceUsd),
          size: remaining,
          initialSize: Number(o.initialSizeLots) * step,
          reduceOnly: !!o.reduceOnly,
          priceTicks: String(o.priceTicks),
          orderSequenceNumber: String(o.orderSequenceNumber),
          kind: o.isConditionalOrder ? "trigger" : o.orderType ?? "limit",
        });
      }
    }
  }

  return {
    authority,
    exists: subs.length > 0,
    cash,
    equity,
    withdrawable,
    unrealizedPnl: upnl,
    riskState,
    positions,
    orders,
    updatedAt: Date.now(),
  };
}

/* eslint-enable @typescript-eslint/no-explicit-any */

async function loadFills(authority: string): Promise<Fill[]> {
  try {
    const res = await phoenix().api.trades().getTraderTradesHistory(authority, { limit: 50 });
    const since = routedSince(authority);
    return (res.data ?? []).map((f, i) => {
      // Phoenix reports this in base units despite the field name.
      const delta = Number(f.baseLotsDelta);
      const ts = Number(f.timestamp);
      // Phoenix reports its own fee; Tinted's Flight fee on routed fills is added to it. Liquidations and
      // auto-deleveraging are not orders the terminal sent, so Flight never saw them.
      const routed = f.tradeType !== "liquidation" && f.tradeType !== "adl";
      const tinted = routed ? tintedPerpFee(Math.abs(delta) * Number(f.price), ts, since) : 0;
      return {
        key: f.fillId ?? `${f.signature}:${i}`,
        symbol: f.marketSymbol,
        side: delta >= 0 ? "buy" : "sell",
        size: Math.abs(delta),
        price: Number(f.price),
        fee: Number(f.fees) + tinted,
        realizedPnl: Number(f.realizedPnl),
        ts,
        signature: f.signature ?? null,
      } satisfies Fill;
    });
  } catch {
    return [];
  }
}

let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let fillsFor: string | null = null;
let fillsShape = "";
let fillsAt = 0;
let current: string | null = null;

export async function refreshTrader(authority = current) {
  if (!authority) return;
  // Sizes and prices come in lots and ticks; without the market list they cannot be read, so wait for it.
  if (useMarkets.getState().order.length === 0) return;
  try {
    const res = await phoenix().api.traders().getTraderStateSnapshot(authority);
    const account = parse(authority, res);
    // A wallet without a Phoenix account has no history to fetch. Fills change only when the snapshot's
    // positions or orders do, so they are fetched then, or every 30 s at most otherwise (Phoenix rate-limits).
    const shape = JSON.stringify([account.positions.map((p) => [p.key, p.size]), account.orders.map((o) => [o.key, o.size])]);
    const stale = fillsFor !== authority || shape !== fillsShape || Date.now() - fillsAt > 30_000;
    const fills = !account.exists ? [] : stale ? await loadFills(authority) : useTrader.getState().fills;
    if (stale) {
      fillsFor = authority;
      fillsShape = shape;
      fillsAt = Date.now();
    }
    if (current !== authority) return;
    useTrader.getState().set({ account, fills, loading: false, error: null });
  } catch (e) {
    if (current !== authority) return;
    useTrader.getState().set({ loading: false, error: (e as Error).message });
  }
}

/** Keeps the trader state for `authority` fresh: WebSocket nudges plus a slow poll. */
export function useTraderFeed(authority: string | null) {
  useEffect(() => {
    current = authority;
    useTrader.getState().set({ account: null, fills: [], error: null, loading: !!authority });
    if (!authority) return;
    const ac = new AbortController();
    refreshTrader(authority);
    const poll = setInterval(() => refreshTrader(authority), 6000);
    const unsub = useMarkets.subscribe((s, prev) => {
      if (s.order.length > 0 && prev.order.length === 0) refreshTrader(authority);
    });
    consume(
      (signal) => streams().traderState(authority, 0, signal),
      () => {
        if (refreshTimer) return;
        refreshTimer = setTimeout(() => {
          refreshTimer = null;
          refreshTrader(authority);
        }, 400);
      },
      ac.signal,
    );
    return () => {
      ac.abort();
      clearInterval(poll);
      unsub();
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = null;
    };
  }, [authority]);
}
