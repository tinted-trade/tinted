import Link from "next/link";
import { brand } from "@/brand";
import { LiveTape } from "./Live";
import { Wordmark } from "./Logo";
import "./site-chrome.css";

/*
 * The site's header, tape and footer, shared by the landing and /token.
 * `page` says where they sit: on the landing the section links are anchors,
 * elsewhere they point back to the landing's sections.
 */

type Page = "home" | "token";

export function Arrow() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <path d="M1 7h11M7.5 2.5 12 7l-4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

export const TOKEN_PATH = "/token";

const section = (page: Page, id: string) => (page === "home" ? `#${id}` : `/#${id}`);

/** Header and tape: the sun strip at the top of every page. */
export function SiteHeader({ page }: { page: Page }) {
  return (
    <>
      <header className="l-header">
        <div className="l-wrap l-header-in">
          <Link href="/" className="l-logo" aria-label={`${brand.name} home`}>
            <Wordmark size={22} />
          </Link>
          <nav className="l-nav" aria-label="Page">
            <a href={section(page, "how")}>How it works</a>
            <a href={section(page, "markets")}>Markets</a>
            <a href={section(page, "fees")}>Fees</a>
            <Link href={TOKEN_PATH} className="l-nav-token" aria-current={page === "token" ? "page" : undefined}>
              $TINTED
            </Link>
            <Link href={brand.terminalPath} className="l-nav-cta">
              Open terminal
              <Arrow />
            </Link>
          </nav>
        </div>
      </header>

      <div className="l-tape">
        <div className="l-tape-label">
          <span className="l-tape-tag">{brand.tagline}</span>
        </div>
        <div className="l-tape-run">
          <LiveTape />
        </div>
      </div>
    </>
  );
}

export function SiteFooter({ page, children }: { page: Page; children?: React.ReactNode }) {
  return (
    <footer className="l-footer">
      <div className="l-wrap l-footer-in">
        <div className="l-footer-top">
          <span className="l-footer-brand">
            <Wordmark size={18} />
          </span>
          <nav className="l-footer-nav" aria-label="Footer">
            <Link href={brand.terminalPath}>Perps</Link>
            <Link href={`${brand.terminalPath}/predictions`}>Predictions</Link>
            <a href={section(page, "fees")}>Fees</a>
            <Link href={TOKEN_PATH} aria-current={page === "token" ? "page" : undefined}>
              $TINTED
            </Link>
          </nav>
        </div>
        {brand.hackathon && (
          <p className="l-footer-line">
            <a href={brand.hackathon.href} target="_blank" rel="noopener noreferrer">
              {brand.hackathon.label}
            </a>
            <span>{brand.hackathon.date}</span>
          </p>
        )}
        {children}
        <p className="l-footer-line l-faint">
          {/* One inline run, so the link and the full stop stay in the sentence (the line is a flex row). */}
          <span>
            Perpetual futures and prediction markets can lose you money. {brand.name} is software. It doesn’t hold your funds or give advice.
            Not affiliated with Solana, Phoenix, Jupiter, Meteora, Privacy Cash or Helius. Charts by{" "}
            <a href="https://www.tradingview.com" target="_blank" rel="noopener noreferrer">
              TradingView
            </a>
            .
          </span>
        </p>
      </div>
    </footer>
  );
}
