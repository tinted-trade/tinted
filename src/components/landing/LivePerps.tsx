"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { brand } from "@/brand";
import { AssetIcon } from "@/components/AssetIcon";
import { useMarketFeeds, useSymbolFeeds } from "@/lib/perps/feeds";
import { useMarkets } from "@/lib/perps/market-store";
import { Roll } from "./Numbers";

/**
 * A Phoenix perp straight from Phoenix, SOL-PERP first: the same streams the
 * terminal uses. Nothing on this card is made up; until the first message
 * arrives it says so. The coin row switches markets, and the choice carries
 * into the terminal, which reads the same store.
 */

const SYMBOL = "SOL";
const LEVELS = 5;
const PICKS = 5;
/** Always offered first, in this order, when Phoenix lists them; the rest by 24h volume. */
const PINNED = ["SOL", "BTC", "ETH"];

function usePicks(): string[] {
  const order = useMarkets((s) => s.order);
  const stats = useMarkets((s) => s.stats);
  const pinned = PINNED.filter((x) => order.length === 0 || order.includes(x));
  const rest = order
    .filter((x) => !pinned.includes(x) && stats[x]?.markPrice)
    .sort((a, b) => (stats[b]?.dayVolumeUsd ?? 0) - (stats[a]?.dayVolumeUsd ?? 0));
  return [...pinned, ...rest].slice(0, PICKS);
}

const fmt = (v: number, d: number) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const compactUsd = (v: number) => `$${v.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 })}`;

export function LivePerps() {
  useMarketFeeds();
  const sym = useMarkets((s) => s.selected) || SYMBOL;
  const select = useMarkets((s) => s.select);
  useSymbolFeeds(sym);
  const picks = usePicks();
  const meta = useMarkets((s) => s.markets[sym]);
  const stat = useMarkets((s) => s.stats[sym]);
  const book = useMarkets((s) => s.book);

  const d = meta?.priceDecimals ?? 2;
  const sd = Math.min(meta?.sizeDecimals ?? 2, 2);
  const mark = stat?.markPrice;
  const change = stat && stat.prevDayMarkPrice ? stat.markPrice / stat.prevDayMarkPrice - 1 : null;

  const asks = (book?.asks ?? []).slice(0, LEVELS);
  const bids = (book?.bids ?? []).slice(0, LEVELS);
  const cum = (rows: [number, number][]) => rows.reduce<number[]>((acc, [, s]) => [...acc, (acc.at(-1) ?? 0) + s], []);
  const askCum = cum(asks);
  const bidCum = cum(bids);
  const depth = Math.max(askCum.at(-1) ?? 0, bidCum.at(-1) ?? 0) || 1;
  const spread = asks[0] && bids[0] ? asks[0][0] - bids[0][0] : null;

  const live = mark != null && Number.isFinite(mark);

  return (
    <div className="lp" aria-live="off">
      <div className="lp-head">
        <span className="lp-sym">
          <AssetIcon symbol={sym} size={20} />
          {sym}-PERP
        </span>
      </div>

      <div className="lp-picks" role="tablist" aria-label="Market">
        {picks.map((x) => (
          <button
            key={x}
            type="button"
            role="tab"
            aria-selected={x === sym}
            className={`lp-pick ${x === sym ? "is-on" : ""}`}
            onClick={() => select(x)}
          >
            <AssetIcon symbol={x} size={16} />
            <span>{x}</span>
          </button>
        ))}
      </div>

      <div className="lp-price">
        {live ? <Roll text={fmt(mark, d)} /> : <span className="lp-wait" />}
        {change != null && (
          <span className={`lp-change tnum ${change >= 0 ? "up" : "down"}`}>
            {change >= 0 ? "+" : ""}
            {(change * 100).toFixed(2)}% 24h
          </span>
        )}
      </div>

      <dl className="lp-stats">
        <div>
          <dt>Funding, 1h</dt>
          <dd className="tnum">{stat ? `${stat.fundingRate.toFixed(4)}%` : ""}</dd>
        </div>
        <div>
          <dt>Volume, 24h</dt>
          <dd className="tnum">{stat ? compactUsd(stat.dayVolumeUsd) : ""}</dd>
        </div>
        <div>
          <dt>Max leverage</dt>
          <dd className="tnum">{meta ? `${meta.maxLeverage}x` : ""}</dd>
        </div>
      </dl>

      <div className="lp-book" role="table" aria-label={`${sym}-PERP order book`}>
        <div className="lp-row lp-row-head" role="row">
          <span role="columnheader">Price</span>
          <span role="columnheader">Size, {sym}</span>
        </div>
        {Array.from({ length: LEVELS }, (_, k) => LEVELS - 1 - k).map((i) => {
          const a = asks[i];
          return (
            <div key={`a${i}`} className="lp-row" role="row">
              <span className="lp-bar down" style={{ transform: `scaleX(${a ? askCum[i] / depth : 0})` }} />
              <span className="tnum down" role="cell">{a ? fmt(a[0], d) : ""}</span>
              <span className="tnum" role="cell">{a ? fmt(a[1], sd) : ""}</span>
            </div>
          );
        })}
        <div className="lp-row lp-spread" role="row">
          <span role="cell">Spread</span>
          <span className="tnum" role="cell">{spread != null ? fmt(spread, d) : ""}</span>
        </div>
        {Array.from({ length: LEVELS }, (_, i) => i).map((i) => {
          const b = bids[i];
          return (
            <div key={`b${i}`} className="lp-row" role="row">
              <span className="lp-bar up" style={{ transform: `scaleX(${b ? bidCum[i] / depth : 0})` }} />
              <span className="tnum up" role="cell">{b ? fmt(b[0], d) : ""}</span>
              <span className="tnum" role="cell">{b ? fmt(b[1], sd) : ""}</span>
            </div>
          );
        })}
      </div>

      <Link href={brand.terminalPath} className="lp-foot">
        <span>Trade {sym}-PERP from your {brand.walletName}</span>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
          <path d="M1 7h11M7.5 2.5 12 7l-4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
        </svg>
      </Link>
    </div>
  );
}

