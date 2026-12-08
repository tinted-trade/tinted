"use client";

import { useMemo, useState } from "react";
import { useMarkets } from "@/lib/perps/market-store";
import { useTicket } from "@/lib/perps/ticket-store";
import { explorerTx, fmtPct, fmtPrice, fmtTime } from "@/lib/format";
import type { BookLevel } from "@/lib/perps/types";
import { Tabs } from "../ui";

const DEPTH = 18;

function group(levels: BookLevel[], step: number, side: "bid" | "ask"): BookLevel[] {
  const m = new Map<number, number>();
  for (const [p, s] of levels) {
    const k = side === "bid" ? Math.floor(p / step + 1e-9) * step : Math.ceil(p / step - 1e-9) * step;
    const key = Number(k.toFixed(10));
    m.set(key, (m.get(key) ?? 0) + s);
  }
  return [...m.entries()].sort((a, b) => (side === "bid" ? b[0] - a[0] : a[0] - b[0]));
}

/** Price grouping for the book, as multiples of the market's tick. */
export function GroupSelect({ mult, onChange }: { mult: number; onChange: (v: number) => void }) {
  const tick = useMarkets((s) => s.markets[s.selected]?.priceTick ?? 0.01);
  return (
    <select
      value={mult}
      onChange={(e) => onChange(Number(e.target.value))}
      className="num self-center bg-transparent text-right text-[11px] text-faint outline-none hover:text-muted focus-visible:text-text focus-visible:underline"
      title="Price grouping"
    >
      {[1, 10, 100, 1000].map((x) => (
        <option key={x} value={x} className="bg-panel">
          {fmtPrice(tick * x, Math.max(0, Math.round(-Math.log10(tick * x))))}
        </option>
      ))}
    </select>
  );
}

/** Book and trades in one narrow column. Click a price to put it on the slip. */
export function OrderBook() {
  const [tab, setTab] = useState<"book" | "trades">("book");
  const meta = useMarkets((s) => s.markets[s.selected]);
  const [mult, setMult] = useState(1);
  const tick = meta?.priceTick ?? 0.01;

  return (
    <aside className="flex min-h-0 min-w-0 flex-col">
      <div className="flex h-9 shrink-0 items-stretch justify-between border-b border-line px-3">
        <Tabs
          value={tab}
          onChange={setTab}
          options={[
            { value: "book", label: "Book" },
            { value: "trades", label: "Trades" },
          ]}
        />
        {tab === "book" && <GroupSelect mult={mult} onChange={setMult} />}
      </div>
      {tab === "book" ? <Book step={tick * mult} /> : <Trades />}
    </aside>
  );
}

export function Book({ step }: { step: number }) {
  const book = useMarkets((s) => s.book);
  const meta = useMarkets((s) => s.markets[s.selected]);
  const setPrice = useTicket((s) => s.setLimitFromBook);
  const pd = Math.max(0, Math.round(-Math.log10(step)));
  const sd = Math.min(meta?.sizeDecimals ?? 2, 3);

  const { asks, bids, max, spread, mid } = useMemo(() => {
    if (!book) return { asks: [], bids: [], max: 1, spread: null, mid: null };
    const a = group(book.asks, step, "ask").slice(0, DEPTH);
    const b = group(book.bids, step, "bid").slice(0, DEPTH);
    let cum = 0;
    const ac = a.map(([p, s]) => [p, s, (cum += s)] as const);
    cum = 0;
    const bc = b.map(([p, s]) => [p, s, (cum += s)] as const);
    const mx = Math.max(ac.at(-1)?.[2] ?? 0, bc.at(-1)?.[2] ?? 0, 1e-12);
    const bestAsk = book.asks[0]?.[0];
    const bestBid = book.bids[0]?.[0];
    return {
      asks: ac,
      bids: bc,
      max: mx,
      spread: bestAsk != null && bestBid != null ? bestAsk - bestBid : null,
      mid: bestAsk != null && bestBid != null ? (bestAsk + bestBid) / 2 : null,
    };
  }, [book, step]);

  if (!book) return <div className="flex flex-1 items-center justify-center text-[12px] text-faint">Loading book</div>;

  const row = (p: number, s: number, cum: number, side: "bid" | "ask") => (
    <button
      key={`${side}${p}`}
      onClick={() => setPrice(p)}
      title="Use this price"
      className="relative grid h-[18px] w-full shrink-0 grid-cols-2 items-center px-3 text-[11px] transition-colors hover:bg-panel2"
    >
      <span
        className={`absolute inset-y-[2px] left-0 ${side === "bid" ? "bg-up-soft" : "bg-down-soft"}`}
        style={{ width: `${(cum / max) * 100}%`, opacity: 0.55 }}
      />
      <span className={`num relative text-left ${side === "bid" ? "text-up" : "text-down"}`}>{fmtPrice(p, pd)}</span>
      <span className="num relative text-right text-muted">{fmtPrice(s, sd)}</span>
    </button>
  );

  // Both sides fill from the spread outwards. A level that does not fit whole wraps into a second column that the
  // overflow hides, so the book never shows half a row at its edges.
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="caps grid shrink-0 grid-cols-2 px-3 py-1.5">
        <span>Price</span>
        <span className="text-right">Size {meta?.symbol ?? ""}</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col-reverse flex-wrap content-start overflow-hidden">{asks.map(([p, s, c]) => row(p, s, c, "ask"))}</div>
      <div className="flex h-8 shrink-0 items-baseline justify-between border-y border-line px-3 pt-2">
        <span className="display text-[15px] leading-none">{fmtPrice(mid, pd + 1)}</span>
        <span className="num text-[10.5px] text-faint">{mid && spread != null ? fmtPct(spread / mid, 3, false) : ""}</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col flex-wrap content-start overflow-hidden">{bids.map(([p, s, c]) => row(p, s, c, "bid"))}</div>
    </div>
  );
}

export function Trades() {
  const tape = useMarkets((s) => s.tape);
  const meta = useMarkets((s) => s.markets[s.selected]);
  const sd = Math.min(meta?.sizeDecimals ?? 2, 3);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="caps grid shrink-0 grid-cols-[1fr_1fr_auto] gap-2 px-3 py-1.5">
        <span>Price</span>
        <span className="text-right">Size</span>
        <span className="w-12 text-right">Time</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tape.length === 0 && <div className="p-4 text-center text-[12px] text-faint">No trades yet</div>}
        {tape.map((t) => (
          <a
            key={t.id}
            href={explorerTx(t.id.split(":")[0])}
            target="_blank"
            rel="noreferrer"
            className="grid h-[18px] grid-cols-[1fr_1fr_auto] items-center gap-2 px-3 text-[11px] transition-colors hover:bg-panel2"
          >
            <span className={`num ${t.side === "buy" ? "text-up" : "text-down"}`}>{fmtPrice(t.price, meta?.priceDecimals)}</span>
            <span className="num text-right text-muted">{fmtPrice(t.size, sd)}</span>
            <span className="num w-12 text-right text-faint">{fmtTime(t.ts)}</span>
          </a>
        ))}
      </div>
    </div>
  );
}
