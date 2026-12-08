"use client";

import Link from "next/link";
import { useState } from "react";
import { useActiveAccount } from "@/lib/account";
import { explorerTx, fmtDateTime, fmtPrice, fmtSignedUsd, fmtSize, fmtUsd } from "@/lib/format";
import { buildCancel } from "@/lib/perps/actions";
import { fmtLeverage, fmtReturn, perpFigures, toneOf } from "@/lib/pnl";
import { tintedOpenFee, usePerpOpenRecords } from "@/lib/portfolio";
import { useMarkets } from "@/lib/perps/market-store";
import { refreshTrader, useTrader, type OpenOrder, type Position } from "@/lib/perps/trader";
import { getConnection } from "@/lib/solana/connection";
import { sendInstructions } from "@/lib/solana/tx";
import { withToast } from "@/lib/toasts";
import { Empty, Tabs } from "../ui";
import { AssetIcon } from "../AssetIcon";
import { closePerp } from "../portfolio/actions";
import { ProtectEditor } from "../portfolio/ProtectEditor";
import { Roll } from "../portfolio/Roll";

type Tab = "positions" | "orders" | "history";

const NO_POSITIONS: Position[] = [];
const NO_ORDERS: OpenOrder[] = [];

const act = "text-[11px] text-muted transition-colors hover:text-text disabled:opacity-40";
const strong = "text-[11px] text-text underline decoration-line-strong underline-offset-2 transition-colors hover:decoration-text disabled:opacity-40";
const usd = (v: number | null) => fmtUsd(v);
const signed = (v: number | null) => fmtSignedUsd(v);
const ret = (v: number | null) => fmtReturn(v, 1);

/** Positions, open orders and fills, written as a ledger: one ruled entry each. */
export function Ledger() {
  const [tab, setTab] = useState<Tab>("positions");
  const account = useTrader((s) => s.account);
  const active = useActiveAccount();
  const np = account?.positions.length ?? 0;
  const no = account?.orders.length ?? 0;
  const n = (x: number) => (x > 0 ? <span className="num ml-1 text-faint">{x}</span> : null);

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-[45px] shrink-0 items-stretch justify-between border-b border-line px-4 md:h-9">
        <Tabs
          value={tab}
          onChange={setTab}
          options={[
            { value: "positions", label: <>Positions{n(np)}</> },
            { value: "orders", label: <>Orders{n(no)}</> },
            { value: "history", label: "History" },
          ]}
        />
      </div>
      {account?.exists && (
        <Link href="/trade/portfolio" title="Open the portfolio" className="group grid shrink-0 grid-cols-2 border-b border-line px-4 py-2 transition-colors hover:bg-panel">
          <div className="flex flex-col gap-0.5">
            <span className="caps">
              Equity <span className="opacity-0 transition-opacity group-hover:opacity-100">&rarr; Portfolio</span>
            </span>
            <span className="num text-[12.5px]">{fmtUsd(account.equity)}</span>
          </div>
          <div className="flex flex-col gap-0.5 text-right">
            <span className="caps">Unrealized</span>
            <span className={`num text-[12.5px] ${toneOf(account.unrealizedPnl)}`}>{fmtSignedUsd(account.unrealizedPnl)}</span>
          </div>
        </Link>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!active.address ? (
          <Empty>{active.mode === "desk" ? "Create your Tinted wallet to trade." : "Connect a wallet to see positions."}</Empty>
        ) : tab === "positions" ? (
          <Positions />
        ) : tab === "orders" ? (
          <Orders />
        ) : (
          <History />
        )}
      </div>
    </section>
  );
}

