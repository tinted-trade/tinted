"use client";

import { useEffect, useMemo, useState } from "react";
import { explorerTx, fmtDateTime, fmtPrice, fmtSignedUsd, fmtSize, fmtUsd } from "@/lib/format";
import { useMarkets } from "@/lib/perps/market-store";
import { loadPerpRecords, loadPredictionOutcomes, type PerpRecord, type PredictionOutcome } from "@/lib/portfolio";
import { fmtReturn, toneOf } from "@/lib/pnl";
import { Empty } from "../ui";
import { AssetIcon, EventImage } from "./icons";
import { GRID, ListHead, Pair } from "./Positions";
import { ShareButton } from "../share/ShareButton";
import { perpRecordCard, predictionOutcomeCard } from "@/lib/share";

export type Filter = "all" | "perps" | "predictions";

const REASON: Record<string, string> = {
  closed: "Closed",
  reversed: "Reversed",
  liquidated: "Liquidated",
  adl: "Auto-deleveraged",
  marketSettled: "Market settled",
  takeProfit: "Take profit",
  stopLoss: "Stop loss",
};

const OUTCOME: Record<PredictionOutcome["kind"], string> = { sold: "Sold", won: "Won, claimed", lost: "Lost" };

type Item = { kind: "perp"; at: number; r: PerpRecord } | { kind: "prediction"; at: number; r: PredictionOutcome };

function useClosed(authority: string | null, owner: string | null) {
  const [perps, setPerps] = useState<{ rows: PerpRecord[]; next: string | null } | null>(null);
  const [preds, setPreds] = useState<{ rows: PredictionOutcome[]; next: number | null } | null>(null);
  const [more, setMore] = useState(false);

  useEffect(() => {
    setPerps(null);
    if (!authority) return setPerps({ rows: [], next: null });
    let live = true;
    loadPerpRecords(authority, "closed")
      .then((r) => live && setPerps(r))
      .catch(() => live && setPerps({ rows: [], next: null }));
    return () => {
      live = false;
    };
  }, [authority]);

  useEffect(() => {
    setPreds(null);
    if (!owner) return setPreds({ rows: [], next: null });
    let live = true;
    loadPredictionOutcomes(owner)
      .then((r) => live && setPreds(r))
      .catch(() => live && setPreds({ rows: [], next: null }));
    return () => {
      live = false;
    };
  }, [owner]);

  const loadMore = async () => {
    setMore(true);
    try {
      if (authority && perps?.next) {
        const r = await loadPerpRecords(authority, "closed", perps.next);
        setPerps({ rows: [...perps.rows, ...r.rows], next: r.next });
      }
      if (owner && preds?.next != null) {
        const r = await loadPredictionOutcomes(owner, preds.next);
        setPreds({ rows: [...preds.rows, ...r.rows], next: r.next });
      }
    } finally {
      setMore(false);
    }
  };

  return { perps, preds, loadMore, more, hasMore: !!perps?.next || preds?.next != null };
}

