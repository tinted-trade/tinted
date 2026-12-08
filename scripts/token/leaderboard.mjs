/**
 * Pays a finished week's top traders their share of $TINTED's trading fees: 0.5% of volume (5/24 of what is claimed),
 * in SOL, from the treasury to their Tinted wallets. The rules and the standings come from src/lib/leaderboard.ts,
 * the same code the leaderboard page runs.
 *
 * A dry run by default. It works out the week, prints who gets what and simulates the payment, nothing is signed or sent:
 *   node scripts/token/leaderboard.mjs
 * For the owner only, the payment itself, signed by the treasury:
 *   node scripts/token/leaderboard.mjs --send
 *
 * Options:
 *   --week <YYYY-MM-DD>   the Monday of the week to pay (default: the last finished week)
 *   --min-usd <USD>       payouts under this stay in the pot (1)
 *   --sol-price <USD>     use this SOL price instead of Jupiter's
 *   --env-file, --rpc     as in launch.mjs
 *
 * The pot is the top traders' share of every claim so far (scripts/token/claims.json) less what was already paid
 * (scripts/token/leaderboard-payouts.json), so whatever a week did not pay out carries into the next. A week is paid
 * once. Sent payments are recorded there and in src/data/leaderboard.json, which the page shows: deploy after a send.
 * Every run, dry runs included, goes to scripts/token/log/leaderboard.json.
 */
import { join } from "node:path";
import { flight, getPhoenixTraderSubaccountAddress } from "@ellipsis-labs/rise";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { RULES, computeWeek, splitPot, weekId, weekStart } from "../../src/lib/leaderboard.ts";
import {
  HERE, ROOT, SOL_MINT, USDC_MINT, addressOf, clean, connect, envPathLabel, flag, logRun, option, readJson, readVar, reporter,
  sendAndConfirm, signerOf, simulate, solText, stop, toBase58, writeJson,
} from "./lib.mjs";

const CLAIMS = join(HERE, "claims.json");
const PAID = join(HERE, "leaderboard-payouts.json");
const PAGE_DATA = join(ROOT, "src/data/leaderboard.json");
const TRADERS_PARTS = 5n, ALL_PARTS = 24n;
const DAY = 86_400_000;

const send = flag("send");
if (send && option("sol-price")) stop("--sol-price is for dry runs.");
const minUsd = Number(option("min-usd") ?? 1);
if (!(minUsd >= 0)) stop("--min-usd is an amount in USD, 0 or more.");
const asked = option("week");
const start = asked ? Date.parse(`${asked}T00:00:00Z`) : weekStart(Date.now()) - 7 * DAY;
if (!Number.isFinite(start) || weekStart(start) !== start) stop("--week is the Monday that starts the week, as YYYY-MM-DD.");
if (start + 7 * DAY > Date.now()) stop(`The week of ${weekId(start)} has not ended yet.`);

const connection = connect(Connection);
const report = reporter();
const run = { mode: send ? "send" : "dry-run", week: weekId(start), minUsd };
const done = (code, extra = {}) => {
  const path = logRun("leaderboard", { ...run, ...extra, report: report.lines });
  console.log(`\nLogged to ${path}`);
  process.exit(code);
};

const treasuryKey = send ? signerOf("TREASURY", Keypair) ?? stop(`TINTED_TREASURY_SECRET is not in ${envPathLabel()}.`) : null;
const treasury = treasuryKey?.publicKey ?? addressOf("TREASURY", PublicKey) ?? stop(`TINTED_TREASURY_ADDRESS is not in ${envPathLabel()}.`);

async function solPrice() {
  if (option("sol-price")) return Number(option("sol-price"));
  const key = readVar("JUPITER_API_KEY");
  const url = `${key ? "https://api.jup.ag" : "https://lite-api.jup.ag"}/price/v3?ids=${SOL_MINT}`;
  const answer = await fetch(url, { headers: key ? { "x-api-key": key } : {} }).then((r) => r.json()).catch(() => null);
  const price = Number(answer?.[SOL_MINT]?.usdPrice);
  if (!(price > 0)) stop("Could not read the SOL price from Jupiter. Try again, or pass --sol-price <USD> to a dry run.");
  return price;
}

/** The Flight builder's fee account and rate, from the builder state on chain. Null when the builder is not active. */
async function builder() {
  const state = await flight.getFlightBuilderStateAddress(treasury.toBase58());
  const acc = await connection.getAccountInfo(new PublicKey(state));
  if (!acc) return { feeAccount: null, feeBps: 5 };
  const st = flight.decodeBuilderState(acc.data);
  return st.isActive ? { feeAccount: st.traderKey, feeBps: Number(st.feeBps) } : { feeAccount: null, feeBps: 5 };
}

const sum = (rows, key) => rows.reduce((total, row) => total + BigInt(row[key]), 0n);

