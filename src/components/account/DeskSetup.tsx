"use client";

import { useEffect, useState } from "react";
import { useDesk, useMainSigner } from "@/lib/account";
import { TINTED_WALLET_NOTE } from "@/lib/copy";
import { explorerAddr } from "@/lib/format";
import { clearJob, jobOpen, useFunds, useJob } from "@/lib/funds";
import { copyBackup, ensureUnlocked, getStarted, openMoney, useMoneyUi } from "@/lib/money-ui";
import { phoenix } from "@/lib/perps/client";
import { useTrader } from "@/lib/perps/trader";
import { usePredictionPositions } from "@/lib/portfolio";
import { importWalletBackup, privacy } from "@/lib/privacy";
import { cleanError, toast } from "@/lib/toasts";
import { Btn, Caps } from "../ui";

const input =
  "h-9 w-full border-b border-line-strong bg-transparent text-[13px] outline-none placeholder:text-smoke focus:border-text";

/**
 * The paths off the main road: a passphrase instead of a wallet signature, or a backup from another browser.
 * Most people never open this; "Get started" signs one message and is done.
 */
export function StartOptions({ onDone }: { onDone?: () => void }) {
  const main = useMainSigner();
  const [tab, setTab] = useState<"pass" | "restore">("pass");
  const [pass, setPass] = useState("");
  const [backup, setBackup] = useState("");
  const [busy, setBusy] = useState(false);
  const walletBackup = /"lock"\s*:\s*"wallet"/.test(backup);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      setPass("");
      setBackup("");
      onDone?.();
      openMoney("add");
    } catch (e) {
      toast({ kind: "error", title: "Tinted wallet", body: cleanError((e as Error).message) });
    }
    setBusy(false);
  };

  return (
    <div className="w-full space-y-4 p-4 sm:w-[340px]">
      <div>
        <div className="display text-[20px] leading-tight">Other ways to start</div>
        <p className="mt-1 text-[11.5px] leading-relaxed text-muted">{TINTED_WALLET_NOTE}</p>
      </div>
      <div className="flex gap-4 border-b border-line">
        {(["pass", "restore"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`-mb-px border-b pb-1.5 text-[11.5px] transition-colors ${tab === t ? "border-text text-text" : "border-transparent text-muted hover:text-text"}`}
          >
            {t === "pass" ? "Use a passphrase" : "Restore a backup"}
          </button>
        ))}
      </div>
      {tab === "pass" ? (
        <div className="space-y-3">
          <input type="password" value={pass} autoFocus onChange={(e) => setPass(e.target.value)} placeholder="Passphrase, 8 or more characters" className={input} />
          <Btn tone="accent" size="lg" className="w-full" busy={busy} disabled={pass.length < 8} onClick={() => act(() => privacy.desk.create(pass))}>
            Create Tinted wallet
          </Btn>
          <p className="text-[10.5px] leading-relaxed text-faint">It encrypts the key in this browser and cannot be recovered.</p>
        </div>
      ) : (
        <div className="space-y-3">
          <textarea
            value={backup}
            onChange={(e) => setBackup(e.target.value)}
            placeholder="Paste the backup"
            rows={3}
            className="num w-full resize-none border border-line-strong bg-transparent p-2 text-[11px] outline-none placeholder:text-smoke focus:border-text"
          />
          {!walletBackup && backup && <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder="Its passphrase" className={input} />}
          <Btn
            tone="accent"
            size="lg"
            className="w-full"
            busy={busy}
            disabled={!backup || (walletBackup ? !main?.signMessage : !pass)}
            onClick={() => act(() => (walletBackup ? importWalletBackup(backup, main!) : privacy.desk.importEncrypted(backup, pass)))}
          >
            {walletBackup && !main ? "Connect the wallet that made it" : "Restore"}
          </Btn>
        </div>
      )}
    </div>
  );
}

