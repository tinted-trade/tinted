"use client";

import { bpsLabel, rateLabel, token } from "@/lib/token";
import { PartnerMark, PodiumMark, TokenMark } from "./marks";
import { useReveal } from "./useReveal";

/*
 * Where every fee goes, as a Sankey. Three sources on one side (perps on Phoenix,
 * predictions on Jupiter, $TINTED trading on Meteora), four destinations on the
 * other (buyback and burn, top traders, Meteora, team). A band's thickness is the
 * share of its source's fee, not volume: both product fees are one full band into
 * buyback and burn, the token's 3% splits into 0.5 / 0.5 / 0.6 / 1.4.
 *
 * The SVG draws the bands and the dots that run along them; the cards are HTML laid
 * over it at the same coordinates (percent of the viewBox), so text stays crisp at
 * any width. Wide screens flow left to right, narrow ones top to bottom.
 * Dots only run while the diagram is on screen; reduced motion shows the bands still.
 */

type Src = "perps" | "pred" | "token";
type Dst = "burn" | "traders" | "meteora" | "team";
type Flow = { from: Src; to: Dst; share: number; label: string };

const fee = token.tradingFee;
const FLOWS: Flow[] = [
  { from: "perps", to: "burn", share: token.productFees.toBuyback, label: "100%" },
  { from: "pred", to: "burn", share: token.productFees.toBuyback, label: "100%" },
  { from: "token", to: "burn", share: fee.buybackBps / fee.totalBps, label: bpsLabel(fee.buybackBps) },
  { from: "token", to: "traders", share: fee.tradersBps / fee.totalBps, label: bpsLabel(fee.tradersBps) },
  { from: "token", to: "meteora", share: fee.meteoraBps / fee.totalBps, label: bpsLabel(fee.meteoraBps) },
  { from: "token", to: "team", share: fee.teamBps / fee.totalBps, label: bpsLabel(fee.teamBps) },
];

/* ---------- Geometry ---------- */

type Box = { start: number; size: number };
type Band = Flow & { s0: number; s1: number; d0: number; d1: number; t: number };

/** Stacks each source's bands in its box, then each destination's incoming bands in source order. */
function layout(src: Record<Src, Box>, dst: Record<Dst, Box>, unit: number): Band[] {
  const bands: Band[] = FLOWS.map((f) => ({ ...f, t: f.share * unit, s0: 0, s1: 0, d0: 0, d1: 0 }));
  for (const id of Object.keys(src) as Src[]) {
    const mine = bands.filter((b) => b.from === id);
    const total = mine.reduce((a, b) => a + b.t, 0);
    let at = src[id].start + src[id].size / 2 - total / 2;
    for (const b of mine) {
      b.s0 = at;
      b.s1 = at += b.t;
    }
  }
  for (const id of Object.keys(dst) as Dst[]) {
    const mine = bands.filter((b) => b.to === id);
    const total = mine.reduce((a, b) => a + b.t, 0);
    let at = dst[id].start + dst[id].size / 2 - total / 2;
    for (const b of mine) {
      b.d0 = at;
      b.d1 = at += b.t;
    }
  }
  return bands;
}

/**
 * Wide: sources left, destinations right. Units are the viewBox's.
 * Sources spread evenly down the full height; buyback and burn is the tall card on top,
 * the three token-only shares are equal small cards under it, all with 24-unit gaps.
 */
const H = {
  w: 1200,
  h: 784,
  x0: 300,
  x1: 900,
  src: { perps: { start: 0, size: 200 }, pred: { start: 292, size: 200 }, token: { start: 584, size: 200 } } as Record<Src, Box>,
  dst: {
    burn: { start: 0, size: 400 },
    traders: { start: 424, size: 104 },
    meteora: { start: 552, size: 104 },
    team: { start: 680, size: 104 },
  } as Record<Dst, Box>,
  unit: 104,
};

/**
 * Narrow: sources on top, destinations below, with 2% gaps. Sources are three equal columns;
 * destinations are buyback and burn at 31% (it takes three bands) and three equal 21% columns.
 * .ff-row.is-dst in token.css uses the same widths.
 */
