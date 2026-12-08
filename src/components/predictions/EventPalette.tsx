"use client";

import { useEffect, useMemo, useState } from "react";
import { CATEGORIES, predictions } from "@/lib/predictions";
import type { PredictionEvent } from "@/lib/predictions/types";
import { fmtCloseDate, fmtCompact } from "@/lib/format";
import { cents } from "@/lib/pnl";
import { usePalette, usePredictionsUi } from "@/lib/ui-store";
import { Chips, PaletteShell } from "../Palette";
import { AssetIcon } from "../AssetIcon";

/** The leading outcome: the open market with the highest Yes price. */
function lead(ev: PredictionEvent) {
  const open = ev.markets.filter((m) => m.status === "open");
  return [...(open.length ? open : ev.markets)].sort((a, b) => (b.yesPrice ?? 0) - (a.yesPrice ?? 0))[0];
}

const COLS = "grid-cols-[28px_minmax(0,1fr)_64px] sm:grid-cols-[28px_minmax(0,1fr)_minmax(0,150px)_64px_72px]";

/** Search across every Jupiter event; with no query it lists the busiest ones. */
export function EventPalette() {
  const close = () => usePalette.getState().setOpen(false);
  const { setFocus, cat: pageCat } = usePredictionsUi();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState(pageCat);
  const [found, setFound] = useState<PredictionEvent[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [active, setActive] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 220);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    let live = true;
    setErr(null);
    predictions
      .listEvents({ query: query || undefined, category: query ? undefined : cat || undefined, limit: 50 })
      .then((list) => {
        if (!live) return;
        setFound(list);
        setActive(0);
      })
      .catch(() => live && setErr("Search is not answering. Try again in a moment."));
    return () => {
      live = false;
    };
  }, [query, cat]);

  // The search endpoint has no category filter, so a query narrows by category here.
  const rows = useMemo(() => {
    const list = found ?? [];
    const narrowed = query && cat ? list.filter((e) => (e.category ?? "").toLowerCase() === cat) : list;
    return [...narrowed].sort((a, b) => (b.volumeUsd ?? 0) - (a.volumeUsd ?? 0));
  }, [found, query, cat]);

  const pick = (i: number) => {
    const ev = rows[i];
    if (!ev) return;
    setFocus(ev);
    close();
  };

  return (
    <PaletteShell
      query={q}
      onQuery={setQ}
      placeholder="Search events, teams, tickers"
      count={rows.length}
      active={Math.min(active, Math.max(0, rows.length - 1))}
      onActive={setActive}
      onEnter={pick}
      onClose={close}
      filters={
        <Chips
          value={cat}
          onChange={(v) => {
            setCat(v);
            setActive(0);
          }}
          options={["", ...CATEGORIES].map((c) => ({ value: c, label: <span className="capitalize">{c || "All"}</span> }))}
        />
      }
      header={
        <div className={`caps grid ${COLS} items-center gap-x-3 border-b border-line px-3 py-1.5`}>
          <span />
          <span>Event</span>
          <span className="hidden sm:block">Leading</span>
          <span className="text-right">Yes</span>
          <span className="hidden text-right sm:block">Volume</span>
        </div>
      }
      footer={found ? `${rows.length} ${rows.length === 1 ? "event" : "events"} on Jupiter` : "Searching"}
    >
      {err && <div className="px-4 py-8 text-center text-[12.5px] text-faint">{err}</div>}
      {!err && found && rows.length === 0 && <div className="px-4 py-8 text-center text-[12.5px] text-faint">No event matches</div>}
      {!err && !found && <div className="px-4 py-8 text-center text-[12.5px] text-faint">Searching</div>}
      {rows.map((ev, i) => {
        const m = lead(ev);
        return (
          <button
            key={ev.id}
            data-row={i}
            onMouseMove={() => i !== active && setActive(i)}
            onClick={() => pick(i)}
            className={`grid w-full ${COLS} items-center gap-x-3 px-3 py-[7px] text-left max-md:min-h-14 ${i === active ? "bg-panel2" : ""}`}
          >
            <AssetIcon symbol={ev.title} src={ev.imageUrl} square size={28} />
            <span className="min-w-0">
              <span className="block truncate text-[13px]">{ev.title}</span>
              <span className="flex gap-3 text-[11px] text-faint">
                {ev.category && <span className="capitalize">{ev.category}</span>}
                {ev.closeTime && <span className="num">Closes {fmtCloseDate(ev.closeTime)}</span>}
              </span>
            </span>
            <span className="hidden truncate text-[12px] text-muted sm:block">{ev.markets.length > 1 ? m?.title : "Yes"}</span>
            <span className="num text-right text-[12.5px] text-up">{cents(m?.yesPrice)}</span>
            <span className="num hidden text-right text-[12px] text-muted sm:block">
              {ev.volumeUsd != null ? `$${fmtCompact(ev.volumeUsd)}` : "-"}
            </span>
          </button>
        );
      })}
    </PaletteShell>
  );
}