function Positions() {
  const positions = useTrader((s) => s.account?.positions) ?? NO_POSITIONS;
  const markets = useMarkets((s) => s.markets);
  const stats = useMarkets((s) => s.stats);
  const select = useMarkets((s) => s.select);
  const active = useActiveAccount();
  const exists = useTrader((s) => s.account?.exists);
  const authority = exists ? active.address : null;
  const records = usePerpOpenRecords(authority, positions.map((p) => p.key).join(","));
  const [busy, setBusy] = useState<string | null>(null);
  const [mode, setMode] = useState<{ key: string; kind: "protect" | "close" } | null>(null);

  if (!positions.length) return <Empty>No open positions</Empty>;

  const close = async (p: Position, fraction: number) => {
    setBusy(p.key);
    await closePerp(active, p, fraction);
    setBusy(null);
    setMode(null);
  };

  return (
    <ul className="divide-y divide-line">
      {positions.map((p) => {
        const m = markets[p.symbol];
        const f = perpFigures(p, stats[p.symbol]?.markPrice, tintedOpenFee(p, records[p.key], authority));
        const d = m?.priceDecimals;
        const on = mode?.key === p.key ? mode.kind : null;
        return (
          <li key={p.key} className="px-4 py-3">
            <div className="flex items-center gap-2">
              <button onClick={() => select(p.symbol)} className="flex items-center gap-1.5 text-[12.5px] font-medium hover:underline">
                <AssetIcon symbol={p.symbol} size={15} />
                {p.symbol}
              </button>
              <span className={`text-[11.5px] ${f.long ? "text-up" : "text-down"}`}>{f.long ? "Long" : "Short"}</span>
              <span className="num text-[11px] text-muted">{fmtLeverage(f.leverage)}</span>
              <span className="ml-auto flex items-baseline gap-2">
                <Roll value={f.pnl} format={signed} className={`text-[12.5px] ${toneOf(f.pnl)}`} />
                <Roll value={f.onMargin} format={ret} flash={false} className={`text-[11px] ${toneOf(f.pnl)} opacity-80`} />
              </span>
            </div>
            <div className="mt-1.5 flex items-baseline gap-1.5 text-[11.5px]">
              <span className="text-faint">Entry value</span>
              <span className="num text-muted">{fmtUsd(f.entryValue)}</span>
              <span className="text-faint">now</span>
              <Roll value={f.value} format={usd} flash={false} />
              <span className="ml-auto text-[10.5px] text-faint" title="Return on the margin posted for this position">
                on margin
              </span>
            </div>
            <div className="num mt-1 flex items-baseline gap-3 text-[11px] text-muted">
              <span>
                <span className="text-faint">Size </span>
                {fmtSize(f.size, m?.sizeDecimals)}
              </span>
              <span>
                <span className="text-faint">Entry </span>
                {fmtPrice(f.entry, d == null ? undefined : Math.max(d, 2))}
              </span>
              <span>
                <span className="text-faint">Mark </span>
                <Roll value={f.mark} format={(v) => fmtPrice(v, d)} flash={false} className="text-text" />
              </span>
              {p.liqPrice != null && (
                <span className="text-warn/90">
                  <span className="text-faint">Liq </span>
                  {fmtPrice(p.liqPrice, d)}
                </span>
              )}
            </div>
            <div className="mt-2 flex items-baseline gap-3">
              <button className={act} disabled={!active.signer} onClick={() => setMode(on === "protect" ? null : { key: p.key, kind: "protect" })} title="Set take profit and stop loss">
                <span className="text-faint">TP </span>
                <span className="num">{fmtPrice(p.tp, d)}</span>
                <span className="text-faint"> SL </span>
                <span className="num">{fmtPrice(p.sl, d)}</span>
              </button>
              <span className="num text-[10.5px] text-faint">{f.margin != null ? `${fmtUsd(f.margin)} margin` : ""}</span>
              <span className="ml-auto flex gap-3">
                {on === "close" ? (
                  <>
                    <button disabled={busy === p.key} onClick={() => setMode(null)} className={act}>
                      Keep
                    </button>
                    <button disabled={busy === p.key} onClick={() => close(p, 1)} className={strong}>
                      {busy === p.key ? "Signing" : "Close at market"}
                    </button>
                  </>
                ) : (
                  <>
                    <button disabled={!active.signer || busy === p.key} onClick={() => close(p, 0.5)} className={act}>
                      Close half
                    </button>
                    <button disabled={!active.signer || busy === p.key} onClick={() => setMode({ key: p.key, kind: "close" })} className={strong}>
                      Close
                    </button>
                  </>
                )}
              </span>
            </div>
            {on === "protect" && <ProtectEditor p={p} onDone={() => setMode(null)} />}
          </li>
        );
      })}
    </ul>
  );
}

