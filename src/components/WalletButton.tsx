"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { useEffect, useRef, useState } from "react";
import { shortAddr } from "@/lib/format";

const PREFERRED = ["Phantom", "Solflare", "Backpack"];
const SITES: Record<string, string> = {
  Phantom: "https://phantom.com",
  Solflare: "https://solflare.com",
  Backpack: "https://backpack.app",
};

export function WalletButton() {
  const { wallets, wallet, publicKey, select, connect, disconnect, connecting } = useWallet();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  // select() is async inside the provider; connect once the chosen wallet is active.
  useEffect(() => {
    if (pending && wallet?.adapter.name === pending && !publicKey) {
      connect().catch(() => {});
      setPending(null);
    }
  }, [pending, wallet, publicKey, connect]);

  const installed = wallets.filter((w) => w.readyState === WalletReadyState.Installed);
  const listed = [
    ...installed,
    ...PREFERRED.filter((n) => !installed.some((w) => w.adapter.name === n)).map((n) => ({ name: n, missing: true as const })),
  ];

  if (publicKey) {
    return (
      <div ref={ref} className="relative">
        <button
          onClick={() => setOpen(!open)}
          className="num flex h-7 items-center gap-2 rounded-sm border border-line px-2.5 text-[11px] hover:border-line-strong"
        >
          {wallet?.adapter.icon && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={wallet.adapter.icon} alt="" className="h-3.5 w-3.5" />
          )}
          {shortAddr(publicKey.toBase58())}
        </button>
        {open && (
          <div className="absolute right-0 top-9 z-40 w-44 rounded-sm border border-line-strong bg-panel p-1 shadow-[0_24px_48px_-16px_rgb(0_0_0/0.75)]">
            <button
              className="w-full rounded px-2 py-1.5 text-left text-[12px] text-muted hover:bg-panel2 hover:text-text"
              onClick={() => {
                navigator.clipboard?.writeText(publicKey.toBase58());
                setOpen(false);
              }}
            >
              Copy address
            </button>
            <button
              className="w-full rounded px-2 py-1.5 text-left text-[12px] text-muted hover:bg-panel2 hover:text-text"
              onClick={() => {
                disconnect();
                setOpen(false);
              }}
            >
              Disconnect
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(!open)}
        className="h-7 rounded-sm border border-line px-2.5 text-[11.5px] text-muted transition-colors hover:border-line-strong hover:text-text"
      >
        {connecting ? "Connecting" : "Connect"}
      </button>
      {open && (
        <div className="absolute right-0 top-9 z-40 w-56 rounded-sm border border-line-strong bg-panel p-1 shadow-[0_24px_48px_-16px_rgb(0_0_0/0.75)]">
          <div className="caps px-2 py-1.5">Main wallet</div>
          {listed.map((w) =>
            "missing" in w ? (
              <a
                key={w.name}
                href={SITES[w.name]}
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-between rounded px-2 py-1.5 text-[12px] text-faint hover:bg-panel2"
              >
                {w.name}
                <span className="text-[10px]">Not installed</span>
              </a>
            ) : (
              <button
                key={w.adapter.name}
                onClick={() => {
                  select(w.adapter.name);
                  setPending(w.adapter.name);
                  setOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12px] hover:bg-panel2"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={w.adapter.icon} alt="" className="h-4 w-4" />
                {w.adapter.name}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
