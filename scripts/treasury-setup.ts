/**
 * Creates the treasury's USDC token account, where Tinted's prediction fee lands. Simulates by default.
 * Nothing is signed or sent without --send. Safe to run twice: the instruction does nothing if the account exists.
 *
 *   node --experimental-strip-types scripts/treasury-setup.ts           simulate
 *   node --experimental-strip-types scripts/treasury-setup.ts --send    create it on mainnet (the treasury pays)
 *
 * Options
 *   --authority <address>   simulate for another address (watch only). Default: TINTED_TREASURY_ADDRESS.
 *   --env <path>            wallet file. Default: ~/.config/solana/tinted-wallets.env
 *
 * The secret (TINTED_TREASURY_SECRET) is read only with --send and never printed. SOLANA_RPC_URL is used when set.
 * Afterwards set NEXT_PUBLIC_TINTED_FEE_WALLET to the treasury address (the owner, not the token account).
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";

const USDC_MINT = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const argv = process.argv.slice(2);
const SEND = argv.includes("--send");
const opt = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const ENV_PATH = opt("env") ?? `${homedir()}/.config/solana/tinted-wallets.env`;
const RPC = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const connection = new Connection(RPC, "confirmed");
const sol = (lamports: number) => `${(lamports / LAMPORTS_PER_SOL).toFixed(6)} SOL`;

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

async function main() {
  const secret = SEND ? readVar("TINTED_TREASURY_SECRET") : null;
  if (SEND && !secret) throw new Error(`TINTED_TREASURY_SECRET not found in ${ENV_PATH}`);
  const signer = secret ? Keypair.fromSecretKey(bs58.decode(secret)) : null;
  const ownerText = opt("authority") ?? signer?.publicKey.toBase58() ?? readVar("TINTED_TREASURY_ADDRESS");
  if (!ownerText) throw new Error(`No --authority and no TINTED_TREASURY_ADDRESS in ${ENV_PATH}`);
  const owner = new PublicKey(ownerText);
  if (signer && !signer.publicKey.equals(owner)) throw new Error("--authority does not match the treasury secret");

  const ata = getAssociatedTokenAddressSync(USDC_MINT, owner, true);
  const [existing, balance, rent] = await Promise.all([
    connection.getAccountInfo(ata),
    connection.getBalance(owner, "confirmed"),
    connection.getMinimumBalanceForRentExemption(165),
  ]);
  console.log(`Mode               ${SEND ? "SEND (mainnet)" : "simulate only"}`);
  console.log(`Treasury           ${owner.toBase58()}  (${sol(balance)})`);
  console.log(`USDC account       ${ata.toBase58()}  ${existing ? "exists" : `missing (rent ${sol(rent)})`}`);
  if (existing) {
    console.log("\nNothing to do.");
    return;
  }

  const ix = createAssociatedTokenAccountIdempotentInstruction(owner, ata, owner, USDC_MINT);
  const latest = await connection.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({
    payerKey: owner,
    recentBlockhash: latest.blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 60_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }), ix],
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  const res = await connection.simulateTransaction(tx, {
    sigVerify: false,
    replaceRecentBlockhash: true,
    accounts: { encoding: "base64", addresses: [owner.toBase58()] },
  });
  const v = res.value;
  console.log(`\n== simulate: create USDC account`);
  console.log(`   result: ${v.err ? `FAILED ${JSON.stringify(v.err)}` : "OK"}  units: ${v.unitsConsumed ?? "?"}`);
  const after = v.accounts?.[0]?.lamports;
  if (!v.err && after != null) console.log(`   would spend ${sol(balance - after)} (rent and network fee)`);
  if (v.err && balance === 0) console.log(`   The treasury holds no SOL. Fund ${owner.toBase58()} first.`);
  if (v.err) process.exitCode = 1;
  if (!SEND || v.err) return;

  tx.sign([signer!]);
  const sig = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 3 });
  const done = await connection.confirmTransaction({ signature: sig, ...latest }, "confirmed");
  if (done.value.err) throw new Error(`Failed: ${JSON.stringify(done.value.err)} (${sig})`);
  console.log(`   sent: ${sig}`);
  console.log(`\nSet NEXT_PUBLIC_TINTED_FEE_WALLET=${owner.toBase58()} where the site is built.`);
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
