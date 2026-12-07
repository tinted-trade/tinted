"use client";

import { useEffect } from "react";
import { CATEGORIES, predictions } from "@/lib/predictions";
import { fmtCompact } from "@/lib/format";
import { usePredictionsUi } from "@/lib/ui-store";
import { StripShell } from "../Strip";
import { AssetIcon } from "../AssetIcon";

/** Categories first, then the most traded events on Jupiter. Refreshed every two minutes. */
export function EventStrip() {
  const { cat, setCat, focus, setFocus, top, setTop } = usePredictionsUi();

  useEffect(() => {
    let live = true;
    const load = () =>
      predictions
        .listEvents({ limit: 40 })
        .then((list) => live && setTop([...list].sort((a, b) => (b.volumeUsd ?? 0) - (a.volumeUsd ?? 0)).slice(0, 12)))
        .catch(() => {});
    load();
    const t = setInterval(load, 120_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [setTop]);

  const tab = (on: boolean) =>
    `relative flex shrink-0 items-center whitespace-nowrap px-3 text-[12px] capitalize transition-colors ${
      on ? "bg-panel text-text" : "text-muted hover:bg-panel hover:text-text"
    }`;

  return (
    <StripShell label="Events">
      {["", ...CATEGORIES].map((c) => {
        const on = !focus && cat === c;
        return (
          <button key={c || "all"} onClick={() => setCat(c)} className={tab(on)}>
            {on && <span className="absolute inset-x-3 bottom-0 h-px bg-text" />}
            {c || "All"}
          </button>
        );
      })}
      <span className="mx-2 my-2.5 w-px shrink-0 bg-line" aria-hidden />
      <span className="caps flex shrink-0 items-center pr-1">Most traded</span>
      {top.map((ev) => {
        const on = focus?.id === ev.id;
        return (
          <button key={ev.id} onClick={() => setFocus(ev)} className={`${tab(on)} gap-2 normal-case`} title={ev.title}>
            {on && <span className="absolute inset-x-3 bottom-0 h-px bg-text" />}
            <AssetIcon symbol={ev.title} src={ev.imageUrl} square size={16} />
            <span className="max-w-[200px] truncate">{ev.title}</span>
            {ev.volumeUsd != null && <span className="num text-[11px] text-faint">${fmtCompact(ev.volumeUsd)}</span>}
          </button>
        );
      })}
    </StripShell>
  );
}
