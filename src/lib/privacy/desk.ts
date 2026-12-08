/**
 * The desk wallet in the browser: its key at rest (./vault), the session that keeps it unlocked (./session), and the
 * signer the terminal trades with. Shared by both privacy backends and light on purpose: nothing here loads the
 * Rings or Privacy Cash SDKs, so it can sit in the terminal's first scripts. The moves load those on first use.
 */
"use client";

import type { Keypair, VersionedTransaction } from "@solana/web3.js";
import { PrivacyError, readable } from "./rings";
import { backupText, createDesk, forgetStored, openDesk, openWithSeed, parseBackup, readStored, restoreDesk, secretText, VaultError, wipeKeypair, type Lock, type Opened, type StoredDesk } from "./vault";
import { clearSession, hasSession, loadSession, saveSession } from "./session";
import type { AnyTransaction, DeskSigner, DeskWalletApi, DeskWalletState, MainWalletSigner } from "./types";

/* ------------------------------------------------------------------------------------------------------------ */
/* The desk wallet                                                                                                */
/* ------------------------------------------------------------------------------------------------------------ */

let opened: Opened | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

function setOpened(next: Opened | null, fromSession = false) {
  if (opened && opened !== next) wipe(opened);
  opened = next;
  resuming = false;
  if (next && !fromSession) void saveSession(next.stored.address, next.seed);
  if (!next) clearSession();
  changed();
}

/*
 * A reload keeps the desk unlocked for the rest of the tab's session (see ./session). Until the saved copy has been
 * read, `resuming()` is true, so the UI shows neither "locked" nor a prompt for that moment.
 */
let resuming = false;
function resume() {
  const stored = readStored();
  if (!stored || !hasSession(stored.address)) return;
  resuming = true;
  loadSession(stored.address)
    .then((seed) => {
      if (opened || !seed) return;
      const current = readStored();
      if (current?.address !== stored.address) return;
      try {
        setOpened(openWithSeed(current, seed), true);
      } catch {
        seed.fill(0);
      }
    })
    .finally(() => {
      if (resuming) {
        resuming = false;
        changed();
      }
    });
}
if (typeof window !== "undefined") resume();

function wipe(desk: Opened) {
  desk.seed.fill(0);
  wipeKeypair(desk.keypair);
}

const isVersioned = (tx: AnyTransaction): tx is VersionedTransaction => "version" in tx;

function deskSigner(desk: Opened): DeskSigner {
  const sign = <T extends AnyTransaction>(tx: T): T => {
    // A signer handed out before the desk locked must not sign with the wiped key.
    if (opened !== desk) throw new PrivacyError("Unlock the desk wallet first.", "DESK_LOCKED");
    if (isVersioned(tx)) tx.sign([desk.keypair]);
    else tx.partialSign(desk.keypair);
    return tx;
  };
  return {
    publicKey: desk.keypair.publicKey,
    signTransaction: async (tx) => sign(tx),
    signAllTransactions: async (txs) => txs.map(sign),
  };
}

const walletLock = (main: MainWalletSigner): Lock => {
  const signMessage = main.signMessage?.bind(main);
  if (!signMessage) throw new PrivacyError("This wallet cannot sign messages. Use a passphrase for the desk instead.", "NO_SIGN_MESSAGE");
  return { kind: "wallet", owner: main.publicKey.toBase58(), signMessage };
};

const vaultError = (e: unknown) => (e instanceof VaultError ? new PrivacyError(e.message, e.code) : readable(e, "DESK"));

async function guard<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    throw vaultError(e);
  }
}

/** Where wallets replaced by "New Tinted wallet" are kept, still encrypted. */
const RETIRED_KEY = "tinted.desk.retired.v1";

export const desk: DeskWalletApi = {
  state(): DeskWalletState {
    if (opened) return "unlocked";
    return readStored() ? "locked" : "none";
  },
  address: () => opened?.stored.address ?? readStored()?.address ?? null,
  create: (passphrase) => guard(async () => (setOpened(await createDesk({ kind: "passphrase", passphrase })), opened!.stored.address)),
  createWithWallet: (main) => guard(async () => (setOpened(await createDesk(walletLock(main))), opened!.stored.address)),
  unlock: (passphrase) =>
    guard(async () => {
      const stored = readStored();
      if (!stored) throw new PrivacyError("There is no desk wallet in this browser yet.", "NO_DESK");
      setOpened(await openDesk(stored, { kind: "passphrase", passphrase }));
    }),
  unlockWithWallet: (main) =>
    guard(async () => {
      const stored = readStored();
      if (!stored) throw new PrivacyError("There is no desk wallet in this browser yet.", "NO_DESK");
      setOpened(await openDesk(stored, walletLock(main)));
    }),
  lock: () => setOpened(null),
  signer: () => (opened ? deskSigner(opened) : null),
  lockKind: () => readStored()?.lock ?? null,
  owner: () => readStored()?.owner ?? null,
  resuming: () => resuming,
  exportEncrypted: () => {
    const stored = opened?.stored ?? readStored();
    return stored ? backupText(stored) : null;
  },
  importEncrypted: (backup, passphrase) =>
    guard(async () => {
      const stored = parseBackup(backup);
      if (stored.lock === "wallet") throw new PrivacyError("This backup is locked by a wallet. Import it with that wallet connected.", "WRONG_LOCK");
      setOpened(await restoreDesk(stored, { kind: "passphrase", passphrase }));
      return stored.address;
    }),
  exportSecretKey: () => (opened ? secretText(opened.seed) : null),
  forget: () => {
    const address = readStored()?.address;
    setOpened(null);
    forgetStored();
    if (address) window.localStorage.removeItem(ringKey(address));
  },
  retire: () => {
    // Kept, still encrypted, so an old wallet can always be opened again from this browser's storage.
    const stored = readStored();
    if (stored) {
      try {
        const list = JSON.parse(window.localStorage.getItem(RETIRED_KEY) ?? "[]") as unknown[];
        window.localStorage.setItem(RETIRED_KEY, JSON.stringify([...list, { ...stored, retiredAt: Date.now() }].slice(-20)));
      } catch {
        // storage full or damaged: refuse rather than lose the key
        throw new PrivacyError("This browser could not keep a copy of the old wallet. Save a backup, then remove it instead.", "RETIRE_FAILED");
      }
    }
    setOpened(null);
    forgetStored();
  },
  subscribe: (listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

/** Restores a wallet-locked backup with that wallet. */
export const importWalletBackup = (backup: string, main: MainWalletSigner) =>
  guard(async () => {
    const stored = parseBackup(backup);
    setOpened(await restoreDesk(stored, walletLock(main)));
    return stored.address;
  });

/** The unlocked desk's keypair, for the Privacy Cash backend in ./cash. Not exported from the module's index. */
export const deskKeypair = (): Keypair | null => opened?.keypair ?? null;

/** The unlocked desk, for the Rings moves in ./engine. */
export const openedDesk = (): Opened | null => opened;

/** Tells every subscriber that balances or the desk changed. */
export const deskChanged = () => changed();

/** Where the Rings backend keeps the desk's encrypted notes; removed with the desk. */
export const ringKey = (address: string) => `tinted.ring.v1.${address}`;

export function needDesk(): Opened {
  if (!opened) throw new PrivacyError(readStored() ? "Unlock the desk wallet first." : "Create the desk wallet first.", "DESK_LOCKED");
  return opened;
}

export function needStored(): StoredDesk {
  const stored = opened?.stored ?? readStored();
  if (!stored) throw new PrivacyError("Create the desk wallet first.", "NO_DESK");
  return stored;
}
