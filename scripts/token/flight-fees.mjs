/**
 * Withdraws the Phoenix Flight builder fees to the treasury's USDC account. Perps orders routed by the terminal pay
 * Tinted's builder fee into the treasury's Phoenix trader account (pda 0, subaccount 0), where it waits as
 * collateral. This moves what can be withdrawn from there to the treasury's own USDC account, where the buyback
 * spends it with the prediction fees.
 *
 * A dry run by default. It reads the trader account and simulates the withdrawal, nothing is signed or sent:
 *   node scripts/token/flight-fees.mjs
 * For the owner only, the withdrawal itself, signed by the treasury:
 *   node scripts/token/flight-fees.mjs --send
 *
 * Options:
 *   --min-usd <USD>          leave the fees where they are until they are worth this much (0: withdraw everything)
 *   --amount <USDC>          withdraw this much instead of all that can be withdrawn
 *   --authority <address>    dry runs only: check another Flight builder's account, simulated as that builder
 *   --env-file, --rpc        as in launch.mjs
 *
 * Needs no Meteora SDK: it uses the project's own @ellipsis-labs/rise and web3.js.
 * Sent withdrawals are added to scripts/token/flight-claims.json; every run, dry runs included, to
 * scripts/token/log/flight-fees.json.
 */
import { join } from "node:path";
import { createPhoenixClient, getPhoenixTraderSubaccountAddress } from "@ellipsis-labs/rise";
import { AccountLayout, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import {
  HERE, USDC_MINT, addressOf, clean, connect, envPathLabel, flag, logRun, option, readJson, reporter, sendAndConfirm, signerOf,
  simulate, stop, writeJson,
} from "./lib.mjs";

const FLIGHT_CLAIMS = join(HERE, "flight-claims.json");
const PHOENIX_API = "https://perp-api.phoenix.trade";

const send = flag("send");
const other = option("authority");
if (send && other) stop("--authority is for dry runs.");
const minUsd = Number(option("min-usd") ?? 0);
if (!(minUsd >= 0)) stop("--min-usd is an amount in USD, 0 or more.");
const asked = option("amount") === undefined ? null : BigInt(Math.round(Number(option("amount")) * 1e6));
if (asked !== null && !(asked > 0n)) stop("--amount is an amount of USDC above zero.");

const usdc = (micro) => (Number(micro) / 1e6).toFixed(2);
const connection = connect(Connection);
const report = reporter();
const run = { mode: send ? "send" : "dry-run", minUsd };
const done = (code, extra = {}) => {
  const path = logRun("flight-fees", { ...run, ...extra, report: report.lines });
  console.log(`\nLogged to ${path}`);
  process.exit(code);
};

/** Phoenix builds instructions in @solana/kit's shape. */
const fromKit = (ix) =>
  new TransactionInstruction({
    programId: new PublicKey(ix.programAddress),
    keys: (ix.accounts ?? []).map((a) => ({ pubkey: new PublicKey(a.address), isSigner: a.role >= 2, isWritable: (a.role & 1) === 1 })),
    data: Buffer.from(ix.data ? Uint8Array.from(ix.data) : new Uint8Array()),
  });
const tokenAmount = (account) => {
  const data = account?.data?.[0] ? Buffer.from(account.data[0], "base64") : null;
  return data && data.length >= AccountLayout.span ? AccountLayout.decode(data.subarray(0, AccountLayout.span)).amount : 0n;
};

// The treasury signs only a run that sends.
const treasuryKey = send ? signerOf("TREASURY", Keypair) ?? stop(`TINTED_TREASURY_SECRET is not in ${envPathLabel()}.`) : null;
const authority = treasuryKey?.publicKey ?? (other ? new PublicKey(other) : addressOf("TREASURY", PublicKey)) ?? stop(`TINTED_TREASURY_ADDRESS is not in ${envPathLabel()}.`);

try {
  const phoenix = createPhoenixClient({ ws: false, apiUrl: PHOENIX_API, rpcUrl: connection.rpcEndpoint });
  const trader = await getPhoenixTraderSubaccountAddress({ authority: authority.toBase58(), traderPdaIndex: 0, subaccountIndex: 0 });
  const usdcAccount = getAssociatedTokenAddressSync(new PublicKey(USDC_MINT), authority, true);
  const [sol, usdcBefore] = await Promise.all([
    connection.getBalance(authority),
    connection.getTokenAccountBalance(usdcAccount).then((r) => BigInt(r.value.amount)).catch(() => null),
  ]);
  console.log(`${send ? "Withdrawing" : "Dry run of withdrawing"} the Flight builder fees${other ? ` of ${other} (a check of another builder)` : ""}`);
  console.log(`builder         ${authority.toBase58()}  ${(sol / 1e9).toFixed(4)} SOL`);
  console.log(`Phoenix trader  ${trader}`);
  console.log(`USDC account    ${usdcAccount.toBase58()}  ${usdcBefore === null ? "not opened yet (the withdrawal opens it)" : `${usdc(usdcBefore)} USDC`}\n`);
  Object.assign(run, { authority: authority.toBase58(), trader, otherBuilder: Boolean(other) });

  const snapshot = await phoenix.api.traders().getTraderStateSnapshot(authority.toBase58());
  const sub = (snapshot?.snapshot?.subaccounts ?? []).find((s) => s.subaccountIndex === 0);
  if (!sub) {
    report.note("no Phoenix trader account yet, so no builder fees: register with scripts/flight-register.ts");
    console.log("\nNothing to withdraw.");
    done(0, { notSetUp: true, withdraw: "0" });
  }
  const collateral = BigInt(sub.collateral ?? 0);
  const free = BigInt(sub.margin?.withdrawableQuoteCollateral?.value ?? 0);
  const open = (sub.positions ?? []).length + (sub.orders ?? []).length;
  report.note(`${usdc(collateral)} USDC in the trader account, ${usdc(free)} of it can be withdrawn${open ? ` (${open} open positions or orders hold the rest)` : ""}`);
  const amount = asked ?? free;
  if (asked !== null && asked > free) stop(`--amount ${usdc(asked)} is more than the ${usdc(free)} USDC that can be withdrawn.`);
  if (amount === 0n || Number(amount) / 1e6 < minUsd) {
    if (amount > 0n) report.note(`below the smallest withdrawal of $${minUsd}: left there for now`);
    console.log("\nNothing to withdraw right now.");
    done(0, { withdraw: "0", withdrawable: free.toString() });
  }

  // Phoenix's own withdrawal: out of the trader account as Phoenix's token, then back to USDC, into the USDC account.
  const built = await phoenix.ixs.buildWithdrawIxs({ authority: authority.toBase58(), amount });
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const instructions = [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }), ...built.instructions.map(fromKit)];
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: authority, recentBlockhash: blockhash, instructions }).compileToV0Message());
  const sim = await simulate(connection, tx, [usdcAccount]);
  if (!sim.ok) {
    report.fail(`the withdrawal of ${usdc(amount)} USDC passes simulation`, sim.error);
    if (sol === 0) report.note(`the builder holds no SOL for the network fee: send ${authority.toBase58()} 0.01 SOL`);
    done(1, { withdraw: amount.toString() });
  }
  const gain = tokenAmount(sim.accounts[0]) - (usdcBefore ?? 0n);
  report.ok(`the withdrawal of ${usdc(amount)} USDC passes simulation (${sim.units} units): the USDC account gains ${usdc(gain)} USDC`);
  run.withdraw = amount.toString();
  run.simulatedGain = gain.toString();
  if (!send) {
    console.log(`\nA run with --send would withdraw ${usdc(amount)} USDC. Nothing was signed or sent.`);
    done(0);
  }

  const signature = await sendAndConfirm(connection, { tx, blockhash, lastValidBlockHeight }, [treasuryKey]);
  const after = await connection.getTokenAccountBalance(usdcAccount, "confirmed").then((r) => BigInt(r.value.amount));
  const arrived = after - (usdcBefore ?? 0n);
  const ledger = readJson(FLIGHT_CLAIMS, []);
  ledger.push({ at: new Date().toISOString(), usdc: arrived.toString(), signature });
  writeJson(FLIGHT_CLAIMS, ledger);
  report.note(`withdrawn: ${signature}`);
  console.log(`\nWithdrew ${usdc(arrived)} USDC to the treasury. It now holds ${usdc(after)} USDC.`);
  done(0, { withdraw: arrived.toString(), signature });
} catch (e) {
  report.fail(`stopped: ${clean(e)}`);
  done(1);
}
