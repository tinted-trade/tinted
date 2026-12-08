/**
 * The privacy desk in the browser: the desk wallet's key, its private Rings balance, and the three moves.
 *
 *   shield          main wallet -> the desk's private balance: one deposit, one approval. Needs only an RPC.
 *   withdrawToDesk  the desk's private balance -> the desk wallet. The desk signs as owner. It pays the fee itself
 *                   when it holds SOL; otherwise the main wallet pays (one approval), or the server's sponsor.
 *   returnToMain    the desk wallet -> its private balance -> the main wallet, paid the same way.
 *
 * What Privacy Rings hides and what it does not (SDK 0.9.0-alpha, checked against the instruction data it builds):
 * amounts and balances inside the ring are encrypted, but every deposit carries the recipient's public key as its
 * view tag, and every spend carries the owner's key as the tag of its change outputs. So the chain still shows which
 * wallet funded which desk. Copy must not claim the desk cannot be linked to the main wallet.
 *
 * Withdrawals and private balances need the indexer and the prover, which need the Helius key on the server.
 */
"use client";

import { PublicKey, VersionedTransaction, type Connection, type Keypair } from "@solana/web3.js";
import { address, createKeyPairFromPrivateKeyBytes, getBase58Decoder, getTransactionDecoder, partiallySignTransaction, type Address, type Signature, type Transaction } from "@solana/kit";
import {
  buildDepositTransaction,
  buildWithdrawalTransaction,
  getPrivateTokenBalances,
  loadPersistedWallet,
  syncPersistedWallet,
  Wallet,
  walletSnapshotCipher,
  type LocalKeys,
  type ShieldedKeypair,
} from "@heliuslabs/spr";
import { SignedTeePolicy } from "@heliuslabs/spr/client";
import { numberToUnits, unitsToNumber } from "./amount";
import {
  asLegacy,
  base64,
  depositInstructions,
  DEPOSIT_UNITS,
  deskIdentity,
  deskKeys,
  holding,
  legacyWire,
  lookupOf,
  makeClient,
  PrivacyError,
  programsOf,
  readable,
  settled,
  shieldedAddressFrom,
  SOL,
  USDC,
  WIRE_LIMIT,
  wireOf,
  type Client,
  type Terms,
} from "./rings";
import { backupText, createDesk, forgetStored, openDesk, openWithSeed, parseBackup, readStored, restoreDesk, secretText, shieldedBytes, VaultError, wipeKeypair, type Lock, type Opened, type StoredDesk } from "./vault";
import { clearSession, hasSession, loadSession, saveSession } from "./session";
import type {
  AnyTransaction,
  DeskSigner,
  DeskWalletApi,
  DeskWalletState,
  MainWalletSigner,
  PrivacyActionParams,
  PrivacyActionResult,
  PrivacyBalances,
  PrivacyModule,
  PrivacyStep,
} from "./types";

/** The fee the SDK's version 1 transactions bid, in lamports for the whole transaction. */
const PRIORITY_LAMPORTS = 60_000n;
/** Below this the desk is treated as having no SOL for fees. */
const LOW_SOL = 10_000_000n;
/** What `shield` adds for the desk's fees when the desk is low on SOL and no amount was given. */
const SOL_FLOAT = 20_000_000n;
/** What the desk must hold to pay a withdrawal's fee itself, and more when its USDC account has to be opened. */
const SELF_PAY = 200_000n;
const SELF_PAY_WITH_ACCOUNT = 2_400_000n;
/** What the main wallet keeps for its own fees when it shields SOL. */
const MAIN_SOL_RESERVE = 5_000_000n;
const CONFIRM_MS = 75_000;
const SYNC_EVERY_MS = 20_000;

/* ------------------------------------------------------------------------------------------------------------ */
/* Server endpoints                                                                                               */
/* ------------------------------------------------------------------------------------------------------------ */

const base = () => `${window.location.origin}/api/privacy`;

let clientMade: Promise<Client> | null = null;

/** One client for the session. Every call goes through this site's relays, so no key reaches the browser. */
function client(): Promise<Client> {
  if (!clientMade) {
    clientMade = makeClient({
      solanaRpcUrl: `${base()}/rpc`,
      indexerUrl: `${base()}/spr`,
      proverUrl: `${base()}/spr`,
      proverTee: SignedTeePolicy.forNetwork("mainnet"),
      priorityFeeLamports: PRIORITY_LAMPORTS,
    });
    clientMade.catch(() => (clientMade = null));
  }
  return clientMade.catch((e: unknown) => {
    throw readable(e, "SETUP_FAILED");
  });
}

