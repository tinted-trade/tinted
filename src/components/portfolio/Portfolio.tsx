"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useActiveAccount, useMainSigner, useMode } from "@/lib/account";
import { useWalletBalances } from "@/lib/balances";
import { useDevView, predictionsOwner } from "@/lib/dev-view";
import { fmtSignedUsd, fmtUsd, shortAddr } from "@/lib/format";
import { useFunds } from "@/lib/funds";
import { getStarted, openMoney, useMoneyUi } from "@/lib/money-ui";
import { useMarkets } from "@/lib/perps/market-store";
import { useTrader, type Position } from "@/lib/perps/trader";
import { perpFigures, predictionFigures, fmtReturn, toneOf } from "@/lib/pnl";
import { tintedOpenFee, usePerpOpenRecords, usePredictionPositions } from "@/lib/portfolio";
import type { PredictionPosition } from "@/lib/predictions/types";
import { Btn, Caps, Empty, Seg, Tabs } from "../ui";
import { History, type Filter } from "./History";
import { PnlLine } from "./PnlLine";
import { ListHead, PerpRow, PredictionRow } from "./Positions";
import { Roll } from "./Roll";

const NO_POSITIONS: Position[] = [];

/** Everything the active wallet holds, priced live, in one figure and its parts. */
export function usePortfolio() {
  const active = useActiveAccount();
  const dev = useDevView();
  const privateMode = useMode((s) => s.privateMode);
  const b = useFunds((s) => s.b);
  const account = useTrader((s) => s.account);
  const traderLoading = useTrader((s) => s.loading);
  const stats = useMarkets((s) => s.stats);
  const predictions = usePredictionPositions(active.address);
  const authority = account?.exists ? active.address : null;
  const records = usePerpOpenRecords(authority, (account?.positions ?? NO_POSITIONS).map((p) => p.key).join(","));
  // In the development view the pool and wallet figures belong to this browser, so read the viewed wallet itself.
  const viewed = useWalletBalances(dev ? active.address : null, 30_000);

  return useMemo(() => {
    const positions = account?.positions ?? NO_POSITIONS;
    const perps = positions.map((p) => ({ p, f: perpFigures(p, stats[p.symbol]?.markPrice, tintedOpenFee(p, records[p.key], authority)) }));
    const preds = (predictions ?? []).map((p) => ({ p, f: predictionFigures(p) }));

    const perpPnl = perps.reduce((s, x) => s + x.f.pnl, 0);
    // Phoenix's equity already left the Flight fee when it was paid, so the value adds back the unrealized P&L alone.
    const unrealized = perps.reduce((s, x) => s + x.f.pnl + x.f.tintedFee, 0);
    const phoenix = account?.exists ? account.equity - account.unrealizedPnl + unrealized : 0;
    const wallet = dev ? viewed.usdc ?? 0 : (privateMode ? (b.shieldedUsdc ?? 0) + (b.deskUsdc ?? 0) : b.mainUsdc ?? 0);
    const predValue = preds.reduce((s, x) => s + (x.f.value ?? 0), 0);
    const predPnl = preds.reduce((s, x) => s + (x.f.pnl ?? 0), 0);
    const basis = perps.reduce((s, x) => s + (x.f.margin ?? 0), 0) + preds.reduce((s, x) => s + (x.f.cost ?? 0), 0);
    const openPnl = perpPnl + predPnl;

    return {
      active,
      dev,
      account,
      authority,
      records,
      perps,
      preds,
      wallet,
      phoenix,
      predValue,
      total: wallet + phoenix + predValue,
      openPnl,
      openReturn: basis > 0 ? openPnl / basis : null,
      ready: !traderLoading && predictions !== null,
    };
  }, [active, dev, privateMode, b, account, traderLoading, stats, predictions, viewed.usdc, authority, records]);
}

type Tab = "open" | "closed";

