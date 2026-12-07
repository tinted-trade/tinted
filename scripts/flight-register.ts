/**
 * Registers Tinted as a Phoenix Flight builder, so perps orders routed by the terminal pay Tinted's builder fee
 * (rate in src/lib/fees.ts). Simulates by default. Nothing is signed or sent without --send.
 *
 *   node --experimental-strip-types scripts/flight-register.ts                  simulate registration
 *   node --experimental-strip-types scripts/flight-register.ts --send           register on mainnet
 *   node --experimental-strip-types scripts/flight-register.ts --update-fee 5   simulate a fee change (bps)
 *   node --experimental-strip-types scripts/flight-register.ts --update-fee 5 --send
 *
 * Options
 *   --authority <address>   simulate for another address (watch only). Default: TINTED_TREASURY_ADDRESS.
 *   --env <path>            wallet file. Default: ~/.config/solana/tinted-wallets.env
 *
 * What registration needs, in order (the Flight dashboard at flight.phoenix.trade does the same):
 *   1. A Phoenix trader account for the treasury (pda 0, subaccount 0). Builder fees accrue there.
 *      Opened through Phoenix's onboarding API: the treasury signs as fee payer, Phoenix co-signs and broadcasts.
 *   2. Flight RegisterBuilder, signed by the treasury, with the fee in bps. Flight checks it against its global cap.
 *
 * The secret (TINTED_TREASURY_SECRET) is read only with --send and never printed. SOLANA_RPC_URL is used when set.
 * After registering, set NEXT_PUBLIC_TINTED_FLIGHT_BUILDER to the treasury address where the site is built.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createPhoenixClient, flight, getPhoenixTraderSubaccountAddress } from "@ellipsis-labs/rise";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import bs58 from "bs58";
import { TINTED_FEES } from "../src/lib/fees.ts";

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const opt = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

const SEND = flag("send");
const UPDATE_FEE = opt("update-fee");
const ENV_PATH = opt("env") ?? `${homedir()}/.config/solana/tinted-wallets.env`;
const RPC = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const MAX_POSITIONS = 32;

/** Reads one variable from the wallet file without echoing anything. */
function readVar(name: string): string | null {
  try {
    const line = readFileSync(ENV_PATH, "utf8")
      .split("\n")
      .find((l) => l.startsWith(`${name}=`));
    return line ? line.slice(name.length + 1).trim() : null;
  } catch {
    return null;
  }
}

type KitIx = { programAddress: string; accounts?: readonly { address: string; role: number }[]; data?: Uint8Array | ArrayLike<number> };
const fromKit = (ix: KitIx) =>
  new TransactionInstruction({
    programId: new PublicKey(ix.programAddress),
    keys: (ix.accounts ?? []).map((a) => ({ pubkey: new PublicKey(a.address), isSigner: a.role >= 2, isWritable: (a.role & 1) === 1 })),
    data: Buffer.from(ix.data ? Uint8Array.from(ix.data) : new Uint8Array()),
  });
const fromApi = (ix: { programId: string; keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: number[] }) =>
  new TransactionInstruction({
    programId: new PublicKey(ix.programId),
    keys: ix.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })),
    data: Buffer.from(ix.data),
  });

const connection = new Connection(RPC, "confirmed");
const phoenix = createPhoenixClient({ ws: false, rpcUrl: RPC });
const sol = (lamports: number) => `${(lamports / LAMPORTS_PER_SOL).toFixed(6)} SOL`;

async function compile(payer: PublicKey, ixs: TransactionInstruction[]) {
  const latest = await connection.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: latest.blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }), ...ixs],
  }).compileToV0Message();
  return { tx: new VersionedTransaction(msg), latest };
}

