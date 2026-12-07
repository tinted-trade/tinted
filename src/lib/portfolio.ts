"use client";

/**
 * Data for the portfolio beyond the live trader state: prediction positions (shared with the predictions
 * ledger), Phoenix's position records (open and closed, with fees and funding), Phoenix's P&L series and
 * Jupiter's prediction history. Every number comes from those APIs, less Tinted's own fees where they apply.
 */
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { predictionsOwner } from "@/lib/dev-view";
import { phoenix } from "@/lib/perps/client";
import { routedSince, tintedPerpFee } from "@/lib/perps/flight";
import type { Position } from "@/lib/perps/trader";
import { api as jupiter, predictions } from "@/lib/predictions";
import type { PredictionPosition } from "@/lib/predictions/types";
import { tintedFeeForOrder, tintedFeesFor, useTintedFees } from "@/lib/predictions/tinted-fee";

/* ---------------------------------------------------------------------------------------------------- */
/* Prediction positions                                                                                  */
/* ---------------------------------------------------------------------------------------------------- */

interface PredictionBook {
  owner: string | null;
  rows: PredictionPosition[] | null;
  at: number;
}

export const usePredictionBook = create<PredictionBook>(() => ({ owner: null, rows: null, at: 0 }));

let polling: { owner: string; users: number; timer: ReturnType<typeof setInterval> } | null = null;

export async function refreshPredictionPositions(owner = polling?.owner ?? null) {
  if (!owner) return;
  try {
    const rows = await predictions.getPositions(owner);
    if (polling && polling.owner !== owner) return;
    usePredictionBook.setState({ owner, rows, at: Date.now() });
  } catch {
    if (usePredictionBook.getState().owner !== owner) usePredictionBook.setState({ owner, rows: [], at: Date.now() });
  }
}

const onRefresh = () => refreshPredictionPositions();

/**
 * Prediction positions for the active address, kept fresh while any component that shows them is mounted.
 * One poll is shared by every caller.
 */
export function usePredictionPositions(address: string | null): PredictionPosition[] | null {
  const owner = predictionsOwner(address);
  useEffect(() => {
    if (!owner) return;
    if (polling && polling.owner !== owner) {
      clearInterval(polling.timer);
      window.removeEventListener("predictions:refresh", onRefresh);
      polling = null;
    }
    if (!polling) {
      if (usePredictionBook.getState().owner !== owner) usePredictionBook.setState({ owner, rows: null, at: 0 });
      polling = { owner, users: 0, timer: setInterval(() => refreshPredictionPositions(owner), 15_000) };
      window.addEventListener("predictions:refresh", onRefresh);
      refreshPredictionPositions(owner);
    }
    polling.users++;
    return () => {
      if (!polling || polling.owner !== owner) return;
      polling.users--;
      if (polling.users <= 0) {
        clearInterval(polling.timer);
        window.removeEventListener("predictions:refresh", onRefresh);
        polling = null;
      }
    };
  }, [owner]);
  const book = usePredictionBook();
  // A new fee charge changes the P&L figures, so the list gets a new identity and memoised figures recompute.
  const charges = useTintedFees((s) => s.charges);
  const rows = owner && book.owner === owner ? book.rows : null;
  return useMemo(() => (rows ? [...rows] : rows), [rows, charges]);
}

/* ---------------------------------------------------------------------------------------------------- */
/* Phoenix position records                                                                              */
/* ---------------------------------------------------------------------------------------------------- */

export interface PerpRecord {
  id: string;
  symbol: string;
  subaccountIndex: number;
  side: "long" | "short";
  open: boolean;
  openedAt: number;
  closedAt: number | null;
  entrySize: number;
  avgEntry: number;
  exitSize: number;
  avgExit: number | null;
  realizedPnl: number;
  /** Signed: positive was received. */
  funding: number;
  fees: number;
  /** realized + funding - fees */
  netPnl: number;
  closeReason: string | null;
  complete: boolean;
}

type RawRecord = {
  positionId: string;
  marketSymbol: string;
  subaccountIndex: number;
  side: string;
  status: string;
  openedAt: string;
  closedAt: string | null;
  entrySize: string;
  avgEntryPrice: string;
  exitSize: string;
  avgExitPrice: string | null;
  realizedPnl: string;
  fundingPayment: string;
  fees: string;
  netPnl: string;
  closeReason: string | null;
  complete: boolean;
};