const V = {
  w: 360,
  h: 240,
  y0: 0,
  y1: 240,
  src: { perps: { start: 0, size: 115.2 }, pred: { start: 122.4, size: 115.2 }, token: { start: 244.8, size: 115.2 } } as Record<Src, Box>,
  dst: {
    burn: { start: 0, size: 111.6 },
    traders: { start: 118.8, size: 75.6 },
    meteora: { start: 201.6, size: 75.6 },
    team: { start: 284.4, size: 75.6 },
  } as Record<Dst, Box>,
  unit: 48,
};

const HB = layout(H.src, H.dst, H.unit);
const VB = layout(V.src, V.dst, V.unit);

const f = (n: number) => Math.round(n * 100) / 100;

function ribbonH(b: Band) {
  const c = (H.x0 + H.x1) / 2;
  return `M${H.x0} ${f(b.s0)}C${c} ${f(b.s0)} ${c} ${f(b.d0)} ${H.x1} ${f(b.d0)}L${H.x1} ${f(b.d1)}C${c} ${f(b.d1)} ${c} ${f(b.s1)} ${H.x0} ${f(b.s1)}Z`;
}

function ribbonV(b: Band) {
  const c = (V.y0 + V.y1) / 2;
  return `M${f(b.s0)} ${V.y0}C${f(b.s0)} ${c} ${f(b.d0)} ${c} ${f(b.d0)} ${V.y1}L${f(b.d1)} ${V.y1}C${f(b.d1)} ${c} ${f(b.s1)} ${c} ${f(b.s1)} ${V.y0}Z`;
}

/** Dot lanes inside a band: more lanes for thicker bands. */
function lanes(b: Band, per: number) {
  const n = Math.max(1, Math.min(4, Math.round(b.t / per)));
  return Array.from({ length: n }, (_, i) => ({
    s: b.s0 + ((i + 0.5) * b.t) / n,
    d: b.d0 + ((i + 0.5) * b.t) / n,
  }));
}

const laneH = (s: number, d: number) => {
  const c = (H.x0 + H.x1) / 2;
  return `M${H.x0} ${f(s)}C${c} ${f(s)} ${c} ${f(d)} ${H.x1} ${f(d)}`;
};

const laneV = (s: number, d: number) => {
  const c = (V.y0 + V.y1) / 2;
  return `M${f(s)} ${V.y0}C${f(s)} ${c} ${f(d)} ${c} ${f(d)} ${V.y1}`;
};

/** Point at the middle of a band's centre line (where its share label sits). */
function midH(b: Band) {
  return { x: (H.x0 + H.x1) / 2, y: ((b.s0 + b.s1) / 2 + (b.d0 + b.d1) / 2) / 2 };
}

const pct = (n: number, of: number) => `${f((n / of) * 100)}%`;

/* Stable pseudo-random speeds and phases, so server and client render the same. */
const jitter = (i: number) => ((Math.sin(i * 12.9898) * 43758.5453) % 1 + 1) % 1;

/* ---------- Cards ---------- */

const perpsRate = bpsLabel(token.productFees.perpsBps);
const predRate = rateLabel(token.productFees.predictionsRate);

function SourceCard({ id, compact }: { id: Src; compact?: boolean }) {
  if (id === "perps")
    return (
      <Card
        compact={compact}
        head={<PartnerMark id="phoenix" label />}
        name="Perps"
        value={perpsRate}
        sub="per trade"
        foot="100% to buyback"
      />
    );
  if (id === "pred")
    return (
      <Card
        compact={compact}
        head={<PartnerMark id="jupiter" label />}
        name="Predictions"
        value={predRate}
        sub="per trade"
        foot="100% to buyback"
      />
    );
  return (
    <Card
      compact={compact}
      head={<PartnerMark id="meteora" label />}
      name={`${token.symbol} trades`}
      value={bpsLabel(fee.totalBps)}
      sub="of volume"
      foot="Split four ways"
    />
  );
}

