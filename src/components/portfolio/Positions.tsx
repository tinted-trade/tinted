"use client";

import Link from "next/link";
import { useState } from "react";
import { useActiveAccount } from "@/lib/account";
import { fmtDateTime, fmtPrice, fmtSignedUsd, fmtSize, fmtUsd } from "@/lib/format";
import { useMarkets } from "@/lib/perps/market-store";
import type { Position } from "@/lib/perps/trader";
import { tintedOpenFee, type PerpRecord } from "@/lib/portfolio";
import { cents, fmtAge, fmtLeverage, fmtReturn, perpFigures, predictionFigures, STATUS_LABEL, toneOf } from "@/lib/pnl";
import type { PredictionPosition } from "@/lib/predictions/types";
import { closePerp, sellPrediction } from "./actions";
import { predictionFeeRate } from "@/lib/predictions/tinted-fee";
import { fmtRate } from "@/lib/fees";
import { AssetIcon, EventImage } from "./icons";
import { ProtectEditor } from "./ProtectEditor";
import { Roll } from "./Roll";
import { ShareButton } from "../share/ShareButton";
import { perpCard, predictionCard } from "@/lib/share";

/** Columns of the open and closed lists: position, then four figures, then actions. */
const COLS =
  "md:grid-cols-[minmax(0,2.3fr)_repeat(4,minmax(0,1fr))_minmax(150px,auto)] md:items-baseline md:gap-x-6 md:gap-y-0 md:[&>*:first-child]:col-span-1 md:[&>*:last-child]:col-span-1";
export const GRID = `grid grid-cols-2 gap-x-6 gap-y-3 [&>*:first-child]:col-span-2 [&>*:last-child]:col-span-2 ${COLS}`;

const usd = (v: number | null) => fmtUsd(v);
const signed = (v: number | null) => fmtSignedUsd(v);
const ret = (v: number | null) => fmtReturn(v);

export function ListHead({ cols }: { cols: [string, string, string, string, string] }) {
  return (
    <div className={`hidden border-b border-line pb-2 md:grid ${COLS}`}>
      <span className="caps">{cols[0]}</span>
      {cols.slice(1).map((c) => (
        <span key={c} className="caps text-right">
          {c}
        </span>
      ))}
      <span />
    </div>
  );
}

/** A label over a value, for the quiet detail line under each row. */
export function Pair({ k, children, tone = "" }: { k: string; children: React.ReactNode; tone?: string }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[10.5px] text-faint">{k}</span>
      <span className={`num truncate text-[12px] ${tone || "text-muted"}`}>{children}</span>
    </span>
  );
}

/** A figure in the row: on phones it carries its own label, on wider screens the column head does. */
function Cell({ k, children, className = "" }: { k: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={`flex flex-col gap-0.5 md:block md:text-right ${className}`}>
      <span className="text-[11px] text-faint md:hidden">{k}</span>
      <span className="num text-[13.5px]">{children}</span>
    </div>
  );
}

const link = "text-[12px] text-text underline decoration-line-strong underline-offset-[3px] transition-colors hover:decoration-text disabled:cursor-not-allowed disabled:opacity-35";
const quiet = "text-[12px] text-muted transition-colors hover:text-text disabled:cursor-not-allowed disabled:opacity-35";

/** Asks once, in place: the action's own words, then Confirm or Keep. */
function Confirm({ q, onYes, onNo, busy }: { q: string; onYes: () => void; onNo: () => void; busy: boolean }) {
  return (
    <span className="slip-in flex items-baseline justify-end gap-3 whitespace-nowrap">
      <span className="text-[12px] text-muted">{q}</span>
      <button onClick={onNo} className={quiet} disabled={busy}>
        Keep
      </button>
      <button onClick={onYes} className={link} disabled={busy}>
        {busy ? "Signing" : "Confirm"}
      </button>
    </span>
  );
}

