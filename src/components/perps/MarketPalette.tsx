"use client";

import { useMemo, useState } from "react";
import { useMarkets } from "@/lib/perps/market-store";
import { type MarketSort, useFavs, useMarketSort, usePalette } from "@/lib/ui-store";
import { fmtCompact, fmtPct, fmtPrice } from "@/lib/format";
import { Chips, PaletteShell } from "../Palette";
import { AssetIcon } from "../AssetIcon";

const GROUPS: { id: string; label: string; match: (c: string | null) => boolean }[] = [
  { id: "all", label: "All", match: () => true },
  { id: "crypto", label: "Crypto", match: (c) => c === "crypto" },
  { id: "equities", label: "Stocks", match: (c) => c === "equities" },
  { id: "commodities", label: "Commodities", match: (c) => c === "commodities" },
  { id: "other", label: "Other", match: (c) => c !== "crypto" && c !== "equities" && c !== "commodities" },
];

export function Star({ on, onClick }: { on: boolean; onClick: () => void }) {
  return (
    <span
      role="button"
      tabIndex={-1}
      aria-label={on ? "Remove from favourites" : "Add to favourites"}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={`flex h-6 w-6 shrink-0 items-center justify-center transition-colors ${on ? "text-text" : "text-smoke hover:text-muted"}`}
    >
      <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden>
        <path
          d="M8 1.6l1.95 4.1 4.45.55-3.27 3.08.84 4.42L8 11.6l-3.97 2.15.84-4.42L1.6 6.25l4.45-.55z"
          fill={on ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

const SORTS: { value: MarketSort; label: string }[] = [
  { value: "volume", label: "24h volume" },
  { value: "gainers", label: "Top gainers" },
  { value: "losers", label: "Top losers" },
  { value: "movers", label: "Biggest moves" },
  { value: "oi", label: "Open interest" },
  { value: "name", label: "A to Z" },
];

const COLS = "grid-cols-[24px_minmax(0,1fr)_96px_72px] sm:grid-cols-[24px_minmax(0,1fr)_110px_76px_56px_84px]";

/** Every Phoenix market, sorted as the trader picks (busiest first by default), favourites pinned on top. */
export function MarketPalette() {
  const close = () => usePalette.getState().setOpen(false);
  const { markets, order, stats, selected, select } = useMarkets();
  const { favs, toggle } = useFavs();
  const [q, setQ] = useState("");
  const [group, setGroup] = useState("all");
  const [active, setActive] = useState(0);
  const { sort, setSort } = useMarketSort();

  const groups = useMemo(
    () => GROUPS.filter((g) => g.id === "all" || order.some((s) => g.match(markets[s]?.assetClass ?? null))),
    [order, markets],
  );

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const g = GROUPS.find((x) => x.id === group) ?? GROUPS[0];
    const vol = (s: string) => stats[s]?.dayVolumeUsd ?? 0;
    const chg = (s: string) => {
      const st = stats[s];
      return st && st.prevDayMarkPrice ? st.markPrice / st.prevDayMarkPrice - 1 : null;
    };
    // Markets without a 24h change go last when sorting by change.
    const byChange = (a: string, b: string, f: (x: number) => number) => {
      const ca = chg(a), cb = chg(b);
      if (ca == null || cb == null) return ca == null ? (cb == null ? 0 : 1) : -1;
      return f(cb) - f(ca);
    };
    const bySort = (a: string, b: string) => {
      switch (sort) {
        case "gainers":
          return byChange(a, b, (x) => x);
        case "losers":
          return byChange(a, b, (x) => -x);
        case "movers":
          return byChange(a, b, Math.abs);
        case "oi":
          return (stats[b]?.openInterest ?? 0) * (stats[b]?.markPrice ?? 0) - (stats[a]?.openInterest ?? 0) * (stats[a]?.markPrice ?? 0);
        case "name":
          return a.localeCompare(b);
        default:
          return 0;
      }
    };
    return order
      .map((s) => markets[s])
      .filter((m) => m && g.match(m.assetClass))
      .filter((m) => !needle || m.symbol.toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle))
      .sort((a, b) => {
        const fa = favs.includes(a.symbol) ? 1 : 0;
        const fb = favs.includes(b.symbol) ? 1 : 0;
        if (fa !== fb) return fb - fa;
        if (needle) {
          const pa = a.symbol.toLowerCase().startsWith(needle) ? 1 : 0;
          const pb = b.symbol.toLowerCase().startsWith(needle) ? 1 : 0;
          if (pa !== pb) return pb - pa;
        }
        return bySort(a.symbol, b.symbol) || vol(b.symbol) - vol(a.symbol);
      });
  }, [order, markets, stats, q, group, favs, sort]);

  const pick = (i: number) => {
    const m = rows[i];
    if (!m) return;
    select(m.symbol);
    close();
  };

  const nFav = rows.filter((m) => favs.includes(m.symbol)).length;

  return (
    <PaletteShell
      query={q}
      onQuery={setQ}
      placeholder="Search markets"
      count={rows.length}
      active={Math.min(active, Math.max(0, rows.length - 1))}
      onActive={setActive}
      onEnter={pick}
      onClose={close}
      filters={
        <div className="flex flex-col gap-2">
          <Chips
            value={group}
            onChange={(v) => {
              setGroup(v);
              setActive(0);
            }}
            options={groups.map((g) => ({ value: g.id, label: g.label }))}
          />
          <Chips
            value={sort}
            onChange={(v) => {
              setSort(v);
              setActive(0);
            }}
            options={SORTS}
          />
        </div>
      }
      header={
        <div className={`caps grid ${COLS} items-center gap-x-3 border-b border-line px-3 py-1.5`}>
          <span />
          <span>Market</span>
          <span className="text-right">Price</span>
          <button
            onClick={() => setSort(sort === "gainers" ? "losers" : "gainers")}
            className={`caps text-right hover:text-text ${sort === "gainers" || sort === "losers" ? "text-text" : ""}`}
            aria-label="Sort by 24h change"
          >
            24h{sort === "gainers" ? " ↓" : sort === "losers" ? " ↑" : ""}
          </button>
          <span className="hidden text-right sm:block">Max</span>
          <button
            onClick={() => setSort("volume")}
            className={`caps hidden text-right hover:text-text sm:block ${sort === "volume" ? "text-text" : ""}`}
            aria-label="Sort by 24h volume"
          >
            Volume
          </button>
        </div>
      }
      footer={order.length ? `${rows.length} ${rows.length === 1 ? "market" : "markets"} on Phoenix` : "Loading markets"}
    >
      {rows.length === 0 && (
        <div className="px-4 py-8 text-center text-[12.5px] text-faint">{order.length ? "No market matches" : "Loading markets"}</div>
      )}
      {rows.map((m, i) => {
        const st = stats[m.symbol];
        const change = st && st.prevDayMarkPrice ? st.markPrice / st.prevDayMarkPrice - 1 : null;
        const fav = favs.includes(m.symbol);
        return (
          <div key={m.symbol}>
            {i === nFav && nFav > 0 && <div className="mx-3 my-1 border-t border-line" />}
            <button
              data-row={i}
              onMouseMove={() => i !== active && setActive(i)}
              onClick={() => pick(i)}
              className={`grid w-full ${COLS} items-center gap-x-3 px-3 py-[7px] text-left max-md:min-h-12 ${
                i === active ? "bg-panel2" : ""
              }`}
            >
              <Star on={fav} onClick={() => toggle(m.symbol)} />
              <span className="flex min-w-0 items-center gap-2.5">
                <AssetIcon symbol={m.symbol} size={20} />
                <span className="text-[13px] font-medium">{m.symbol}</span>
                <span className="truncate text-[12px] text-faint">{m.name !== m.symbol ? m.name : ""}</span>
                {m.symbol === selected && <span className="caps shrink-0 text-muted">Current</span>}
              </span>
              <span className="num text-right text-[12.5px]">{fmtPrice(st?.markPrice, m.priceDecimals)}</span>
              <span className={`num text-right text-[12px] ${change == null ? "text-faint" : change >= 0 ? "text-up" : "text-down"}`}>
                {fmtPct(change)}
              </span>
              <span className="num hidden text-right text-[12px] text-muted sm:block">{m.maxLeverage ? `${m.maxLeverage}x` : "-"}</span>
              <span className="num hidden text-right text-[12px] text-muted sm:block">{st ? `$${fmtCompact(st.dayVolumeUsd)}` : "-"}</span>
            </button>
          </div>
        );
      })}
    </PaletteShell>
  );
}
