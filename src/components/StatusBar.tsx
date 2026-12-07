"use client";

import { brand, type Partner } from "@/brand";
import { useActiveAccount } from "@/lib/account";
import { shortAddr } from "@/lib/format";

const LOGO_H = 10;

const isMark = (p: Partner) => p.ratio < 1.6;

/** "Perps on Phoenix" becomes "Perps on" followed by the Phoenix logo. */
function lead(p: Partner): string {
  return p.label.endsWith(p.name) ? p.label.slice(0, -p.name.length).trim() : p.label;
}

/**
 * The bottom line: who signs, and the partners underneath.
 * The partner list is `brand.partners` in src/brand.ts, so one edit swaps a provider.
 */
export function StatusBar() {
  const account = useActiveAccount();
  return (
    <footer className="hidden h-7 shrink-0 md:flex items-center gap-5 overflow-hidden whitespace-nowrap border-t border-line px-4 text-[10.5px] text-faint">
      <span className="hidden xl:inline">
        Signing with {account.mode === "desk" ? "Tinted wallet" : "your wallet"}
        {account.address && <span className="num ml-1.5 text-muted">{shortAddr(account.address)}</span>}
      </span>
      <a
        href="https://www.tradingview.com"
        target="_blank"
        rel="noreferrer"
        className="ml-auto hidden lg:inline transition-colors hover:text-muted"
      >
        Charts by TradingView
      </a>
      <ul className="flex items-baseline gap-4 xl:gap-5">
        {brand.partners.map((p) => (
          <li key={p.name}>
            <a
              href={p.href}
              target="_blank"
              rel="noreferrer"
              title={p.label}
              className="group flex items-baseline gap-1.5 transition-colors hover:text-muted"
            >
              <span className="hidden lg:inline">{lead(p)}</span>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={p.logo}
                alt={isMark(p) ? "" : p.name}
                height={LOGO_H}
                style={{ height: LOGO_H * (p.scale ?? 1), width: LOGO_H * (p.scale ?? 1) * p.ratio }}
                className={`opacity-45 grayscale transition group-hover:opacity-90 group-hover:grayscale-0 ${isMark(p) ? "translate-y-[2px] self-end rounded-[2px]" : ""}`}
              />
              {/* A square mark carries no name, so the name follows it in text. */}
              {isMark(p) && <span className="text-muted/80">{p.name}</span>}
            </a>
          </li>
        ))}
      </ul>
    </footer>
  );
}