/** For a Tinted wallet made with a passphrase: asked only when an action needs it. */
export function PassphraseUnlock({ onDone }: { onDone?: () => void }) {
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const after = useMoneyUi((s) => s.afterUnlock);
  const run = async () => {
    setBusy(true);
    try {
      await privacy.desk.unlock(pass);
      setPass("");
      useMoneyUi.setState({ afterUnlock: null });
      onDone?.();
      after?.();
    } catch (e) {
      toast({ kind: "error", title: "Tinted wallet", body: cleanError((e as Error).message) });
    }
    setBusy(false);
  };
  return (
    <form
      className="w-full space-y-3 p-4 sm:w-[300px]"
      onSubmit={(e) => {
        e.preventDefault();
        if (pass) run();
      }}
    >
      <div className="display text-[20px] leading-tight">Unlock</div>
      <input type="password" value={pass} autoFocus onChange={(e) => setPass(e.target.value)} placeholder="Passphrase" className={input} />
      <Btn tone="accent" size="lg" className="w-full" busy={busy} disabled={!pass}>
        Unlock
      </Btn>
    </form>
  );
}

/** Below this the Tinted wallet counts as empty. */
const DUST_USDC = 0.01;
const DUST_SOL = 0.01;

/**
 * What the Tinted wallet holds in Phoenix: account value, and whether a position is open. Read from the
 * trader feed when it follows the Tinted wallet, else once from Phoenix (the feed follows the main wallet outside
 * private mode). Null until read.
 */
