"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useDesk, useMainSigner, useMode } from "@/lib/account";
import { useDevWalletPrompt } from "@/lib/dev-wallet";
import { fmtSize, fmtUsdc, shortAddr } from "@/lib/format";
import { SOL_LOW, jobOpen, runJob, useJob, useTradingBalance } from "@/lib/funds";
import { backupHandled, copyBackup, ensureUnlocked, getStarted, setBackupHandled, useMoneyUi, type MoneySheet } from "@/lib/money-ui";
import { Btn, Caps, Row, Sheet, useDismiss } from "../ui";
import { ConnectList } from "./Connect";
import { PassphraseUnlock, StartOptions, WalletMenu } from "./DeskSetup";
import { AddFunds, CashOut } from "./Money";

/** The line between the two wallets, cut in the middle: funds pass through the privacy pool. */
function Cut({ on }: { on: boolean }) {
  const stroke = on ? "var(--nd-accent)" : "var(--nd-faint)";
  return (
    <div className="flex w-[92px] items-center" aria-hidden title="Funds pass through the Privacy Cash pool">
      <span className="h-px flex-1 bg-line-strong" />
      <svg width="16" height="12" viewBox="0 0 16 12" className="mx-0.5 shrink-0">
        <path d="M2 11 L7 1 M9 11 L14 1" stroke={stroke} strokeWidth="1.2" fill="none" />
      </svg>
      <span className="h-px flex-1 bg-line-strong" />
      <svg width="5" height="7" viewBox="0 0 5 7" className="shrink-0">
        <path d="M0 0 L5 3.5 L0 7 Z" fill="var(--nd-line-strong)" />
      </svg>
    </div>
  );
}

/** Three steps from nothing to a funded account. The live one is lit; done ones are ticked. */
function Steps({ at }: { at: 0 | 1 | 2 }) {
  const items = ["Connect", "Sign once", "Add funds"];
  return (
    <ol className="flex items-center gap-5">
      {items.map((label, i) => (
        <li key={label} className={`flex items-baseline gap-2 text-[12px] ${i === at ? "text-text" : i < at ? "text-muted" : "text-faint"}`}>
          {i < at ? (
            <svg width="10" height="8" viewBox="0 0 10 8" className="self-center" aria-hidden>
              <path d="M1 4 L4 7 L9 1" stroke="var(--nd-accent)" strokeWidth="1.4" fill="none" />
            </svg>
          ) : (
            <span className={`num text-[11px] ${i === at ? "text-accent" : ""}`}>{i + 1}</span>
          )}
          {label}
        </li>
      ))}
    </ol>
  );
}

/** Development only: shows what the stand-in wallet was asked to approve, and lets it be declined. */
function DevWalletPanel() {
  const pending = useDevWalletPrompt((s) => s.pending);
  if (process.env.NODE_ENV !== "development" || !pending) return null;
  return (
    <div className="fixed bottom-10 left-4 z-50 w-[260px] border border-dashed border-warn/60 bg-panel p-3 text-[11.5px] shadow-[0_24px_48px_-16px_rgb(0_0_0/0.75)]">
      <div className="caps text-warn">Dev wallet</div>
      <p className="mt-1 leading-snug text-muted">
        Asked to approve {pending.count} {pending.count === 1 ? "transaction" : "transactions"} in one go. This stand-in never signs.
      </p>
      <Btn size="sm" tone="default" className="mt-2" onClick={pending.decline}>
        Decline
      </Btn>
    </div>
  );
}

/**
 * Always on screen, under the market strip. Before an account exists it is the way in: three steps and one button
 * that always shows the next thing to do. After that it is the balance (one number, the breakdown on hover), the two
 * wallets with the cut between them, and the two money buttons.
 */