let terms: { at: number; value: Terms } | null = null;

/** The going bid and the lookup table, read through the server and kept for a few seconds. */
async function goingTerms(): Promise<Terms> {
  if (terms && Date.now() - terms.at < 10_000) return terms.value;
  try {
    const body = (await fetch(`${base()}/terms`, { cache: "no-store" }).then((r) => r.json())) as { price?: unknown; table?: unknown };
    const value = { price: typeof body.price === "number" && body.price >= 0 ? body.price : 100_000, lookup: lookupOf(body.table) };
    terms = { at: Date.now(), value };
    return value;
  } catch {
    return { price: 100_000, lookup: null };
  }
}

type Status = { shield: boolean; withdraw: boolean; sponsor: boolean; sponsorAddress: string | null; reason: string | null };

let status: { at: number; value: Promise<Status> } | null = null;

function serverStatus(): Promise<Status> {
  if (status && Date.now() - status.at < 30_000) return status.value;
  const value = fetch(`${base()}/status`, { cache: "no-store" })
    .then((r) => r.json() as Promise<Status>)
    .catch(() => ({ shield: false, withdraw: false, sponsor: false, sponsorAddress: null, reason: "The server could not be reached." }));
  status = { at: Date.now(), value };
  return value;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* The desk wallet                                                                                                */
/* ------------------------------------------------------------------------------------------------------------ */

type Ring = { identity: ShieldedKeypair; keys: LocalKeys; wallet: Wallet; syncedAt: number; owner: string };

let opened: Opened | null = null;
let ring: Promise<Ring> | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

function setOpened(next: Opened | null, fromSession = false) {
  if (opened && opened !== next) wipe(opened);
  opened = next;
  ring = null;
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

function needDesk(): Opened {
  if (!opened) throw new PrivacyError(readStored() ? "Unlock the desk wallet first." : "Create the desk wallet first.", "DESK_LOCKED");
  return opened;
}

function needStored(): StoredDesk {
  const stored = opened?.stored ?? readStored();
  if (!stored) throw new PrivacyError("Create the desk wallet first.", "NO_DESK");
  return stored;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* The desk's private balance                                                                                     */
/* ------------------------------------------------------------------------------------------------------------ */

const ringKey = (address: string) => `tinted.ring.v1.${address}`;

function storeFor(address: string) {
  return {
    load: async () => window.localStorage.getItem(ringKey(address)) ?? undefined,
    save: async (snapshot: string) => window.localStorage.setItem(ringKey(address), snapshot),
  };
}

/** The unlocked desk's ring keys and notes, restored from this browser when it has them. */
function openRing(): Promise<Ring> {
  const desk = needDesk();
  if (!ring) {
    ring = (async () => {
      const c = await client();
      const identity = await deskIdentity(desk.seed);
      const keys = deskKeys(identity, c);
      const store = storeFor(desk.stored.address);
      const cipher = walletSnapshotCipher(identity);
      const wallet = (await loadPersistedWallet({ store, cipher }).catch(() => undefined)) ?? new Wallet({ identity: identity.shieldedAddress() });
      return { identity, keys, wallet, syncedAt: 0, owner: desk.stored.address };
    })();
    ring.catch(() => (ring = null));
  }
  return ring.catch((e: unknown) => {
    throw readable(e, "RING_OPEN");
  });
}

/** Reads the private balance again. With `slot`, waits until the indexer has seen it, retrying while it catches up. */
async function syncRing(r: Ring, slot?: bigint): Promise<void> {
  const c = await client();
  const cipher = walletSnapshotCipher(r.identity);
  for (let attempt = 0; ; attempt++) {
    try {
      await syncPersistedWallet({ client: c, wallet: r.wallet, keys: r.keys, store: storeFor(r.owner), cipher, ...(slot === undefined ? {} : { config: { requireSlot: slot } }) });
      r.syncedAt = Date.now();
      return;
    } catch (e) {
      if (slot === undefined || attempt === 3) throw readable(e, "SYNC_FAILED");
      await pause(1_500);
    }
  }
}

function shieldedOf(r: Ring, mint: string): bigint {
  return getPrivateTokenBalances(r.wallet).find((held) => String(held.mint) === mint)?.amount ?? 0n;
}

/** Frees the notes a built transaction was holding, when that transaction will never be sent. */
function release(wallet: Wallet): void {
  try {
    for (const held of wallet._activeReservations(BigInt(Date.now()))) wallet._releaseReservation(held.id);
  } catch {
    // They free themselves after two minutes.
  }
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Sending                                                                                                        */
/* ------------------------------------------------------------------------------------------------------------ */

type Sent = { signature: string; slot: bigint };

/** Runs a transaction against the chain first, so one that would fail never reaches a wallet. */
async function dryRun(c: Client, wire: Uint8Array): Promise<void> {
  const dry = await c.solanaRpc
    .simulateTransaction(base64(wire), { encoding: "base64", commitment: "confirmed", sigVerify: false, replaceRecentBlockhash: false })
    .send()
    .catch((e: unknown) => {
      console.warn("[privacy] dry run skipped", e);
      return null;
    });
  if (!dry?.value.err) return;
  const logs = (dry.value.logs ?? []).join("\n");
  const why = JSON.stringify(dry.value.err, (_, v) => (typeof v === "bigint" ? v.toString() : v));
  console.error("[privacy] dry run refused", why, logs);
  const broke = /insufficient lamports|insufficient funds/i.test(logs) || /AccountNotFound|InsufficientFunds/.test(why);
  throw new PrivacyError(broke ? "Not enough SOL for this and the network fee." : "The network would not accept this transaction, so nothing was sent.", broke ? "NO_SOL" : `SIMULATION_FAILED:${why.slice(0, 80)}`);
}

/** Sends signed bytes and waits until Solana confirms them. */
async function land(c: Client, signed: Uint8Array, resend: boolean): Promise<Sent> {
  const signature = getBase58Decoder().decode(signed.subarray(1, 65));
  const push = () => c.solanaRpc.sendTransaction(base64(signed), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  if (resend) {
    try {
      await push();
    } catch (e) {
      throw readable(e, "SEND_FAILED");
    }
  }
  return confirm(c, signature, resend ? push : null);
}

async function confirm(c: Client, signature: string, push: (() => Promise<unknown>) | null): Promise<Sent> {
  const started = Date.now();
  let pushed = started;
  while (Date.now() - started < CONFIRM_MS) {
    await pause(800);
    const found = await c.solanaRpc
      .getSignatureStatuses([signature as Signature])
      .send()
      .then((answer) => answer.value[0])
      .catch(() => null);
    if (found?.err) throw new PrivacyError("Solana rejected the transaction. Nothing moved.", "TRANSACTION_FAILED", signature);
    if (found && (found.confirmationStatus === "confirmed" || found.confirmationStatus === "finalized")) return { signature, slot: found.slot };
    if (push && Date.now() - pushed > 5_000) {
      pushed = Date.now();
      void push().catch(() => undefined);
    }
  }
  throw new PrivacyError("Sent, but Solana has not confirmed it yet. Check the transaction before you try again.", "CONFIRM_TIMEOUT", signature);
}

/** A version 0 transaction the main wallet signs in its own window, co-signed first by the desk when it is a signer. */
async function sendWithMain(c: Client, main: MainWalletSigner, wire: Uint8Array, desk?: Opened): Promise<Sent> {
  await dryRun(c, wire);
  if (desk && programsOf(wire).signers.includes(desk.stored.address)) {
    const key = await createKeyPairFromPrivateKeyBytes(desk.seed);
    wire = wireOf(await partiallySignTransaction([key], getTransactionDecoder().decode(wire)));
  }
  let signed: Uint8Array;
  try {
    signed = (await main.signTransaction(VersionedTransaction.deserialize(wire))).serialize();
  } catch (e) {
    throw readable(e, "WALLET_FAILED");
  }
  return land(c, signed, true);
}

/** A version 1 transaction the desk signs. With a sponsor as fee payer the server adds its signature and sends it. */
async function sendWithDesk(c: Client, desk: Opened, tx: Transaction): Promise<Sent> {
  const needs = programsOf(wireOf(tx));
  let signed = tx;
  if (needs.signers.includes(desk.stored.address)) {
    const key = await createKeyPairFromPrivateKeyBytes(desk.seed);
    signed = await partiallySignTransaction([key], tx);
  }
  const wire = wireOf(signed);
  if (needs.feePayer === desk.stored.address) {
    await dryRun(c, wire);
    return land(c, wire, true);
  }
  // Someone else pays: the server's sponsor wallet, which checks, signs and sends it.
  const res = await fetch(`${base()}/sponsor`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ transaction: base64(wire) }) });
  const body = (await res.json().catch(() => ({}))) as { signature?: string; error?: string };
  if (!res.ok || !body.signature) throw new PrivacyError(body.error ?? "The fee sponsor did not accept this transaction. Nothing was sent.", "SPONSOR_REFUSED");
  return confirm(c, body.signature, null);
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Progress                                                                                                       */
/* ------------------------------------------------------------------------------------------------------------ */

class Steps {
  readonly list: PrivacyStep[];
  constructor(
    labels: string[],
    private readonly report?: (steps: PrivacyStep[]) => void,
  ) {
    this.list = labels.map((label) => ({ label, status: "pending" }));
    this.emit();
  }
  private emit() {
    this.report?.(this.list.map((s) => ({ ...s })));
  }
  async run<T extends Sent | void>(i: number, work: () => Promise<T>): Promise<T> {
    const step = this.list[i]!;
    step.status = "active";
    this.emit();
    try {
      const out = await work();
      step.status = "done";
      if (out && "signature" in out) step.signature = out.signature;
      this.emit();
      return out;
    } catch (e) {
      const known = readable(e, step.label);
      step.status = "error";
      step.error = known.message;
      if (known.signature) step.signature = known.signature;
      this.emit();
      throw known;
    }
  }
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Balances                                                                                                       */
/* ------------------------------------------------------------------------------------------------------------ */

async function publicUnits(connection: Connection, owner: PublicKey, mint: string): Promise<bigint | null> {
  try {
    if (mint === SOL) return BigInt(await connection.getBalance(owner, "confirmed"));
    const found = await connection.getParsedTokenAccountsByOwner(owner, { mint: new PublicKey(mint) }, "confirmed");
    return found.value.reduce((sum, { account }) => sum + BigInt((account.data as { parsed: { info: { tokenAmount: { amount: string } } } }).parsed.info.tokenAmount.amount), 0n);
  } catch {
    return null;
  }
}

const usdcNumber = (units: bigint | null) => (units === null ? null : unitsToNumber(units, 6));
const solNumber = (units: bigint | null) => (units === null ? null : unitsToNumber(units, 9));

async function getBalances({ connection, main }: { connection: Connection; main: PublicKey | null }): Promise<PrivacyBalances> {
  const stored = opened?.stored ?? readStored();
  const deskAt = stored ? new PublicKey(stored.address) : null;
  const shielded = (async () => {
    if (!opened) return { usdc: null, sol: null };
    try {
      const r = await openRing();
      if (Date.now() - r.syncedAt > SYNC_EVERY_MS) await syncRing(r);
      return { usdc: shieldedOf(r, USDC), sol: shieldedOf(r, SOL) };
    } catch (e) {
      console.warn("[privacy] private balance unread", e);
      return { usdc: null, sol: null };
    }
  })();
  const [mainUsdc, mainSol, deskUsdc, deskSol, ringed] = await Promise.all([
    main ? publicUnits(connection, main, USDC) : null,
    main ? publicUnits(connection, main, SOL) : null,
    deskAt ? publicUnits(connection, deskAt, USDC) : null,
    deskAt ? publicUnits(connection, deskAt, SOL) : null,
    shielded,
  ]);
  return {
    mainUsdc: usdcNumber(mainUsdc),
    mainSol: solNumber(mainSol),
    shieldedUsdc: usdcNumber(ringed.usdc),
    shieldedSol: solNumber(ringed.sol),
    deskUsdc: usdcNumber(deskUsdc),
    deskSol: solNumber(deskSol),
  };
}

/* ------------------------------------------------------------------------------------------------------------ */
/* The moves                                                                                                      */
/* ------------------------------------------------------------------------------------------------------------ */

async function shield({ connection, main, amountUsdc, amountSol, onSteps }: PrivacyActionParams): Promise<PrivacyActionResult> {
  const stored = needStored();
  const owner = main.publicKey;
  const usdc = numberToUnits(amountUsdc, 6);
  let sol = amountSol === undefined ? 0n : numberToUnits(amountSol, 9);
  if (amountSol === undefined) {
    // The desk pays its own fees once it trades. While it is low on SOL, a small float goes in with the USDC.
    const deskSol = await publicUnits(connection, new PublicKey(stored.address), SOL);
    let ringSol: bigint | null = null;
    if (opened) ringSol = await openRing().then((r) => shieldedOf(r, SOL)).catch(() => null);
    if (deskSol !== null && deskSol < LOW_SOL && (ringSol ?? 0n) < SOL_FLOAT) sol = SOL_FLOAT;
  }
  if (usdc <= 0n && sol <= 0n) throw new PrivacyError("Enter an amount.", "NO_AMOUNT");
  const mainSol = await publicUnits(connection, owner, SOL);
  if (mainSol !== null && mainSol < sol + MAIN_SOL_RESERVE) throw new PrivacyError("Not enough SOL in your wallet for this and the network fee.", "NO_SOL");

  const steps = new Steps(["Build the deposit", "Approve in your wallet", "Confirm on Solana"], onSteps);
  const c = await client();
  const payer = address(owner.toBase58()) as Address;
  let wire: Uint8Array = new Uint8Array();
  await steps.run(0, async () => {
    const recipient = await shieldedAddressFrom(shieldedBytes(stored));
    const legs = [...(usdc > 0n ? [{ mint: USDC, units: usdc }] : []), ...(sol > 0n ? [{ mint: SOL, units: sol }] : [])];
    const instructions = await depositInstructions(c, payer, recipient, legs);
    wire = await legacyWire(c, payer, instructions, DEPOSIT_UNITS * legs.length, await goingTerms());
    if (wire.length > WIRE_LIMIT) throw new PrivacyError("This deposit is too large for one transaction. Shield USDC and SOL separately.", "TOO_LARGE");
    await dryRun(c, wire);
  });
  let signed: Uint8Array = new Uint8Array();
  await steps.run(1, async () => {
    try {
      signed = (await main.signTransaction(VersionedTransaction.deserialize(wire))).serialize();
    } catch (e) {
      throw readable(e, "WALLET_FAILED");
    }
  });
  const sent = await steps.run(2, () => land(c, signed, true));
  if (opened && opened.stored.address === stored.address) {
    void openRing()
      .then((r) => syncRing(r, sent.slot))
      .then(changed)
      .catch(() => undefined);
  }
  return { signatures: [sent.signature] };
}

/**
 * One withdrawal from the desk's private balance. Whoever can pays its fee: the desk itself when it holds enough SOL
 * (no approval at all), else the main wallet (one approval, the desk co-signs as owner), else the server's sponsor.
 */
async function withdrawal(c: Client, r: Ring, desk: Opened, main: MainWalletSigner | null, leg: { mint: string; units: bigint; to: Address; deskSol: bigint; needed: bigint }): Promise<Sent> {
  const me = address(desk.stored.address);
  const build = async (feePayer: Address) =>
    buildWithdrawalTransaction({ client: c, wallet: r.wallet, keys: r.keys, feePayer, recipient: leg.to, ...(await settled(c, leg.mint)), amount: leg.units });
  try {
    if (leg.deskSol >= leg.needed) return await sendWithDesk(c, desk, await build(me));
    if (main) {
      const wire = await asLegacy(c, await build(address(main.publicKey.toBase58())), await goingTerms());
      if (wire.length <= WIRE_LIMIT) return await sendWithMain(c, main, wire, desk);
      release(r.wallet);
    }
    const server = await serverStatus();
    if (server.sponsor && server.sponsorAddress) return await sendWithDesk(c, desk, await build(address(server.sponsorAddress)));
    throw new PrivacyError("The desk wallet needs a little SOL for network fees. Shield some SOL with your next deposit, or send about 0.01 SOL to the desk.", "DESK_NEEDS_SOL");
  } catch (e) {
    if (!(e instanceof PrivacyError && e.signature)) release(r.wallet);
    throw readable(e, "WITHDRAW_FAILED");
  }
}

async function withdrawToDesk({ connection, main, amountUsdc, amountSol, onSteps }: PrivacyActionParams): Promise<PrivacyActionResult> {
  const desk = needDesk();
  const c = await client();
  const r = await openRing();
  await syncRing(r);
  const usdc = numberToUnits(amountUsdc, 6);
  const heldUsdc = shieldedOf(r, USDC);
  const heldSol = shieldedOf(r, SOL);
  if (usdc > heldUsdc) throw new PrivacyError("Not enough USDC in the desk's private balance for this amount.", "INSUFFICIENT_SHIELDED");
  const deskAt = desk.keypair.publicKey;
  let deskSol = (await publicUnits(connection, deskAt, SOL)) ?? 0n;
  let sol = amountSol === undefined ? (deskSol < LOW_SOL ? heldSol : 0n) : numberToUnits(amountSol, 9);
  if (sol > heldSol) sol = heldSol;
  if (usdc <= 0n && sol <= 0n) throw new PrivacyError("Enter an amount.", "NO_AMOUNT");

  const me = address(desk.stored.address);
  const labels = [...(sol > 0n ? ["Withdraw SOL for fees"] : []), ...(usdc > 0n ? ["Withdraw USDC to the desk"] : [])];
  const steps = new Steps(labels, onSteps);
  const signatures: string[] = [];
  let i = 0;
  const leg = (mint: string, units: bigint, needed: bigint) =>
    steps.run(i++, async () => {
      const sent = await withdrawal(c, r, desk, main, { mint, units, to: me, deskSol, needed });
      signatures.push(sent.signature);
      await syncRing(r, sent.slot).catch(() => undefined);
      return sent;
    });

  if (sol > 0n) {
    await leg(SOL, sol, SELF_PAY);
    deskSol = (await publicUnits(connection, deskAt, SOL)) ?? deskSol;
  }
  if (usdc > 0n) {
    const hasAccount = await holding(c, me, USDC, 0n).then(
      () => true,
      () => false,
    );
    await leg(USDC, usdc, hasAccount ? SELF_PAY : SELF_PAY_WITH_ACCOUNT);
  }
  changed();
  return { signatures };
}

async function returnToMain({ connection, main, amountUsdc, onSteps }: PrivacyActionParams): Promise<PrivacyActionResult> {
  const desk = needDesk();
  const c = await client();
  const r = await openRing();
  await syncRing(r);
  const usdc = numberToUnits(amountUsdc, 6);
  if (usdc <= 0n) throw new PrivacyError("Enter an amount.", "NO_AMOUNT");
  const held = shieldedOf(r, USDC);
  const missing = usdc > held ? usdc - held : 0n;
  const me = address(desk.stored.address);
  const owner = address(main.publicKey.toBase58());
  let deskSol = (await publicUnits(connection, desk.keypair.publicKey, SOL)) ?? 0n;
  if (missing > 0n) {
    const deskUsdc = (await publicUnits(connection, desk.keypair.publicKey, USDC)) ?? 0n;
    if (deskUsdc < missing) throw new PrivacyError("Not enough USDC on the desk for this amount. Close positions or withdraw from Phoenix first.", "INSUFFICIENT_DESK");
    if (deskSol < SELF_PAY) throw new PrivacyError("The desk wallet needs a little SOL to pay the network fee.", "DESK_NEEDS_SOL");
  }

  const labels = [...(missing > 0n ? ["Move desk USDC into its private balance"] : []), "Withdraw to your wallet"];
  const steps = new Steps(labels, onSteps);
  const signatures: string[] = [];
  let i = 0;
  if (missing > 0n) {
    await steps.run(i++, async () => {
      const tx = await buildDepositTransaction({ client: c, feePayer: me, recipient: r.identity.shieldedAddress(), asset: address(USDC), ...(await holding(c, me, USDC, missing)), amount: missing });
      const sent = await sendWithDesk(c, desk, tx);
      signatures.push(sent.signature);
      await syncRing(r, sent.slot);
      return sent;
    });
    deskSol = (await publicUnits(connection, desk.keypair.publicKey, SOL)) ?? 0n;
  }
  const sent = await steps.run(i++, () => withdrawal(c, r, desk, main, { mint: USDC, units: usdc, to: owner, deskSol, needed: SELF_PAY }));
  signatures.push(sent.signature);
  await syncRing(r, sent.slot).catch(() => undefined);
  changed();
  return { signatures };
}

async function readiness() {
  const s = await serverStatus();
  return { shield: s.shield, withdraw: s.withdraw, sponsor: s.sponsor, reason: s.reason };
}

export const privacy: PrivacyModule = {
  desk,
  feeNote: "Moving through the ring costs only Solana network fees; Tinted adds none. A small SOL float goes along so the desk can pay its own fees.",
  getBalances,
  shield,
  withdrawToDesk,
  returnToMain,
  status: readiness,
};

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
