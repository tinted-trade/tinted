"use client";

import { useCallback, useRef, useState } from "react";
import { useMode } from "@/lib/account";
import { Sheet, Toggle, useDismiss } from "./ui";
import { WalletButton } from "./WalletButton";

/** The few settings, out of the way. The Tinted wallet's own menu sits on its address in the account band. */
export function Settings({ wallet }: { wallet?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);
  const { privateMode, setPrivateMode, waitBeforeMoving, setWaitBeforeMoving } = useMode();

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(!open)}
        aria-label="Settings"
        className={`flex h-11 min-w-11 items-center justify-center text-[12px] transition-colors md:h-7 md:min-w-0 ${open ? "text-text" : "text-muted hover:text-text"}`}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="md:hidden">
          <path d="M2 4h12M2 8h12M2 12h12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
        <span className="hidden md:inline">Settings</span>
      </button>
      {open && (
        <Sheet className="right-0 top-[calc(100%+1px)] w-[min(320px,calc(100vw-16px))] md:top-9">
          <div className="divide-y divide-line">
            {wallet && (
              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="text-[12px]">Your wallet</div>
                <WalletButton />
              </div>
            )}
            <label className="flex cursor-pointer items-start gap-3 px-4 py-3">
              <div className="flex-1">
                <div className="text-[12px]">Wait before moving funds</div>
                <div className="mt-0.5 text-[11px] text-faint">Added funds stay in the pool for an hour, then continue by themselves.</div>
              </div>
              <Toggle on={waitBeforeMoving} onChange={setWaitBeforeMoving} label="Wait before moving funds" />
            </label>
            <label className="flex cursor-pointer items-start gap-3 px-4 py-3">
              <div className="flex-1">
                <div className="text-[12px]">Trade from your own wallet</div>
                <div className="mt-0.5 text-[11px] text-faint">Skips the privacy pool. Trades show your address.</div>
              </div>
              <Toggle on={!privateMode} onChange={(v) => setPrivateMode(!v)} label="Trade from your own wallet" />
            </label>
            <a href="/#how" className="block px-4 py-3 text-[12px] text-muted transition-colors hover:text-text">
              How privacy works
            </a>
          </div>
        </Sheet>
      )}
    </div>
  );
}
