"use client";

/**
 * Which money sheet is open, and the few actions every part of the terminal shares: connect, get started, unlock
 * on demand, add funds, cash out. The account band shows the sheets; the order tickets open them.
 */
import { create } from "zustand";
import { unlockDesk } from "@/lib/account";
import { privacy } from "@/lib/privacy";
import type { MainWalletSigner } from "@/lib/privacy/types";
import { cleanError, toast } from "@/lib/toasts";

export type MoneySheet = null | "connect" | "start" | "unlock" | "add" | "cashout" | "wallet" | "balance";

interface MoneyUi {
  sheet: MoneySheet;
  /** Amount to put in the Add funds field when it opens. */
  prefill: number | null;
  /** Where Add funds sends the person when it is done. */
  returnTo: "order" | null;
  /** Bumped when the person goes back to the order they started; the ticket listens. */
  orderTick: number;
  /** A signature is being asked for right now (get started, unlock). */
  signing: boolean;
  /** Runs after a passphrase unlock, for the action that needed it. */
  afterUnlock: (() => void) | null;
  open(sheet: MoneySheet, opts?: { prefill?: number | null; returnTo?: "order" | null }): void;
  close(): void;
}

export const useMoneyUi = create<MoneyUi>((set) => ({
  sheet: null,
  prefill: null,
  returnTo: null,
  orderTick: 0,
  signing: false,
  afterUnlock: null,
  open: (sheet, opts) => set({ sheet, prefill: opts?.prefill ?? null, returnTo: opts?.returnTo ?? null }),
  close: () => set({ sheet: null, prefill: null }),
}));

export const openMoney = (sheet: MoneySheet, opts?: { prefill?: number | null; returnTo?: "order" | null }) => useMoneyUi.getState().open(sheet, opts);

export function backToOrder() {
  useMoneyUi.setState((s) => ({ sheet: null, prefill: null, returnTo: null, orderTick: s.orderTick + 1 }));
}

/**
 * Makes sure the Tinted wallet is open, asking for one signature when it is locked. Passphrase wallets open the small
 * passphrase sheet instead and run `then` afterwards. Returns true when it is open now.
 */
export async function ensureUnlocked(main: MainWalletSigner | null, then?: () => void): Promise<boolean> {
  if (privacy.desk.state() === "unlocked") return true;
  useMoneyUi.setState({ signing: true });
  try {
    await unlockDesk(main);
    return true;
  } catch (e) {
    const msg = (e as Error).message;
    if (msg === "PASSPHRASE") {
      useMoneyUi.setState({ sheet: "unlock", afterUnlock: then ?? null });
      return false;
    }
    toast({ kind: "error", title: "Tinted wallet", body: cleanError(msg) });
    return false;
  } finally {
    useMoneyUi.setState({ signing: false });
  }
}

/** One message signature makes the Tinted wallet and leaves it open, then Add funds opens. */
export async function getStarted(main: MainWalletSigner | null, opts?: { prefill?: number | null; returnTo?: "order" | null }) {
  const api = privacy.desk;
  if (!main) return openMoney("connect");
  if (!main.signMessage || !api.createWithWallet) return openMoney("start");
  useMoneyUi.setState({ signing: true });
  try {
    await api.createWithWallet(main);
    openMoney("add", opts);
  } catch (e) {
    toast({ kind: "error", title: "Tinted wallet", body: cleanError((e as Error).message) });
  } finally {
    useMoneyUi.setState({ signing: false });
  }
}

const SEEN_KEY = (address: string) => `tinted.backup-saved.${address}`;

/** Whether the quiet "Save backup" note was handled (saved or dismissed) for this Tinted wallet. */
export function backupHandled(address: string | null): boolean {
  if (!address || typeof window === "undefined") return true;
  return localStorage.getItem(SEEN_KEY(address)) === "1";
}

export function setBackupHandled(address: string) {
  try {
    localStorage.setItem(SEEN_KEY(address), "1");
  } catch {
    // ignore
  }
}

/** Copies the encrypted backup. It opens only with the same main wallet signature (or passphrase). */
export async function copyBackup(address: string | null) {
  const text = privacy.desk.exportEncrypted();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    if (address) setBackupHandled(address);
    const lock = privacy.desk.lockKind?.() === "wallet" ? "a signature from your main wallet" : "your passphrase";
    toast({ kind: "ok", title: "Backup copied", body: `Keep it somewhere safe. It opens only with ${lock}.` });
  } catch {
    toast({ kind: "error", title: "Could not copy", body: "Your browser blocked the clipboard." });
  }
}