function DestCard({ id, compact }: { id: Dst; compact?: boolean }) {
  if (id === "burn")
    return (
      <Card
        compact={compact}
        tone="burn"
        head={<TokenMark size={20} />}
        name="Buyback and burn"
        value="100%"
        sub="of product fees"
        foot={compact ? `+ ${bpsLabel(fee.buybackBps)} of volume` : "Bought and burned"}
        rows={
          compact
            ? undefined
            : [
                ["Perps fee", "100%"],
                ["Predictions fee", "100%"],
                [`${token.symbol} volume`, bpsLabel(fee.buybackBps)],
              ]
        }
      />
    );
  if (id === "traders")
    return (
      <Card
        compact={compact}
        small
        tone="traders"
        head={<PodiumMark />}
        name="Top traders"
        value={bpsLabel(fee.tradersBps)}
        sub="of $TINTED volume, in SOL"
      />
    );
  if (id === "meteora")
    return <Card compact={compact} small head={<PartnerMark id="meteora" label />} name="Meteora" value={bpsLabel(fee.meteoraBps)} sub={`of ${token.symbol} volume`} />;
  return (
    <Card
      compact={compact}
      small
      head={<TokenMark size={18} tone="faint" />}
      name="Team"
      value={bpsLabel(fee.teamBps)}
      sub="of $TINTED volume only"
    />
  );
}