function Orders() {
  const orders = useTrader((s) => s.account?.orders) ?? NO_ORDERS;
  const markets = useMarkets((s) => s.markets);
  const active = useActiveAccount();
  const [busy, setBusy] = useState<string | null>(null);
  if (!orders.length) return <Empty>No open orders</Empty>;

  const cancel = async (keys: string[]) => {
    if (!active.signer || !active.address) return;
    const list = orders.filter((o) => keys.includes(o.key));
    const groups = new Map<string, typeof list>();
    for (const o of list) {
      const k = `${o.symbol}:${o.subaccountIndex}`;
      groups.set(k, [...(groups.get(k) ?? []), o]);
    }
    setBusy(keys.length > 1 ? "all" : keys[0]);
    await withToast(keys.length > 1 ? "Cancelling all orders" : "Cancelling order", async () => {
      const ixs = (
        await Promise.all([...groups.values()].map((g) => buildCancel(active.address!, g[0].symbol, g[0].subaccountIndex, g)))
      ).flat();
      return sendInstructions(getConnection(), active.signer!, ixs);
    }, { done: "Cancelled" });
    setBusy(null);
    refreshTrader();
  };

  return (
    <>
      <ul className="divide-y divide-line">
        {orders.map((o) => {
          const m = markets[o.symbol];
          return (
            <li key={o.key} className="flex items-baseline gap-2 px-4 py-2.5 text-[11.5px]">
              <span className="font-medium">{o.symbol}</span>
              <span className={o.side === "buy" ? "text-up" : "text-down"}>{o.side === "buy" ? "Buy" : "Sell"}</span>
              <span className="num">{fmtSize(o.size, m?.sizeDecimals)}</span>
              <span className="text-faint">at</span>
              <span className="num">{fmtPrice(o.price, m?.priceDecimals)}</span>
              <span className="text-[10.5px] text-faint">{o.reduceOnly ? "reduce only" : o.kind}</span>
              <button disabled={!active.signer || !!busy} onClick={() => cancel([o.key])} className={`ml-auto ${act}`}>
                Cancel
              </button>
            </li>
          );
        })}
      </ul>
      {orders.length > 1 && (
        <div className="border-t border-line px-4 py-2 text-right">
          <button disabled={!active.signer || !!busy} onClick={() => cancel(orders.map((o) => o.key))} className={act}>
            Cancel all
          </button>
        </div>
      )}
    </>
  );
}

function History() {
  const fills = useTrader((s) => s.fills);
  const markets = useMarkets((s) => s.markets);
  if (!fills.length) return <Empty>No trades yet</Empty>;
  return (
    <ul className="divide-y divide-line">
      {fills.map((f) => {
        const m = markets[f.symbol];
        return (
          <li key={f.key} className="px-4 py-2 text-[11.5px]">
            <div className="flex items-baseline gap-2">
              <span className="font-medium">{f.symbol}</span>
              <span className={f.side === "buy" ? "text-up" : "text-down"}>{f.side === "buy" ? "Buy" : "Sell"}</span>
              <span className="num">{fmtSize(f.size, m?.sizeDecimals)}</span>
              <span className="text-faint">at</span>
              <span className="num">{fmtPrice(f.price, m?.priceDecimals)}</span>
              <span className={`num ml-auto ${f.realizedPnl > 0 ? "text-up" : f.realizedPnl < 0 ? "text-down" : "text-faint"}`}>
                {f.realizedPnl ? fmtSignedUsd(f.realizedPnl) : ""}
              </span>
            </div>
            <div className="num mt-0.5 flex items-baseline gap-3 text-[10.5px] text-faint">
              <span>{fmtDateTime(f.ts)}</span>
              <span>Fee {fmtUsd(f.fee, 3)}</span>
              {f.signature && (
                <a href={explorerTx(f.signature)} target="_blank" rel="noreferrer" className="ml-auto hover:text-text">
                  Transaction
                </a>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
