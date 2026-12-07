/**
 * Privacy Cash terms that need no SDK: addresses, the relayer's fee schedule, pool sizes, deposit limits and the
 * price of a withdrawal. Loads in the browser, on the server and in Node without the prover.
 */
import { LAMPORTS_PER_SOL, PublicKey, type Connection } from "@solana/web3.js";

export const PROGRAM_ID = "9fhQBbumKEFuXtMBDw8AaQyAjCorLGJQiS3skWZdQyQD";
export const RELAYER = "https://api3.privacycash.org";
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
/** How far back a desk's first scan of a pool reaches, in notes. A fresh desk has nothing older. */
export const FIRST_SCAN = 60_000;

export type Token = "sol" | "usdc";
export const DECIMALS: Record<Token, number> = { sol: 9, usdc: 6 };
export const UNIT: Record<Token, number> = { sol: LAMPORTS_PER_SOL, usdc: 1_000_000 };

/** An error with a sentence a person can act on. `signature` is set once something may have been broadcast. */
export class CashError extends Error {
  readonly code: string;
  readonly signature?: string;
  constructor(message: string, code: string, signature?: string) {
    super(message);
    this.name = "CashError";
    this.code = code;
    this.signature = signature;
  }
}

/* ------------------------------------------------------------------------------------------------------------ */
/* The relayer's terms                                                                                            */
/* ------------------------------------------------------------------------------------------------------------ */

export type Terms = {
  /** Share of a withdrawal kept by the relayer, e.g. 0.0035. */
  withdrawRate: number;
  /** Flat part of a withdrawal's fee, in token units (covers the relayer's transaction and the recipient's account). */
  withdrawFlat: Record<Token, number>;
  /** Smallest withdrawal the relayer takes, in token units. */
  minimumWithdrawal: Record<Token, number>;
  /** Share of a deposit kept as a fee. Zero today; the depositor pays only the Solana network fee. */
  depositRate: number;
  /** Notes in each pool so far (two per transaction). A rough size of the crowd a note hides in. */
  poolNotes: Record<Token, number | null>;
  /** Largest single deposit the program accepts, in token units, when it could be read. */
  depositLimit: Record<Token, number | null>;
};

type RawConfig = {
  withdraw_fee_rate?: unknown;
  withdraw_rent_fee?: unknown;
  deposit_fee_rate?: unknown;
  rent_fees?: Record<string, unknown>;
  minimum_withdrawal?: Record<string, unknown>;
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, cache: "no-store" });
  if (!res.ok) throw new CashError(`Privacy Cash answered ${res.status}.`, "RELAYER_HTTP");
  return (await res.json()) as T;
}

/** Notes in a pool so far, from the relayer. */
export async function poolSize(token: Token, relayer = RELAYER): Promise<number> {
  const body = await json<{ nextIndex?: unknown }>(`${relayer}/merkle/root${token === "sol" ? "" : `?token=${token}`}`);
  const next = num(body.nextIndex);
  if (next === null) throw new CashError("Privacy Cash did not say how large its pool is.", "RELAYER_SHAPE");
  return next;
}

/** The tree account of a pool. */
export function treeAccount(token: Token): PublicKey {
  const tag = new TextEncoder().encode("merkle_tree");
  const seeds = token === "sol" ? [tag] : [tag, new PublicKey(USDC).toBytes()];
  return PublicKey.findProgramAddressSync(seeds, new PublicKey(PROGRAM_ID))[0];
}

/** The largest single deposit the program takes, read from the tree account the way the SDK reads it. */
export async function depositLimit(connection: Connection, token: Token): Promise<number | null> {
  try {
    const info = await connection.getAccountInfo(treeAccount(token));
    if (!info || info.data.length < 4128) return null;
    const raw = new DataView(info.data.buffer, info.data.byteOffset, info.data.byteLength).getBigUint64(4120, true);
    return raw === 0n ? null : Number(raw) / UNIT[token];
  } catch {
    return null;
  }
}

/** The relayer's fees and minimums, plus pool sizes and deposit limits when they can be read. */
export async function readTerms(connection: Connection | null, relayer = RELAYER): Promise<Terms> {
  const raw = await json<RawConfig>(`${relayer}/config`);
  const rate = num(raw.withdraw_fee_rate);
  const solFlat = num(raw.withdraw_rent_fee) ?? num(raw.rent_fees?.sol);
  const usdcFlat = num(raw.rent_fees?.usdc);
  // A rate of 1 or more would leave nothing to withdraw (and no minimum that clears it), so it counts as unreadable.
  if (rate === null || rate >= 1 || solFlat === null || usdcFlat === null) throw new CashError("Privacy Cash's fee schedule could not be read.", "RELAYER_SHAPE");
  const [solNotes, usdcNotes, solLimit, usdcLimit] = await Promise.all([
    poolSize("sol", relayer).catch(() => null),
    poolSize("usdc", relayer).catch(() => null),
    connection ? depositLimit(connection, "sol") : null,
    connection ? depositLimit(connection, "usdc") : null,
  ]);
  return {
    withdrawRate: rate,
    withdrawFlat: { sol: solFlat, usdc: usdcFlat },
    minimumWithdrawal: { sol: num(raw.minimum_withdrawal?.sol) ?? 0.01, usdc: num(raw.minimum_withdrawal?.usdc) ?? 2 },
    depositRate: num(raw.deposit_fee_rate) ?? 0,
    poolNotes: { sol: solNotes, usdc: usdcNotes },
    depositLimit: { sol: solLimit, usdc: usdcLimit },
  };
}

export type Quote = {
  /** What leaves the private balance, in base units. */
  gross: bigint;
  /** What the relayer keeps. */
  fee: bigint;
  /** What arrives at the recipient. */
  net: bigint;
  /** The smallest gross amount the relayer takes. */
  minimumGross: bigint;
  ok: boolean;
};

/**
 * A withdrawal of `gross` base units, priced the way the SDK prices it: fee = gross x rate + flat, and the recipient
 * gets the rest. `ok` is false when what arrives would be under the relayer's minimum.
 */
export function quoteWithdrawal(terms: Terms, token: Token, gross: bigint): Quote {
  const unit = UNIT[token];
  const feeOf = (g: bigint) => BigInt(Math.floor(Number(g) * terms.withdrawRate + unit * terms.withdrawFlat[token]));
  // Checked against what arrives, the stricter reading of the relayer's minimum.
  const minNet = BigInt(Math.ceil(terms.minimumWithdrawal[token] * unit));
  const fine = (g: bigint) => g - feeOf(g) >= minNet && g > feeOf(g);
  let minimumGross = BigInt(Math.ceil((Number(minNet) + unit * terms.withdrawFlat[token]) / (1 - terms.withdrawRate)));
  while (minimumGross > 1n && fine(minimumGross - 1n)) minimumGross--;
  while (!fine(minimumGross)) minimumGross++;
  const fee = feeOf(gross);
  const net = gross > fee ? gross - fee : 0n;
  return { gross, fee, net, minimumGross, ok: fine(gross) };
}
