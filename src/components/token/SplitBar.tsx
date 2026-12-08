"use client";

import { bpsLabel, token } from "@/lib/token";
import { PartnerMark, PodiumMark, TokenMark } from "./marks";
import { useReveal } from "./useReveal";

/**
 * The 3% fee on every $TINTED trade, as one bar cut like window film: the burn
 * share in ember, the top traders' in a darker ember, Meteora's and the team's in
 * paper stepping darker. Values are written on the bar and in the legend, so
 * nothing depends on colour alone.
 */
export function SplitBar() {
  const { ref, cls: state } = useReveal<HTMLDivElement>(0.3);
  const fee = token.tradingFee;
  const parts = [
    {
      key: "burn",
      bps: fee.buybackBps,
      name: "Buyback and burn",
      icon: <TokenMark size={18} />,
      text: "Bought back and burned.",
    },
    {
      key: "traders",
      bps: fee.tradersBps,
      name: "Top traders",
      icon: <PodiumMark />,
      text: "The week’s top traders, in SOL.",
    },
    {
      key: "meteora",
      bps: fee.meteoraBps,
      name: "Meteora",
      icon: <PartnerMark id="meteora" size={18} />,
      text: "Pool fee.",
    },
    {
      key: "team",
      bps: fee.teamBps,
      name: "Team",
      icon: <TokenMark size={18} tone="faint" />,
      text: "All the team earns.",
    },
  ];
  const ticks = Array.from({ length: Math.round(fee.totalBps / 100) + 1 }, (_, i) => i);

  return (
    <div ref={ref} className={`sp${state}`}>
      <div className="sp-bar" role="img" aria-label={parts.map((p) => `${p.name} ${bpsLabel(p.bps)}`).join(", ")}>
        {parts.map((p, i) => (
          <div key={p.key} className={`sp-seg is-${p.key}`} style={{ flexGrow: p.bps, animationDelay: `${120 + i * 140}ms` }}>
            <span className="sp-seg-value tnum">{bpsLabel(p.bps)}</span>
          </div>
        ))}
      </div>
      <div className="sp-scale tnum" aria-hidden="true">
        {ticks.map((t) => (
          <span key={t} style={{ left: `${(t * 100 * 100) / fee.totalBps}%` }}>
            {t}%
          </span>
        ))}
      </div>
      <ul className="sp-legend">
        {parts.map((p) => (
          <li key={p.key} className={`is-${p.key}`}>
            <span className="sp-swatch" aria-hidden="true" />
            <div>
              <div className="sp-legend-head">
                {p.icon}
                <span>{p.name}</span>
                <span className="sp-legend-value tnum">{bpsLabel(p.bps)}</span>
              </div>
              <p>{p.text}</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
