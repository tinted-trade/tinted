/**
 * Transaction plumbing shared by Phoenix and anything else that hands us
 * @solana/kit style instructions. Builds v0 transactions, simulates them,
 * signs with whichever signer is active and confirms by polling.
 */
import {
  ComputeBudgetProgram,
  type Connection,
  PublicKey,
  type SimulatedTransactionResponse,
  type Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";

/** Shape of an instruction from @solana/kit / the Phoenix SDK. */
export interface KitInstruction {
  programAddress: string;
  accounts?: readonly { address: string; role: number }[];
  data?: Uint8Array | ArrayLike<number>;
}

export interface TxSigner {
  publicKey: PublicKey;
  signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T>;
}

export function kitToWeb3(ix: KitInstruction): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ix.programAddress),
    keys: (ix.accounts ?? []).map((a) => ({
      pubkey: new PublicKey(a.address),
      // AccountRole: 0 readonly, 1 writable, 2 readonly signer, 3 writable signer
      isSigner: a.role >= 2,
      isWritable: (a.role & 1) === 1,
    })),
    data: Buffer.from(ix.data ? Uint8Array.from(ix.data) : new Uint8Array()),
  });
}

const BUDGET_PROGRAM = ComputeBudgetProgram.programId.toBase58();

function stripBudget(ixs: TransactionInstruction[]) {
  return ixs.filter((ix) => ix.programId.toBase58() !== BUDGET_PROGRAM);
}

async function priorityFee(connection: Connection): Promise<number> {
  try {
    const fees = await connection.getRecentPrioritizationFees();
    const vals = fees.map((f) => f.prioritizationFee).filter((v) => v > 0).sort((a, b) => a - b);
    if (vals.length === 0) return 20_000;
    const p75 = vals[Math.floor(vals.length * 0.75)];
    return Math.min(Math.max(p75, 10_000), 2_000_000);
  } catch {
    return 20_000;
  }
}

export function compile(
  payer: PublicKey,
  ixs: TransactionInstruction[],
  blockhash: string,
  budget?: { units: number; microLamports: number },
): VersionedTransaction {
  const body = stripBudget(ixs);
  const pre = budget
    ? [
        ComputeBudgetProgram.setComputeUnitLimit({ units: budget.units }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: budget.microLamports }),
      ]
    : [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 })];
  const msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: [...pre, ...body],
  }).compileToV0Message();
  return new VersionedTransaction(msg);
}

export interface SimulationReport {
  ok: boolean;
  err: SimulatedTransactionResponse["err"];
  logs: string[];
  unitsConsumed: number | null;
  sizeBytes: number;
}

/** Simulates without signatures (sigVerify off, fresh blockhash). Never sends. */
export async function simulate(
  connection: Connection,
  payer: PublicKey,
  ixs: TransactionInstruction[],
): Promise<SimulationReport> {
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const tx = compile(payer, ixs, blockhash);
  const sizeBytes = tx.serialize().length;
  const res = await connection.simulateTransaction(tx, {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: "confirmed",
  });
  return {
    ok: res.value.err == null,
    err: res.value.err,
    logs: res.value.logs ?? [],
    unitsConsumed: res.value.unitsConsumed ?? null,
    sizeBytes,
  };
}

export class TxError extends Error {
  constructor(
    message: string,
    public logs: string[] = [],
  ) {
    super(message);
  }
}

/** Plain-words reason for a failed simulation. */
export function explainSimulation(sim: SimulationReport): string {
  const err = JSON.stringify(sim.err);
  if (/InvalidAccountForFee|AccountNotFound/.test(err)) return "The wallet has no SOL to pay network fees.";
  if (/InsufficientFundsForRent/.test(err)) return "The wallet needs a little more SOL for rent.";
  return explainLogs(sim.logs) ?? "The transaction would fail on chain. Nothing was sent.";
}

/** Reads the most useful line out of failing program logs. */
export function explainLogs(logs: string[]): string | null {
  const hit =
    logs.find((l) => /Error Message:|custom program error|insufficient|Insufficient/.test(l)) ??
    logs.filter((l) => l.includes("failed")).pop();
  return hit ? hit.replace(/^Program log: /, "") : null;
}

/**
 * Simulate, set the compute budget from the simulation, sign, send and
 * confirm. Only called from a button press in the UI.
 */
export async function sendInstructions(
  connection: Connection,
  signer: TxSigner,
  ixs: TransactionInstruction[],
  opts: { skipSimulation?: boolean } = {},
): Promise<string> {
  let units = 400_000;
  if (!opts.skipSimulation) {
    const sim = await simulate(connection, signer.publicKey, ixs);
    if (!sim.ok) {
      throw new TxError(explainSimulation(sim), sim.logs);
    }
    if (sim.unitsConsumed) units = Math.min(1_400_000, Math.ceil(sim.unitsConsumed * 1.25) + 5_000);
  }
  const [microLamports, latest] = await Promise.all([
    priorityFee(connection),
    connection.getLatestBlockhash("confirmed"),
  ]);
  const tx = compile(signer.publicKey, ixs, latest.blockhash, { units, microLamports });
  const signed = await signer.signTransaction(tx);
  const sig = await connection.sendRawTransaction(signed.serialize(), {
    skipPreflight: true,
    maxRetries: 3,
  });
  await confirm(connection, sig, latest.lastValidBlockHeight, signed);
  return sig;
}

export async function confirm(
  connection: Connection,
  signature: string,
  lastValidBlockHeight: number,
  resend?: VersionedTransaction,
): Promise<void> {
  const started = Date.now();
  let tick = 0;
  for (;;) {
    const { value } = await connection.getSignatureStatuses([signature]);
    const st = value[0];
    if (st?.err) throw new TxError("The transaction failed on chain.");
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return;
    if (tick % 4 === 3) {
      const height = await connection.getBlockHeight("confirmed");
      if (height > lastValidBlockHeight) throw new TxError("Transaction expired before it landed. Try again.");
      if (resend) {
        connection.sendRawTransaction(resend.serialize(), { skipPreflight: true, maxRetries: 0 }).catch(() => {});
      }
    }
    if (Date.now() - started > 90_000) throw new TxError("Timed out waiting for confirmation.");
    tick++;
    await new Promise((r) => setTimeout(r, 1000));
  }
}
