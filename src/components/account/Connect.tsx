"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { useEffect, useState } from "react";

const PREFERRED = ["Phantom", "Solflare", "Backpack"];
const SITES: Record<string, string> = {
  Phantom: "https://phantom.com",
  Solflare: "https://solflare.com",
  Backpack: "https://backpack.app",
};
/** Each wallet's official universal link that opens a page in the wallet app's own browser. */
const BROWSE: Record<string, string> = {
  Phantom: "https://phantom.app/ul/browse/",
  Solflare: "https://solflare.com/ul/v1/browse/",
  Backpack: "https://backpack.app/ul/v1/browse/",
};
const browseLink = (name: string) =>
  `${BROWSE[name]}${encodeURIComponent(window.location.href)}?ref=${encodeURIComponent(window.location.origin)}`;

/** A phone or tablet browser (iPadOS reports itself as a Mac with touch). */
function isMobileBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

/** The installed wallets, one click each. Missing favourites link to their sites. */
export function ConnectList({ onDone }: { onDone?: () => void }) {
  const { wallets, wallet, publicKey, select, connect } = useWallet();
  const [pending, setPending] = useState<string | null>(null);
  const [mobile, setMobile] = useState(false);
  useEffect(() => setMobile(isMobileBrowser()), []);

  // select() is async inside the provider; connect once the chosen wallet is active.
  useEffect(() => {
    if (pending && wallet?.adapter.name === pending && !publicKey) {
      connect().catch(() => {});
      setPending(null);
    }
  }, [pending, wallet, publicKey, connect]);
  useEffect(() => {
    if (publicKey) onDone?.();
  }, [publicKey, onDone]);

  const installed = wallets.filter((w) => w.readyState === WalletReadyState.Installed);
  const missing = PREFERRED.filter((n) => !installed.some((w) => w.adapter.name === n));
  // A phone browser has no wallet of its own: open this page inside the wallet app instead.
  const openInApp = mobile && installed.length === 0;

  return (
    <div className="w-full p-1 sm:w-[280px]">
      <div className="px-3 pb-1 pt-2.5">
        <div className="display text-[19px] leading-tight">Connect wallet</div>
        <p className="mt-1 text-[11.5px] text-muted">The wallet you fund from. It never trades.</p>
      </div>
      <div className="mt-1">
        {installed.map((w) => (
          <button
            key={w.adapter.name}
            onClick={() => {
              if (wallet?.adapter.name === w.adapter.name) connect().catch(() => {});
              else {
                select(w.adapter.name);
                setPending(w.adapter.name);
              }
            }}
            className="flex w-full items-center gap-2.5 rounded-sm px-3 py-2 text-left text-[12.5px] transition-colors hover:bg-panel2"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={w.adapter.icon} alt="" className="h-4 w-4" />
            {w.adapter.name}
          </button>
        ))}
        {openInApp &&
          missing.map((n) => (
            <a
              key={n}
              href={browseLink(n)}
              rel="noopener"
              className="flex min-h-11 items-center rounded-sm px-3 py-2 text-[12.5px] transition-colors hover:bg-panel2"
            >
              Open in {n}
            </a>
          ))}
        {!openInApp && missing.map((n) => (
          <a
            key={n}
            href={SITES[n]}
            target="_blank"
            rel="noreferrer"
            className="flex items-center justify-between rounded-sm px-3 py-2 text-[12.5px] text-faint transition-colors hover:bg-panel2"
          >
            {n}
            <span className="text-[10.5px]">Get it</span>
          </a>
        ))}
      </div>
    </div>
  );
}