function Card({
  head,
  name,
  value,
  sub,
  foot,
  rows,
  tone,
  small,
  compact,
}: {
  head: React.ReactNode;
  name: string;
  value: string;
  sub: string;
  foot?: string;
  rows?: [string, string][];
  tone?: "burn" | "traders";
  small?: boolean;
  compact?: boolean;
}) {
  return (
    <div className={`ff-card${tone ? ` is-${tone}` : ""}${small ? " is-small" : ""}${compact ? " is-compact" : ""}`}>
      <div className="ff-card-head">
        {head}
        <span className="ff-card-name">{name}</span>
        {small && !compact && <span className="ff-card-value tnum">{value}</span>}
      </div>
      {(!small || compact) && <div className="ff-card-value tnum">{value}</div>}
      <p className="ff-card-sub">{sub}</p>
      {rows && (
        <dl className="ff-card-rows">
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd className="tnum">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {foot && <p className="ff-card-foot">{foot}</p>}
    </div>
  );
}

/* ---------- Diagram ---------- */

function Defs({ dir }: { dir: "h" | "v" }) {
  const g = dir === "h" ? { x1: H.x0, y1: 0, x2: H.x1, y2: 0 } : { x1: 0, y1: V.y0, x2: 0, y2: V.y1 };
  return (
    <defs>
      <linearGradient id={`ff-burn-${dir}`} gradientUnits="userSpaceOnUse" {...g}>
        <stop offset="0" style={{ stopColor: "var(--t-text)", stopOpacity: 0.16 }} />
        <stop offset="0.55" style={{ stopColor: "var(--t-accent)", stopOpacity: 0.28 }} />
        <stop offset="1" style={{ stopColor: "var(--t-accent)", stopOpacity: 0.5 }} />
      </linearGradient>
      <linearGradient id={`ff-traders-${dir}`} gradientUnits="userSpaceOnUse" {...g}>
        <stop offset="0" style={{ stopColor: "var(--t-text)", stopOpacity: 0.14 }} />
        <stop offset="0.55" style={{ stopColor: "var(--t-accent)", stopOpacity: 0.16 }} />
        <stop offset="1" style={{ stopColor: "var(--t-accent)", stopOpacity: 0.3 }} />
      </linearGradient>
      <linearGradient id={`ff-meteora-${dir}`} gradientUnits="userSpaceOnUse" {...g}>
        <stop offset="0" style={{ stopColor: "var(--t-text)", stopOpacity: 0.16 }} />
        <stop offset="1" style={{ stopColor: "var(--t-text)", stopOpacity: 0.3 }} />
      </linearGradient>
      <linearGradient id={`ff-team-${dir}`} gradientUnits="userSpaceOnUse" {...g}>
        <stop offset="0" style={{ stopColor: "var(--t-text)", stopOpacity: 0.12 }} />
        <stop offset="1" style={{ stopColor: "var(--t-text)", stopOpacity: 0.18 }} />
      </linearGradient>
    </defs>
  );
}

function Bands({ dir }: { dir: "h" | "v" }) {
  const bands = dir === "h" ? HB : VB;
  const ribbon = dir === "h" ? ribbonH : ribbonV;
  const lane = dir === "h" ? laneH : laneV;
  const per = dir === "h" ? 30 : 16;
  let k = 0;
  return (
    <>
      <Defs dir={dir} />
      <g className="ff-ribbons">
        {bands.map((b, i) => (
          <path key={i} d={ribbon(b)} fill={`url(#ff-${b.to}-${dir})`} className={`ff-ribbon is-${b.to}`} style={{ animationDelay: `${i * 90}ms` }} />
        ))}
      </g>
      <g className="ff-dots-all" aria-hidden="true">
        {bands.flatMap((b) =>
          lanes(b, per).map((l) => {
            const j = jitter(++k);
            return (
              <path
                key={k}
                d={lane(l.s, l.d)}
                className={`ff-dots is-${b.to}`}
                pathLength={1000}
                style={{ animationDuration: `${(5.4 + j * 2.6).toFixed(2)}s`, animationDelay: `${(-j * 8).toFixed(2)}s` }}
              />
            );
          }),
        )}
      </g>
    </>
  );
}

export function FeeFlow() {
  const { ref, cls: state } = useReveal<HTMLDivElement>(0.2);

  return (
    <div ref={ref} className={`ff${state}`}>
      <p className="sr-only">
        Perps fee {perpsRate} and predictions fee {predRate}: 100% to buyback and burn. Token fee {bpsLabel(fee.totalBps)}:{" "}
        {bpsLabel(fee.buybackBps)} buyback and burn, {bpsLabel(fee.tradersBps)} top traders, {bpsLabel(fee.meteoraBps)} Meteora,{" "}
        {bpsLabel(fee.teamBps)} team.
      </p>

      {/* Wide: left to right */}
      <div className="ff-h" aria-hidden="true" style={{ aspectRatio: `${H.w} / ${H.h}` }}>
        <svg viewBox={`0 0 ${H.w} ${H.h}`} className="ff-svg">
          <Bands dir="h" />
        </svg>
        {(Object.keys(H.src) as Src[]).map((id) => (
          <div key={id} className="ff-slot is-src" style={{ left: 0, width: pct(H.x0, H.w), top: pct(H.src[id].start, H.h), height: pct(H.src[id].size, H.h) }}>
            <SourceCard id={id} />
          </div>
        ))}
        {(Object.keys(H.dst) as Dst[]).map((id) => (
          <div
            key={id}
            className="ff-slot is-dst"
            style={{ left: pct(H.x1, H.w), width: pct(H.w - H.x1, H.w), top: pct(H.dst[id].start, H.h), height: pct(H.dst[id].size, H.h) }}
          >
            <DestCard id={id} />
          </div>
        ))}
        {HB.map((b, i) => {
          const m = midH(b);
          return (
            <span key={i} className={`ff-tag tnum is-${b.to}`} style={{ left: pct(m.x, H.w), top: pct(m.y, H.h) }}>
              {b.label}
            </span>
          );
        })}
      </div>

      {/* Narrow: top to bottom */}
      <div className="ff-v" aria-hidden="true">
        <div className="ff-row">
          {(Object.keys(V.src) as Src[]).map((id) => (
            <SourceCard key={id} id={id} compact />
          ))}
        </div>
        <svg viewBox={`0 0 ${V.w} ${V.h}`} className="ff-svg">
          <Bands dir="v" />
        </svg>
        <div className="ff-row is-dst">
          {(Object.keys(V.dst) as Dst[]).map((id) => (
            <DestCard key={id} id={id} compact />
          ))}
        </div>
      </div>
    </div>
  );
}
