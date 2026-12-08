/**
 * Collects all of Tinted's revenue and pays it out, in one command:
 *   1. claims $TINTED's trading fees to the treasury (claim-fees.mjs)
 *   2. withdraws the Phoenix Flight builder fees to the treasury's USDC account (flight-fees.mjs)
 *   3. reads the treasury's USDC: the 1% prediction fee and the builder fees
 *   4. buys back and burns $TINTED (buy-and-burn.mjs) with all product revenue and 5/24 of the claimed trading fees
 *   5. pays the team 14/24 of the claimed trading fees
 *   The top traders' 5/24 stays in the treasury until scripts/token/leaderboard.mjs pays it out each week.
 *
 * A dry run by default. It prints the plan and simulates every step, nothing is signed or sent:
 *   node scripts/token/keeper.mjs --modules <folder>
 * For the owner only, every step for real, signed by the treasury:
 *   node scripts/token/keeper.mjs --modules <folder> --send
 *
 * Options:
 *   --team <address>         the team's wallet (default: TINTED_TEAM_ADDRESS in the wallet file)
 *   --min-usd <USD>          buy or pay only what is worth at least this (0: everything). Claims always take everything
 *   --sol-price <USD>        use this SOL price instead of Jupiter's
 *   --slippage <bps>         passed to buy-and-burn.mjs (100)
 *   --clear-pending          drop a buyback that a stopped run left unresolved, once checked on an explorer
 *   --simulate-as <address>  dry runs only: simulate the claim, buybacks and team payment as another wallet that holds
 *                            the SOL or USDC
 *   --pool <address>         dry runs only: run the token steps against another bonding curve pool, to check the path
 *   --modules, --env-file, --rpc   as in launch.mjs
 *
 * Shares, by the token's terms: of the 2.4% of volume claimed, 0.5% (5/24) buys back and burns, 0.5% (5/24) goes to the
 * week's top traders (leaderboard.mjs) and 1.4% (14/24) is the team's. The keeper never touches the traders' part; it
 * keeps that much SOL in the treasury. 100% of product revenue (Flight builder fee, prediction fee) buys back and burns. All USDC in the treasury
 * counts as product revenue.
 *
 * Never pays twice. What is owed is worked out from scripts/token/claims.json (every claim) less what
 * scripts/token/payouts.json says was already spent or paid. A payment is written there as pending, with its
 * signature, before it is sent, so a run that stops halfway is picked up by the next one: --send runs step by step,
 * stops at the first failure, and the same command resumes. Every run, dry runs included, goes to
 * scripts/token/log/keeper.json.
 */
import { spawn } from "node:child_process";
import { join } from "node:path";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import {
  BUYBACK_LOG, HERE, LAUNCH_RECORD, ROOT, RUN_LOG_DIR, SOL_MINT, USDC_MINT, addressOf, clean, connect, envPathLabel, flag,
  logRun, option, readJson, readVar, reporter, sendAndConfirm, signerOf, simulate, solText, stop, toBase58, writeJson,
} from "./lib.mjs";

const CLAIMS = join(HERE, "claims.json");
const PAYOUTS = join(HERE, "payouts.json");
/** SOL the treasury keeps for network fees and token accounts. */
const RESERVE = 10_000_000n;
// Of the 2.4% of volume claimed (in tenths of a percent of volume).
const BUYBACK_PARTS = 5n, TRADERS_PARTS = 5n, TEAM_PARTS = 14n, ALL_PARTS = 24n;

const send = flag("send");
for (const name of ["simulate-as", "sol-price", "pool"]) if (send && option(name)) stop(`--${name} is for dry runs.`);
const minUsd = Number(option("min-usd") ?? 0);
if (!(minUsd >= 0)) stop("--min-usd is an amount in USD, 0 or more.");
let team;
try {
  team = option("team") ? new PublicKey(option("team")) : addressOf("TEAM", PublicKey);
} catch {
  stop("--team is not a Solana address.");
}
if (!team) stop(`No team wallet: set TINTED_TEAM_ADDRESS in ${envPathLabel()} or pass --team <address>.`);

