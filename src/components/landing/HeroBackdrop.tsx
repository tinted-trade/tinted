"use client";

import { useEffect, useRef } from "react";
import { cachedCandles, fetchCandles, type Bar } from "@/lib/perps/candle-cache";
import { useMarkets } from "@/lib/perps/market-store";

/*
 * Behind the hero: the selected market's last few days, drawn large and faint
 * across the whole width. It writes itself in, then its tip follows the mark
 * price as it moves. Switching coin in the card redraws it for that coin.
 * Real data, no decoration.
 */

const TF = "15m" as const;
const BARS = 128; // about a day and a half of 15 minute bars
const DRAW_MS = 1800;

function closes(bars: Bar[]) {
  return bars.slice(-BARS).map((b) => b.markClose ?? b.close);
}

export function HeroBackdrop() {
  const ref = useRef<HTMLCanvasElement>(null);
  const sym = useMarkets((s) => s.selected) || "SOL";

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let series: number[] = [];
    let tip = 0; // drawn value of the last point, eased toward the live mark
    let start = 0;
    let raf = 0;
    let alive = true;
    const ink = getComputedStyle(canvas).color || "rgb(235,232,226)";

    const size = () => {
      const r = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(r.width * dpr);
      canvas.height = Math.round(r.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (now: number) => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      ctx.clearRect(0, 0, w, h);
      if (series.length < 2) return;

      const live = useMarkets.getState().stats[sym]?.markPrice;
      if (live) tip += (live - tip) * (reduced ? 1 : 0.06);
      const pts = [...series.slice(0, -1), tip || series[series.length - 1]];

      let lo = Infinity;
      let hi = -Infinity;
      for (const v of pts) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      const pad = (hi - lo) * 0.18 || hi * 0.01;
      lo -= pad;
      hi += pad;
      const top = h * 0.3;
      const bottom = h * 0.98;
      const x = (i: number) => (i / (pts.length - 1)) * w;
      const y = (v: number) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);

      const p = reduced ? 1 : Math.min(1, (now - start) / DRAW_MS);
      const eased = 1 - Math.pow(1 - p, 3);
      const last = Math.max(1, Math.floor(eased * (pts.length - 1)));

      ctx.beginPath();
      ctx.moveTo(x(0), y(pts[0]));
      for (let i = 1; i <= last; i++) {
        const mx = (x(i - 1) + x(i)) / 2;
        ctx.bezierCurveTo(mx, y(pts[i - 1]), mx, y(pts[i]), x(i), y(pts[i]));
      }

      // Area under the line, fading down into the page.
      ctx.save();
      ctx.lineTo(x(last), h);
      ctx.lineTo(x(0), h);
      ctx.closePath();
      const fill = ctx.createLinearGradient(0, top, 0, h);
      fill.addColorStop(0, withAlpha(ink, 0.09));
      fill.addColorStop(1, withAlpha(ink, 0));
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.restore();

      // The line itself.
      ctx.beginPath();
      ctx.moveTo(x(0), y(pts[0]));
      for (let i = 1; i <= last; i++) {
        const mx = (x(i - 1) + x(i)) / 2;
        ctx.bezierCurveTo(mx, y(pts[i - 1]), mx, y(pts[i]), x(i), y(pts[i]));
      }
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = withAlpha(ink, 0.3);
      ctx.stroke();

      // A soft glow where the price is now.
      if (p >= 1) {
        const gx = x(pts.length - 1);
        const gy = y(pts[pts.length - 1]);
        const glow = ctx.createRadialGradient(gx, gy, 0, gx, gy, 90);
        glow.addColorStop(0, withAlpha(ink, 0.1));
        glow.addColorStop(1, withAlpha(ink, 0));
        ctx.fillStyle = glow;
        ctx.fillRect(gx - 90, gy - 90, 180, 180);
      }
    };

    const loop = (now: number) => {
      if (!alive) return;
      draw(now);
      raf = requestAnimationFrame(loop);
    };

    const take = (bars: Bar[]) => {
      if (!alive || bars.length < 2) return;
      const fresh = series.length === 0;
      series = closes(bars);
      if (fresh || !tip) tip = series[series.length - 1];
      if (fresh) start = performance.now();
    };

    size();
    const ro = new ResizeObserver(size);
    ro.observe(canvas);

    const cached = cachedCandles(sym, TF);
    if (cached?.length) take(cached);
    fetchCandles(sym, TF).then(take).catch(() => {});
    raf = requestAnimationFrame(loop);

    // Pause the loop when the hero is off screen.
    const io = new IntersectionObserver(([e]) => {
      cancelAnimationFrame(raf);
      if (e.isIntersecting && alive) raf = requestAnimationFrame(loop);
    });
    io.observe(canvas);

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
    };
  }, [sym]);

  return <canvas ref={ref} className="l-hero-backdrop" aria-hidden="true" />;
}

/** "rgb(r, g, b)" -> "rgba(r, g, b, a)". */
function withAlpha(rgb: string, a: number) {
  const m = rgb.match(/\d+(\.\d+)?/g);
  if (!m) return `rgba(235,232,226,${a})`;
  return `rgba(${m[0]},${m[1]},${m[2]},${a})`;
}
