"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { fmtDateTime, fmtSignedUsd } from "@/lib/format";
import { loadPnlSeries, type PnlPoint, type Range } from "@/lib/portfolio";
import { toneOf } from "@/lib/pnl";
import { Caps } from "../ui";

const W = 520;
const H = 132;
const PAD = 6;

/**
 * Phoenix's own record of this account's net P&L over time: realized and unrealized, after Phoenix's fees and
 * funding. Tinted's Flight fee is collected as a collateral transfer, so it is not in this series.
 * Drawn only when Phoenix has points for it; nothing is filled in.
 */
export function PnlLine({ authority, onDay }: { authority: string | null; onDay?: (change: number | null) => void }) {
  const [range, setRange] = useState<Range>("1W");
  const [points, setPoints] = useState<PnlPoint[] | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);

  useEffect(() => {
    setPoints(null);
    if (!authority) return;
    let live = true;
    const load = () =>
      loadPnlSeries(authority, range)
        .then((p) => live && setPoints(p))
        .catch(() => live && setPoints((p) => p ?? []));
    load();
    const t = setInterval(load, 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [authority, range]);

  // The 24 hour change for the summary, from its own series so it does not depend on the range shown.
  useEffect(() => {
    if (!authority || !onDay) return;
    let live = true;
    const load = () =>
      loadPnlSeries(authority, "1D")
        .then((p) => live && onDay(p.length > 1 ? p[p.length - 1].v - p[0].v : null))
        .catch(() => {});
    load();
    const t = setInterval(load, 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [authority, onDay]);

  const geo = useMemo(() => {
    if (!points || points.length < 2) return null;
    const t0 = points[0].t;
    const t1 = points[points.length - 1].t;
    // The dashed rule is where the range started, so the area shows what was made or lost since.
    const base = points[0].v;
    let lo = Math.min(...points.map((p) => p.v));
    let hi = Math.max(...points.map((p) => p.v));
    if (hi - lo < 1e-6) {
      hi += 1;
      lo -= 1;
    }
    const x = (t: number) => PAD + ((t - t0) / Math.max(1, t1 - t0)) * (W - PAD * 2);
    const y = (v: number) => PAD + (1 - (v - lo) / (hi - lo)) * (H - PAD * 2);
    const line = points.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join(" ");
    const area = `${line} L${x(t1).toFixed(1)} ${y(base).toFixed(1)} L${x(t0).toFixed(1)} ${y(base).toFixed(1)} Z`;
    return { x, y, line, area, zero: y(base), t0, t1 };
  }, [points]);

  if (!authority || (points && points.length < 2)) return null;

  const first = points?.[0]?.v ?? 0;
  const last = points?.[points.length - 1]?.v ?? 0;
  const change = last - first;
  const shown = hover != null && points ? points[hover] : null;
  const colour = change >= 0 ? "var(--t-up)" : "var(--t-down)";

  const onMove = (e: React.PointerEvent) => {
    if (!points || !geo || !svg.current) return;
    const r = svg.current.getBoundingClientRect();
    const t = geo.t0 + ((e.clientX - r.left) / r.width) * (geo.t1 - geo.t0);
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(points[i].t - t) < Math.abs(points[best].t - t)) best = i;
    setHover(best);
  };

  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex items-baseline justify-between gap-4">
        <Caps>Perps P&amp;L</Caps>
        <div className="flex gap-3">
          {(["1D", "1W", "All"] as Range[]).map((r) => (
            <button
              key={r}
              onClick={() => setRange(r)}
              className={`num text-[11px] transition-colors ${range === r ? "text-text" : "text-faint hover:text-muted"}`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-2 flex items-baseline gap-2">
        <span className={`num text-[15px] ${toneOf(shown ? shown.v - first : change)}`}>{fmtSignedUsd(shown ? shown.v - first : change)}</span>
        <span className="text-[11px] text-faint">
          {shown ? `by ${fmtDateTime(shown.t)}` : range === "All" ? `since ${fmtDateTime(points?.[0]?.t ?? 0)}` : `over ${range === "1D" ? "24 hours" : "7 days"}`}
        </span>
      </div>
      <div className="relative mt-3">
        {geo ? (
          <svg
            ref={svg}
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            className="block h-[132px] w-full touch-none"
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
            role="img"
            aria-label="Perps P&L over time"
          >
            <defs>
              <linearGradient id="pnl-fill" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor={colour} stopOpacity="0.16" />
                <stop offset="1" stopColor={colour} stopOpacity="0" />
              </linearGradient>
            </defs>
            <line x1={0} x2={W} y1={geo.zero} y2={geo.zero} stroke="var(--t-line-strong)" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
            <path d={geo.area} fill="url(#pnl-fill)" />
            <path d={geo.line} fill="none" stroke="var(--t-text)" strokeWidth="1.25" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            {shown && (
              <line x1={geo.x(shown.t)} x2={geo.x(shown.t)} y1={0} y2={H} stroke="var(--t-line-strong)" vectorEffect="non-scaling-stroke" />
            )}
          </svg>
        ) : (
          <div className="h-[132px]" />
        )}
        {geo && points && (
          <span
            className="pointer-events-none absolute h-[5px] w-[5px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-text"
            style={{
              left: `${(geo.x((shown ?? points[points.length - 1]).t) / W) * 100}%`,
              top: geo.y((shown ?? points[points.length - 1]).v) * (132 / H),
            }}
          />
        )}
      </div>
      {geo && (
        <div className="num mt-1.5 flex justify-between text-[10.5px] text-faint">
          <span>{fmtDateTime(geo.t0)}</span>
          <span>Now</span>
        </div>
      )}
    </div>
  );
}