const connection = connect(Connection);
const report = reporter();
const run = { mode: send ? "send" : "dry-run", team: team.toBase58(), minUsd, steps: [] };
let failed = false;
const done = (code, extra = {}) => {
  const path = logRun("keeper", { ...run, ...extra, report: report.lines });
  console.log(`\nLogged to ${path}`);
  process.exit(code);
};
/** A failure: with --send it ends the run, so the next run starts from here. A dry run carries on to show the rest. */
const failure = (text, detail) => {
  report.fail(text, detail);
  failed = true;
  if (send) {
    console.log("\nStopped. Nothing after this step was done. Fix the cause and run the same command again: what is done is not repeated.");
    done(1);
  }
};

const usd = (n) => `$${n.toFixed(2)}`;
const usdcText = (micro) => (Number(micro) / 1e6).toFixed(2);
const sum = (rows, key) => rows.reduce((total, row) => total + BigInt(row[key]), 0n);
const heading = (n, text) => console.log(`\n${n}. ${text}`);

/** The options every script here shares, passed on to the ones the keeper runs, and the dry-run checks claim and buy take. */
const pass = (names) => names.flatMap((name) => (option(name) ? [`--${name}`, option(name)] : []));
const shared = pass(["modules", "env-file", "env", "rpc"]);
const checks = send ? [] : pass(["simulate-as", "pool"]);
/** Runs one of the scripts in this folder, its output indented under the step. Resolves to its exit code. */
function runScript(script, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(HERE, script), ...args, ...shared, ...(send ? ["--send"] : [])], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    const relay = (stream) => {
      let rest = "";
      const print = (line) => {
        // A native-bindings warning from a dependency, and the child's own log line: noise here.
        if (line.trim() && !/^bigint: Failed to load bindings|^Logged to /.test(line)) console.log(`   | ${line}`);
      };
      stream.on("data", (chunk) => {
        const lines = (rest + chunk).split("\n");
        rest = lines.pop();
        lines.forEach(print);
      });
      stream.on("end", () => print(rest));
    };
    relay(child.stdout);
    relay(child.stderr);
    child.on("close", (code) => resolve(code ?? 1));
  });
}
/** The entry a script just added to its run log, or null. */
const runLog = (name) => readJson(join(RUN_LOG_DIR, `${name}.json`), []);
const lastRun = (name, before) => {
  const runs = runLog(name);
  return runs.length > before ? runs[runs.length - 1] : null;
};

async function solPrice() {
  if (option("sol-price")) return Number(option("sol-price"));
  const key = readVar("JUPITER_API_KEY");
  const url = `${key ? "https://api.jup.ag" : "https://lite-api.jup.ag"}/price/v3?ids=${SOL_MINT}`;
  const answer = await fetch(url, { headers: key ? { "x-api-key": key } : {} }).then((r) => r.json()).catch(() => null);
  const price = Number(answer?.[SOL_MINT]?.usdPrice);
  if (!(price > 0)) stop("Could not read the SOL price from Jupiter, which the $20 rule needs. Try again, or pass --sol-price <USD> to a dry run.");
  return price;
}

const treasuryKey = send ? signerOf("TREASURY", Keypair) ?? stop(`TINTED_TREASURY_SECRET is not in ${envPathLabel()}.`) : null;
const treasury = treasuryKey?.publicKey ?? addressOf("TREASURY", PublicKey) ?? stop(`TINTED_TREASURY_ADDRESS is not in ${envPathLabel()}.`);
if (team.equals(treasury)) stop("--team is the treasury itself.");
const usdcAccount = getAssociatedTokenAddressSync(new PublicKey(USDC_MINT), treasury, true);
const readUsdc = () => connection.getTokenAccountBalance(usdcAccount, "confirmed").then((r) => BigInt(r.value.amount)).catch(() => 0n);

/** What payouts.json holds. Written only by a run that sends. */
const payouts = readJson(PAYOUTS, { team: [], buybacks: [], pending: null });
const savePayouts = () => send && writeJson(PAYOUTS, payouts);

