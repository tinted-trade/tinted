"use client";

/**
 * Which wallet trades. With privacy on (the default) every perps and
 * predictions transaction is signed by the desk wallet in this browser;
 * with privacy off, by the connected main wallet.
 */
import { useWallet } from "@solana/wallet-adapter-react";
import type { Transaction, VersionedTransaction } from "@solana/web3.js";
import { useMemo, useSyncExternalStore } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { brand } from "@/brand";
import { useDevView } from "@/lib/dev-view";
import { privacy } from "@/lib/privacy";
import type { DeskWalletState, MainWalletSigner } from "@/lib/privacy/types";
import type { TxSigner } from "@/lib/solana/tx";

interface ModeStore {
  /** Trade from the Tinted wallet (default). Off means the main wallet signs, an advanced setting. */
  privateMode: boolean;
  setPrivateMode(v: boolean): void;
  /** Waits of hours instead of minutes before money leaves the pool (see privacy/mix). Off by default. */
  extraPrivacy: boolean;
  setExtraPrivacy(v: boolean): void;
  /** When USDC was last added to the pool, in ms. */
  lastAddAt: number;
  setLastAddAt(v: number): void;
  /** Move money in and out of the pool at once, in one piece, instead of spread out. Remembered between visits. */
  moveNow: boolean;
  setMoveNow(v: boolean): void;
  /** Before this time (ms) nothing leaves the pool for an order: the random wait after the last deposit. */
  poolReadyAt: number;
  setPoolReadyAt(v: number): void;
}

export const useMode = create<ModeStore>()(
  persist(
    (set) => ({
      privateMode: true,
      setPrivateMode: (v) => set({ privateMode: v }),
      extraPrivacy: false,
      setExtraPrivacy: (v) => set({ extraPrivacy: v }),
      lastAddAt: 0,
      setLastAddAt: (v) => set({ lastAddAt: v }),
      moveNow: false,
      setMoveNow: (v) => set({ moveNow: v }),
      poolReadyAt: 0,
      setPoolReadyAt: (v) => set({ poolReadyAt: v }),
    }),
    { name: `${brand.storagePrefix}.mode` },
  ),
);

const subscribeDesk = (cb: () => void) => privacy.desk.subscribe(cb);
const deskSnapshot = () => `${privacy.desk.state()}|${privacy.desk.address() ?? ""}|${privacy.desk.resuming?.() ? 1 : 0}`;
const serverSnapshot = () => "none||0";

export function useDesk(): { state: DeskWalletState; address: string | null; resuming: boolean } {
  const snap = useSyncExternalStore(subscribeDesk, deskSnapshot, serverSnapshot);
  return useMemo(() => {
    const [state, address, resuming] = snap.split("|");
    return { state: state as DeskWalletState, address: address || null, resuming: resuming === "1" };
  }, [snap]);
}

/**
 * Opens the Tinted wallet with one signature from the main wallet. Used wherever an action needs the Tinted wallet,
 * so unlocking is never a step of its own. A desk made with a passphrase throws "PASSPHRASE": the caller asks for it.
 */
export async function unlockDesk(main: MainWalletSigner | null): Promise<void> {
  const api = privacy.desk;
  if (api.state() === "unlocked") return;
  if (api.state() === "none") throw new Error("There is no Tinted wallet in this browser yet.");
  if ((api.lockKind?.() ?? "passphrase") !== "wallet") throw new Error("PASSPHRASE");
  if (!main?.signMessage || !api.unlockWithWallet) throw new Error("Connect the wallet that created your Tinted wallet.");
  await api.unlockWithWallet(main);
}

/** The connected browser wallet as the privacy module's signer type. */
export function useMainSigner(): MainWalletSigner | null {
  const w = useWallet();
  return useMemo(() => {
    if (!w.publicKey || !w.signTransaction) return null;
    return {
      publicKey: w.publicKey,
      signTransaction: w.signTransaction,
      signAllTransactions: w.signAllTransactions,
      signMessage: w.signMessage,
    } as MainWalletSigner;
  }, [w.publicKey, w.signTransaction, w.signAllTransactions, w.signMessage]);
}

export type AccountNeed = "connect" | "create-desk" | "unlock-desk" | null;

export interface ActiveAccount {
  mode: "desk" | "main";
  /** Address that owns the Phoenix account and prediction positions. */
  address: string | null;
  signer: TxSigner | null;
  need: AccountNeed;
}

export function useActiveAccount(): ActiveAccount {
  const privateMode = useMode((s) => s.privateMode);
  const desk = useDesk();
  const main = useMainSigner();
  const devView = useDevView();
  return useMemo<ActiveAccount>(() => {
    // Development only: another wallet's positions, read only. Always null in production.
    if (devView) return { mode: "desk", address: devView.perps, signer: null, need: null };
    if (privateMode) {
      const s = desk.state === "unlocked" ? privacy.desk.signer() : null;
      return {
        mode: "desk",
        address: desk.address,
        signer: s
          ? {
              publicKey: s.publicKey,
              signTransaction: <T extends Transaction | VersionedTransaction>(tx: T) => s.signTransaction(tx),
            }
          : null,
        need: desk.state === "none" ? "create-desk" : desk.state === "locked" ? "unlock-desk" : null,
      };
    }
    return {
      mode: "main",
      address: main?.publicKey.toBase58() ?? null,
      signer: main
        ? {
            publicKey: main.publicKey,
            signTransaction: <T extends Transaction | VersionedTransaction>(tx: T) => main.signTransaction(tx),
          }
        : null,
      need: main ? null : "connect",
    };
  }, [privateMode, desk, main, devView]);
}