/** Closed trades with what they made or lost, as Phoenix and Jupiter recorded them. */
export function History({ authority, owner, filter }: { authority: string | null; owner: string | null; filter: Filter }) {
  const { perps, preds, loadMore, more, hasMore } = useClosed(authority, owner);

  const items = useMemo(() => {
    const list: Item[] = [];
    if (filter !== "predictions") for (const r of perps?.rows ?? []) list.push({ kind: "perp", at: r.closedAt ?? r.openedAt, r });
    if (filter !== "perps") for (const r of preds?.rows ?? []) list.push({ kind: "prediction", at: r.at, r });
    return list.sort((a, b) => b.at - a.at);
  }, [perps, preds, filter]);

  const loading = (filter !== "predictions" && !perps) || (filter !== "perps" && !preds);
  if (loading && items.length === 0) return <Empty>Loading closed trades</Empty>;
  if (items.length === 0) return <div className="py-16 text-center text-[13px] text-faint">Nothing closed yet.</div>;

  const realized = items.reduce((s, i) => s + (i.kind === "perp" ? i.r.netPnl : i.r.realizedPnl), 0);
  const wins = items.filter((i) => (i.kind === "perp" ? i.r.netPnl : i.r.realizedPnl) > 0).length;

  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-x-8 gap-y-1 pb-5">
        <span className="flex items-baseline gap-2">
          <span className="text-[12px] text-muted">Realized</span>
          <span className={`num text-[15px] ${toneOf(realized)}`}>{fmtSignedUsd(realized)}</span>
        </span>
        <span className="text-[12px] text-muted">
          <span className="num text-text">{wins}</span> of <span className="num text-text">{items.length}</span> closed in profit
        </span>
        <span className="text-[11px] text-faint">After fees and funding{hasMore ? ", on the trades loaded below" : ""}</span>
      </div>
      <ListHead cols={["Position", "Entry value", "Exit value", "Net P&L", "Return"]} />
      <ul>
        {items.map((i) => (i.kind === "perp" ? <PerpClosed key={`p${i.r.id}`} r={i.r} /> : <PredictionClosed key={`j${i.r.id}`} r={i.r} />))}
      </ul>
      {hasMore && (
        <div className="py-5 text-center">
          <button onClick={loadMore} disabled={more} className="text-[12px] text-muted underline decoration-line-strong underline-offset-[3px] hover:text-text disabled:opacity-40">
            {more ? "Loading" : "Show older"}
          </button>
        </div>
      )}
    </div>
  );
}

function Fig({ k, children, className = "" }: { k: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={`flex flex-col gap-0.5 md:block md:text-right ${className}`}>
      <span className="text-[11px] text-faint md:hidden">{k}</span>
      <span className="num text-[13.5px]">{children}</span>
    </div>
  );
}

function PerpClosed({ r }: { r: PerpRecord }) {
  const m = useMarkets((s) => s.markets[r.symbol]);
  const entryValue = r.entrySize * r.avgEntry;
  const exitValue = r.avgExit != null ? r.exitSize * r.avgExit : null;
  const long = r.side === "long";
  const d = m?.priceDecimals == null ? undefined : Math.max(m.priceDecimals, 2);
  return (
    <li className="border-b border-line py-4">
      <div className={GRID}>
        <div className="flex min-w-0 items-center gap-3">
          <AssetIcon symbol={r.symbol} size={26} />
          <div className="min-w-0">
            <div className="flex items-baseline gap-2">
              <span className="text-[14.5px] font-medium">{r.symbol}</span>
              <span className={`text-[12px] ${long ? "text-up" : "text-down"}`}>{long ? "Long" : "Short"}</span>
            </div>
            <div className="mt-0.5 text-[11px] text-faint">
              Perp, {r.closedAt ? fmtDateTime(r.closedAt) : "-"}
            </div>
          </div>
        </div>
        <Fig k="Entry value">{fmtUsd(entryValue)}</Fig>
        <Fig k="Exit value">{fmtUsd(exitValue)}</Fig>
        <Fig k="Net P&L">
          <span className={toneOf(r.netPnl)}>{fmtSignedUsd(r.netPnl)}</span>
        </Fig>
        <Fig k="Return">
          <span className="inline-flex items-baseline gap-1.5">
            <span className={toneOf(r.netPnl)}>{fmtReturn(entryValue ? r.netPnl / entryValue : null)}</span>
            <span className="text-[10.5px] text-faint">on notional</span>
          </span>
        </Fig>
        <div className="flex items-center justify-between gap-3 text-[12px] text-muted md:justify-end">
          <span>{REASON[r.closeReason ?? ""] ?? "Closed"}</span>
          {entryValue > 0 && <ShareButton card={() => perpRecordCard(r, REASON[r.closeReason ?? ""] ?? "Closed", m?.priceDecimals)} />}
        </div>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-x-4 gap-y-2 sm:grid-cols-5 md:ml-[38px] lg:grid-cols-9">
        <Pair k="Size">{fmtSize(r.entrySize, m?.sizeDecimals)}</Pair>
        <Pair k="Entry price">{fmtPrice(r.avgEntry, d)}</Pair>
        <Pair k="Exit price">{fmtPrice(r.avgExit, d)}</Pair>
        <Pair k="Price P&L" tone={toneOf(r.realizedPnl)}>
          {fmtSignedUsd(r.realizedPnl)}
        </Pair>
        <Pair k="Funding" tone={toneOf(r.funding)}>
          {fmtSignedUsd(r.funding)}
        </Pair>
        <Pair k="Fees paid">{fmtUsd(r.fees)}</Pair>
        <Pair k="Opened">{fmtDateTime(r.openedAt)}</Pair>
        <Pair k="Held">{held(r.openedAt, r.closedAt)}</Pair>
        {!r.complete && <Pair k="Record">Partial</Pair>}
      </div>
    </li>
  );
}