const toRecord = (r: RawRecord): PerpRecord => ({
  id: r.positionId,
  symbol: r.marketSymbol,
  subaccountIndex: r.subaccountIndex,
  side: r.side === "short" ? "short" : "long",
  open: r.status === "open",
  openedAt: Date.parse(r.openedAt),
  closedAt: r.closedAt ? Date.parse(r.closedAt) : null,
  entrySize: Number(r.entrySize),
  avgEntry: Number(r.avgEntryPrice),
  exitSize: Number(r.exitSize),
  avgExit: r.avgExitPrice == null ? null : Number(r.avgExitPrice),
  realizedPnl: Number(r.realizedPnl),
  funding: Number(r.fundingPayment),
  fees: Number(r.fees),
  netPnl: Number(r.netPnl),
  closeReason: r.closeReason,
  complete: r.complete,
});

/** Adds Tinted's Flight fee to a position Phoenix reports, for positions opened since orders were routed. */
function withTintedFee(r: PerpRecord, since: number | null): PerpRecord {
  const traded = r.entrySize * r.avgEntry + r.exitSize * (r.avgExit ?? 0);
  const tinted = tintedPerpFee(traded, r.openedAt, since);
  return tinted ? { ...r, fees: r.fees + tinted, netPnl: r.netPnl - tinted } : r;
}

export async function loadPerpRecords(authority: string, status: "open" | "closed", cursor?: string | null) {
  const res = await phoenix()
    .api.positions()
    .getUserPositions(authority, { traderPdaIndex: 0, status, limit: 50, ...(cursor ? { cursor } : {}) });
  const since = routedSince(authority);
  return { rows: (res.data as unknown as RawRecord[]).map((r) => withTintedFee(toRecord(r), since)), next: res.hasMore ? res.nextCursor : null };
}

/**
 * Tinted's Flight fee on the opening of the size an open position still holds, the same way predictions count
 * the fee on the buys still held. Needs the position's record to know when it was opened; 0 until it loads.
 */
export function tintedOpenFee(p: Position, record: PerpRecord | undefined, authority: string | null): number {
  if (!record) return 0;
  return tintedPerpFee(Math.abs(p.size) * p.entry, record.openedAt, routedSince(authority));
}

