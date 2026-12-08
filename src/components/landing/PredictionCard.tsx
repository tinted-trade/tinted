"use client";

import { useEffect, useState } from "react";
import { brand } from "@/brand";
import { AssetIcon } from "@/components/AssetIcon";
import { cents } from "@/lib/format";
import { fmtRate, predictionFeeRate, splitSpend } from "@/lib/fees";
import { createPredictionsApi, type RawEvent, type RawMarket } from "@/lib/predictions/api";
import { estimateQuote } from "@/lib/predictions/map";

/**
 * A real Jupiter prediction market. Prices load live through this site's relay;
 * until they do (or if the relay is down) the card shows the prices it had on
 * 7 Dec 2026 and says so.
 */

const EVENT_ID = "POLY-770451";
const SHOWN = ["25 bps increase", "No change", "25 bps decrease"];
const PICK = "No change";
const AMOUNT = 20;

type Row = { title: string; yes: number; no: number };

const SNAPSHOT: { title: string; closes: string; image: string | null; rows: Row[] } = {
  title: "Fed decision in January?",
  image: "https://polymarket-upload.s3.us-east-2.amazonaws.com/fed-decision-in-september-762-c4RyWuxRPo1L.jpg",
  closes: "2027-01-27T23:59:00Z",
  rows: [
    { title: "25 bps increase", yes: 0.55, no: 0.46 },
    { title: "No change", yes: 0.43, no: 0.58 },
    { title: "25 bps decrease", yes: 0.017, no: 0.985 },
  ],
};

function fromEvent(e: RawEvent): typeof SNAPSHOT | null {
  const rows: Row[] = [];
  for (const name of SHOWN) {
    const m = e.markets?.find((x) => x.title === name && x.status === "open");
    const yes = m?.pricing?.buyYesPriceUsd;
    const no = m?.pricing?.buyNoPriceUsd;
    if (!m || yes == null || no == null) return null;
    rows.push({ title: name, yes: yes / 1e6, no: no / 1e6 });
  }
  return {
    title: e.metadata?.title ?? SNAPSHOT.title,
    closes: e.metadata?.closeTime ?? SNAPSHOT.closes,
    image: e.metadata?.imageUrl ?? SNAPSHOT.image,
    rows,
  };
}

export function PredictionCard() {
  const [data, setData] = useState(SNAPSHOT);
  const [live, setLive] = useState(false);

  useEffect(() => {
    let gone = false;
    createPredictionsApi({ base: "/api/predictions" })
      .event(EVENT_ID)
      .then((e) => {
        const next = fromEvent(e);
        if (next && !gone) {
          setData(next);
          setLive(true);
        }
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, []);

  const picked = data.rows.find((r) => r.title === PICK) ?? data.rows[0];
  // The same numbers the order ticket shows before a wallet is connected: Tinted's fee comes off the amount first,
  // then the estimate prices what is left at the Yes price.
  const feeRate = predictionFeeRate();
  const { order, fee } = splitSpend(AMOUNT, feeRate);
  const contracts = (() => {
    try {
      return estimateQuote({ pricing: { buyYesPriceUsd: Math.round(picked.yes * 1e6), buyNoPriceUsd: null, sellYesPriceUsd: null, sellNoPriceUsd: null } } as RawMarket, "yes", order).contracts;
    } catch {
      return order / picked.yes;
    }
  })();
  const closes = new Date(data.closes).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

  return (
    <div className="ui-card ui-market" aria-label={`${data.title} prediction market`}>
      <div className="ui-head">
        <span className="ui-head-title">Economics</span>
        {!live && <span className="ui-muted">Prices on 7 Dec 2026</span>}
      </div>
      <div className="ui-body">
        <div className="ui-market-id">
          <AssetIcon symbol={data.title} src={data.image} square size={40} />
          <div>
            <div className="ui-market-title">{data.title}</div>
            <div className="ui-muted ui-small">Closes {closes}</div>
          </div>
        </div>
        <div className="ui-outcomes">
          {data.rows.map((r) => (
            <div key={r.title} className={`ui-outcome ${r.title === PICK ? "is-picked" : ""}`}>
              <span className="ui-outcome-name">{r.title}</span>
              <span className={`ui-yn ui-yes ${r.title === PICK ? "is-on" : ""}`}>
                <span>Yes</span>
                <span className="ui-mono">{cents(r.yes)}</span>
              </span>
              <span className="ui-yn ui-no">
                <span>No</span>
                <span className="ui-mono">{cents(r.no)}</span>
              </span>
            </div>
          ))}
        </div>
        <dl className="ui-rows ui-rows-tight">
          <div>
            <dt>Example: Yes on {PICK.toLowerCase()}</dt>
            <dd className="ui-mono">{AMOUNT.toFixed(2)} USDC</dd>
          </div>
          <div>
            <dt>Contracts</dt>
            <dd className="ui-mono">{contracts.toFixed(2)}</dd>
          </div>
          <div>
            <dt>Pays if right</dt>
            <dd className="ui-mono ui-up">{contracts.toFixed(2)} USDC</dd>
          </div>
          {fee > 0 && (
            <div>
              <dt>{brand.name} fee {fmtRate(feeRate)}</dt>
              <dd className="ui-mono">{fee.toFixed(2)} USDC</dd>
            </div>
          )}
        </dl>
      </div>
      <div className="ui-foot">
        Signs as {brand.walletName} <span className="addr">4Fq9…T7wE</span>
      </div>
    </div>
  );
}
