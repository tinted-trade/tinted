"use client";

import {
  CandlestickSeries,
  ColorType,
  createChart,
  CrosshairMode,
  HistogramSeries,
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import { streams } from "@/lib/perps/client";
import { cachedCandles, fetchCandles, fetchOlderCandles } from "@/lib/perps/candle-cache";
import { consume } from "@/lib/perps/feeds";
import { useMarkets } from "@/lib/perps/market-store";
import { useTrader } from "@/lib/perps/trader";
import type { Timeframe } from "@/lib/perps/types";

const TFS: Timeframe[] = ["1m", "5m", "15m", "1h", "4h", "1d"];
const TF_MS: Record<Timeframe, number> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
};

// lightweight-charts renders UTC; shift by the local offset so the axis reads local time.
const tz = () => -new Date().getTimezoneOffset() * 60;
const toTime = (ms: number) => (Math.floor(ms / 1000) + tz()) as UTCTimestamp;

type Bar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  markOpen?: number;
  markHigh?: number;
  markLow?: number;
  markClose?: number;
  volumeQuote?: number;
};

/** Reads a token from src/styles/tokens.css as rgb()/rgba() for the canvas. */
function token(name: string, alpha = 1): string {
  const el = document.createElement("span");
  el.style.color = `var(--t-${name})`;
  document.body.appendChild(el);
  const rgb = getComputedStyle(el).color;
  el.remove();
  const m = rgb.match(/[\d.]+/g);
  if (!m || m.length < 3) return rgb;
  return `rgba(${m[0]}, ${m[1]}, ${m[2]}, ${alpha})`;
}

const palette = () => ({
  bg: token("bg"),
  muted: token("muted"),
  faint: token("faint"),
  line: token("line"),
  grid: token("line", 0.45),
  accent: token("accent"),
  warn: token("warn"),
  up: token("up"),
  down: token("down"),
  upVol: token("up", 0.33),
  downVol: token("down", 0.33),
});
let c: ReturnType<typeof palette>;

function toCandle(b: Bar) {
  return {
    time: toTime(b.time),
    open: b.markOpen ?? b.open,
    high: b.markHigh ?? b.high,
    low: b.markLow ?? b.low,
    close: b.markClose ?? b.close,
  };
}

