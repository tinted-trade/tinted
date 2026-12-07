/**
 * Privacy Cash building blocks that run the same in the browser and in Node: the desk's account in the pool, the
 * relayer's terms, deposits, withdrawals and the private balance. Nothing here touches the UI or the desk vault;
 * ./engine does that. Pure terms and prices live in ./terms, which loads without the SDK.
 *
 * How Privacy Cash works (SDK `privacycash` 1.3.3, program 9fhQBbumKEFuXtMBDw8AaQyAjCorLGJQiS3skWZdQyQD):
 *
 *   - One shielded pool per token (SOL, USDC, ...), each a Poseidon Merkle tree of notes. A note is a commitment to
 *     (amount, owner key, blinding, mint); the chain stores only the commitment and the note encrypted with AES-GCM
 *     under the owner's key, so nothing on chain names the owner.
 *   - Every move is one Groth16 proof (circuit transaction2, two notes in, two out), made on the device.
 *   - Deposit: the depositor signs and pays the network fee, so the depositing wallet and the amount are public.
 *     The relayer screens the depositing wallet before it submits the transaction.
 *   - Withdraw: the relayer signs and pays, the proof pins recipient, amount and fee, and the transaction shows only
 *     nullifiers, which cannot be matched to the notes they spend. Recipient and amount are public.
 *   - The owner key: the wallet signs the fixed text "Privacy Money account sign in"; the AES key is keccak256 of
 *     that signature and the note key is derived from it. Tinted signs that text with the desk wallet's own key, so
 *     the desk owns its private balance, and importing the desk key into any wallet opens the same balance on
 *     privacycash.org.
 *
 * What stays linkable: amounts and timing (a unique amount withdrawn soon after it was deposited is easy to pair up),
 * and the relayer, which serves the Merkle proofs and note indexes the client asks for, sees which notes one client
 * spends. On chain, a withdrawal names no depositor.
 */
import { PublicKey, type Connection, type Keypair, type VersionedTransaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { WasmFactory, type LightWasm } from "@lightprotocol/hasher.rs";
import {
  deposit as depositSol,
  depositSPL,
  EncryptionService,
  getUtxos,
  getUtxosSPL,
  localstorageKey,
  setLogger,
  withdraw as withdrawSol,
  withdrawSPL,
} from "privacycash/utils";

import { CashError, FIRST_SCAN, poolSize, RELAYER, USDC, type Token } from "./terms";

export * from "./terms";

/* ------------------------------------------------------------------------------------------------------------ */
/* The desk's account in the pool                                                                                 */
/* ------------------------------------------------------------------------------------------------------------ */

export type Account = { owner: PublicKey; keys: EncryptionService };

/** The desk's Privacy Cash account: its key signs the fixed Privacy Cash text, as a wallet would on privacycash.org. */
export function accountOf(keypair: Keypair): Account {
  const keys = new EncryptionService();
  keys.deriveEncryptionKeyFromWallet(keypair);
  return { owner: keypair.publicKey, keys };
}

export function forgetAccount(account: Account): void {
  account.keys.resetEncryptionKey();
}

let hasher: Promise<LightWasm> | null = null;
export function lightWasm(): Promise<LightWasm> {
  if (!hasher) {
    hasher = WasmFactory.getInstance();
    hasher.catch(() => (hasher = null));
  }
  return hasher;
}

/** A Web Storage that keeps everything in memory, for Node. */
export function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => void map.set(k, String(v)),
  };
}

/** A Web Storage whose keys all carry a prefix, so the SDK's cache cannot collide with anything else. */
export function prefixedStorage(base: Storage, prefix: string): Storage {
  const mine = () => {
    const keys: string[] = [];
    for (let i = 0; i < base.length; i++) {
      const k = base.key(i);
      if (k?.startsWith(prefix)) keys.push(k.slice(prefix.length));
    }
    return keys;
  };
  return {
    get length() {
      return mine().length;
    },
    clear: () => mine().forEach((k) => base.removeItem(prefix + k)),
    getItem: (k) => base.getItem(prefix + k),
    key: (i) => mine()[i] ?? null,
    removeItem: (k) => base.removeItem(prefix + k),
    setItem: (k, v) => base.setItem(prefix + k, v),
  };
}

/** Where the SDK keeps how far it has scanned a pool for this owner. */
function scanKey(owner: PublicKey, token: Token): string {
  const at = token === "sol" ? owner : getAssociatedTokenAddressSync(new PublicKey(USDC), owner);
  return `fetch_offset${localstorageKey(at)}`;
}