export function PerpRow({ p, record, authority = null }: { p: Position; record?: PerpRecord; authority?: string | null }) {
  const m = useMarkets((s) => s.markets[p.symbol]);
  const mark = useMarkets((s) => s.stats[p.symbol]?.markPrice);
  const select = useMarkets((s) => s.select);
  const active = useActiveAccount();
  const [mode, setMode] = useState<null | "confirm" | "protect">(null);
  const [busy, setBusy] = useState(false);
  const f = perpFigures(p, mark, tintedOpenFee(p, record, authority));
  const d = m?.priceDecimals;
  const unit = p.symbol.length <= 6 ? ` ${p.symbol}` : "";

  const close = async () => {
    setBusy(true);
    await closePerp(active, p);
    setBusy(false);
    setMode(null);
  };

  return (
    <li className="slip-in border-b border-line py-4">
      <div className={GRID}>
        <div className="flex min-w-0 items-center gap-3">
          <AssetIcon symbol={p.symbol} size={26} />
          <div className="min-w-0">
            <div className="flex items-baseline gap-2">
              <Link href="/trade" onClick={() => select(p.symbol)} className="text-[14.5px] font-medium hover:underline">
                {p.symbol}
              </Link>
              <span className={`text-[12px] ${f.long ? "text-up" : "text-down"}`}>{f.long ? "Long" : "Short"}</span>
              <span className="num text-[12px] text-muted">{fmtLeverage(f.leverage)}</span>
            </div>
            <div className="mt-0.5 text-[11px] text-faint">
              Perp, {p.isolated ? "isolated" : "cross"}
              {record ? (fmtAge(record.openedAt) === "now" ? ", opened just now" : `, opened ${fmtAge(record.openedAt)} ago`) : ""}
            </div>
          </div>
        </div>
        <Cell k="Entry value">{fmtUsd(f.entryValue)}</Cell>
        <Cell k="Value now">
          <Roll value={f.value} format={usd} flash={false} />
        </Cell>
        <Cell k="P&L">
          <Roll value={f.pnl} format={signed} className={toneOf(f.pnl)} />
        </Cell>
        <Cell k="Return">
          <span className="inline-flex flex-col items-start md:items-end">
            <span className="flex items-baseline gap-1.5">
              <Roll value={f.onMargin} format={ret} className={toneOf(f.pnl)} flash={false} />
              <span className="text-[10.5px] text-faint">on margin</span>
            </span>
            <span className="flex items-baseline gap-1.5 text-[11.5px] text-muted">
              <Roll value={f.onNotional} format={ret} flash={false} />
              <span className="text-[10.5px] text-faint">on notional</span>
            </span>
          </span>
        </Cell>
        <div className="flex justify-end gap-4">
          {mode === "confirm" ? (
            <Confirm q="Close at market?" busy={busy} onNo={() => setMode(null)} onYes={close} />
          ) : (
            <>
              {(f.onMargin ?? f.onNotional) != null && <ShareButton card={() => perpCard(p, f, d)} className="self-center" />}
              <button className={quiet} disabled={!active.signer} onClick={() => setMode(mode === "protect" ? null : "protect")}>
                TP / SL
              </button>
              <button className={link} disabled={!active.signer} onClick={() => setMode("confirm")}>
                Close
              </button>
            </>
          )}
        </div>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-x-4 gap-y-2 sm:grid-cols-5 md:ml-[38px] lg:grid-cols-9">
        <Pair k="Size">
          {fmtSize(f.size, m?.sizeDecimals)}
          {unit}
        </Pair>
        <Pair k="Entry price">{fmtPrice(f.entry, d == null ? undefined : Math.max(d, 2))}</Pair>
        <Pair k="Mark price" tone="text-text">
          <Roll value={f.mark} format={(v) => fmtPrice(v, d)} flash={false} />
        </Pair>
        <Pair k="Liquidation" tone={p.liqPrice != null ? "text-warn/90" : ""}>
          {fmtPrice(p.liqPrice, d)}
        </Pair>
        <Pair k="Margin">{fmtUsd(f.margin)}</Pair>
        <Pair k="Funding" tone={toneOf(f.funding)}>
          {fmtSignedUsd(f.funding)}
        </Pair>
        <Pair k="Fees paid">{record ? fmtUsd(record.fees) : "-"}</Pair>
        <Pair k="Take profit">{fmtPrice(p.tp, d)}</Pair>
        <Pair k="Stop loss">{fmtPrice(p.sl, d)}</Pair>
      </div>
      {mode === "protect" && (
        <div className="md:ml-[38px] md:max-w-[520px]">
          <ProtectEditor p={p} onDone={() => setMode(null)} />
        </div>
      )}
    </li>
  );
}

