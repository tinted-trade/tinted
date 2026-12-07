"use client";

import { useEffect, useRef, useState } from "react";
import { useMarkets } from "@/lib/perps/market-store";
import { fmtCompact, fmtPct, fmtPrice, fmtUsd } from "@/lib/format";
import { usePalette } from "@/lib/ui-store";
import { Caps } from "../ui";
import { AssetIcon } from "../AssetIcon";

function Stat({ k, v, tone, wide }: { k: string; v: React.ReactNode; tone?: string; wide?: boolean }) {
  return (
    <div className={`${wide ? "hidden xl:flex" : "flex"} shrink-0 flex-col gap-1 whitespace-nowrap`}>
      <Caps>{k}</Caps>
      <span className={`num text-[12.5px] ${tone ?? ""}`}>{v}</span>
    </div>
  );
}

/** The market and its price, set large in the display face. */
export function MarketHeader() {
  const selected = useMarkets((s) => s.selected);
  const m = useMarkets((s) => s.markets[s.selected]);
  const st = useMarkets((s) => s.stats[s.selected]);
  const prev = useRef<number | null>(null);
  const [flash, setFlash] = useState<"" | "flash-up" | "flash-down">("");

  useEffect(() => {
    const p = st?.markPrice;
    if (p == null) return;
    if (prev.current != null && p !== prev.current) {
      setFlash(p > prev.current ? "flash-up" : "flash-down");
      const t = setTimeout(() => setFlash(""), 900);
      prev.current = p;
      return () => clearTimeout(t);
    }
    prev.current = p;
  }, [st?.markPrice]);

  useEffect(() => {
    document.title = st?.markPrice ? `${fmtPrice(st.markPrice, m?.priceDecimals)} ${selected} | Tinted` : `${selected} | Tinted`;
  }, [st?.markPrice, selected, m?.priceDecimals]);

  const change = st && st.prevDayMarkPrice ? st.markPrice / st.prevDayMarkPrice - 1 : null;
  const dir = change == null ? "" : change >= 0 ? "text-up" : "text-down";
  return (
    <div className="flex min-w-0 flex-wrap items-end gap-x-5 gap-y-2.5 border-b border-line px-4 pb-3 pt-3 md:flex-nowrap md:gap-6 lg:gap-8 lg:px-5 lg:pb-4 lg:pt-4">
      <button
        className="group flex min-h-11 shrink-0 items-end gap-3 text-left md:min-h-0"
        onClick={() => usePalette.getState().setOpen(true)}
        title="Switch market"
        aria-haspopup="dialog"
      >
        <AssetIcon symbol={selected} size={30} className="mb-0.5 lg:mb-1" />
        <span className="display text-[26px] leading-[0.9] md:text-[30px] lg:text-[40px]">{selected}</span>
        <span className="mb-0.5 flex h-[22px] w-[22px] items-center justify-center rounded-xs border border-line-strong text-muted transition-colors group-hover:border-text group-hover:text-text">
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
        <span className="mb-0.5 hidden flex-col leading-tight sm:flex">
          <span className="text-[12px] text-muted">Perpetual</span>
          <span className="num text-[11px] text-faint">{m?.maxLeverage ? `Up to ${m.maxLeverage}x` : ""}</span>
        </span>
      </button>

      <div className="flex shrink-0 items-end gap-3">
        <span className={`display text-[26px] leading-[0.9] md:text-[30px] lg:text-[40px] ${flash}`}>{fmtPrice(st?.markPrice, m?.priceDecimals)}</span>
        <span className={`num mb-0.5 text-[12.5px] ${dir}`}>{fmtPct(change)}</span>
      </div>

      {/* Phones: the two figures that matter, on their own line. */}
      <div className="flex basis-full gap-6 md:hidden">
        <Stat k="24h volume" v={st ? `$${fmtCompact(st.dayVolumeUsd)}` : "-"} />
        <Stat
          k="Funding 1h"
          v={fmtPct(st?.fundingRate != null ? st.fundingRate / 100 : null, 4)}
          tone={st?.fundingRate == null ? "" : st.fundingRate >= 0 ? "text-up" : "text-down"}
        />
        <Stat k="Max" v={m?.maxLeverage ? `${m.maxLeverage}x` : "-"} />
      </div>

      <div className="ml-auto hidden min-w-0 gap-6 overflow-hidden md:flex">
        <Stat wide k="Oracle" v={fmtPrice(st?.oraclePrice, m?.priceDecimals)} />
        <Stat k="24h volume" v={st ? `$${fmtCompact(st.dayVolumeUsd)}` : "-"} />
        <Stat wide k="Open interest" v={st ? fmtUsd(st.openInterest * st.markPrice, 0) : "-"} />
        <Stat
          k="Funding 1h"
          v={fmtPct(st?.fundingRate != null ? st.fundingRate / 100 : null, 4)}
          tone={st?.fundingRate == null ? "" : st.fundingRate >= 0 ? "text-up" : "text-down"}
        />
      </div>
    </div>
  );
}