try {
  const paid = readJson(PAID, { weeks: [], pending: null });
  if (paid.pending) {
    const { value } = await connection.getSignatureStatuses([paid.pending.signature], { searchTransactionHistory: true });
    const st = value[0];
    if (st && !st.err && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
      paid.weeks.push(paid.pending.entry);
      report.ok(`the payment for the week of ${paid.pending.entry.week} left pending by an earlier run landed: ${paid.pending.signature}`);
    } else if ((await connection.getBlockHeight("confirmed")) <= paid.pending.lastValidBlockHeight) {
      stop("A payment from an earlier run may still land. Run again in a minute.");
    } else report.note(`the payment for the week of ${paid.pending.entry.week} left pending by an earlier run never landed`);
    paid.pending = null;
    if (send) writeJson(PAID, paid);
  }
  if (paid.weeks.some((w) => w.week === weekId(start))) {
    report.note(`the week of ${weekId(start)} is already paid`);
    done(0);
  }

  const [price, route] = await Promise.all([solPrice(), builder()]);
  const claimed = sum(readJson(CLAIMS, []), "lamports");
  const paidOut = paid.weeks.reduce((n, w) => n + sum(w.payouts, "lamports"), 0n);
  const reserve = (claimed * TRADERS_PARTS) / ALL_PARTS - paidOut;
  const pot = reserve > 0n ? reserve : 0n;
  const treasuryUsdc = getAssociatedTokenAddressSync(new PublicKey(USDC_MINT), treasury, true).toBase58();
  const feeAccount = route.feeAccount ?? (await getPhoenixTraderSubaccountAddress({ authority: treasury.toBase58(), traderPdaIndex: 0, subaccountIndex: 0 }));

  console.log(send ? "Leaderboard: paying the week's top traders" : "Leaderboard dry run: the week and its payouts. Nothing is signed or sent.");
  console.log(`week      ${weekId(start)} to ${weekId(start + 7 * DAY)} (UTC)`);
  console.log(`pot       ${solText(pot, 6)} SOL ($${((Number(pot) / 1e9) * price).toFixed(2)}): 5/24 of ${solText(claimed, 6)} SOL claimed, less ${solText(paidOut, 6)} SOL paid`);
  console.log(`rules     top ${RULES.shares.length}, at least ${RULES.minTrades} trades and $${RULES.minFeesUsd} in Tinted fees, at most ${RULES.capMultiple}x the fees paid`);
  Object.assign(run, { pot: pot.toString(), solPrice: price, feeAccount });

  const src = { rpcUrl: connection.rpcEndpoint, feeAccount, feeBps: route.feeBps, treasuryUsdc, jupiterKey: readVar("JUPITER_API_KEY") };
  const result = await computeWeek(src, start);
  const ranked = result.standings.filter((s) => s.eligible);
  console.log(`\n${result.standings.length} joined wallets traded, ${ranked.length} qualify.`);
  const minLamports = Math.ceil((minUsd / price) * 1e9);
  const payouts = splitPot(result, Number(pot), price, minLamports);
  for (const p of payouts) {
    const s = ranked[p.rank - 1];
    console.log(
      `   ${String(p.rank).padStart(2)}. ${p.wallet}  P&L $${p.pnl.toFixed(2)}  fees $${s.tintedFees.toFixed(2)}  ` +
        `${solText(p.lamports, 6)} SOL${p.capped ? ` (capped, share ${solText(p.shareLamports, 6)})` : ""}${p.lamports === 0 ? " (under the minimum, stays in the pot)" : ""}`,
    );
  }
  const toPay = payouts.filter((p) => p.lamports > 0);
  const total = toPay.reduce((n, p) => n + BigInt(p.lamports), 0n);
  Object.assign(run, { qualified: ranked.length, payouts: toPay.map((p) => ({ wallet: p.wallet, lamports: String(p.lamports) })) });
  if (!toPay.length) {
    report.note(pot === 0n ? "nothing to pay: the pot is empty" : "nothing to pay this week: the pot carries over");
    done(0);
  }
  console.log(`\npays ${solText(total, 6)} SOL to ${toPay.length} wallets, ${solText(pot - total, 6)} SOL stays in the pot`);

  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const instructions = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 5_000 + 1_000 * toPay.length }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }),
    ...toPay.map((p) => SystemProgram.transfer({ fromPubkey: treasury, toPubkey: new PublicKey(p.wallet), lamports: BigInt(p.lamports) })),
  ];
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: treasury, recentBlockhash: blockhash, instructions }).compileToV0Message());
  const sim = await simulate(connection, tx);
  if (!sim.ok) {
    report.fail("the payment passes simulation", sim.error);
    done(1);
  }
  report.ok(`the payment of ${solText(total, 6)} SOL passes simulation`);
  if (!send) {
    console.log("\nNothing was signed or sent.");
    done(0);
  }

  tx.sign([treasuryKey]);
  const signature = toBase58(tx.signatures[0]);
  const entry = {
    week: weekId(start), start, end: start + 7 * DAY, at: new Date().toISOString(), potLamports: pot.toString(), solUsd: price, signature,
    payouts: toPay.map((p) => ({ rank: p.rank, wallet: p.wallet, pnl: Number(p.pnl.toFixed(2)), lamports: String(p.lamports) })),
  };
  paid.pending = { signature, lastValidBlockHeight, entry };
  writeJson(PAID, paid);
  try {
    await sendAndConfirm(connection, { tx, blockhash, lastValidBlockHeight }, [treasuryKey]);
  } catch (e) {
    report.fail("the payment", `${clean(e)}. Run again: it checks whether this payment landed first`);
    done(1);
  }
  paid.weeks.push(entry);
  paid.pending = null;
  writeJson(PAID, paid);
  const left = pot - total;
  writeJson(PAGE_DATA, {
    weeks: paid.weeks.map((w) => ({ week: w.week, start: w.start, end: w.end, potLamports: w.potLamports, solUsd: w.solUsd, payouts: w.payouts.map((p) => ({ ...p, signature: w.signature })) })),
    reserveLamports: left.toString(),
    at: new Date().toISOString(),
  });
  report.ok(`paid ${solText(total, 6)} SOL to ${toPay.length} wallets: ${signature}`);
  console.log("Deploy the site so the leaderboard shows the payouts.");
  done(0, { signature });
} catch (e) {
  report.fail(`stopped: ${clean(e)}`);
  done(1);
}
