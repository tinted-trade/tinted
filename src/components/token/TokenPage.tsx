import Link from "next/link";
import { brand } from "@/brand";
import { Arrow, SiteFooter, SiteHeader } from "@/components/landing/SiteChrome";
import { bpsLabel, token } from "@/lib/token";
import { BurnedSoFar, BuybackLog } from "./Buybacks";
import { CopyButton } from "./CopyButton";
import { FeeFlow } from "./FeeFlow";
import { Addr } from "./format";
import { PartnerMark, TokenMark } from "./marks";
import { SplitBar } from "./SplitBar";

/*
 * /token: where every fee goes. Everything shown comes from src/lib/token.ts, which reads
 * src/data/token.json (the launch) and src/data/token-buybacks.json (the buybacks). The buyback figures
 * also take the burns read from the chain (Buybacks.tsx).
 * Until the token is launched, addresses and figures say so instead of showing numbers.
 */

const live = token.status === "live";
const fee = token.tradingFee;

function SpecCard() {
  return (
    <aside className="tk-spec" aria-label={`${token.symbol} at a glance`}>
      <div className="tk-spec-head">
        <span className="tk-coin">
          <TokenMark size={30} />
        </span>
        <div>
          <div className="tk-spec-sym">{token.symbol}</div>
          <div className="tk-spec-sub">{brand.name}’s token</div>
        </div>
        {live ? null : <span className="tk-status">Not launched yet</span>}
      </div>
      <dl className="tk-spec-rows">
        <div>
          <dt>Chain</dt>
          <dd>
            <PartnerMark id="solana" size={14} />
            {token.chain}
          </dd>
        </div>
        <div>
          <dt>Trades on</dt>
          <dd>
            <PartnerMark id="meteora" size={15} />
            {token.venue.name}, {token.venue.product}
          </dd>
        </div>
        <div>
          <dt>Trading fee</dt>
          <dd className="tnum">{bpsLabel(fee.totalBps)} of volume</dd>
        </div>
        <div>
          <dt>Contract address</dt>
          <dd>
            <Addr value={token.mint} kind="token" />
            {token.mint ? <CopyButton value={token.mint} label="Copy the contract address" /> : null}
          </dd>
        </div>
        <div>
          <dt>Buyback wallet</dt>
          <dd>
            <Addr value={token.treasury} kind="account" />
          </dd>
        </div>
        <div>
          <dt>Price</dt>
          <dd>
            {token.mint ? (
              <>
                <a className="tk-addr" href={token.market.chart(token.mint)} target="_blank" rel="noopener noreferrer">
                  DexScreener
                </a>
                <a className="tk-addr" href={token.market.buy(token.mint)} target="_blank" rel="noopener noreferrer">
                  Jupiter
                </a>
              </>
            ) : (
              <span className="faint">At launch</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Burned so far</dt>
          <BurnedSoFar />
        </div>
      </dl>
      <div className="tk-spec-foot">
        <span>Product fees to buyback</span>
        <span className="tnum">100%</span>
      </div>
    </aside>
  );
}

const STEPS = [
  {
    title: "Fees collect",
    text: "From perps, predictions and token trades.",
    icon: (
      <span className="tk-step-icons">
        <PartnerMark id="phoenix" size={18} />
        <PartnerMark id="jupiter" size={18} />
        <PartnerMark id="meteora" size={18} />
      </span>
    ),
  },
  {
    title: "One wallet",
    text: "A public wallet holds them.",
    icon: <TokenMark size={20} tone="paper" />,
  },
  {
    title: `Buy ${token.symbol}`,
    text: `The fees buy ${token.symbol}.`,
    icon: <PartnerMark id="jupiter" size={20} />,
  },
  {
    title: "Burn",
    text: "Every token bought is burned.",
    icon: <TokenMark size={20} />,
  },
  {
    title: "Logged here",
    text: "Each buyback, with its transaction.",
    icon: (
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" className="tk-step-log">
        <path d="M3 5h14M3 10h14M3 15h9" stroke="currentColor" strokeWidth="1.4" fill="none" />
      </svg>
    ),
  },
];

export function TokenPage() {
  return (
    <div className="landing tk">
      <SiteHeader page="token" />

      <main>
        <section className="l-hero tk-hero">
          <div className="l-wrap">
            <div className="l-grid tk-hero-grid">
              <div className="tk-hero-text">
                <p className="tk-eyebrow">
                  <TokenMark size={16} />
                  <span>{token.symbol}</span>
                </p>
                <h1 className="l-h1">
                  Every {brand.name} fee buys {token.symbol} and <span className="l-tint">burns it</span>.
                </h1>
                <p className="l-lead">
                  100% of product fees buy back {token.symbol}.
                  <br />
                  The team earns only from token volume.
                </p>
                <div className="l-actions">
                  <a href="#flow" className="l-btn">
                    Where fees go
                    <Arrow />
                  </a>
                  <Link href={brand.terminalPath} className="l-link">
                    Open terminal
                  </Link>
                </div>
              </div>
              <div className="tk-hero-card">
                <SpecCard />
              </div>
            </div>
          </div>
        </section>

        <section id="flow" className="l-section">
          <div className="l-wrap">
            <div className="l-grid l-how-head">
              <h2 className="l-h2">Where fees go</h2>
              <p className="l-how-copy">Only the token fee splits.</p>
            </div>
            <FeeFlow />
            <div className="l-grid l-how-foot">
              <p className="l-note">Band width is each fee’s share, not volume.</p>
            </div>
          </div>
        </section>

        <section id="split" className="l-section">
          <div className="l-wrap">
            <div className="l-grid l-how-head">
              <h2 className="l-h2">The {bpsLabel(fee.totalBps)} token fee</h2>
              <p className="l-how-copy">Paid on every {token.symbol} trade.</p>
            </div>
            <SplitBar />
          </div>
        </section>

        <section id="loop" className="l-section">
          <div className="l-wrap">
            <div className="l-grid l-how-head">
              <h2 className="l-h2">The buyback loop</h2>
              <p className="l-how-copy">Every buyback is public.</p>
            </div>
            <ol className="tk-steps">
              {STEPS.map((st, i) => (
                <li key={st.title} className={`tk-step${i === 3 ? " is-burn" : ""}`} style={{ "--i": i } as React.CSSProperties}>
                  <span className="tk-step-num tnum">{String(i + 1).padStart(2, "0")}</span>
                  <span className="tk-step-icon">{st.icon}</span>
                  <h3 className="tk-step-title">{st.title}</h3>
                  <p className="tk-step-text">{st.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="buybacks" className="l-section">
          <div className="l-wrap">
            <div className="l-grid l-how-head">
              <h2 className="l-h2">Buybacks</h2>
            </div>
            <BuybackLog />
          </div>
        </section>

        <section id="why" className="l-section">
          <div className="l-wrap">
            <div className="l-grid l-how-head">
              <h2 className="l-h2">Why</h2>
            </div>
            <div className="tk-why">
              <article>
                <h3 className="l-h3">Fees only buy and burn</h3>
                <p>No product fee goes to the team.</p>
              </article>
              <article>
                <h3 className="l-h3">Team earns from volume</h3>
                <p>{bpsLabel(fee.teamBps)} of token volume, nothing else.</p>
              </article>
              <article>
                <h3 className="l-h3">
                  Holder discount <span className="tk-tag">Planned</span>
                </h3>
                <p>Hold {token.symbol} in your {brand.walletName}, pay lower fees.</p>
                <p>Only what the {brand.walletName} holds counts, so nothing links it to you.</p>
              </article>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter page="token">
        <p className="l-footer-line">
          {token.symbol} is not an investment product offered by {brand.name}. Fees and splits as set at launch.
        </p>
      </SiteFooter>
    </div>
  );
}
