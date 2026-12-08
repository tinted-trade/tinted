"use client";

import Link from "next/link";
import { useState } from "react";
import { useActiveAccount } from "@/lib/account";
import { fmtSignedUsd, fmtSize, fmtUsd } from "@/lib/format";
import { cents, fmtReturn, predictionFigures, STATUS_LABEL, toneOf } from "@/lib/pnl";
import { usePredictionPositions } from "@/lib/portfolio";
import type { PredictionPosition } from "@/lib/predictions/types";
import { Caps, Empty } from "../ui";
import { sellPrediction } from "./actions";
import { predictionFeeRate } from "@/lib/predictions/tinted-fee";
import { fmtRate } from "@/lib/fees";
import { EventImage } from "./icons";
import { Roll } from "./Roll";
import { ShareButton } from "../share/ShareButton";
import { predictionCard } from "@/lib/share";

const usd = (v: number | null) => fmtUsd(v);
const signed = (v: number | null) => fmtSignedUsd(v);
const ret = (v: number | null) => fmtReturn(v, 1);

/** The predictions rail: what each position cost, what it is worth now, and the difference. */
export function PredictionLedger() {
  const active = useActiveAccount();
  const rows = usePredictionPositions(active.address);
  const total = (rows ?? []).reduce((s, r) => s + (r.valueUsd ?? 0), 0);
  const pnl = (rows ?? []).reduce((s, r) => s + (predictionFigures(r).pnl ?? 0), 0);

  return (
    <section className="flex min-h-[220px] flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-line px-4">
        <Caps>Your predictions</Caps>
        {rows && rows.length > 0 && (
          <Link href="/trade/portfolio" className="flex items-baseline gap-2 text-[11.5px] transition-colors hover:text-text" title="Open the portfolio">
            <Roll value={total} format={usd} flash={false} className="text-muted" />
            <Roll value={pnl} format={signed} className={`${toneOf(pnl)} text-[11px]`} />
          </Link>
        )}
      </div>
      {!active.address ? (
        <Empty>{active.mode === "desk" ? "Create your Tinted wallet to trade." : "Connect a wallet to see your predictions."}</Empty>
      ) : !rows ? (
        <Empty>Loading</Empty>
      ) : rows.length === 0 ? (
        <Empty>No predictions yet</Empty>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((p) => (
            <Row key={p.id} p={p} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Row({ p }: { p: PredictionPosition }) {
  const active = useActiveAccount();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const f = predictionFigures(p);
  const yes = p.side === "yes";
  const canAct = f.status === "open" || f.status === "claimable";

  const run = async () => {
    setBusy(true);
    await sellPrediction(active, p);
    setBusy(false);
    setConfirm(false);
  };

  return (
    <li className="px-4 py-3">
      <div className="flex items-start gap-2.5">
        <EventImage src={p.imageUrl} title={p.eventTitle} size={20} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[12px]" title={p.eventTitle}>
            {p.eventTitle}
          </div>
          {p.marketTitle && p.marketTitle !== p.eventTitle && (
            <div className="truncate text-[11px] text-muted" title={p.marketTitle}>
              {p.marketTitle}
            </div>
          )}
        </div>
        <span className={`text-[11.5px] ${yes ? "text-up" : "text-down"}`}>{yes ? "Yes" : "No"}</span>
      </div>
      <div className="mt-2 flex items-baseline gap-1.5 text-[11.5px]">
        <span className="text-faint">Cost</span>
        <span className="num text-muted">{fmtUsd(f.cost)}</span>
        <span className="text-faint">now</span>
        <Roll value={f.value} format={usd} flash={false} />
        <span className="ml-auto flex items-baseline gap-2">
          <Roll value={f.pnl} format={signed} className={toneOf(f.pnl)} />
          <Roll value={f.ret} format={ret} flash={false} className={`${toneOf(f.pnl)} text-[11px] opacity-80`} />
        </span>
      </div>
      <div className="num mt-1 flex items-baseline gap-1.5 text-[11px] text-muted">
        <span>{fmtSize(p.contracts, 2)}</span>
        <span className="text-faint">at</span>
        <span>{cents(p.avgPrice)}</span>
        <span className="text-faint">now</span>
        <span className="text-text">{cents(p.markPrice)}</span>
        <span className="ml-auto flex items-center gap-2.5">
          {f.ret != null && !confirm && <ShareButton compact card={() => predictionCard(p, f)} />}
          {!canAct ? (
            <span className="text-faint">{STATUS_LABEL[f.status]}</span>
          ) : confirm ? (
            <span className="slip-in flex items-baseline gap-2.5">
              <button className="text-muted hover:text-text" onClick={() => setConfirm(false)} disabled={busy}>
                Keep
              </button>
              <button className="text-text underline decoration-line-strong underline-offset-2 hover:decoration-text disabled:opacity-40" onClick={run} disabled={busy}>
                {busy ? "Signing" : p.claimable ? `Claim ${fmtUsd(f.payout)}` : predictionFeeRate() ? `Sell now, ${fmtRate(predictionFeeRate())} fee` : "Sell now"}
              </button>
            </span>
          ) : (
            <button
              disabled={!active.signer}
              onClick={() => setConfirm(true)}
              className="text-[11px] text-text underline decoration-line-strong underline-offset-2 transition-colors hover:decoration-text disabled:opacity-40"
            >
              {p.claimable ? "Claim" : "Sell"}
            </button>
          )}
        </span>
      </div>
    </li>
  );
}
