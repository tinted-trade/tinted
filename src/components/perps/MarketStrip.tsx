"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useMarkets } from "@/lib/perps/market-store";
import { useFavs } from "@/lib/ui-store";
import { fmtPct, fmtPrice } from "@/lib/format";
import { StripShell } from "../Strip";
import { AssetIcon } from "../AssetIcon";

const TOP = 14;

/** One market in the strip. The price fades from green or red back to paper when it moves. */
const Item = memo(function Item({ symbol, active, fav }: { symbol: string; active: boolean; fav: boolean }) {
  const m = useMarkets((s) => s.markets[symbol]);
  const st = useMarkets((s) => s.stats[symbol]);
  const select = useMarkets((s) => s.select);
  const prev = useRef<number | null>(null);
  const [tint, setTint] = useState<{ cls: string; n: number }>({ cls: "", n: 0 });

  useEffect(() => {
    const p = st?.markPrice;
    if (p == null) return;
    if (prev.current != null && p !== prev.current) {
      const cls = p > prev.current ? "flash-up" : "flash-down";
      setTint((t) => ({ cls, n: t.n + 1 }));
    }
    prev.current = p;
  }, [st?.markPrice]);

  const change = st && st.prevDayMarkPrice ? st.markPrice / st.prevDayMarkPrice - 1 : null;
  return (
    <button
      onClick={() => select(symbol)}
      aria-current={active ? "true" : undefined}
      className={`relative flex shrink-0 items-center gap-2 whitespace-nowrap px-3.5 text-[12px] transition-colors ${
        active ? "bg-panel text-text" : "text-muted hover:bg-panel hover:text-text"
      }`}
    >
      {active && <span className="absolute inset-x-3.5 bottom-0 h-px bg-text" />}
      <span className={`flex items-center gap-1.5 font-medium ${active ? "text-text" : "text-text/90"}`}>
        <AssetIcon symbol={symbol} size={16} />
        {symbol}
        {fav && <span className="-ml-0.5 text-[8px] text-muted">&#9733;</span>}
      </span>
      <span key={tint.n} className={`num ${tint.cls}`}>
        {fmtPrice(st?.markPrice, m?.priceDecimals)}
      </span>
      <span className={`num text-[11px] ${change == null ? "text-faint" : change >= 0 ? "text-up" : "text-down"}`}>{fmtPct(change)}</span>
    </button>
  );
});

/** The busiest Phoenix markets, starred ones first, with the open market always in the row. */
export function MarketStrip() {
  const order = useMarkets((s) => s.order);
  const stats = useMarkets((s) => s.stats);
  const selected = useMarkets((s) => s.selected);
  const favs = useFavs((s) => s.favs);

  // Rank by volume only when the set of markets or favourites changes, or every 30 s,
  // so the row does not reshuffle under the cursor on every tick.
  const [stamp, setStamp] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setStamp((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  const hasStats = Object.keys(stats).length > 0;
  const list = useMemo(() => {
    const vol = (s: string) => useMarkets.getState().stats[s]?.dayVolumeUsd ?? 0;
    const starred = favs.filter((s) => order.includes(s));
    const rest = order.filter((s) => !starred.includes(s)).sort((a, b) => vol(b) - vol(a));
    const out = [...starred, ...rest].slice(0, Math.max(TOP, starred.length));
    if (selected && order.includes(selected) && !out.includes(selected)) out.push(selected);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, favs, selected, stamp, hasStats]);

  return (
    <StripShell label="Markets">
      {list.length === 0 && <span className="self-center px-4 text-[12px] text-faint">Loading markets</span>}
      {list.map((s) => (
        <Item key={s} symbol={s} active={s === selected} fav={favs.includes(s)} />
      ))}
    </StripShell>
  );
}