/** Where a sent transaction stands: "landed", "failed" (it moved nothing), or "waiting" (it may still land). */
async function standing(signature, validUntil) {
  const { value } = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
  const status = value[0];
  if (status?.err) return "failed";
  if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) return "landed";
  return (await connection.getBlockHeight("confirmed")) > validUntil ? "failed" : "waiting";
}

/**
 * Whether a buyback landed. First from src/data/token-buybacks.json, which buy-and-burn.mjs writes the moment its buy
 * lands; else from the chain, by the signature buy-and-burn.mjs logs before it sends. A buy that landed without
 * reaching the buyback log is added to it here, in the same format. Returns "landed", "failed", "waiting" or "unknown".
 */
async function settleBuyback(pending) {
  const entry = readJson(BUYBACK_LOG, []).slice(pending.logLength).find((b) => b.spentToken === pending.token && Math.abs(b.spent - pending.spent) < 1e-9);
  const count = (signature) => {
    payouts.buybacks.push({ at: pending.at, token: pending.token, amount: pending.amount, signature });
    return "landed";
  };
  if (entry) return count(entry.signature);
  if (!pending.buySignature) return "unknown";
  const state = await standing(pending.buySignature, pending.validUntil);
  if (state !== "landed") return state;
  if (send) {
    const supply = await connection.getTokenSupply(new PublicKey(pending.mint), "confirmed");
    const log = readJson(BUYBACK_LOG, []);
    log.push({ signature: pending.buySignature, time: Date.now(), spent: pending.spent, spentToken: pending.token, burned: Number(pending.least) / 1e6, supplyAfter: Number(supply.value.amount) / 1e6, signatures: [pending.buySignature] });
    writeJson(BUYBACK_LOG, log);
    report.note("the buy landed without reaching the buyback log: added to src/data/token-buybacks.json");
  }
  return count(pending.buySignature);
}

/**
 * A payment a stopped run left as pending: settled from the chain or the buyback log before anything else, so it
 * is counted once and never paid twice. A dry run works it out the same way and writes nothing.
 */
async function settlePending() {
  const pending = payouts.pending;
  if (!pending) return;
  console.log(`\nA ${pending.kind === "team" ? "team payment" : "buyback"} from ${pending.at} was left pending. Checking it first.`);
  if (pending.kind === "team") {
    const state = await standing(pending.signature, pending.lastValidBlockHeight);
    if (state === "waiting") stop("The team payment is still on its way. Run again in a minute.");
    if (state === "landed") {
      payouts.team.push({ at: pending.at, lamports: pending.lamports, to: pending.to, signature: pending.signature });
      report.ok(`the team payment of ${solText(pending.lamports)} SOL landed: ${pending.signature}`);
    } else report.note(`the team payment never landed and no longer can, so it is still owed: ${pending.signature}`);
  } else {
    const state = await settleBuyback(pending);
    if (state === "waiting") stop("The buyback is still on its way. Run again in a minute.");
    if (state === "landed") report.ok(`the ${pending.token} buyback landed: ${payouts.buybacks.at(-1).signature}`);
    else if (state === "failed") report.note(`the ${pending.token} buyback never landed and no longer can: ${pending.buySignature}`);
    else if (flag("clear-pending")) report.note("dropped, as asked with --clear-pending");
    else {
      stop(
        `A buyback of ${pending.spent} ${pending.token} started at ${pending.at} and the run stopped before it could tell whether it\n` +
          "was sent. Check the treasury's transactions after that time on an explorer:\n" +
          `  https://solscan.io/account/${treasury.toBase58()}\n` +
          "If no buy is there, run again with --clear-pending. If one is, add it to src/data/token-buybacks.json and\n" +
          "scripts/token/payouts.json first.",
      );
    }
  }
  payouts.pending = null;
  savePayouts();
}