export function PredictionRow({ p }: { p: PredictionPosition }) {
  const active = useActiveAccount();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const f = predictionFigures(p);
  const yes = p.side === "yes";
  const canAct = f.status === "open" || f.status === "claimable";
  const verb = p.claimable ? "Claim" : "Sell";

  const run = async () => {
    setBusy(true);
    await sellPrediction(active, p);
    setBusy(false);
    setConfirm(false);
  };

  return (
    <li className="slip-in border-b border-line py-4">
      <div className={GRID}>
        <div className="flex min-w-0 items-center gap-3">
          <EventImage src={p.imageUrl} title={p.eventTitle} size={26} />
          <div className="min-w-0">
            <div className="truncate text-[14.5px] font-medium" title={p.eventTitle}>
              {p.eventTitle}
            </div>
            <div className="mt-0.5 flex min-w-0 items-baseline gap-2 text-[11px]">
              <span className={yes ? "text-up" : "text-down"}>{yes ? "Yes" : "No"}</span>
              {p.marketTitle && p.marketTitle !== p.eventTitle && (
                <span className="truncate text-muted" title={p.marketTitle}>
                  {p.marketTitle}
                </span>
              )}
              <span className="shrink-0 text-faint">Prediction</span>
            </div>
          </div>
        </div>
        <Cell k="Cost">{fmtUsd(f.cost)}</Cell>
        <Cell k="Value now">
          <Roll value={f.value} format={usd} flash={false} />
        </Cell>
        <Cell k="P&L">
          <Roll value={f.pnl} format={signed} className={toneOf(f.pnl)} />
        </Cell>
        <Cell k="Return">
          <Roll value={f.ret} format={ret} className={toneOf(f.pnl)} flash={false} />
        </Cell>
        <div className="flex justify-end gap-4">
          {f.ret != null && !confirm && <ShareButton card={() => predictionCard(p, f)} className="self-center" />}
          {!canAct ? (
            <span className="text-[12px] text-faint">{STATUS_LABEL[f.status]}</span>
          ) : confirm ? (
            <Confirm q={p.claimable ? `Claim ${fmtUsd(f.payout)}?` : predictionFeeRate() ? `Sell at market? Tinted fee ${fmtRate(predictionFeeRate())}.` : "Sell at market?"} busy={busy} onNo={() => setConfirm(false)} onYes={run} />
          ) : (
            <button className={link} disabled={!active.signer} onClick={() => setConfirm(true)}>
              {verb}
            </button>
          )}
        </div>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-x-4 gap-y-2 sm:grid-cols-5 md:ml-[38px] lg:grid-cols-9">
        <Pair k="Contracts">{fmtSize(p.contracts, 2)}</Pair>
        <Pair k="Average price">{cents(p.avgPrice)}</Pair>
        <Pair k="Price now" tone="text-text">
          <Roll value={p.markPrice} format={cents} flash={false} />
        </Pair>
        <Pair k="Pays if right" tone="text-up/90">
          {fmtUsd(f.payout)}
        </Pair>
        <Pair k={f.status === "open" ? "Ends" : "Ended"}>{p.closeTime ? fmtDateTime(p.closeTime) : "-"}</Pair>
        <Pair k="Status" tone={f.status === "claimable" || f.status === "won" ? "text-up" : f.status === "lost" ? "text-down" : ""}>
          {STATUS_LABEL[f.status]}
        </Pair>
        <Pair k="Fees paid">{fmtUsd(p.feesUsd == null && !f.tintedFees ? null : (p.feesUsd ?? 0) + f.tintedFees)}</Pair>
      </div>
    </li>
  );
}
