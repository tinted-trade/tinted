"use client";

/**
 * DEVELOPMENT ONLY. A stand-in main wallet for clicking through the money flow on localhost without an extension.
 * It is registered only when NODE_ENV is "development" and the page was opened once with ?devwallet=key or
 * ?devwallet=watch:<address> (?devwallet=off removes it).
 *
 *   key            a throwaway keypair kept in this browser: it signs messages (so "Get started" and unlocking work)
 *                  and holds nothing.
 *   watch:<addr>   watch-only: balances come from that public address, so the deposit is proven and simulated on
 *                  mainnet up to the approval. It cannot sign messages.
 *
 * It never signs a transaction. Every approval request is shown in a small dev panel and stays pending until it is
 * declined there, which is exactly the "waiting for your wallet" state the UI needs to show.
 */
import { BaseMessageSignerWalletAdapter, WalletNotConnectedError, WalletReadyState, type WalletName } from "@solana/wallet-adapter-base";
import { Keypair, PublicKey, type Transaction, type TransactionVersion, type VersionedTransaction } from "@solana/web3.js";
import { createKeyPairFromPrivateKeyBytes, signBytes } from "@solana/kit";
import { create } from "zustand";

const MODE_KEY = "tinted.devwallet";
const SEED_KEY = "tinted.devwallet.seed";

export const devWalletEnabled = () => process.env.NODE_ENV === "development" && typeof window !== "undefined";

/** Reads ?devwallet= once and keeps it in localStorage. */
export function devWalletMode(): string | null {
  if (!devWalletEnabled()) return null;
  const q = new URLSearchParams(window.location.search).get("devwallet");
  if (q === "off") localStorage.removeItem(MODE_KEY);
  else if (q) localStorage.setItem(MODE_KEY, q);
  return localStorage.getItem(MODE_KEY);
}

interface Pending {
  what: string;
  count: number;
  decline(): void;
}

export const useDevWalletPrompt = create<{ pending: Pending | null }>(() => ({ pending: null }));

function ask<T>(what: string, count: number): Promise<T> {
  return new Promise<T>((_resolve, reject) => {
    useDevWalletPrompt.setState({
      pending: {
        what,
        count,
        decline: () => {
          useDevWalletPrompt.setState({ pending: null });
          reject(new Error("User rejected the request."));
        },
      },
    });
  });
}

const ICON =
  "data:image/svg+xml;base64," +
  (typeof btoa === "function"
    ? btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#191917"/><path d="M4 12 L8 4 L12 12" stroke="#ee5b2b" stroke-width="1.5" fill="none"/></svg>')
    : "");

export class DevWalletAdapter extends BaseMessageSignerWalletAdapter {
  name = "Dev wallet" as WalletName<"Dev wallet">;
  url = "http://localhost:3330";
  icon = ICON;
  readyState = WalletReadyState.Installed;
  supportedTransactionVersions: ReadonlySet<TransactionVersion> = new Set(["legacy", 0] as TransactionVersion[]);
  private key: PublicKey | null = null;
  private seed: Uint8Array | null = null;
  private _connecting = false;

  constructor(private readonly mode: string) {
    super();
  }

  get publicKey() {
    return this.key;
  }
  get connecting() {
    return this._connecting;
  }

  async connect(): Promise<void> {
    this._connecting = true;
    // Like a real extension, answer on a later tick: the provider attaches its listeners in an effect.
    await new Promise((r) => setTimeout(r, 50));
    try {
      if (this.mode.startsWith("watch:")) {
        this.key = new PublicKey(this.mode.slice(6));
      } else {
        let hex = localStorage.getItem(SEED_KEY);
        if (!hex || hex.length !== 64) {
          hex = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
          localStorage.setItem(SEED_KEY, hex);
        }
        this.seed = Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16));
        this.key = Keypair.fromSeed(this.seed).publicKey;
      }
      this.emit("connect", this.key);
    } finally {
      this._connecting = false;
    }
  }

  async disconnect(): Promise<void> {
    this.key = null;
    this.seed = null;
    this.emit("disconnect");
  }

  async signMessage(message: Uint8Array): Promise<Uint8Array> {
    if (!this.key) throw new WalletNotConnectedError();
    if (!this.seed) throw new Error("A watch-only dev wallet cannot sign messages. Use a passphrase under More options.");
    const pair = await createKeyPairFromPrivateKeyBytes(this.seed);
    return new Uint8Array(await signBytes(pair.privateKey, message));
  }

  signTransaction<T extends Transaction | VersionedTransaction>(): Promise<T> {
    if (!this.key) return Promise.reject(new WalletNotConnectedError());
    return ask<T>("transaction", 1);
  }

  signAllTransactions<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]> {
    if (!this.key) return Promise.reject(new WalletNotConnectedError());
    return ask<T[]>("transactions", txs.length);
  }
}