/** One buyback through buy-and-burn.mjs, recorded as pending before it starts and settled once it ends. */
async function buyback(token, amount) {
  const spent = token === "SOL" ? Number(amount) / 1e9 : Number(amount) / 1e6;
  const amountText = token === "SOL" ? solText(amount, 9) : (Number(amount) / 1e6).toFixed(6);
  const pending = { kind: "buyback", at: new Date().toISOString(), token, amount: amount.toString(), spent, logLength: readJson(BUYBACK_LOG, []).length };
  if (send) {
    payouts.pending = pending;
    savePayouts();
  }
  const before = runLog("buy-and-burn").length;
  const code = await runScript("buy-and-burn.mjs", [`--${token.toLowerCase()}`, amountText, ...pass(["slippage"]), ...checks]);
  const result = lastRun("buy-and-burn", before);
  if (!send) {
    run.steps.push({ step: `buyback ${token}`, amount: amount.toString(), simulated: code === 0 });
    if (code === 0 && !result?.notLaunched) report.ok(`the ${token} buyback passes simulation`);
    else if (code !== 0) failure(`the ${token} buyback passes simulation`);
    return;
  }
  // buy-and-burn.mjs has ended. It logs the buy's signature before sending it; without one, nothing was sent.
  Object.assign(pending, { buySignature: result?.buySignature ?? null, validUntil: result?.buyValidUntil ?? 0, least: result?.least ?? "0", mint: result?.mint ?? null });
  payouts.pending = pending;
  savePayouts();
  const state = await settleBuyback(pending);
  if (state === "waiting") failure(`the ${token} buyback`, "it was sent and may still land. Run again in a minute: the next run checks it before anything else");
  payouts.pending = null;
  savePayouts();
  const signature = state === "landed" ? payouts.buybacks.at(-1).signature : null;
  run.steps.push({ step: `buyback ${token}`, amount: amount.toString(), signature });
  if (code !== 0) failure(`the ${token} buyback`, signature ? "the buy landed and is counted; the rest of its burn did not, and the next buyback burns it" : "nothing was bought");
  else report.ok(`bought back and burned with ${spent} ${token}: ${signature}`);
}

/** The team's share, as one SOL transfer from the treasury. Recorded as pending, with its signature, before it is sent. */
async function payTeam(lamports, held) {
  // A dry run may simulate the transfer from another wallet that holds the SOL.
  const from = !send && option("simulate-as") ? new PublicKey(option("simulate-as")) : treasury;
  if (!from.equals(treasury)) held = BigInt(await connection.getBalance(from, "confirmed"));
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const instructions = [ComputeBudgetProgram.setComputeUnitLimit({ units: 10_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }), SystemProgram.transfer({ fromPubkey: from, toPubkey: team, lamports })];
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: from, recentBlockhash: blockhash, instructions }).compileToV0Message());
  if (!send && held < lamports + RESERVE) {
    report.note(`not simulated: the treasury holds ${solText(held)} SOL until the claims above are sent`);
    return;
  }
  const sim = await simulate(connection, tx, [team]);
  if (!sim.ok) return failure(`the team payment of ${solText(lamports)} SOL passes simulation`, sim.error);
  report.ok(`the team payment of ${solText(lamports)} SOL to ${team.toBase58()} passes simulation${from.equals(treasury) ? "" : ` (simulated from ${from.toBase58()})`}`);
  if (!send) return;
  tx.sign([treasuryKey]);
  const signature = toBase58(tx.signatures[0]);
  payouts.pending = { kind: "team", at: new Date().toISOString(), lamports: lamports.toString(), to: team.toBase58(), signature, lastValidBlockHeight };
  savePayouts();
  try {
    await sendAndConfirm(connection, { tx, blockhash, lastValidBlockHeight }, [treasuryKey]);
  } catch (e) {
    // Left pending: the next run asks the chain whether it landed before it pays anything.
    return failure("the team payment", `${clean(e)}. Run again: it checks whether this payment landed first`);
  }
  payouts.team.push({ at: payouts.pending.at, lamports: lamports.toString(), to: team.toBase58(), signature });
  payouts.pending = null;
  savePayouts();
  run.steps.push({ step: "team", lamports: lamports.toString(), signature });
  report.ok(`paid the team ${solText(lamports)} SOL: ${signature}`);
}