/** Simulates without signatures and reports what the payer would spend. */
async function simulate(label: string, payer: PublicKey, ixs: TransactionInstruction[]): Promise<boolean> {
  const { tx } = await compile(payer, ixs);
  const before = await connection.getBalance(payer, "confirmed");
  const res = await connection.simulateTransaction(tx, {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: "confirmed",
    accounts: { encoding: "base64", addresses: [payer.toBase58()] },
  });
  const v = res.value;
  console.log(`\n== simulate: ${label}`);
  console.log(`   result: ${v.err ? `FAILED ${JSON.stringify(v.err)}` : "OK"}  units: ${v.unitsConsumed ?? "?"}`);
  const after = v.accounts?.[0]?.lamports;
  if (!v.err && after != null) console.log(`   ${payer.toBase58()} would spend ${sol(before - after)} (rent and network fee)`);
  for (const l of (v.logs ?? []).filter((x) => /Error|error|failed|Instruction:|success|Insufficient/.test(x)).slice(-10)) console.log(`   | ${l}`);
  if (v.err && before === 0) console.log(`   The payer holds no SOL. Fund ${payer.toBase58()} first.`);
  return !v.err;
}

async function sendSigned(label: string, signer: Keypair, ixs: TransactionInstruction[]): Promise<string> {
  const { tx, latest } = await compile(signer.publicKey, ixs);
  tx.sign([signer]);
  const sig = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 3 });
  const res = await connection.confirmTransaction({ signature: sig, ...latest }, "confirmed");
  if (res.value.err) throw new Error(`${label} failed: ${JSON.stringify(res.value.err)} (${sig})`);
  console.log(`   sent: ${label}  ${sig}`);
  return sig;
}

