import Link from "next/link";
import { brand } from "@/brand";
import { AssetIcon } from "@/components/AssetIcon";
import { HeroBackdrop, LiveMarketList, LivePerps } from "./Live";
import { MoneyFlow } from "./MoneyFlow";
import { PredictionCard } from "./PredictionCard";
import { Arrow, SiteFooter, SiteHeader } from "./SiteChrome";

export function Landing() {
  return (
    <div className="landing">
      {/* The top of the page is a sun strip: header, tape and hero step darker, like tint film. */}
      <SiteHeader page="home" />

      <main>
        <section className="l-hero">
          <HeroBackdrop />
          <div className="l-wrap">
            <div className="l-grid l-hero-grid">
              <div className="l-hero-text">
                {brand.hackathon && (
                  <a className="l-pill" href={brand.hackathon.href} target="_blank" rel="noopener noreferrer">
                    <AssetIcon symbol="SOL" size={18} />
                    <span>
                      {brand.hackathon.label}, {brand.hackathon.date}
                    </span>
                    <Arrow />
                  </a>
                )}
                <h1 className="l-h1">
                  Trade perps and predictions from a wallet that isn’t linked to <span className="l-tint">yours</span>.
                </h1>
                <p className="l-lead">
                  A second wallet for trading, funded privately. Your main wallet never signs a trade.
                </p>
                <div className="l-actions">
                  <Link href={brand.terminalPath} className="l-btn">
                    Open terminal
                    <Arrow />
                  </Link>
                  <a href="#how" className="l-link">
                    How the money moves
                  </a>
                </div>
              </div>
              <div className="l-hero-live">
                <LivePerps />
              </div>
            </div>
          </div>
        </section>

        <section id="how" className="l-section l-how">
          <div className="l-wrap">
            <div className="l-grid l-how-head">
              <h2 className="l-h2">How the money moves</h2>
              <p className="l-how-copy">
                Deposit into a shared pool, withdraw to your {brand.walletName}. The chain can’t tell which deposit paid for it. Your trades
                stay public, under the new wallet.
              </p>
            </div>
            <MoneyFlow />
            <div className="l-grid l-how-foot">
              <p className="l-note">
                Matching amounts and times can still link the wallets. Use round amounts, wait between deposit and withdrawal, and never
                send straight from your main wallet.
              </p>
            </div>
          </div>
        </section>

        <section id="markets" className="l-section l-markets">
          <div className="l-wrap l-grid">
            <div className="l-markets-perps">
              <h2 className="l-h3">Perps on Phoenix</h2>
              <p className="l-small-copy">
                Every Phoenix market. Market and limit orders, take profit, stop loss.
              </p>
              <LiveMarketList />
            </div>
            <div className="l-markets-pred">
              <h2 className="l-h3">Predictions on Jupiter</h2>
              <p className="l-small-copy">Yes or No on politics, crypto, sport and more. A winning share pays $1.</p>
              <PredictionCard />
            </div>
          </div>
        </section>


        <section id="built-with" className="l-partners-wrap" aria-label="Built with">
          <div className="l-wrap">
            <ul className="l-partners">
              {brand.partners.map((p) => (
                <li key={p.name}>
                  <a href={p.href} target="_blank" rel="noopener noreferrer" className="l-partner">
                    <span className="l-partner-logo">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={p.logo}
                        alt={p.ratio === 1 ? "" : p.name}
                        height={Math.round(22 * (p.scale ?? 1))}
                        width={Math.round(22 * (p.scale ?? 1) * p.ratio)}
                        loading="lazy"
                      />
                      {p.ratio === 1 && <span className="l-partner-name">{p.name}</span>}
                    </span>
                    <span className="l-partner-label">{p.label}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>

      <SiteFooter page="home" />
    </div>
  );
}
