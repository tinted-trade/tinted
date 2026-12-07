"use client";

import { useEffect, useState } from "react";
import { token, type Buyback, type BuybackStats } from "@/lib/token";
import { Addr, num, short, spentLabel } from "./format";
import { TokenMark } from "./marks";

/*
 * The buyback figures. They render first from the log the site was built with (src/data/token-buybacks.json),
 * then take the merged list from /api/token/buybacks, which adds the burns read from the chain since.
 * Before launch nothing is fetched.
 */

type Got = { buybacks: Buyback[]; stats: BuybackStats };

const built: Got = { buybacks: token.buybacks, stats: token.stats };
/** One request per page load, shared by every part of the page that shows buybacks. */
let request: Promise<Got | null> | null = null;

function useBuybacks(): Got {
  const [got, setGot] = useState(built);
  useEffect(() => {
    if (token.status !== "live") return;
    let on = true;
    request ??= fetch("/api/token/buybacks")
      .then((r) => (r.ok ? (r.json() as Promise<Got>) : null))
      .catch(() => null);
    request.then((g) => {
      if (on && g && Array.isArray(g.buybacks)) setGot(g);
    });
    return () => {
      on = false;
    };
  }, []);
  return got;
}

/** "Burned so far" in the card at the top. */
export function BurnedSoFar() {
  const s = useBuybacks().stats;
  return <dd className="tnum">{s.totalBurned != null ? `${num(s.totalBurned)} ${token.ticker}` : <span className="faint">None yet</span>}</dd>;
}

function BuybackRow({ b }: { b: Buyback }) {
  const d = new Date(b.time);
  return (
    <li className="tk-log-row">
      <span className="tnum">
        {d.toISOString().slice(0, 10)} {d.toISOString().slice(11, 16)}
      </span>
      <span className="tnum">{b.spent ? (b.spentToken === "SOL" ? spentLabel(b.spent, 0) : spentLabel(0, b.spent)) : <span className="faint">None</span>}</span>
      <span className="tnum">
        {num(b.burned)} {token.ticker}
      </span>
      <a href={token.explorer.tx(b.signature)} target="_blank" rel="noopener noreferrer" className="tk-addr">
        <span className="addr">{short(b.signature)}</span>
      </a>
    </li>
  );
}

/** The totals and the log of every buyback. */
export function BuybackLog() {
  const { buybacks, stats: s } = useBuybacks();
  const live = token.status === "live";
  return (
    <>
      <dl className="tk-stats">
        <div>
          <dt>Burned so far</dt>
          <dd className="tnum">{s.totalBurned != null ? `${num(s.totalBurned)} ${token.ticker}` : <span className="faint">None yet</span>}</dd>
        </div>
        <div>
          <dt>Spent</dt>
          <dd className="tnum">{s.spentSol || s.spentUsdc ? spentLabel(s.spentSol, s.spentUsdc) : <span className="faint">None yet</span>}</dd>
        </div>
        <div>
          <dt>Buybacks</dt>
          <dd className="tnum">{buybacks.length ? num(buybacks.length) : <span className="faint">None yet</span>}</dd>
        </div>
        <div>
          <dt>Buyback wallet</dt>
          <dd>
            <Addr value={token.treasury} kind="account" />
          </dd>
        </div>
      </dl>
      <div className="tk-log">
        <div className="tk-log-row tk-log-head" aria-hidden={buybacks.length === 0}>
          <span>Time (UTC)</span>
          <span>Spent</span>
          <span>Bought and burned</span>
          <span>Transaction</span>
        </div>
        {buybacks.length ? (
          <ul className="tk-log-list">
            {buybacks.map((b) => (
              <BuybackRow key={b.signature} b={b} />
            ))}
          </ul>
        ) : (
          <div className="tk-log-empty">
            <TokenMark size={28} tone="faint" />
            <p>{live ? "The first buyback shows here." : `Buybacks show here once ${token.symbol} is live.`}</p>
          </div>
        )}
      </div>
    </>
  );
}