async function main() {
  let signer: Keypair | null = null;
  if (SEND) {
    const secret = readVar("TINTED_TREASURY_SECRET");
    if (!secret) throw new Error(`TINTED_TREASURY_SECRET not found in ${ENV_PATH}`);
    signer = Keypair.fromSecretKey(bs58.decode(secret));
  }
  const authorityText = opt("authority") ?? signer?.publicKey.toBase58() ?? readVar("TINTED_TREASURY_ADDRESS");
  if (!authorityText) throw new Error(`No --authority and no TINTED_TREASURY_ADDRESS in ${ENV_PATH}`);
  const authority = new PublicKey(authorityText);
  if (signer && !signer.publicKey.equals(authority)) throw new Error("--authority does not match the treasury secret");

  const globalAddress = await flight.getFlightGlobalStateAddress();
  const globalAcc = await connection.getAccountInfo(new PublicKey(globalAddress));
  if (!globalAcc) throw new Error("Flight global state not found");
  const cap = Number(flight.decodeGlobalState(globalAcc.data).maxFeeCapBps);

  const traderAddress = await getPhoenixTraderSubaccountAddress({ authority: authority.toBase58() as never, traderPdaIndex: 0, subaccountIndex: 0 });
  const builderAddress = await flight.getFlightBuilderStateAddress(authority.toBase58() as never);
  const [traderAcc, builderAcc, balance] = await Promise.all([
    connection.getAccountInfo(new PublicKey(traderAddress)),
    connection.getAccountInfo(new PublicKey(builderAddress)),
    connection.getBalance(authority, "confirmed"),
  ]);
  const builder = builderAcc ? flight.decodeBuilderState(builderAcc.data) : null;

  console.log(`Mode            ${SEND ? "SEND (mainnet)" : "simulate only"}`);
  console.log(`Builder         ${authority.toBase58()}  (${sol(balance)})`);
  console.log(`Phoenix trader  ${traderAddress}  ${traderAcc ? "exists" : "missing"}`);
  console.log(`Builder state   ${builderAddress}  ${builder ? `active ${builder.isActive}, fee ${builder.feeBps} bps` : "missing"}`);
  console.log(`Flight fee cap  ${cap} bps; Tinted rate ${TINTED_FEES.perpsBps} bps (src/lib/fees.ts)`);

  /* Fee change on an existing builder. */
  if (UPDATE_FEE !== undefined) {
    const bps = Number(UPDATE_FEE);
    if (!Number.isInteger(bps) || bps < 0) throw new Error("--update-fee takes whole basis points, e.g. 5");
    if (bps > cap) throw new Error(`${bps} bps is above Flight's cap of ${cap} bps`);
    if (!builder) throw new Error("Not registered yet: run without --update-fee first");
    if (bps !== TINTED_FEES.perpsBps) console.log(`\nNote: src/lib/fees.ts says ${TINTED_FEES.perpsBps} bps. Change perpsBps there too so the terminal shows ${bps} bps.`);
    const ix = fromKit(await flight.buildUpdateFeeIx({ traderAuthority: authority.toBase58() as never, feeBps: BigInt(bps) }));
    const ok = await simulate(`update fee to ${bps} bps`, authority, [ix]);
    if (!ok) process.exitCode = 1;
    if (SEND && ok) await sendSigned(`update fee to ${bps} bps`, signer!, [ix]);
    return;
  }

  if (builder) {
    console.log(`\nAlready registered${builder.isActive ? " and active" : ", but NOT active"}. Nothing to do.`);
    if (Number(builder.feeBps) !== TINTED_FEES.perpsBps) console.log(`On chain ${builder.feeBps} bps, src/lib/fees.ts ${TINTED_FEES.perpsBps} bps: use --update-fee to align them.`);
    return;
  }
  if (TINTED_FEES.perpsBps > cap) throw new Error(`Tinted rate ${TINTED_FEES.perpsBps} bps is above Flight's cap of ${cap} bps`);

  const registerBuilder = fromKit(
    await flight.buildRegisterBuilderIx({ traderAuthority: authority.toBase58() as never, traderPdaIndex: 0, traderSubaccountIndex: 0, feeBps: BigInt(TINTED_FEES.perpsBps) }),
  );
  const builderRent = await connection.getMinimumBalanceForRentExemption(builderStateSize());

  if (!traderAcc) {
    // Step 1: Phoenix trader account through the onboarding API (no referral code needed).
    const reg = await phoenix.api.exchange().buildRegisterIxs({ traderAuthority: authority.toBase58(), txFeePayer: authority.toBase58(), maxPositions: MAX_POSITIONS });
    const regIxs = reg.instructions.map(fromApi);
    console.log(`\nStep 1: open the Phoenix trader account (co-signer ${reg.traderOnboarder})`);
    console.log(`Step 2: register the builder at ${TINTED_FEES.perpsBps} bps (builder state rent ${sol(builderRent)})`);
    // Both steps in one simulation, since step 2 needs the account step 1 creates.
    const ok = await simulate("open trader account + register builder", authority, [...regIxs, registerBuilder]);
    if (!ok) process.exitCode = 1;
    if (!SEND) return;
    if (!ok) throw new Error("Simulation failed: nothing sent");

    const { tx } = await compile(authority, regIxs);
    tx.sign([signer!]);
    const sent = await phoenix.api.exchange().sendRegisterIxs({
      transaction: Buffer.from(tx.serialize()).toString("base64"),
      traderAuthority: authority.toBase58(),
      txFeePayer: authority.toBase58(),
      maxPositions: MAX_POSITIONS,
      traderPdaIndex: 0,
      traderSubaccountIndex: 0,
    });
    console.log(`   sent: Phoenix trader account  ${sent.signature}`);
    for (let i = 0; i < 30 && !(await connection.getAccountInfo(new PublicKey(traderAddress))); i++) await new Promise((r) => setTimeout(r, 2000));
    await sendSigned("register builder", signer!, [registerBuilder]);
  } else {
    console.log(`\nRegister the builder at ${TINTED_FEES.perpsBps} bps (builder state rent ${sol(builderRent)})`);
    const ok = await simulate("register builder", authority, [registerBuilder]);
    if (!ok) process.exitCode = 1;
    if (SEND && ok) await sendSigned("register builder", signer!, [registerBuilder]);
    if (SEND && !ok) throw new Error("Simulation failed: nothing sent");
  }

  if (SEND) {
    const acc = await connection.getAccountInfo(new PublicKey(builderAddress));
    const st = acc ? flight.decodeBuilderState(acc.data) : null;
    console.log(`\nBuilder state now: ${st ? `active ${st.isActive}, fee ${st.feeBps} bps, fee collector ${st.traderKey}` : "not found yet"}`);
    console.log(`Set NEXT_PUBLIC_TINTED_FLIGHT_BUILDER=${authority.toBase58()} where the site is built.`);
  }
}

/** Size of a Flight BuilderState account, from the SDK's decoder. */
function builderStateSize(): number {
  const d = flight.getBuilderStateDecoder() as { fixedSize?: number };
  return d.fixedSize ?? 256;
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