export function Portfolio() {
  const pf = usePortfolio();
  const [tab, setTab] = useState<Tab>("open");
  const [filter, setFilter] = useState<Filter>("all");
  const [day, setDay] = useState<number | null>(null);
  const { active, dev, authority, records } = pf;

  const perps = filter === "predictions" ? [] : pf.perps;
  const preds = filter === "perps" ? [] : pf.preds;
  const openCount = pf.perps.length + pf.preds.length;
  const empty = pf.ready && openCount === 0;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[1240px] px-4 pb-16 md:px-10">
        {process.env.NODE_ENV === "development" && dev && (
          <div className="mt-4 flex flex-wrap items-baseline gap-x-3 border border-dashed border-line-strong px-3 py-2 text-[11px] text-muted">
            <span className="caps">Development view</span>
            <span>
              Read only. Perps for <span className="num text-text">{shortAddr(dev.perps)}</span>, predictions for{" "}
              <span className="num text-text">{shortAddr(dev.predictions)}</span>.
            </span>
            <a href="?viewAs=off" className="ml-auto underline underline-offset-2 hover:text-text">
              End
            </a>
          </div>
        )}

        <section className="grid gap-10 border-b border-line pb-9 pt-8 md:pt-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,500px)] lg:gap-16">
          <div className="min-w-0">
            <Caps>Portfolio value</Caps>
            <div className="display mt-3 text-[46px] leading-[0.95] md:text-[68px]">
              <Roll value={active.address ? pf.total : null} format={(v) => fmtUsd(v)} flash={false} render={(v) => <Money v={v} />} />
            </div>
            <div className="mt-5 flex flex-wrap gap-x-10 gap-y-3">
              {pf.perps.length + pf.preds.length > 0 && (
                <Figure label="Open P&L">
                  <Roll value={pf.openPnl} format={(v) => fmtSignedUsd(v)} className={toneOf(pf.openPnl)} />
                  {pf.openReturn != null && <span className={`num text-[12px] ${toneOf(pf.openPnl)} opacity-80`}>{fmtReturn(pf.openReturn)}</span>}
                </Figure>
              )}
              {authority && day != null && (
                <Figure label="Perps, last 24 hours">
                  <Roll value={day} format={(v) => fmtSignedUsd(v)} className={toneOf(day)} />
                </Figure>
              )}
            </div>
            <Split wallet={pf.wallet} phoenix={pf.phoenix} predictions={pf.predValue} total={pf.total} />
          </div>
          <PnlLine authority={authority} onDay={setDay} />
        </section>

        <div className="sticky top-0 z-10 flex h-12 items-stretch justify-between gap-4 border-b border-line bg-bg">
          <Tabs
            value={tab}
            onChange={setTab}
            className="text-[13px]"
            options={[
              { value: "open", label: <>Open{openCount > 0 && <span className="num ml-1.5 text-faint">{openCount}</span>}</> },
              { value: "closed", label: "Closed" },
            ]}
          />
          <div className="flex items-center">
            <Seg
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: "All" },
                { value: "perps", label: <>Perps{pf.perps.length > 0 && <span className="num ml-1 text-faint">{pf.perps.length}</span>}</> },
                { value: "predictions", label: <>Predictions{pf.preds.length > 0 && <span className="num ml-1 text-faint">{pf.preds.length}</span>}</> },
              ]}
            />
          </div>
        </div>

        <div className="pt-5">
          {!active.address ? (
            <Start />
          ) : tab === "closed" ? (
            <History authority={authority} owner={predictionsOwner(active.address)} filter={filter} />
          ) : !pf.ready && openCount === 0 ? (
            <Empty>Loading positions</Empty>
          ) : empty ? (
            <Nothing funded={pf.total > 0.01} />
          ) : perps.length + preds.length === 0 ? (
            <div className="py-16 text-center text-[13px] text-faint">No open {filter === "perps" ? "perps" : "predictions"}.</div>
          ) : (
            <>
              <ListHead cols={["Position", "Entry value", "Value now", "P&L", "Return"]} />
              <ul>
                {perps.map(({ p }) => (
                  <PerpRow key={p.key} p={p} record={records[p.key]} authority={authority} />
                ))}
                {preds.map(({ p }) => (
                  <PredictionRow key={p.id} p={p as PredictionPosition} />
                ))}
              </ul>
              <Notes perps={perps.length > 0} predictions={preds.length > 0} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Dollars large, cents quieter. */
function Money({ v }: { v: number | null }) {
  if (v == null || !Number.isFinite(v)) return <span className="text-faint">$0.00</span>;
  const s = fmtUsd(v);
  const dot = s.lastIndexOf(".");
  return (
    <>
      {s.slice(0, dot)}
      <span className="text-muted">{s.slice(dot)}</span>
    </>
  );
}

function Figure({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11.5px] text-muted">{label}</span>
      <span className="flex items-baseline gap-2 text-[17px]">{children}</span>
    </div>
  );
}

/** Where the money is: the Tinted wallet, Phoenix, predictions. One hairline bar and three figures. */
function Split({ wallet, phoenix, predictions, total }: { wallet: number; phoenix: number; predictions: number; total: number }) {
  const parts = [
    { k: "Tinted wallet", v: wallet, c: "bg-accent" },
    { k: "Phoenix", v: phoenix, c: "bg-text" },
    { k: "Predictions", v: predictions, c: "bg-muted" },
  ];
  const sum = parts.reduce((s, p) => s + Math.max(0, p.v), 0);
  return (
    <div className="mt-8 max-w-[560px]">
      <div className="flex h-[3px] gap-[3px]">
        {sum > 0 ? (
          parts
            .filter((p) => p.v > 0)
            .map((p) => <span key={p.k} className={`${p.c} transition-[flex-grow] duration-700`} style={{ flexGrow: p.v / sum }} />)
        ) : (
          <span className="flex-1 bg-line" />
        )}
      </div>
      <div className="mt-3 grid grid-cols-3 gap-4">
        {parts.map((p) => (
          <div key={p.k} className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] text-muted">
              <span className={`h-1.5 w-1.5 rounded-full ${p.c}`} />
              {p.k}
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <Roll value={p.v} format={(v) => fmtUsd(v)} flash={false} className="text-[13.5px]" />
              {total > 0 && <span className="num text-[11px] text-faint">{Math.round((Math.max(0, p.v) / total) * 100)}%</span>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Notes({ perps, predictions }: { perps: boolean; predictions: boolean }) {
  return (
    <div className="mt-6 grid gap-1.5 text-[11px] leading-relaxed text-faint md:max-w-[760px]">
      {perps && (
        <p>
          Perps: entry value is size times entry price, value now is size times the mark. P&amp;L includes the Tinted fee, before Phoenix fees and funding.
          Return on margin is P&amp;L over the USDC posted for the position; on notional, over its entry value.
        </p>
      )}
      {predictions && <p>P&amp;L includes the Tinted fee. A winning share pays 1 USDC.</p>}
    </div>
  );
}

const btn = "flex h-10 items-center justify-center whitespace-nowrap rounded-sm px-4 text-[13px] font-medium transition max-md:min-h-11";

function Nothing({ funded }: { funded: boolean }) {
  return (
    <div className="flex flex-col items-center py-20 text-center">
      <p className="display text-[24px] leading-snug text-muted">{funded ? "Nothing open right now." : "Nothing here yet."}</p>
      <p className="mt-2 text-[12.5px] text-faint">{funded ? "Positions you open show up here." : "Add USDC to your Tinted wallet to start trading."}</p>
      <div className="mt-6 flex gap-2">
        {funded ? (
          <Link href="/trade" className={`${btn} bg-text text-bg hover:bg-[#f6f3ed]`}>
            Go to markets
          </Link>
        ) : (
          <>
            <Btn tone="accent" size="lg" onClick={() => openMoney("add")}>
              Add funds
            </Btn>
            <Link href="/trade" className={`${btn} border border-line-strong text-text hover:border-muted`}>
              See markets
            </Link>
          </>
        )}
      </div>
    </div>
  );
}

/** Before there is a wallet to read: the same next step as the account band, Connect wallet then Get started. */
function Start() {
  const main = useMainSigner();
  const signing = useMoneyUi((s) => s.signing);
  return (
    <div className="flex flex-col items-center py-20 text-center">
      <p className="display text-[24px] leading-snug text-muted">No positions yet.</p>
      <p className="mt-2 text-[12.5px] text-faint">Your perps and predictions show up here.</p>
      <div className="mt-6 flex gap-2">
        {main ? (
          <Btn tone="accent" size="lg" busy={signing} onClick={() => getStarted(main)}>
            Get started
          </Btn>
        ) : (
          <Btn tone="paper" size="lg" onClick={() => openMoney("connect")}>
            Connect wallet
          </Btn>
        )}
        <Link href="/trade" className={`${btn} border border-line-strong text-text hover:border-muted`}>
          See markets
        </Link>
      </div>
    </div>
  );
}