function held(a: number, b: number | null) {
  if (!b) return "-";
  const m = Math.max(0, (b - a) / 60_000);
  if (m < 60) return `${Math.round(m)} min`;
  if (m < 48 * 60) return `${(m / 60).toFixed(m < 600 ? 1 : 0)} h`;
  return `${Math.round(m / 1440)} days`;
}

function PredictionClosed({ r }: { r: PredictionOutcome }) {
  const yes = r.side === "yes";
  return (
    <li className="border-b border-line py-4">
      <div className={GRID}>
        <div className="flex min-w-0 items-center gap-3">
          <EventImage src={r.imageUrl} title={r.eventTitle} size={26} />
          <div className="min-w-0">
            <div className="truncate text-[14.5px] font-medium" title={r.eventTitle}>
              {r.eventTitle}
            </div>
            <div className="mt-0.5 flex min-w-0 items-baseline gap-2 text-[11px]">
              <span className={yes ? "text-up" : "text-down"}>{yes ? "Yes" : "No"}</span>
              {r.marketTitle && r.marketTitle !== r.eventTitle && <span className="truncate text-muted">{r.marketTitle}</span>}
              <span className="shrink-0 text-faint">Prediction, {fmtDateTime(r.at)}</span>
            </div>
          </div>
        </div>
        <Fig k="Cost">{fmtUsd(r.cost)}</Fig>
        <Fig k="Returned">{fmtUsd(r.returned)}</Fig>
        <Fig k="Net P&L">
          <span className={toneOf(r.realizedPnl)}>{fmtSignedUsd(r.realizedPnl)}</span>
        </Fig>
        <Fig k="Return">
          <span className={toneOf(r.realizedPnl)}>{fmtReturn(r.cost ? r.realizedPnl / r.cost : null)}</span>
        </Fig>
        <div className="flex items-center justify-between gap-3 text-[12px] md:justify-end">
          <span className={r.kind === "lost" ? "text-down/90" : r.kind === "won" ? "text-up" : "text-muted"}>{OUTCOME[r.kind]}</span>
          {!!r.cost && r.contracts > 0 && <ShareButton card={() => predictionOutcomeCard(r)} />}
        </div>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-x-4 gap-y-2 sm:grid-cols-5 md:ml-[38px] lg:grid-cols-9">
        <Pair k="Contracts">{fmtSize(r.contracts, 2)}</Pair>
        <Pair k={r.kind === "sold" ? "Proceeds" : "Payout"}>{fmtUsd(r.returned)}</Pair>
        {r.signature && (
          <Pair k="Transaction">
            <a href={explorerTx(r.signature)} target="_blank" rel="noreferrer" className="hover:text-text">
              Solscan
            </a>
          </Pair>
        )}
      </div>
    </li>
  );
}