/**
 * Sets where a pool's first scan starts, when this owner was never scanned here. The SDK otherwise reads the whole
 * pool from note zero (close to a million SOL notes). `back` is how many of the latest notes to read.
 */
export async function primeScan(storage: Storage, owner: PublicKey, token: Token, back = FIRST_SCAN, relayer = RELAYER): Promise<void> {
  const key = scanKey(owner, token);
  if (storage.getItem(key)) return;
  const size = await poolSize(token, relayer);
  storage.setItem(key, String(Math.max(0, size - back)));
}

/** Makes the next scan of a pool start from note zero. */
export function resetScan(storage: Storage, owner: PublicKey, token: Token): void {
  storage.setItem(scanKey(owner, token), "0");
}

/* ------------------------------------------------------------------------------------------------------------ */
/* One SDK call at a time                                                                                         */
/* ------------------------------------------------------------------------------------------------------------ */

/** What the SDK is doing, from its progress messages and the signing callback. */
export type Stage = "scan" | "prove" | "sign" | "relay" | "confirm";

let queue: Promise<unknown> = Promise.resolve();

/** The SDK keeps scan state and its logger in module globals, so calls never overlap. */
function serial<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}

function staged<T>(onStage: ((stage: Stage) => void) | undefined, run: () => Promise<T>): Promise<T> {
  return serial(async () => {
    setLogger((level, message) => {
      if (level === "error") console.warn("[privacy cash]", message);
      if (level !== "info" || !onStage) return;
      if (/generating zk proof/i.test(message)) onStage("prove");
      else if (/submitting transaction to relayer/i.test(message)) onStage("relay");
      else if (/waiting for transaction confirmation/i.test(message)) onStage("confirm");
    });
    try {
      return await run();
    } finally {
      setLogger(() => undefined);
    }
  });
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Balance, deposit, withdraw                                                                                     */
/* ------------------------------------------------------------------------------------------------------------ */

export type Notes = { total: bigint; notes: bigint[]; largestTwo: bigint };

const asNotes = (amounts: bigint[]): Notes => {
  const notes = amounts.filter((a) => a > 0n).sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
  return { total: notes.reduce((s, a) => s + a, 0n), notes, largestTwo: (notes[0] ?? 0n) + (notes[1] ?? 0n) };
};

/** The owner's unspent notes in one pool: downloads the encrypted notes since the last scan and opens its own. */
export function privateNotes(p: { connection: Connection; account: Account; token: Token; storage: Storage; relayer?: string }): Promise<Notes> {
  return staged(undefined, async () => {
    await primeScan(p.storage, p.account.owner, p.token, FIRST_SCAN, p.relayer);
    const common = { connection: p.connection, publicKey: p.account.owner, encryptionService: p.account.keys, storage: p.storage };
    const utxos = p.token === "sol" ? await getUtxos(common) : await getUtxosSPL({ ...common, mintAddress: USDC });
    return asNotes(utxos.map((u) => BigInt(u.amount.toString())));
  }).catch((e: unknown) => {
    throw explain(e, "BALANCE_FAILED");
  });
}

export type DepositParams = {
  connection: Connection;
  account: Account;
  /** The wallet that pays: its tokens go in, it signs, it pays the network fee. Public on chain. */
  payer: PublicKey;
  token: Token;
  units: bigint;
  storage: Storage;
  /** Base path of transaction2.wasm and .zkey: a URL path in the browser, a file path in Node. */
  circuit: string;
  sign(tx: VersionedTransaction): Promise<VersionedTransaction>;
  onStage?(stage: Stage): void;
};

/** Proves and submits a deposit into the account's private balance. Merges up to two of its notes on the way. */
export function depositInto(p: DepositParams): Promise<{ signature: string; indexed: boolean }> {
  if (p.units <= 0n) return Promise.reject(new CashError("Enter an amount.", "NO_AMOUNT"));
  return staged(p.onStage, async () => {
    p.onStage?.("scan");
    await primeScan(p.storage, p.account.owner, p.token);
    const common = {
      connection: p.connection,
      publicKey: p.account.owner,
      signer: p.payer,
      encryptionService: p.account.keys,
      storage: p.storage,
      keyBasePath: p.circuit,
      lightWasm: await lightWasm(),
      transactionSigner: async (tx: VersionedTransaction) => {
        p.onStage?.("sign");
        return p.sign(tx);
      },
    };
    const res =
      p.token === "sol"
        ? await depositSol({ ...common, amount_in_lamports: Number(p.units) })
        : await depositSPL({ ...common, mintAddress: new PublicKey(USDC), base_units: Number(p.units) });
    return { signature: res.tx, indexed: !res.indexingPending };
  }).catch((e: unknown) => {
    throw explain(e, "DEPOSIT_FAILED");
  });
}

/** One SDK deposit call with its own signer, outside the queue. */
function sdkDeposit(p: DepositParams, wasm: LightWasm, signer: (tx: VersionedTransaction) => Promise<VersionedTransaction>) {
  const common = {
    connection: p.connection,
    publicKey: p.account.owner,
    signer: p.payer,
    encryptionService: p.account.keys,
    storage: p.storage,
    keyBasePath: p.circuit,
    lightWasm: wasm,
    transactionSigner: signer,
  };
  return p.token === "sol"
    ? depositSol({ ...common, amount_in_lamports: Number(p.units) })
    : depositSPL({ ...common, mintAddress: new PublicKey(USDC), base_units: Number(p.units) });
}

export type Settled = { ok: true; signature: string; indexed: boolean } | { ok: false; error: CashError };

/**
 * Several deposits (one per token, so each proves against its own tree) behind one wallet approval. Each SDK call
 * proves its deposit and hands its transaction to the signer; the first waits there while the next one proves, and
 * when the last one arrives every transaction goes to `signAll` together. Nothing is signed when any proof fails.
 * After the approval each deposit is relayed on its own, so one can land while another fails: the result says which.
 */
export function depositTogether(
  list: DepositParams[],
  signAll: (txs: VersionedTransaction[]) => Promise<VersionedTransaction[]>,
  onStage?: (stage: Stage) => void,
): Promise<Settled[]> {
  if (!list.length || list.some((p) => p.units <= 0n)) return Promise.reject(new CashError("Enter an amount.", "NO_AMOUNT"));
  return staged(onStage, async () => {
    onStage?.("scan");
    for (const p of list) await primeScan(p.storage, p.account.owner, p.token);
    const wasm = await lightWasm();
    const txs: VersionedTransaction[] = [];
    let release!: (signed: VersionedTransaction[]) => void;
    let refuse!: (e: unknown) => void;
    const signed = new Promise<VersionedTransaction[]>((resolve, reject) => {
      release = resolve;
      refuse = reject;
    });
    signed.catch(() => undefined);
    const calls: Promise<{ tx: string; indexingPending?: boolean }>[] = [];
    const start = (i: number) => {
      const call = sdkDeposit(list[i]!, wasm, async (tx) => {
        txs[i] = tx;
        if (i + 1 < list.length) start(i + 1);
        else {
          onStage?.("sign");
          try {
            release(await signAll(txs));
          } catch (e) {
            refuse(e);
          }
        }
        return (await signed)[i]!;
      });
      // A deposit that fails before it reaches the signer stops the others from waiting for it.
      call.catch((e) => refuse(e));
      calls[i] = call;
    };
    start(0);
    try {
      await signed;
    } catch (e) {
      await Promise.allSettled(calls);
      throw e;
    }
    const out = await Promise.allSettled(calls);
    return out.map((r): Settled => (r.status === "fulfilled" ? { ok: true, signature: r.value.tx, indexed: !r.value.indexingPending } : { ok: false, error: explain(r.reason, "DEPOSIT_FAILED") }));
  }).catch((e: unknown) => {
    throw explain(e, "DEPOSIT_FAILED");
  });
}

export type WithdrawParams = {
  connection: Connection;
  account: Account;
  token: Token;
  /** What leaves the private balance, fee included. */
  gross: bigint;
  recipient: PublicKey;
  storage: Storage;
  circuit: string;
  onStage?(stage: Stage): void;
};

/** Proves a withdrawal and hands it to the relayer, which signs, pays and sends it. Nobody else signs. */
export function withdrawTo(p: WithdrawParams): Promise<{ signature: string; gross: bigint; fee: bigint; net: bigint; partial: boolean; indexed: boolean }> {
  if (p.gross <= 0n) return Promise.reject(new CashError("Enter an amount.", "NO_AMOUNT"));
  return staged(p.onStage, async () => {
    p.onStage?.("scan");
    await primeScan(p.storage, p.account.owner, p.token);
    const common = {
      connection: p.connection,
      publicKey: p.account.owner,
      encryptionService: p.account.keys,
      storage: p.storage,
      keyBasePath: p.circuit,
      lightWasm: await lightWasm(),
      recipient: p.recipient,
    };
    if (p.token === "sol") {
      const res = await withdrawSol({ ...common, amount_in_lamports: Number(p.gross) });
      const net = BigInt(res.amount_in_lamports);
      const fee = BigInt(res.fee_in_lamports);
      return { signature: res.tx, gross: net + fee, fee, net, partial: res.isPartial, indexed: !res.indexingPending };
    }
    const res = await withdrawSPL({ ...common, mintAddress: new PublicKey(USDC), base_units: Number(p.gross) });
    const net = BigInt(res.base_units);
    const fee = BigInt(res.fee_base_units);
    return { signature: res.tx, gross: net + fee, fee, net, partial: res.isPartial, indexed: !res.indexingPending };
  }).catch((e: unknown) => {
    throw explain(e, "WITHDRAW_FAILED");
  });
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Simulation and errors                                                                                          */
/* ------------------------------------------------------------------------------------------------------------ */

export type Simulated = { err: unknown; logs: string[]; units: number | null };

/** Runs a transaction against the chain without signatures. */
export async function simulate(connection: Connection, tx: VersionedTransaction): Promise<Simulated> {
  const r = await connection.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
  return { err: r.value.err, logs: r.value.logs ?? [], units: r.value.unitsConsumed ?? null };
}

/** Refuses a transaction that the chain would refuse, before any wallet sees it. */
export async function dryRun(connection: Connection, tx: VersionedTransaction): Promise<void> {
  let sim: Simulated;
  try {
    sim = await simulate(connection, tx);
  } catch (e) {
    console.warn("[privacy cash] dry run skipped", e);
    return;
  }
  if (!sim.err) return;
  const logs = sim.logs.join("\n");
  const why = JSON.stringify(sim.err);
  console.error("[privacy cash] dry run refused", why, logs);
  const broke = /insufficient lamports|insufficient funds/i.test(logs) || /InsufficientFunds|AccountNotFound/.test(why);
  throw new CashError(broke ? "Not enough SOL or USDC for this and the network fee." : "The network would not accept this transaction, so nothing was sent.", broke ? "NO_FUNDS" : `SIMULATION_FAILED:${why.slice(0, 80)}`);
}

/** Any error from the SDK, the relayer or a wallet as a CashError with a sentence a person can act on. */
export function explain(e: unknown, fallback: string): CashError {
  if (e instanceof CashError) return e;
  const err = e as { message?: unknown; code?: unknown; signature?: unknown; name?: unknown } | null;
  const message = typeof err?.message === "string" ? err.message : String(e);
  const signature = typeof err?.signature === "string" ? err.signature : undefined;
  if (err?.code === "TRANSACTION_STATUS_UNKNOWN") {
    return new CashError("Sent, but Solana has not confirmed it yet. Check the transaction and your private balance before you try again.", "STATUS_UNKNOWN", signature);
  }
  if (err?.code === "TRANSACTION_FAILED") return new CashError("Solana rejected the transaction. Nothing moved.", "TRANSACTION_FAILED", signature);
  if (/user rejected|rejected the request|declined|cancel/i.test(message)) return new CashError("You declined in your wallet. Nothing was sent.", "CANCELLED");
  if (/risk/i.test(message) || /^service rejected$/i.test(message.trim())) {
    return new CashError("Privacy Cash screened the depositing wallet and refused this deposit. Nothing was sent.", "SCREENED");
  }
  if (/TokenAccountNotFound|could not find account/i.test(message) || err?.name === "TokenAccountNotFoundError") {
    return new CashError("This wallet holds no USDC.", "NO_USDC");
  }
  if (/Insufficient balance/i.test(message)) return new CashError("Not enough in the wallet for this amount.", "INSUFFICIENT");
  if (/0\.002 SOL/.test(message)) return new CashError("The paying wallet needs at least 0.002 SOL for network fees.", "NO_SOL");
  const limit = /Don't deposit more than ([\d.]+)/.exec(message);
  if (limit) return new CashError(`Privacy Cash takes at most ${limit[1]} per deposit.`, "OVER_LIMIT");
  if (/no balance|Need at least 1 unspent UTXO/i.test(message)) return new CashError("There is nothing in the private balance yet.", "NO_PRIVATE_BALANCE");
  if (/withdraw amount too low/i.test(message)) return new CashError("This amount does not cover the withdrawal fee.", "TOO_SMALL");
  if (/Failed to fetch|NetworkError|fetch failed|Relay request failed|Merkle/i.test(message)) {
    return new CashError("Privacy Cash could not be reached. Nothing was sent.", "RELAYER_DOWN", signature);
  }
  return new CashError(message.slice(0, 200) || "Something went wrong.", fallback, signature);
}