try {
  const price = await solPrice();
  const minLamports = BigInt(Math.ceil((minUsd / price) * 1e9));
  const solUsd = (lamports) => (Number(lamports) / 1e9) * price;
  const record = readJson(LAUNCH_RECORD, {});
  const launched = Boolean(record.pool ?? option("pool"));
  const [solHeld, usdcHeld] = await Promise.all([connection.getBalance(treasury, "confirmed").then(BigInt), readUsdc()]);

  console.log(send ? "Keeper: collecting and paying out Tinted's revenue" : "Keeper dry run: the plan and its simulations. Nothing is signed or sent.");
  console.log(`treasury  ${treasury.toBase58()}  ${solText(solHeld)} SOL, ${usdcText(usdcHeld)} USDC`);
  console.log(`team      ${team.toBase58()}`);
  console.log(`rule      claim everything, ${minUsd > 0 ? `buy or pay only from ${usd(minUsd)} (SOL at ${usd(price)}: ${solText(minLamports)} SOL)` : "pay out everything"}`);
  if (option("pool")) console.log(`check     the token steps run against the pool ${option("pool")} (a check of another pool)`);
  Object.assign(run, { treasury: treasury.toBase58(), solPrice: price, launched, otherPool: option("pool") ?? null });
  await settlePending();

  // 1. The token's trading fees.
  heading(1, "Token trading fees");
  let claimedNow = 0n;
  if (!launched) report.note("skipped: $TINTED is not launched yet (src/data/token.json holds no pool)");
  else {
    const before = runLog("claim-fees").length;
    const claimsBefore = sum(readJson(CLAIMS, []), "lamports");
    const code = await runScript("claim-fees.mjs", ["--min", "0", ...checks]);
    // Sent: what arrived, from claims.json. A dry run: what the claim would bring.
    claimedNow = send ? sum(readJson(CLAIMS, []), "lamports") - claimsBefore : BigInt(lastRun("claim-fees", before)?.claimed ?? 0);
    run.steps.push({ step: "claim token fees", lamports: claimedNow.toString() });
    if (code !== 0) failure("the token fee claim");
  }

  // 2. The Flight builder fees.
  heading(2, "Flight builder fees");
  const flightBefore = runLog("flight-fees").length;
  const flightCode = await runScript("flight-fees.mjs", ["--min-usd", "0"]);
  const flight = lastRun("flight-fees", flightBefore);
  const withdrawn = BigInt(flight?.withdraw ?? 0);
  run.steps.push({ step: "withdraw Flight fees", usdc: withdrawn.toString(), signature: flight?.signature ?? null });
  if (flightCode !== 0) failure("the Flight fee withdrawal");

  // 3. Product revenue now in the treasury, and what is owed.
  heading(3, "The plan");
  const usdcNow = send ? await readUsdc() : usdcHeld + withdrawn;
  const solNow = send ? BigInt(await connection.getBalance(treasury, "confirmed")) : solHeld + claimedNow;
  const claimed = sum(readJson(CLAIMS, []), "lamports") + (send ? 0n : claimedNow);
  const buybackSpent = sum(payouts.buybacks.filter((b) => b.token === "SOL"), "amount");
  const teamPaid = sum(payouts.team, "lamports");
  const owed = (parts, paid) => {
    const due = (claimed * parts) / ALL_PARTS - paid;
    return due > 0n ? due : 0n;
  };
  const buybackSol = owed(BUYBACK_PARTS, buybackSpent);
  const teamSol = owed(TEAM_PARTS, teamPaid);
  // The top traders' share not paid out yet: leaderboard.mjs pays it, the keeper leaves it in the treasury.
  const tradersPaid = readJson(join(HERE, "leaderboard-payouts.json"), { weeks: [] }).weeks.reduce((n, w) => n + sum(w.payouts, "lamports"), 0n);
  const tradersHeld = owed(TRADERS_PARTS, tradersPaid);
  console.log(`   trading fees claimed, all runs   ${solText(claimed, 6)} SOL${send ? "" : " (with this run's claim)"}`);
  console.log(`   buyback share 5/24               ${solText((claimed * BUYBACK_PARTS) / ALL_PARTS, 6)} SOL, ${solText(buybackSpent, 6)} already spent`);
  console.log(`   top traders share 5/24           ${solText((claimed * TRADERS_PARTS) / ALL_PARTS, 6)} SOL, ${solText(tradersPaid, 6)} already paid (leaderboard.mjs), ${solText(tradersHeld, 6)} kept`);
  console.log(`   team share 14/24                 ${solText((claimed * TEAM_PARTS) / ALL_PARTS, 6)} SOL, ${solText(teamPaid, 6)} already paid`);
  console.log(`   product revenue in the treasury  ${usdcText(usdcNow)} USDC${!send && withdrawn > 0n ? ` (with this run's Flight withdrawal)` : ""}`);
  const doSol = launched && buybackSol > 0n && buybackSol >= minLamports;
  const doUsdc = launched && usdcNow > 0n && Number(usdcNow) / 1e6 >= minUsd;
  const doTeam = teamSol > 0n && teamSol >= minLamports;
  const line = (yes, text, why) => console.log(`   ${yes ? "->" : "  "} ${text}${yes ? "" : `: ${why}`}`);
  console.log("");
  const why = (amount, needsToken = true) => (amount === 0n ? "nothing owed" : needsToken && !launched ? "waits for the launch" : `waits until it is worth ${usd(minUsd)}`);
  line(doSol, `buy back and burn with ${solText(buybackSol, 6)} SOL (${usd(solUsd(buybackSol))})`, why(buybackSol));
  line(doUsdc, `buy back and burn with ${usdcText(usdcNow)} USDC`, why(usdcNow));
  line(doTeam, `pay the team ${solText(teamSol, 6)} SOL (${usd(solUsd(teamSol))})`, why(teamSol, false));
  Object.assign(run, { claimed: claimed.toString(), buybackSol: buybackSol.toString(), teamSol: teamSol.toString(), usdc: usdcNow.toString(), doSol, doUsdc, doTeam });
  const needSol = (doSol ? buybackSol : 0n) + (doTeam ? teamSol : 0n);
  if (needSol > 0n && solNow < needSol + tradersHeld + RESERVE) {
    failure(
      "the treasury holds the SOL for this",
      `it holds ${solText(solNow)} SOL${send ? "" : " after the claim"}, the plan needs ${solText(needSol)}, the top traders' ${solText(tradersHeld)} stays and ${solText(RESERVE)} is kept for network fees. ` +
        "Send the treasury a little SOL for fees, or if it held enough before, check what spent it",
    );
  }

  // 4 to 6. The buybacks and the team's share, each only once the one before it went through.
  heading(4, "Buyback with SOL");
  if (!doSol) report.note("nothing to do");
  else if (!send && solHeld < buybackSol + 10_000_000n && !option("simulate-as")) report.note(`not simulated: the treasury holds ${solText(solHeld)} SOL until the claim above is sent (--simulate-as <funded wallet> simulates it)`);
  else await buyback("SOL", buybackSol);

  heading(5, "Buyback with USDC");
  if (!doUsdc) report.note("nothing to do");
  else if (!send && usdcHeld < usdcNow && !option("simulate-as")) report.note(`not simulated: the treasury holds ${usdcText(usdcHeld)} USDC until the withdrawal above is sent`);
  else await buyback("USDC", send ? await readUsdc() : usdcNow);

  heading(6, "Team payment");
  if (!doTeam) report.note("nothing to do");
  else await payTeam(teamSol, send ? BigInt(await connection.getBalance(treasury, "confirmed")) : solHeld);

  const spentSol = sum(payouts.buybacks.filter((b) => b.token === "SOL"), "amount");
  const spentUsdc = sum(payouts.buybacks.filter((b) => b.token === "USDC"), "amount");
  console.log(`\nAll runs: ${solText(spentSol, 6)} SOL and ${usdcText(spentUsdc)} USDC spent on buybacks, ${solText(sum(payouts.team, "lamports"), 6)} SOL paid to the team (scripts/token/payouts.json).`);
  if (send && payouts.buybacks.length) console.log("Deploy the site so /token shows the new buybacks.");
  if (!send) console.log(failed ? "\nSome steps did not pass simulation: see the FAIL lines. Nothing was signed or sent." : "\nNothing was signed or sent.");
  done(failed ? 1 : 0);
} catch (e) {
  report.fail(`stopped: ${clean(e)}`);
  done(1);
}