export function PriceChart() {
  const symbol = useMarkets((s) => s.selected);
  const meta = useMarkets((s) => s.markets[s.selected]);
  const [tf, setTf] = useState<Timeframe>("15m");
  const [status, setStatus] = useState<"loading" | "ready" | "empty" | "error">("loading");
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const candles = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volume = useRef<ISeriesApi<"Histogram"> | null>(null);
  const lines = useRef<IPriceLine[]>([]);
  const last = useRef<ReturnType<typeof toCandle> | null>(null);
  // Every bar on the chart for the current market and timeframe, oldest first, history included.
  const all = useRef<Bar[]>([]);

  useEffect(() => {
    if (!box.current) return;
    c = palette();
    const ch = createChart(box.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: c.bg },
        textColor: c.faint,
        fontSize: 10.5,
        fontFamily: `${getComputedStyle(document.documentElement).getPropertyValue("--font-num") || "ui-monospace"}, monospace`,
        attributionLogo: false,
      },
      // Horizontal rules only, like ruled paper.
      grid: { vertLines: { visible: false }, horzLines: { color: c.grid } },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: c.faint, style: LineStyle.Dotted, labelBackgroundColor: c.line },
        horzLine: { color: c.faint, style: LineStyle.Dotted, labelBackgroundColor: c.line },
      },
      rightPriceScale: { borderColor: c.line },
      timeScale: { borderColor: c.line, timeVisible: true, secondsVisible: false, rightOffset: 6 },
    });
    candles.current = ch.addSeries(CandlestickSeries, {
      upColor: c.up,
      downColor: c.down,
      wickUpColor: c.up,
      wickDownColor: c.down,
      borderVisible: false,
    });
    volume.current = ch.addSeries(HistogramSeries, {
      priceScaleId: "vol",
      priceFormat: { type: "volume" },
      color: c.faint,
      // Volume has no axis of its own: no label on the price scale, no line across the chart.
      lastValueVisible: false,
      priceLineVisible: false,
    });
    ch.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    chart.current = ch;
    return () => {
      ch.remove();
      chart.current = null;
      candles.current = null;
      volume.current = null;
      lines.current = [];
    };
  }, []);

  useEffect(() => {
    if (!meta || !candles.current) return;
    const d = meta.priceDecimals;
    candles.current.applyOptions({ priceFormat: { type: "price", precision: d, minMove: meta.priceTick } });
  }, [meta]);

  useEffect(() => {
    const series = candles.current;
    const vol = volume.current;
    if (!series || !vol) return;
    const ac = new AbortController();
    const volBar = (b: Bar) => ({
      time: toTime(b.time),
      value: b.volumeQuote ?? 0,
      color: (b.markClose ?? b.close) >= (b.markOpen ?? b.open) ? c.upVol : c.downVol,
    });
    const draw = (fresh: Bar[]) => {
      // Older history already loaded stays on the chart; the fresh copy wins from its first bar on.
      const first = fresh[0]?.time ?? Infinity;
      const bars = [...all.current.filter((b) => b.time < first), ...fresh];
      all.current = bars;
      const data = bars.map(toCandle);
      series.setData(data);
      last.current = data.at(-1) ?? null;
      vol.setData(bars.map(volBar));
    };
    all.current = [];

    // Scrolling back loads older history, a page at a time, keeping the view where it is.
    let loadingOlder = false;
    let noMore = false;
    const loadOlder = async () => {
      const oldest = all.current[0]?.time;
      if (loadingOlder || noMore || oldest == null) return;
      loadingOlder = true;
      try {
        const older = await fetchOlderCandles(symbol, tf, oldest);
        if (ac.signal.aborted || all.current[0]?.time !== oldest) return;
        if (!older.length) {
          noMore = true;
          return;
        }
        const ts = chart.current?.timeScale();
        const range = ts?.getVisibleLogicalRange();
        const live = last.current;
        const bars = [...older, ...all.current];
        all.current = bars;
        series.setData(bars.map(toCandle));
        vol.setData(bars.map(volBar));
        // Keep the forming bar the mark price or stream moved past the last fetched bar.
        if (live && live.time >= toTime(bars[bars.length - 1].time)) {
          try {
            series.update(live);
          } catch {
            // out of order; the next update corrects it
          }
        }
        if (ts && range) ts.setVisibleLogicalRange({ from: range.from + older.length, to: range.to + older.length });
      } catch {
        // try again on the next scroll
      } finally {
        loadingOlder = false;
      }
    };
    const onRange = (range: { from: number; to: number } | null) => {
      if (range && range.from < 60) loadOlder();
    };
    chart.current?.timeScale().subscribeVisibleLogicalRangeChange(onRange);

    // Draw at once from what is on hand (the page's own copy or the last visit), then freshen.
    const cached = cachedCandles(symbol, tf);
    if (cached?.length) {
      draw(cached);
      chart.current?.timeScale().scrollToRealTime();
      setStatus("ready");
    } else {
      series.setData([]);
      vol.setData([]);
      last.current = null;
      setStatus("loading");
    }

    fetchCandles(symbol, tf)
      .then((bars) => {
        if (ac.signal.aborted) return;
        const live = last.current;
        draw(bars);
        // Keep a forming bar the stream already moved past the fetched copy.
        if (live && bars.length && live.time >= toTime(bars[bars.length - 1].time)) {
          try {
            series.update(live);
            last.current = live;
          } catch {
            // older than the fetched bars; the fetched copy wins
          }
        }
        if (!cached?.length) chart.current?.timeScale().scrollToRealTime();
        setStatus(bars.length ? "ready" : "empty");
      })
      .catch(() => {
        if (!ac.signal.aborted && !cached?.length) setStatus("error");
      });

    consume(
      (signal) => streams().candles(symbol, tf, signal),
      (u) => {
        const b = (u as unknown as { candle: Bar }).candle;
        if (!b) return;
        try {
          const bar = toCandle(b);
          if (last.current && bar.time < last.current.time) return;
          series.update(bar);
          last.current = bar;
          vol.update(volBar(b));
          setStatus("ready");
        } catch {
          // out-of-order bar; ignore
        }
      },
      ac.signal,
    );

    // The candle stream can go quiet; re-read the newest bars (from this site's shared cache) so the chart never drifts.
    const poll = setInterval(async () => {
      try {
        const bars = await fetchCandles(symbol, tf);
        if (ac.signal.aborted) return;
        for (const b of bars.slice(-3)) {
          const bar = toCandle(b);
          if (last.current && bar.time < last.current.time) continue;
          series.update(bar);
          vol.update(volBar(b));
          last.current = bar;
        }
      } catch {
        // next poll retries
      }
    }, 15_000);
    return () => {
      ac.abort();
      clearInterval(poll);
      chart.current?.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
    };
  }, [symbol, tf]);

  // Between candle messages, keep the forming bar on the live mark price.
  const markPrice = useMarkets((s) => s.stats[s.selected]?.markPrice);
  useEffect(() => {
    const series = candles.current;
    const bar = last.current;
    if (!series || !bar || !markPrice) return;
    // When the period has rolled over and no new candle has arrived yet, open the next bar ourselves.
    const bucket = toTime(Math.floor(Date.now() / TF_MS[tf]) * TF_MS[tf]);
    const next =
      bucket > bar.time
        ? { time: bucket, open: bar.close, high: Math.max(bar.close, markPrice), low: Math.min(bar.close, markPrice), close: markPrice }
        : { ...bar, close: markPrice, high: Math.max(bar.high, markPrice), low: Math.min(bar.low, markPrice) };
    try {
      series.update(next);
      last.current = next;
    } catch {
      // out-of-order; the next candle message or poll corrects it
    }
  }, [markPrice, tf]);

  // Entry, liquidation, TP/SL and resting orders as price lines.
  const positions = useTrader((s) => s.account?.positions);
  const orders = useTrader((s) => s.account?.orders);
  useEffect(() => {
    const series = candles.current;
    if (!series) return;
    for (const l of lines.current) series.removePriceLine(l);
    lines.current = [];
    const add = (price: number, color: string, title: string, style = LineStyle.Dashed) =>
      lines.current.push(series.createPriceLine({ price, color, title, lineStyle: style, lineWidth: 1, axisLabelVisible: true }));
    for (const p of positions ?? []) {
      if (p.symbol !== symbol) continue;
      add(p.entry, c.accent, p.size > 0 ? "Long" : "Short", LineStyle.Solid);
      if (p.liqPrice) add(p.liqPrice, c.warn, "Liq");
      if (p.tp) add(p.tp, c.up, "TP");
      if (p.sl) add(p.sl, c.down, "SL");
    }
    for (const o of orders ?? []) {
      if (o.symbol !== symbol) continue;
      add(o.price, o.side === "buy" ? c.up : c.down, o.side === "buy" ? "Bid" : "Ask", LineStyle.Dotted);
    }
  }, [positions, orders, symbol]);

  return (
    <div className="relative flex min-h-0 min-w-0 flex-col overflow-hidden">
      <div className="flex h-[45px] shrink-0 items-stretch gap-4 border-b border-line px-4 md:h-9">
        {TFS.map((t) => (
          <button
            key={t}
            onClick={() => setTf(t)}
            className={`num -mb-px border-b text-[11px] transition-colors ${tf === t ? "border-text text-text" : "border-transparent text-faint hover:text-text"}`}
          >
            {t}
          </button>
        ))}
        <span className="caps ml-auto self-center">Mark price</span>
      </div>
      <div ref={box} className="min-h-0 min-w-0 flex-1" />
      {status !== "ready" && (
        <div className="pointer-events-none absolute inset-0 top-9 flex items-center justify-center text-[12px] text-faint">
          {status === "loading" ? "Loading chart" : status === "empty" ? "No candles yet" : "Chart unavailable"}
        </div>
      )}
    </div>
  );
}