/** Open position records keyed like trader positions: `${subaccountIndex}:${symbol}`. */
export function usePerpOpenRecords(authority: string | null, positionsKey: string) {
  const state = usePerpOpen();
  useEffect(() => {
    if (!authority) return;
    let live = true;
    loadPerpRecords(authority, "open")
      .then(({ rows }) => live && usePerpOpen.setState({ authority, byKey: Object.fromEntries(rows.map((r) => [`${r.subaccountIndex}:${r.symbol}`, r])) }))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [authority, positionsKey]);
  return state.authority === authority ? state.byKey : {};
}

const usePerpOpen = create<{ authority: string | null; byKey: Record<string, PerpRecord> }>(() => ({ authority: null, byKey: {} }));

/* ---------------------------------------------------------------------------------------------------- */
/* Phoenix P&L series                                                                                    */
/* ---------------------------------------------------------------------------------------------------- */

export type Range = "1D" | "1W" | "All";
export interface PnlPoint {
  t: number;
  /** Net P&L to date: realized + unrealized + funding - Phoenix's fees - Tinted's Flight fee. */
  v: number;
}

const SPAN: Record<Range, number | null> = { "1D": 86_400_000, "1W": 7 * 86_400_000, All: null };

/** Phoenix rate-limits per address, so one answer per range is shared for 20 seconds. */
const pnlCache = new Map<string, { at: number; p: Promise<PnlPoint[]> }>();

export function loadPnlSeries(authority: string, range: Range): Promise<PnlPoint[]> {
  const key = `${authority}:${range}`;
  const hit = pnlCache.get(key);
  if (hit && Date.now() - hit.at < 20_000) return hit.p;
  const p = fetchPnlSeries(authority, range);
  pnlCache.set(key, { at: Date.now(), p });
  p.catch(() => pnlCache.delete(key));
  return p;
}

async function fetchPnlSeries(authority: string, range: Range): Promise<PnlPoint[]> {
  const span = SPAN[range];
  const [rows, fees] = await Promise.all([
    phoenix()
      .api.traders()
      .getTraderPnl(authority, { limit: 200, includeLatest: true, ...(span ? { startTime: Date.now() - span } : {}) }),
    loadTintedPerpFees(authority).catch(() => [] as FeePoint[]),
  ]);
  const points = rows
    .map((r) => ({
      t: r.timestamp * 1000,
      v: r.cumulativePnl + r.unrealizedPnl + r.cumulativeFundingPayment - r.cumulativeTakerFee - r.cumulativeMakerFee,
    }))
    .filter((p) => Number.isFinite(p.v))
    .sort((a, b) => a.t - b.t);
  // Phoenix's series leaves out Tinted's Flight fee (Flight moves it as collateral), so take out what was paid
  // by each point. Only differences are drawn, so fees before the first point do not matter.
  let i = 0;
  let paid = 0;
  return points.map((p) => {
    while (i < fees.length && fees[i].t <= p.t) paid += fees[i++].fee;
    return { t: p.t, v: p.v - paid };
  });
}

interface FeePoint {
  t: number;
  fee: number;
}

const feeCache = new Map<string, { at: number; p: Promise<FeePoint[]> }>();

/**
 * Tinted's Flight fee on each of this wallet's fills since its first routed order, oldest first. Liquidations and
 * auto-deleveraging never went through Flight. Read from Phoenix's fill history, up to 1,000 fills back.
 */
function loadTintedPerpFees(authority: string): Promise<FeePoint[]> {
  const since = routedSince(authority);
  if (since == null) return Promise.resolve([]);
  const hit = feeCache.get(authority);
  if (hit && Date.now() - hit.at < 20_000) return hit.p;
  const p = (async () => {
    const out: FeePoint[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const res = await phoenix()
        .api.trades()
        .getTraderTradesHistory(authority, { limit: 100, ...(cursor ? { cursor } : {}) });
      let older = false;
      for (const f of res.data ?? []) {
        const raw = Number(f.timestamp);
        const t = raw < 1e12 ? raw * 1000 : raw;
        if (t < since) {
          older = true;
          continue;
        }
        if (f.tradeType === "liquidation" || f.tradeType === "adl") continue;
        const fee = tintedPerpFee(Math.abs(Number(f.baseLotsDelta)) * Number(f.price), t, since);
        if (fee > 0) out.push({ t, fee });
      }
      if (older || !res.hasMore || !res.nextCursor) break;
      cursor = res.nextCursor;
    }
    return out.sort((a, b) => a.t - b.t);
  })();
  feeCache.set(authority, { at: Date.now(), p });
  p.catch(() => feeCache.delete(authority));
  return p;
}

/* ---------------------------------------------------------------------------------------------------- */
/* Jupiter prediction history                                                                            */
/* ---------------------------------------------------------------------------------------------------- */

export interface PredictionOutcome {
  id: string;
  kind: "sold" | "won" | "lost";
  at: number;
  eventTitle: string;
  marketTitle: string;
  imageUrl: string | null;
  side: "yes" | "no";
  contracts: number;
  /** Cost of the contracts that closed. */
  cost: number | null;
  /** Tinted's fee on this close and on the buys of the contracts it closed, already taken out of realizedPnl. */
  tintedFee: number;
  /** What came back: sale proceeds after fees, or the payout. */
  returned: number;
  realizedPnl: number;
  signature: string | null;
}

const micro = (v: string | number | null | undefined) => (v == null || v === "" ? null : Number(v) / 1e6);

/** Closed predictions: sales, claimed wins and losses. Each carries Jupiter's realized P&L. */
export async function loadPredictionOutcomes(owner: string, start = 0) {
  const page = await jupiter.history(owner, start, start + 100);
  const rows: PredictionOutcome[] = [];
  for (const e of page.data) {
    const pnl = micro(e.realizedPnl);
    if (pnl == null) continue;
    const kind = e.eventType === "payout_claimed" ? "won" : e.eventType === "position_lost" ? "lost" : e.eventType === "order_filled" && !e.isBuy ? "sold" : null;
    if (!kind) continue;
    const returned = kind === "won" ? micro(e.payoutAmountUsd) ?? 0 : kind === "sold" ? micro(e.netProceedsUsd) ?? 0 : 0;
    const cost = kind === "sold" ? micro(e.totalCostUsd) : returned - pnl;
    const contracts = Number(kind === "sold" ? e.filledContractsDecimal : e.contractsSettledDecimal) || 0;
    const t = tintedFeesFor(e.positionPubkey);
    const sellFee = kind === "sold" ? tintedFeeForOrder(e.orderPubkey, contracts) || tintedFeeForOrder(e.signature, contracts) : 0;
    const tintedFee = sellFee + (t.bought > 0 ? t.buy * Math.min(1, contracts / t.bought) : 0);
    rows.push({
      id: `${e.id}`,
      kind,
      at: e.timestamp * 1000,
      eventTitle: e.eventMetadata?.title ?? e.eventId ?? e.marketId,
      marketTitle: e.marketMetadata?.title ?? "",
      imageUrl: e.eventMetadata?.imageUrl ?? null,
      side: e.isYes ? "yes" : "no",
      contracts,
      cost,
      tintedFee,
      returned: returned - sellFee,
      realizedPnl: pnl - tintedFee,
      signature: e.signature || null,
    });
  }
  return { rows, next: page.pagination?.hasNext ? start + 100 : null };
}