export function AccountBand() {
  const privateMode = useMode((s) => s.privateMode);
  const desk = useDesk();
  const main = useMainSigner();
  const { connecting } = useWallet();
  const bal = useTradingBalance();
  const job = useJob((s) => s.job);
  const { sheet, open, close, signing } = useMoneyUi();
  const ref = useRef<HTMLDivElement>(null);
  const closeSheet = useCallback(() => close(), [close]);
  useDismiss(ref, sheet !== null, closeSheet);
  const toggle = (s: MoneySheet) => (sheet === s ? close() : open(s));
  const [hoverBal, setHoverBal] = useState(false);
  const [backupSeen, setBackupSeen] = useState(true);
  useEffect(() => setBackupSeen(backupHandled(desk.address)), [desk.address]);

  const mainAddr = main?.publicKey.toBase58() ?? null;
  const unlocked = desk.state === "unlocked";
  const open_ = jobOpen(job);
  const funded = bal.total > 0.009 || (!!job && job.kind === "fund");
  const onboarding = privateMode && (!mainAddr || desk.state === "none" || (!funded && !open_ && unlocked));
  const step: 0 | 1 | 2 = !mainAddr ? 0 : desk.state === "none" ? 1 : 2;
  const lowSol = privateMode && unlocked && bal.sol != null && bal.sol < SOL_LOW && bal.total > 0;

  /** Add funds or Cash out, unlocking first with one signature when needed. */
  const money = async (s: "add" | "cashout") => {
    if (sheet === s) return close();
    if (desk.state === "unlocked" || jobOpen(job)) return open(s);
    if (await ensureUnlocked(main, () => open(s))) open(s);
  };

  /* The one primary button. */
  const primary = (() => {
    if (!privateMode) return null;
    if (!mainAddr) {
      return (
        <Btn tone="paper" onClick={() => toggle("connect")} busy={connecting}>
          Connect wallet
        </Btn>
      );
    }
    if (desk.state === "none") {
      return (
        <Btn tone="accent" onClick={() => getStarted(main)} busy={signing}>
          Get started
        </Btn>
      );
    }
    if (desk.resuming) return null;
    if (job && job.state === "stopped") {
      // One click: unlock if needed, then the job continues where it stopped, with its progress open.
      const go = () => {
        open(job.kind === "fund" ? "add" : "cashout");
        void runJob(main);
      };
      return (
        <Btn
          tone="accent"
          busy={signing}
          onClick={async () => {
            if (await ensureUnlocked(main, go)) go();
          }}
        >
          Continue
        </Btn>
      );
    }
    if (open_) return null;
    return (
      <Btn tone="accent" onClick={() => money("add")} busy={signing && sheet === null}>
        Add funds
      </Btn>
    );
  })();

  const running = job && (job.state === "running" || job.state === "waiting");
  const doneSteps = job ? job.steps.filter((s) => s.status === "done").length : 0;

  return (
    <div ref={ref} className="relative flex h-[58px] shrink-0 items-stretch gap-6 border-b border-line px-4">
      {!privateMode ? (
        <div className="flex items-center gap-6">
          <BalanceBlock value={mainAddr ? fmtUsdc(bal.total) : "-"} label="Main wallet" />
          <span className="text-[11.5px] text-faint">Trading from your main wallet. Your address shows on every trade.</span>
        </div>
      ) : onboarding ? (
        <div className="flex min-w-0 items-center gap-7">
          <div className="display hidden text-[17px] leading-none text-text lg:block">Trade from a separate wallet.</div>
          <div className="hidden sm:block">
            <Steps at={step} />
          </div>
          <div className="text-[11.5px] text-muted sm:hidden">
            Step {step + 1} of 3
          </div>
          {signing && <span className="hidden text-[11.5px] text-muted md:inline">Sign the message in your wallet. Nothing is sent on chain.</span>}
        </div>
      ) : (
        <>
          {/* One number, the breakdown on hover or tap. */}
          <div className="relative flex" onMouseEnter={() => setHoverBal(true)} onMouseLeave={() => setHoverBal(false)}>
            <button className="group flex flex-col justify-center gap-1 text-left" onClick={() => toggle("balance")}>
              <Caps>Balance</Caps>
              <span className="flex items-baseline gap-1.5 whitespace-nowrap">
                <span className="num text-[17px] leading-none tracking-[-0.01em]">{desk.resuming ? "-" : fmtUsdc(bal.total)}</span>
                <span className="text-[11px] text-faint">USDC</span>
                <span className="text-[9px] text-faint transition-colors group-hover:text-text" aria-hidden>
                  &#9662;
                </span>
              </span>
            </button>
            {(hoverBal || sheet === "balance") && sheet !== "add" && sheet !== "cashout" && (
              <Sheet className="left-0 top-[calc(100%+1px)] w-[260px] px-4 py-3">
                <Row leader k="In Phoenix" v={fmtUsdc(bal.phoenix)} />
                <Row leader k="In Tinted wallet" v={fmtUsdc(bal.wallet)} />
                <Row leader k="In privacy pool" v={unlocked ? fmtUsdc(bal.pool) : "Locked"} tone={unlocked ? undefined : "muted"} />
                {bal.sol != null && <Row leader k="SOL for fees" v={fmtSize(bal.sol, 4)} tone={lowSol ? "warn" : "muted"} />}
                <p className="mt-2 text-[11px] leading-relaxed text-faint">Moves between them by itself when you trade.</p>
                <Link href="/trade/portfolio" onClick={() => { setHoverBal(false); useMoneyUi.getState().close(); }} className="mt-2 flex items-baseline justify-between border-t border-line pt-2 text-[11.5px] text-text transition-colors hover:text-accent">
                  Portfolio and open positions <span aria-hidden>&rarr;</span>
                </Link>
              </Sheet>
            )}
          </div>

          {/* The two wallets and the cut. */}
          <div className="hidden items-center gap-3 md:flex">
            <span className="my-3 w-px self-stretch bg-line" />
            <div className="flex flex-col justify-center gap-1">
              <Caps>Main</Caps>
              <span className="num text-[12px] text-muted">{mainAddr ? shortAddr(mainAddr) : "Not connected"}</span>
            </div>
            <Cut on={unlocked} />
            <div className="relative flex">
              <button className="group flex flex-col justify-center gap-1 text-left" onClick={() => toggle("wallet")}>
                <span className="flex items-center gap-1.5">
                  <span className={`h-1.5 w-1.5 rounded-full ${unlocked ? "bg-accent" : "bg-faint"}`} />
                  <Caps>Tinted wallet</Caps>
                </span>
                <span className="flex items-baseline gap-2 whitespace-nowrap text-[12px]">
                  <span className="num text-text transition-colors group-hover:text-accent">{desk.address ? shortAddr(desk.address) : ""}</span>
                  {!unlocked && !desk.resuming && <span className="text-faint">Locked</span>}
                </span>
              </button>
              {sheet === "wallet" && (
                <Sheet className="left-0 top-[calc(100%+1px)]">
                  <WalletMenu onDone={close} />
                </Sheet>
              )}
            </div>
            {!backupSeen && desk.address && (
              <span className="ml-1 flex items-center gap-2 text-[11.5px]">
                <button
                  className="text-accent underline decoration-accent/40 underline-offset-[3px] transition-colors hover:decoration-accent"
                  onClick={async () => {
                    await copyBackup(desk.address);
                    setBackupSeen(backupHandled(desk.address));
                  }}
                >
                  Save backup
                </button>
                <button
                  className="text-faint transition-colors hover:text-text"
                  aria-label="Dismiss"
                  title="Later. It stays in the Tinted wallet menu."
                  onClick={() => {
                    if (desk.address) setBackupHandled(desk.address);
                    setBackupSeen(true);
                  }}
                >
                  &#215;
                </button>
              </span>
            )}
          </div>
          {lowSol && (
            <button className="hidden items-center text-[11px] text-warn lg:flex" onClick={() => money("add")} title="The Tinted wallet pays its own network fees. Adding funds brings a little SOL along.">
              Low SOL for fees
            </button>
          )}
        </>
      )}

      <div className="ml-auto flex items-center gap-2">
        {job && running && (
          <button
            onClick={() => toggle("add")}
            className="flex h-7 items-center gap-2 rounded-sm border border-line px-2.5 text-[11.5px] text-muted transition-colors hover:border-line-strong hover:text-text"
          >
            <span className="whitespace-nowrap">
              {job.state === "waiting" ? "Waiting in pool" : job.kind === "fund" ? "Adding funds" : "Cashing out"}
              <span className="num ml-1.5 text-faint">
                {Math.min(doneSteps + 1, job.steps.length)}/{job.steps.length}
              </span>
            </span>
          </button>
        )}
        {privateMode && !onboarding && !open_ && (
          <Btn size="md" tone="default" onClick={() => money("cashout")} disabled={bal.total <= 0.009 && unlocked}>
            Cash out
          </Btn>
        )}
        {privateMode && desk.state === "none" && mainAddr && (
          <button className="whitespace-nowrap text-[11.5px] text-muted transition-colors hover:text-text" onClick={() => toggle("start")}>
            More options
          </button>
        )}
        {primary}
      </div>

      {sheet && sheet !== "balance" && sheet !== "wallet" && (
        <Sheet className="left-2 right-2 top-[calc(100%+1px)] sm:left-auto sm:right-4">
          {sheet === "connect" && <ConnectList onDone={close} />}
          {sheet === "start" && <StartOptions onDone={close} />}
          {sheet === "unlock" && <PassphraseUnlock onDone={close} />}
          {sheet === "add" && <AddFunds />}
          {sheet === "cashout" && <CashOut />}
        </Sheet>
      )}
      <DevWalletPanel />
    </div>
  );
}

function BalanceBlock({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex flex-col justify-center gap-1">
      <Caps>{label}</Caps>
      <span className="flex items-baseline gap-1.5 whitespace-nowrap">
        <span className="num text-[17px] leading-none">{value}</span>
        <span className="text-[11px] text-faint">USDC</span>
      </span>
    </div>
  );
}
