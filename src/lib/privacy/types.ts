/**
 * Contract between the terminal UI and the privacy module.
 *
 * The UI (src/app, src/components, src/lib/perps) only imports from
 * "@/lib/privacy", which must export `privacy: PrivacyModule` (see the bottom
 * of this file). Everything in this file is types only, so either side can
 * build against it before the other is finished.
 *
 * Flow:
 *   main wallet --shield--> Privacy Ring --withdrawToDesk--> desk wallet
 *   desk wallet trades on Phoenix / Jupiter
 *   desk wallet --returnToMain--> Privacy Ring --> main wallet
 *
 * Amounts are plain numbers in UI units (1.5 = 1.5 USDC), never atoms.
 * All functions that move funds must build, sign with the given signer and
 * send. The UI only calls them after the user pressed a button.
 */
import type {
  Connection,
  PublicKey,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";

export type AnyTransaction = Transaction | VersionedTransaction;

/** The connected browser wallet (Phantom, Solflare, Backpack) via wallet-adapter. */
export interface MainWalletSigner {
  publicKey: PublicKey;
  signTransaction<T extends AnyTransaction>(tx: T): Promise<T>;
  signAllTransactions?<T extends AnyTransaction>(txs: T[]): Promise<T[]>;
  signMessage?(message: Uint8Array): Promise<Uint8Array>;
}

/** The desk wallet while unlocked. The secret key never leaves the module. */
export interface DeskSigner {
  publicKey: PublicKey;
  signTransaction<T extends AnyTransaction>(tx: T): Promise<T>;
  signAllTransactions<T extends AnyTransaction>(txs: T[]): Promise<T[]>;
}

/** none: never created in this browser. locked: stored encrypted. unlocked: signer available. */
export type DeskWalletState = "none" | "locked" | "unlocked";

export interface DeskWalletApi {
  state(): DeskWalletState;
  /** Base58 address. Known while locked too (stored next to the ciphertext). Null when state is "none". */
  address(): string | null;
  /** Creates a fresh keypair, encrypts it with the passphrase, stores it, leaves it unlocked. Returns the address. */
  create(passphrase: string): Promise<string>;
  unlock(passphrase: string): Promise<void>;
  lock(): void;
  /** Non-null only while unlocked. */
  signer(): DeskSigner | null;
  /** Encrypted backup string the user can save and later import. */
  exportEncrypted(): string | null;
  importEncrypted(backup: string, passphrase: string): Promise<string>;
  /** Removes the stored key from this browser. The UI asks the user first. */
  forget(): void;
  /** Called on every state change (create, unlock, lock, forget). Returns an unsubscribe. */
  subscribe(listener: () => void): () => void;

  /*
   * Optional extras (implemented by the privacy module; the UI may ignore them).
   */
  /**
   * Like `create`, but the key is locked by the main wallet instead of a passphrase: the wallet signs a fixed
   * Tinted message and the encryption key is derived from that signature. Needs `main.signMessage`.
   */
  createWithWallet?(main: MainWalletSigner): Promise<string>;
  /** Unlocks a desk created with `createWithWallet`. The same wallet signs the same message again. */
  unlockWithWallet?(main: MainWalletSigner): Promise<void>;
  /** How the stored desk is locked, or null when there is none. */
  lockKind?(): "passphrase" | "wallet" | null;
  /** The 64-byte secret key in base58 (Phantom's import format). Only while unlocked; show after a warning. */
  exportSecretKey?(): string | null;
  /** The main wallet that locks a wallet-locked desk, or null. */
  owner?(): string | null;
  /** True for the moment after a reload while the desk is reopened from this tab's session. */
  resuming?(): boolean;
}

export interface PrivacyBalances {
  /** USDC in the main wallet. */
  mainUsdc: number | null;
  /**
   * Shielded USDC in the ring, held in the desk's private balance (the main wallet deposits straight into it).
   * Null until the desk is unlocked and the ring has been read.
   */
  shieldedUsdc: number | null;
  /** USDC in the desk wallet (not counting funds deposited into Phoenix). */
  deskUsdc: number | null;
  /** SOL in the desk wallet, needed for fees. */
  deskSol: number | null;
  /** Optional extras. */
  mainSol?: number | null;
  /** Shielded SOL in the desk's private balance (the fee float shielded alongside USDC). */
  shieldedSol?: number | null;
}

export type PrivacyStepStatus = "pending" | "active" | "done" | "error";

export interface PrivacyStep {
  label: string;
  status: PrivacyStepStatus;
  signature?: string;
  error?: string;
}

export interface PrivacyActionParams {
  connection: Connection;
  main: MainWalletSigner;
  amountUsdc: number;
  /** Progress for the UI: called with the full step list on every change. */
  onSteps?: (steps: PrivacyStep[]) => void;
  /**
   * Optional. SOL to move alongside the USDC, for the desk's network fees. Left out, `shield` adds a small float
   * when the desk is low on SOL and `withdrawToDesk` brings the shielded SOL out with the USDC.
   */
  amountSol?: number;
}

export interface PrivacyActionResult {
  signatures: string[];
}

export interface PrivacyModule {
  desk: DeskWalletApi;
  /** Short note on fees, shown under the shield controls. Plain words, no invented numbers. */
  feeNote?: string;
  getBalances(params: {
    connection: Connection;
    main: PublicKey | null;
  }): Promise<PrivacyBalances>;
  /** main wallet USDC -> ring. Signed by the main wallet. */
  shield(params: PrivacyActionParams): Promise<PrivacyActionResult>;
  /**
   * ring -> desk wallet. Authorised by the desk's own ring key. The desk pays the fee when it holds SOL, otherwise
   * the main wallet is asked to approve and pay it. Needs the desk unlocked.
   */
  withdrawToDesk(params: PrivacyActionParams): Promise<PrivacyActionResult>;
  /** desk wallet USDC -> ring -> main wallet. Needs the desk unlocked. */
  returnToMain(params: PrivacyActionParams): Promise<PrivacyActionResult>;
  /**
   * Optional. Whether the server can reach Privacy Rings: shield needs only an RPC, withdrawals and private
   * balances need the Helius key. `reason` is a sentence for the person when something is missing.
   */
  status?(): Promise<{ shield: boolean; withdraw: boolean; sponsor: boolean; reason: string | null }>;

  /*
   * Optional extras for telling the person the truth (both backends may leave them out; the UI may ignore them).
   */
  /** Which backend runs the moves. */
  backend?: PrivacyBackend;
  /** What the backend hides and what it does not, how to use it well, and the numbers behind it. */
  terms?(): Promise<PrivacyTerms>;
  /** Fee, what arrives, the minimum, and privacy warnings for one move of this size, made now. Reads only. */
  quote?(params: { move: PrivacyMove; amountUsdc: number; amountSol?: number }): Promise<PrivacyQuote>;
  /**
   * desk wallet USDC -> its private balance, without withdrawing. Lets the person wait before `returnToMain`, so the
   * two halves of the return are not paired up by timing. Needs the desk unlocked.
   */
  depositFromDesk?(params: PrivacyActionParams): Promise<PrivacyActionResult>;
}

export type PrivacyBackend = "cash" | "rings";

export type PrivacyMove = "shield" | "withdrawToDesk" | "returnToMain" | "depositFromDesk";

export interface PrivacyTerms {
  backend: PrivacyBackend;
  /** What someone reading the chain cannot link. Plain sentences. */
  hides: string[];
  /** What stays visible or linkable, and to whom. Plain sentences. */
  reveals: string[];
  /** How to get more privacy out of it. Plain sentences. */
  advice: string[];
  /** Fee rates (0.0035 = 0.35%) and flat parts in token units. Null when they could not be read. */
  fees: { depositRate: number; withdrawRate: number; withdrawFlatUsdc: number; withdrawFlatSol: number } | null;
  /** The least that can arrive in one withdrawal, in token units. */
  minimums: { usdc: number; sol: number } | null;
  /** The most one deposit can carry, in token units, when known. */
  depositLimits: { usdc: number | null; sol: number | null } | null;
  /** Notes in each shielded pool so far, two per transaction: a rough size of the crowd a deposit hides in. */
  poolNotes: { usdc: number | null; sol: number | null } | null;
}

export interface PrivacyQuoteLeg {
  /** Leaves the source, in token units. */
  amountIn: number;
  fee: number;
  /** Arrives, in token units. */
  amountOut: number;
}

export interface PrivacyQuote extends PrivacyQuoteLeg {
  /** The least `amountIn` this move takes, in USDC. */
  minimum: number;
  /** False when this amount cannot go; `reason` says why. */
  ok: boolean;
  reason: string | null;
  /** SOL that moves alongside for the desk's fees, when the move adds it. */
  sol: PrivacyQuoteLeg | null;
  /** Privacy hints for this amount and this moment. Plain sentences, empty when there is nothing to add. */
  warnings: string[];
}

/*
 * src/lib/privacy/index.ts must export:
 *
 *   export const privacy: PrivacyModule;
 *   export * from "./types";
 */