function useDeskPhoenix(address: string | null): { value: number; open: boolean } | null {
  const feed = useTrader((s) => s.account);
  const fromFeed = address && feed?.authority === address;
  const [read, setRead] = useState<{ address: string; value: number; open: boolean } | null>(null);
  useEffect(() => {
    if (!address || fromFeed) return;
    let live = true;
    phoenix()
      .api.traders()
      .getTraderStateSnapshot(address)
      .then((res) => {
        type Sub = { collateral?: unknown; margin?: { portfolioValue?: { ui?: unknown } }; positions?: { basePositionUnits?: unknown; basePositionLots?: unknown }[] };
        const subs = ((res as { snapshot?: { subaccounts?: Sub[] } } | null)?.snapshot?.subaccounts ?? []) as Sub[];
        let value = 0;
        let open = false;
        for (const sub of subs) {
          value += sub.margin?.portfolioValue ? Number(sub.margin.portfolioValue.ui ?? 0) : Number(sub.collateral ?? 0) / 1e6;
          if ((sub.positions ?? []).some((p) => Number(p.basePositionUnits ?? p.basePositionLots ?? 0) !== 0)) open = true;
        }
        if (live) setRead({ address, value: Number.isFinite(value) ? value : Infinity, open });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [address, fromFeed]);
  if (!address) return null;
  if (fromFeed) return feed!.exists ? { value: Math.max(0, feed!.cash, feed!.equity), open: feed!.positions.length > 0 } : { value: 0, open: false };
  return read?.address === address ? { value: read.value, open: read.open } : null;
}

/** The Tinted wallet's menu: address, backup, lock, remove. */
export function WalletMenu({ onDone }: { onDone?: () => void }) {
  const desk = useDesk();
  const main = useMainSigner();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmFresh, setConfirmFresh] = useState(false);
  const api = privacy.desk;
  const b = useFunds((s) => s.b);
  const ownPhoenix = useDeskPhoenix(desk.address);
  const predictions = usePredictionPositions(desk.address);
  const job = useJob((s) => s.job);
  // The Tinted wallet's own figures, whatever the private-mode setting, and only once every one of them is read.
  const loaded = b.shieldedUsdc != null && b.deskUsdc != null && b.deskSol != null && ownPhoenix != null && predictions != null;
  const holds =
    loaded &&
    ((b.shieldedUsdc ?? 0) + (b.deskUsdc ?? 0) + ownPhoenix.value >= DUST_USDC || ownPhoenix.open || predictions.length > 0);
  // Cashing out leaves the fee SOL behind, so SOL alone does not block; the confirm text says it stays.
  const sol = (b.deskSol ?? 0) + (b.shieldedSol ?? 0);
  const leftSol = loaded && sol >= DUST_SOL ? sol : 0;
  // A fresh wallet only once this one is empty, so nothing is left behind or has to move between the two.
  const fresh =
    desk.state !== "unlocked"
      ? "Unlock first"
      : jobOpen(job)
        ? "Finish the open transfer first"
        : !loaded
          ? "Reading balances"
          : holds
            ? "Cash out first"
            : null;
  const item = "flex w-full items-center justify-between px-4 py-2.5 text-left text-[12px] text-muted transition-colors hover:bg-panel2 hover:text-text";

  return (
    <div className="w-full py-1 sm:w-[300px]">
      <div className="px-4 pb-3 pt-3">
        <Caps>Tinted wallet</Caps>
        <div className="mt-1 break-all font-[family-name:var(--t-font-addr)] text-[11px] leading-snug text-text">{desk.address}</div>
      </div>
      <div className="border-t border-line">
        <button
          className={item}
          onClick={() => desk.address && navigator.clipboard?.writeText(desk.address).then(() => toast({ kind: "ok", title: "Address copied" }), () => {})}
        >
          Copy address
        </button>
        <button className={item} onClick={() => copyBackup(desk.address)}>
          Save backup
          <span className="text-[10.5px] text-faint">Copies it, encrypted</span>
        </button>
        {desk.address && (
          <a className={item} href={explorerAddr(desk.address)} target="_blank" rel="noreferrer">
            View on Solscan
          </a>
        )}
        {desk.state === "unlocked" ? (
          <button
            className={item}
            onClick={() => {
              api.lock();
              onDone?.();
            }}
          >
            Lock
            <span className="text-[10.5px] text-faint">Until your next signature</span>
          </button>
        ) : (
          <button
            className={item}
            onClick={() => {
              onDone?.();
              ensureUnlocked(main);
            }}
          >
            Unlock
          </button>
        )}
        {api.retire &&
          (!confirmFresh ? (
            <button className={`${item} disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-muted`} disabled={!!fresh} onClick={() => setConfirmFresh(true)}>
              New Tinted wallet
              <span className="text-[10.5px] text-faint">{fresh ?? "No history"}</span>
            </button>
          ) : (
            <div className="space-y-2 px-4 py-2.5">
              <p className="text-[11.5px] leading-relaxed text-muted">
                Start over with a new Tinted wallet. Save a backup of this one first if you want to open it again.
                {leftSol > 0 && ` Its ${Number(leftSol.toFixed(3))} SOL stays with it.`}
              </p>
              <div className="flex gap-2">
                <Btn size="sm" tone="ghost" onClick={() => setConfirmFresh(false)}>
                  Cancel
                </Btn>
                <Btn
                  size="sm"
                  tone="accent"
                  disabled={!!fresh}
                  onClick={async () => {
                    if (fresh) return;
                    try {
                      api.retire!();
                    } catch (e) {
                      toast({ kind: "error", title: "Tinted wallet", body: cleanError((e as Error).message) });
                      return;
                    }
                    clearJob();
                    setConfirmFresh(false);
                    onDone?.();
                    await getStarted(main);
                  }}
                >
                  New wallet
                </Btn>
              </div>
            </div>
          ))}
        {!confirmRemove ? (
          <button className={`${item} hover:!text-down`} onClick={() => setConfirmRemove(true)}>
            Remove from this browser
          </button>
        ) : (
          <div className="space-y-2 px-4 py-2.5">
            <p className="text-[11.5px] leading-relaxed text-down">Without a backup, funds in the Tinted wallet are lost. Remove it from this browser?</p>
            <div className="flex gap-2">
              <Btn size="sm" tone="ghost" onClick={() => setConfirmRemove(false)}>
                Keep it
              </Btn>
              <Btn
                size="sm"
                tone="down"
                onClick={() => {
                  api.forget();
                  setConfirmRemove(false);
                  onDone?.();
                }}
              >
                Remove
              </Btn>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
