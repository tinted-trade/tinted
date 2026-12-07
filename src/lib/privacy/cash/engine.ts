/**
 * The privacy desk on Privacy Cash, in the browser. Loaded on first use (it carries the prover), from ./index.
 *
 *   shield           main wallet -> the desk's private balance. The main wallet signs and pays one deposit per token.
 *   withdrawToDesk   the desk's private balance -> the desk wallet. Proven here, signed and paid by the Privacy Cash
 *                    relayer, so the desk needs no SOL and nobody signs.
 *   depositFromDesk  the desk wallet -> its private balance. The desk signs and pays.
 *   returnToMain     the desk's private balance -> the main wallet, topped up from the desk wallet first when the
 *                    private balance is short.
 *
 * The private balance belongs to the desk key: the desk signs Privacy Cash's fixed text locally, and the keys that
 * open and spend its notes come from that signature. The key never leaves this module unencrypted, and the desk's
 * Privacy Cash keys are dropped when the desk locks.
 */
"use client";

import { Keypair, PublicKey, type Connection, type VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { numberToUnits, unitsToNumber } from "../amount";
import { desk } from "../engine";
import { PrivacyError } from "../rings";
import type { PrivacyActionParams, PrivacyActionResult, PrivacyBalances, PrivacyStep } from "../types";
import * as core from "./core";
import { forget, lastRead, remember } from "./local";

/** Where the prover's circuit is served from (copied into public/ by scripts/privacy-cash-circuit.mjs). */
export const CIRCUIT = "/privacy-cash/transaction2";
/** Below this the desk is treated as having no SOL for fees. */
const LOW_SOL = 10_000_000n;
/** What `shield` adds for the desk's fees when the desk is low on SOL and no amount was given. 0.006 goes to the relayer on the way out. */
const SOL_FLOAT = 30_000_000n;
/** What the main wallet keeps for its own fees on top of a deposit. */
const MAIN_SOL_RESERVE = 5_000_000n;
/** What the desk must hold to pay for its own deposit (the SDK asks for 0.002 SOL). */
const DESK_DEPOSIT_SOL = 3_000_000n;
const READ_EVERY_MS = 20_000;

/* ------------------------------------------------------------------------------------------------------------ */
/* The desk's account                                                                                             */
/* ------------------------------------------------------------------------------------------------------------ */

let held: { address: string; account: core.Account } | null = null;
let cached: { address: string; at: number; usdc: core.Notes; sol: core.Notes } | null = null;

function drop() {
  if (held) core.forgetAccount(held.account);
  held = null;
  cached = null;
}

let watching = false;
function watch() {
  if (watching) return;
  watching = true;
  desk.subscribe(() => {
    if (desk.state() === "none") {
      const address = held?.address;
      if (address) forget(address);
    }
    if (desk.state() !== "unlocked" || desk.address() !== held?.address) drop();
  });
}

const storage = () => core.prefixedStorage(window.localStorage, "tinted.cash.v1.");

/** The unlocked desk's Privacy Cash account. */
function account(): core.Account {
  watch();
  const address = desk.address();
  if (desk.state() !== "unlocked" || !address) {
    throw new PrivacyError(desk.state() === "none" ? "Create the desk wallet first." : "Unlock the desk wallet first.", "DESK_LOCKED");
  }
  if (held?.address === address) return held.account;
  const secret = desk.exportSecretKey?.();
  if (!secret) throw new PrivacyError("Unlock the desk wallet first.", "DESK_LOCKED");
  const bytes = bs58.decode(secret);
  const keypair = Keypair.fromSecretKey(bytes);
  try {
    drop();
    held = { address, account: core.accountOf(keypair) };
    return held.account;
  } finally {
    bytes.fill(0);
    keypair.secretKey.fill(0);
  }
}

const readable = (e: unknown, fallback: string): PrivacyError => {
  if (e instanceof PrivacyError) return e;
  const known = core.explain(e, fallback);
  return new PrivacyError(known.message, known.code, known.signature);
};

/** The desk's notes in both pools, read again when older than a few seconds or when `fresh`. */
async function notes(connection: Connection, fresh = false): Promise<{ usdc: core.Notes; sol: core.Notes }> {
  const a = account();
  const address = a.owner.toBase58();
  if (!fresh && cached?.address === address && Date.now() - cached.at < READ_EVERY_MS) return cached;
  const usdc = await core.privateNotes({ connection, account: a, token: "usdc", storage: storage() });
  const sol = await core.privateNotes({ connection, account: a, token: "sol", storage: storage() });
  cached = { address, at: Date.now(), usdc, sol };
  lastRead.set(address, { usdc: usdc.total, sol: sol.total, at: cached.at });
  return cached;
}

/** Makes the next balance read scan each pool again from the first note (slow; for desks used elsewhere before). */
export function rescanFromStart(): void {
  const a = account();
  core.resetScan(storage(), a.owner, "usdc");
  core.resetScan(storage(), a.owner, "sol");
  cached = null;
}

let terms: { at: number; value: core.Terms } | null = null;
async function currentTerms(connection: Connection): Promise<core.Terms> {
  if (terms && Date.now() - terms.at < 60_000) return terms.value;
  try {
    const value = await core.readTerms(connection);
    terms = { at: Date.now(), value };
    return value;
  } catch (e) {
    throw readable(e, "TERMS_FAILED");
  }
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Public balances                                                                                                */
/* ------------------------------------------------------------------------------------------------------------ */

async function publicUnits(connection: Connection, owner: PublicKey, token: core.Token): Promise<bigint | null> {
  try {
    if (token === "sol") return BigInt(await connection.getBalance(owner, "confirmed"));
    const found = await connection.getParsedTokenAccountsByOwner(owner, { mint: new PublicKey(core.USDC) }, "confirmed");
    return found.value.reduce((sum, { account }) => sum + BigInt((account.data as { parsed: { info: { tokenAmount: { amount: string } } } }).parsed.info.tokenAmount.amount), 0n);
  } catch {
    return null;
  }
}

const usdcNumber = (units: bigint | null) => (units === null ? null : unitsToNumber(units, 6));
const solNumber = (units: bigint | null) => (units === null ? null : unitsToNumber(units, 9));
const usdcText = (units: bigint) => `${unitsToNumber(units, 6).toLocaleString("en-US", { maximumFractionDigits: 6 })} USDC`;
const solText = (units: bigint) => `${unitsToNumber(units, 9).toLocaleString("en-US", { maximumFractionDigits: 9 })} SOL`;
const text = (token: core.Token, units: bigint) => (token === "usdc" ? usdcText(units) : solText(units));

export async function getBalances({ connection, main }: { connection: Connection; main: PublicKey | null }): Promise<PrivacyBalances> {
  const address = desk.address();
  const deskAt = address ? new PublicKey(address) : null;
  const shielded = (async () => {
    if (desk.state() !== "unlocked") return { usdc: null, sol: null };
    try {
      const n = await notes(connection);
      return { usdc: n.usdc.total, sol: n.sol.total };
    } catch (e) {
      console.warn("[privacy cash] private balance unread", e);
      return { usdc: null, sol: null };
    }
  })();
  const [mainUsdc, mainSol, deskUsdc, deskSol, priv] = await Promise.all([
    main ? publicUnits(connection, main, "usdc") : null,
    main ? publicUnits(connection, main, "sol") : null,
    deskAt ? publicUnits(connection, deskAt, "usdc") : null,
    deskAt ? publicUnits(connection, deskAt, "sol") : null,
    shielded,
  ]);
  return {
    mainUsdc: usdcNumber(mainUsdc),
    mainSol: solNumber(mainSol),
    shieldedUsdc: usdcNumber(priv.usdc),
    shieldedSol: solNumber(priv.sol),
    deskUsdc: usdcNumber(deskUsdc),
    deskSol: solNumber(deskSol),
  };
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
  set(i: number, status: PrivacyStep["status"], extra: Partial<PrivacyStep> = {}) {
    const step = this.list[i];
    if (!step || (step.status === status && !Object.keys(extra).length)) return;
    Object.assign(step, { status, ...extra });
    this.emit();
  }
  /** Moves the active step forward to `i`, marking the ones before it done. */
  reach(from: number, i: number) {
    for (let k = from; k < i; k++) if (this.list[k]!.status !== "done") this.set(k, "done");
    if (this.list[i]?.status === "pending") this.set(i, "active");
  }
  fail(from: number, to: number, e: PrivacyError) {
    const i = this.list.slice(from, to).findIndex((s) => s.status === "active");
    this.set(i < 0 ? from : from + i, "error", { error: e.message, ...(e.signature ? { signature: e.signature } : {}) });
  }
}

/**
 * Runs one SDK call as a few steps. A deposit has three (prove, approve, confirm); a withdrawal has two (prove,
 * relayer sends). The SDK's own progress decides which step is active.
 */
async function leg<T extends { signature: string }>(steps: Steps, first: number, count: 2 | 3, run: (onStage: (stage: core.Stage) => void) => Promise<T>): Promise<T> {
  const at = (stage: core.Stage) => {
    if (stage === "scan" || stage === "prove") return first;
    if (count === 3) return stage === "sign" ? first + 1 : first + 2;
    return stage === "sign" ? first : first + 1;
  };
  steps.reach(first, first);
  try {
    const out = await run((stage) => steps.reach(first, at(stage)));
    steps.reach(first, first + count - 1);
    steps.set(first + count - 1, "done", { signature: out.signature });
    return out;
  } catch (e) {
    const known = readable(e, steps.list[first]?.label ?? "PRIVACY");
    steps.fail(first, first + count, known);
    throw known;
  }
}

/* ------------------------------------------------------------------------------------------------------------ */
/* The moves                                                                                                      */
/* ------------------------------------------------------------------------------------------------------------ */

function needAmount(units: bigint) {
  if (units <= 0n) throw new PrivacyError("Enter an amount.", "NO_AMOUNT");
}

function underLimit(terms: core.Terms, token: core.Token, units: bigint) {
  const limit = terms.depositLimit[token];
  if (limit !== null && units > numberToUnits(limit, core.DECIMALS[token])) {
    throw new PrivacyError(`Privacy Cash takes at most ${text(token, numberToUnits(limit, core.DECIMALS[token]))} per deposit.`, "OVER_LIMIT");
  }
}

/** Checks a withdrawal of `gross` against the private balance and the relayer's minimum. */
function canWithdraw(terms: core.Terms, token: core.Token, gross: bigint, n: core.Notes): core.Quote {
  const q = core.quoteWithdrawal(terms, token, gross);
  if (gross > n.total) throw new PrivacyError(`Not enough ${token.toUpperCase()} in the private balance for this amount.`, "INSUFFICIENT_SHIELDED");
  if (!q.ok) throw new PrivacyError(`Take out at least ${text(token, q.minimumGross)}. Less would not cover the relayer's fee and minimum.`, "UNDER_MINIMUM");
  if (gross > n.largestTwo) {
    throw new PrivacyError(`Your private balance sits in several notes, and one withdrawal can use two. Take out ${text(token, n.largestTwo)} or less first.`, "SPLIT_NOTES");
  }
  return q;
}

export async function shield({ connection, main, amountUsdc, amountSol, onSteps }: PrivacyActionParams): Promise<PrivacyActionResult> {
  const a = account();
  const deskAddress = a.owner.toBase58();
  const terms = await currentTerms(connection);
  const usdc = numberToUnits(amountUsdc, 6);
  let sol = amountSol === undefined ? 0n : numberToUnits(amountSol, 9);
  if (amountSol === undefined) {
    // The desk pays its own trading fees. While it is low on SOL, a small float goes in with the USDC.
    const deskSol = await publicUnits(connection, a.owner, "sol");
    const privSol = await notes(connection).then((n) => n.sol.total, () => null);
    if (deskSol !== null && deskSol < LOW_SOL && (privSol ?? 0n) < SOL_FLOAT) sol = SOL_FLOAT;
  }
  if (usdc <= 0n && sol <= 0n) throw new PrivacyError("Enter an amount.", "NO_AMOUNT");
  underLimit(terms, "usdc", usdc);
  underLimit(terms, "sol", sol);
  const [mainUsdc, mainSol] = await Promise.all([publicUnits(connection, main.publicKey, "usdc"), publicUnits(connection, main.publicKey, "sol")]);
  if (mainUsdc !== null && mainUsdc < usdc) throw new PrivacyError("Not enough USDC in your wallet for this amount.", "INSUFFICIENT");
  if (mainSol !== null && mainSol < sol + MAIN_SOL_RESERVE) throw new PrivacyError("Not enough SOL in your wallet for this and the network fee.", "NO_SOL");

  const legs = [...(usdc > 0n ? [{ token: "usdc" as const, units: usdc }] : []), ...(sol > 0n ? [{ token: "sol" as const, units: sol }] : [])];
  const signatures: string[] = [];

  // USDC and SOL together: both deposits are proven first and the wallet approves them in one go.
  if (legs.length > 1 && main.signAllTransactions) {
    const signAll = main.signAllTransactions.bind(main);
    const steps = new Steps(["Prove the deposits", "Approve it in your wallet", "Confirm on Solana"], onSteps);
    await leg(steps, 0, 3, async (onStage) => {
      const settled = await core.depositTogether(
        legs.map(({ token, units }) => ({ connection, account: a, payer: main.publicKey, token, units, storage: storage(), circuit: CIRCUIT, sign: async (tx) => tx })),
        async (txs) => {
          for (const tx of txs) await core.dryRun(connection, tx);
          try {
            return await signAll(txs);
          } catch (e) {
            throw core.explain(e, "WALLET_FAILED");
          }
        },
        onStage,
      );
      settled.forEach((r, i) => {
        if (!r.ok) return;
        signatures.push(r.signature);
        remember(deskAddress, { token: legs[i]!.token, units: legs[i]!.units.toString(), kind: "in" });
      });
      cached = null;
      const failed = settled.find((r): r is Extract<core.Settled, { ok: false }> => !r.ok);
      if (failed) throw failed.error;
      return { signature: signatures[0] ?? "" };
    });
    return { signatures };
  }

  const steps = new Steps(
    legs.flatMap(({ token }) => [`Prove the ${token.toUpperCase()} deposit`, "Approve it in your wallet", "Confirm on Solana"]),
    onSteps,
  );
  const sign = async (tx: VersionedTransaction) => {
    await core.dryRun(connection, tx);
    try {
      return await main.signTransaction(tx);
    } catch (e) {
      throw core.explain(e, "WALLET_FAILED");
    }
  };
  for (const [i, { token, units }] of legs.entries()) {
    const sent = await leg(steps, i * 3, 3, (onStage) =>
      core.depositInto({ connection, account: a, payer: main.publicKey, token, units, storage: storage(), circuit: CIRCUIT, sign, onStage }),
    );
    signatures.push(sent.signature);
    remember(deskAddress, { token, units: units.toString(), kind: "in" });
    cached = null;
  }
  return { signatures };
}

export async function withdrawToDesk({ connection, amountUsdc, amountSol, onSteps }: PrivacyActionParams): Promise<PrivacyActionResult> {
  const a = account();
  const deskAddress = a.owner.toBase58();
  const terms = await currentTerms(connection);
  const n = await notes(connection, true);
  const usdc = numberToUnits(amountUsdc, 6);
  if (usdc > 0n) canWithdraw(terms, "usdc", usdc, n.usdc);
  let sol = amountSol === undefined ? 0n : numberToUnits(amountSol, 9);
  if (amountSol === undefined) {
    // Bring the shielded SOL out with the USDC while the desk is low on it, when there is enough to clear the minimum.
    const deskSol = (await publicUnits(connection, a.owner, "sol")) ?? 0n;
    const all = n.sol.largestTwo;
    if (deskSol < LOW_SOL && all > 0n && core.quoteWithdrawal(terms, "sol", all).ok) sol = all;
  }
  if (sol > 0n) canWithdraw(terms, "sol", sol, n.sol);
  if (usdc <= 0n && sol <= 0n) throw new PrivacyError("Enter an amount.", "NO_AMOUNT");

  const legs = [...(sol > 0n ? [{ token: "sol" as const, units: sol }] : []), ...(usdc > 0n ? [{ token: "usdc" as const, units: usdc }] : [])];
  const steps = new Steps(
    legs.flatMap(({ token }) => [`Prove the ${token.toUpperCase()} withdrawal`, `Relayer sends ${token.toUpperCase()} to the desk`]),
    onSteps,
  );
  const signatures: string[] = [];
  for (const [i, { token, units }] of legs.entries()) {
    const sent = await leg(steps, i * 2, 2, (onStage) =>
      core.withdrawTo({ connection, account: a, token, gross: units, recipient: a.owner, storage: storage(), circuit: CIRCUIT, onStage }),
    );
    signatures.push(sent.signature);
    remember(deskAddress, { token, units: sent.gross.toString(), kind: "out" });
    cached = null;
  }
  return { signatures };
}

/** desk wallet -> its private balance. The desk signs and pays. */
async function deskDeposit(connection: Connection, a: core.Account, token: core.Token, units: bigint, steps: Steps, first: number): Promise<string> {
  const signer = desk.signer();
  if (!signer) throw new PrivacyError("Unlock the desk wallet first.", "DESK_LOCKED");
  const sign = async (tx: VersionedTransaction) => {
    await core.dryRun(connection, tx);
    return signer.signTransaction(tx);
  };
  const sent = await leg(steps, first, 3, (onStage) =>
    core.depositInto({ connection, account: a, payer: a.owner, token, units, storage: storage(), circuit: CIRCUIT, sign, onStage }),
  );
  remember(a.owner.toBase58(), { token, units: units.toString(), kind: "in" });
  cached = null;
  return sent.signature;
}

async function deskCanDeposit(connection: Connection, a: core.Account, token: core.Token, units: bigint) {
  const [have, lamports] = await Promise.all([publicUnits(connection, a.owner, token), publicUnits(connection, a.owner, "sol")]);
  const needSol = DESK_DEPOSIT_SOL + (token === "sol" ? units : 0n);
  if (token === "usdc" && (have ?? 0n) < units) {
    throw new PrivacyError("Not enough USDC on the desk for this amount. Close positions or withdraw from Phoenix first.", "INSUFFICIENT_DESK");
  }
  if ((lamports ?? 0n) < needSol) throw new PrivacyError("The desk wallet needs a little SOL (about 0.003) to pay for its deposit.", "DESK_NEEDS_SOL");
}

export async function depositFromDesk({ connection, amountUsdc, amountSol, onSteps }: PrivacyActionParams): Promise<PrivacyActionResult> {
  const a = account();
  const terms = await currentTerms(connection);
  const usdc = numberToUnits(amountUsdc, 6);
  const sol = amountSol === undefined ? 0n : numberToUnits(amountSol, 9);
  if (usdc <= 0n && sol <= 0n) throw new PrivacyError("Enter an amount.", "NO_AMOUNT");
  underLimit(terms, "usdc", usdc);
  underLimit(terms, "sol", sol);
  if (usdc > 0n) await deskCanDeposit(connection, a, "usdc", usdc);
  if (sol > 0n) await deskCanDeposit(connection, a, "sol", sol);
  const legs = [...(usdc > 0n ? [{ token: "usdc" as const, units: usdc }] : []), ...(sol > 0n ? [{ token: "sol" as const, units: sol }] : [])];
  const steps = new Steps(
    legs.flatMap(({ token }) => [`Prove the desk's ${token.toUpperCase()} deposit`, "The desk signs it", "Confirm on Solana"]),
    onSteps,
  );
  const signatures: string[] = [];
  for (const [i, { token, units }] of legs.entries()) signatures.push(await deskDeposit(connection, a, token, units, steps, i * 3));
  return { signatures };
}

export async function returnToMain({ connection, main, amountUsdc, onSteps }: PrivacyActionParams): Promise<PrivacyActionResult> {
  const a = account();
  const terms = await currentTerms(connection);
  const gross = numberToUnits(amountUsdc, 6);
  needAmount(gross);
  let n = await notes(connection, true);
  const missing = gross > n.usdc.total ? gross - n.usdc.total : 0n;
  if (missing > 0n) {
    underLimit(terms, "usdc", missing);
    await deskCanDeposit(connection, a, "usdc", missing);
  }
  const q = core.quoteWithdrawal(terms, "usdc", gross);
  if (!q.ok) throw new PrivacyError(`Return at least ${usdcText(q.minimumGross)}. Less would not cover the relayer's fee and minimum.`, "UNDER_MINIMUM");

  const steps = new Steps(
    [...(missing > 0n ? ["Prove the desk's USDC deposit", "The desk signs it", "Confirm on Solana"] : []), "Prove the withdrawal", "Relayer sends USDC to your wallet"],
    onSteps,
  );
  const signatures: string[] = [];
  let first = 0;
  if (missing > 0n) {
    signatures.push(await deskDeposit(connection, a, "usdc", missing, steps, 0));
    first = 3;
    n = await notes(connection, true);
  }
  try {
    canWithdraw(terms, "usdc", gross, n.usdc);
  } catch (e) {
    const known = readable(e, "WITHDRAW_FAILED");
    steps.set(first, "error", { error: known.message });
    throw known;
  }
  const sent = await leg(steps, first, 2, (onStage) =>
    core.withdrawTo({ connection, account: a, token: "usdc", gross, recipient: main.publicKey, storage: storage(), circuit: CIRCUIT, onStage }),
  );
  signatures.push(sent.signature);
  remember(a.owner.toBase58(), { token: "usdc", units: sent.gross.toString(), kind: "out" });
  cached = null;
  return { signatures };
}