/** Live Phoenix markets for the "what you can trade" list. Reads the store the card above fills. */
export function LiveMarketList({ limit = 6 }: { limit?: number }) {
  const select = useMarkets((s) => s.select);
  const markets = useMarkets((s) => s.markets);
  const order = useMarkets((s) => s.order);
  const stats = useMarkets((s) => s.stats);
  const rows = order
    .filter((sym) => stats[sym]?.markPrice)
    .sort((a, b) => (stats[b]?.dayVolumeUsd ?? 0) - (stats[a]?.dayVolumeUsd ?? 0))
    .slice(0, limit);

  return (
    <div className="ml" role="table" aria-label="Phoenix perpetual markets">
      <div className="ml-row ml-head" role="row">
        <span role="columnheader">Market</span>
        <span role="columnheader">Mark</span>
        <span role="columnheader">24h</span>
        <span role="columnheader">Max</span>
      </div>
      {rows.length === 0 &&
        Array.from({ length: limit }, (_, i) => (
          <div key={i} className="ml-row ml-empty" role="row">
            <span className="lp-wait" />
          </div>
        ))}
      {rows.map((sym) => {
        const s = stats[sym]!;
        const m = markets[sym];
        const ch = s.prevDayMarkPrice ? s.markPrice / s.prevDayMarkPrice - 1 : 0;
        return (
          <Link key={sym} href={brand.terminalPath} onClick={() => select(sym)} className="ml-row ml-link" role="row">
            <span role="cell" className="ml-sym">
              <AssetIcon symbol={sym} size={20} />
              {sym}-PERP
            </span>
            <span className="tnum" role="cell">
              {fmt(s.markPrice, m?.priceDecimals ?? 2)}
            </span>
            <span className={`tnum ${ch >= 0 ? "up" : "down"}`} role="cell">
              {ch >= 0 ? "+" : ""}
              {(ch * 100).toFixed(2)}%
            </span>
            <span className="tnum faint" role="cell">
              {m ? `${m.maxLeverage}x` : ""}
            </span>
          </Link>
        );
      })}
    </div>
  );
}

/** Phoenix's taker fee on SOL-PERP, live, for the fees table. */
export function PhoenixTakerFee() {
  const fee = useMarkets((s) => s.markets[SYMBOL]?.takerFee);
  if (fee == null) return <span className="faint">Set by Phoenix per market</span>;
  return <span className="tnum">{(fee * 100).toFixed(3).replace(/0+$/, "").replace(/\.$/, "")}% taker on SOL-PERP</span>;
}

/**
 * The tape under the header: every busy Phoenix market, live, sliding past.
 * Two copies of the list make the loop seamless; the second is hidden from
 * screen readers. Each price flashes green or red for a moment when it moves.
 * A click opens that market in the terminal.
 */
export function LiveTape({ limit = 16 }: { limit?: number }) {
  const select = useMarkets((s) => s.select);
  const order = useMarkets((s) => s.order);
  const stats = useMarkets((s) => s.stats);
  const rows = order
    .filter((sym) => stats[sym]?.markPrice)
    .sort((a, b) => (stats[b]?.dayVolumeUsd ?? 0) - (stats[a]?.dayVolumeUsd ?? 0))
    .slice(0, limit);

  if (rows.length === 0) return <div className="tp-track tp-wait" aria-hidden="true" />;

  const list = (copy: boolean) => (
    <ul className="tp-list" aria-hidden={copy || undefined}>
      {rows.map((sym) => (
        <li key={sym}>
          <Link href={brand.terminalPath} onClick={() => select(sym)} tabIndex={copy ? -1 : undefined} className="tp-item">
            <AssetIcon symbol={sym} size={18} />
            <span className="tp-sym">{sym}</span>
            <TapePrice sym={sym} />
          </Link>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="tp-track" style={{ ["--tp-dur" as string]: `${rows.length * 3.2}s` }}>
      {list(false)}
      {list(true)}
    </div>
  );
}

function TapePrice({ sym }: { sym: string }) {
  const stat = useMarkets((s) => s.stats[sym]);
  const d = useMarkets((s) => s.markets[sym]?.priceDecimals ?? 2);
  const prev = useRef<number | undefined>(undefined);
  const [flash, setFlash] = useState<"" | "up" | "down">("");
  const mark = stat?.markPrice;

  useEffect(() => {
    if (mark == null) return;
    const before = prev.current;
    prev.current = mark;
    if (before == null || before === mark) return;
    setFlash(mark > before ? "up" : "down");
    const t = setTimeout(() => setFlash(""), 700);
    return () => clearTimeout(t);
  }, [mark]);

  if (!stat || mark == null) return null;
  const ch = stat.prevDayMarkPrice ? mark / stat.prevDayMarkPrice - 1 : 0;
  return (
    <>
      <span className={`tp-price tnum ${flash ? `is-${flash}` : ""}`}>{fmt(mark, d)}</span>
      <span className={`tp-ch tnum ${ch >= 0 ? "up" : "down"}`}>
        {ch >= 0 ? "+" : "\u2212"}
        {Math.abs(ch * 100).toFixed(2)}%
      </span>
    </>
  );
}
