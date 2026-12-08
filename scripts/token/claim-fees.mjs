/**
 * Claims the trading fees $TINTED has earned to the treasury: from its bonding curve, and once it has
 * graduated, from the locked liquidity in its Meteora pool.
 *
 * A dry run by default. It reads what there is to claim and simulates the claim, nothing is signed or sent:
 *   node scripts/token/claim-fees.mjs --modules <folder>
 * For the owner only, the claim itself, signed by the treasury:
 *   node scripts/token/claim-fees.mjs --modules <folder> --send
 *
 * Options:
 *   --min <SOL>          leave fees where they are until they are worth this much (0: claim everything)
 *   --payer launch       the launch wallet pays the network fee, for when the treasury holds no SOL
 *   --pool <address>     dry runs only: check another bonding curve pool, simulated as its own fee claimer
 *   --simulate-as <address>  dry runs only: another wallet pays the network fee in the simulation
 *   --env-file, --rpc    as in launch.mjs
 *
 * Meteora keeps a fifth of the 3% fee before anything is claimable. What arrives is 2.4% of volume, and the
 * script prints how that divides by the token's terms: 0.5% of volume to $TINTED buybacks, 0.5% to the week's top
 * traders, 1.4% to the team. Nothing is paid on from here: keeper.mjs spends the buyback part and pays the team its part,
 * and leaderboard.mjs pays the top traders theirs.
 * Sent claims are added to scripts/token/claims.json; every run, dry runs included, to scripts/token/log/claim-fees.json.
 */
import { join } from "node:path";
import {
  HERE, LAUNCH_RECORD, SOL_MINT, USDC_MINT, addressOf, clean, connect, envPathLabel, flag, logRun, modules, option,
  readJson, reporter, sendAndConfirm, signerOf, simulate, solText, stop, writeJson,
} from "./lib.mjs";

const tools = modules();
const { DAMM_V2_MIGRATION_FEE_ADDRESS, DynamicBondingCurveClient, deriveDammV2PoolAddress } = tools("@meteora-ag/dynamic-bonding-curve-sdk");
const { CpAmm, getTokenProgram, getUnClaimLpFee } = tools("@meteora-ag/cp-amm-sdk");
const { ComputeBudgetProgram, Connection, Keypair, PublicKey, TransactionMessage, VersionedTransaction } = tools("@solana/web3.js");
const { getAssociatedTokenAddressSync } = tools("@solana/spl-token");

// Of the 2.4% of volume that is claimed here, by the token's terms (in tenths of a percent of volume).
const PARTS = [["$TINTED buybacks", 5n], ["top traders", 5n], ["team", 14n]];
const CLAIMS = join(HERE, "claims.json");

const send = flag("send");
const otherPool = option("pool");
for (const name of ["pool", "simulate-as"]) if (send && option(name)) stop(`--${name} is for dry runs.`);
const least = BigInt(Math.round(Number(option("min") ?? 0) * 1e9));
const SOL = new PublicKey(SOL_MINT);
const connection = connect(Connection);
const dbc = new DynamicBondingCurveClient(connection, "confirmed");
const amm = new CpAmm(connection);
const report = reporter();
const run = { mode: send ? "send" : "dry-run", claims: [] };
const done = (code, extra = {}) => {
  const path = logRun("claim-fees", { ...run, ...extra, report: report.lines });
  console.log(`\nLogged to ${path}`);
  process.exit(code);
};

const record = readJson(LAUNCH_RECORD, {});
const poolAddress = otherPool ? new PublicKey(otherPool) : record.pool ? new PublicKey(record.pool) : null;
if (!poolAddress) {
  console.log("$TINTED has not been launched: src/data/token.json holds no pool. There is nothing to claim.");
  done(0, { notLaunched: true });
}

// The treasury signs only a run that sends.
const treasuryKey = send ? signerOf("TREASURY", Keypair) ?? stop(`TINTED_TREASURY_SECRET is not in ${envPathLabel()}.`) : null;
const payerKey = send && option("payer") === "launch" ? signerOf("LAUNCH", Keypair) ?? stop(`TINTED_LAUNCH_SECRET is not in ${envPathLabel()}.`) : treasuryKey;

/** Simulates a claim, and sends it when asked. Returns the lamports that reached the fee claimer. */
async function claim(feeClaimer, payer, instructions, source, expected) {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const all = [ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }), ...instructions.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId))];
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: all }).compileToV0Message());
  const before = await connection.getBalance(feeClaimer);
  const sim = await simulate(connection, tx, [feeClaimer]);
  if (!sim.ok) {
    report.fail(`the claim from ${source} passes simulation`, sim.error);
    return 0n;
  }
  const gain = BigInt((sim.accounts[0]?.lamports ?? before) - before);
  report.ok(`the claim from ${source} passes simulation: the fee claimer gains ${solText(gain, 6)} SOL`);
  run.claims.push({ source, expected: expected.toString(), simulatedGain: gain.toString() });
  if (!send) return expected;
  const signature = await sendAndConfirm(connection, { tx, blockhash, lastValidBlockHeight }, payer.equals(treasuryKey.publicKey) ? [treasuryKey] : [payerKey, treasuryKey]);
  const arrived = BigInt((await connection.getBalance(feeClaimer, "confirmed")) - before);
  const ledger = readJson(CLAIMS, []);
  ledger.push({ at: new Date().toISOString(), source, lamports: arrived.toString(), signature });
  writeJson(CLAIMS, ledger);
  report.note(`claimed: ${signature}`);
  // Fees keep coming in between the reading and the claim, so what counts is what arrived.
  return arrived;
}

try {
  const found = await dbc.state.getPool(poolAddress);
  const state = found?.poolState ?? found;
  if (!state) {
    console.log(`The pool ${poolAddress.toBase58()} is not on the chain. There is nothing to claim.`);
    done(0);
  }
  const config = await dbc.state.getPoolConfig(state.config);
  const mint = state.baseMint;
  const treasury = otherPool ? config.feeClaimer : addressOf("TREASURY", PublicKey) ?? stop(`TINTED_TREASURY_ADDRESS is not in ${envPathLabel()}.`);
  if (!config.feeClaimer.equals(treasury)) stop(`The treasury ${treasury.toBase58()} is not the fee claimer of this pool's config.`);
  const payer = payerKey?.publicKey ?? (option("simulate-as") ? new PublicKey(option("simulate-as")) : null) ?? (option("payer") === "launch" ? addressOf("LAUNCH", PublicKey) : null) ?? treasury;

  console.log(`${send ? "Claiming" : "Dry run of claiming"} the trading fees of ${otherPool ? `the pool ${otherPool} (a check of another pool)` : "$TINTED"}`);
  console.log(`fee claimer  ${treasury.toBase58()}  ${solText(await connection.getBalance(treasury))} SOL`);
  if (!payer.equals(treasury)) console.log(`payer        ${payer.toBase58()}  ${solText(await connection.getBalance(payer))} SOL`);
  console.log(`pool         ${poolAddress.toBase58()}`);
  const filled = BigInt(state.quoteReserve.toString()), fillsAt = BigInt(config.migrationQuoteThreshold.toString());
  console.log(`curve        ${solText(filled)} of ${solText(fillsAt)} SOL${filled >= fillsAt ? ": full" : ""}\n`);
  Object.assign(run, { pool: poolAddress.toBase58(), mint: mint.toBase58(), feeClaimer: treasury.toBase58(), otherPool: Boolean(otherPool) });
  if ((await connection.getBalance(payer)) < 3_000_000) report.note("the paying wallet holds very little SOL. A claim costs a network fee: send it 0.01 SOL, or pass --payer launch.");

  let claimed = 0n;
  // What the curve has earned for the fee claimer and not yet handed over.
  const fees = await dbc.state.getPoolFeeMetrics(poolAddress);
  const onCurve = BigInt(fees.current.partnerQuoteFee.toString());
  report.note(`${solText(onCurve, 6)} SOL to claim from the curve${onCurve > 0n && onCurve < least ? `, below the smallest claim of ${solText(least)}: left there for now` : ""}`);
  if (onCurve >= least && onCurve > 0n) {
    const built = await dbc.partner.claimPartnerTradingFee({ feeClaimer: treasury, payer, pool: poolAddress, maxBaseAmount: fees.current.partnerBaseFee, maxQuoteAmount: fees.current.partnerQuoteFee });
    claimed += await claim(treasury, payer, built.instructions, "the curve", onCurve);
  }

  // After graduation the token trades in a Meteora pool, where the locked liquidity earns the fees.
  const graduated = deriveDammV2PoolAddress(DAMM_V2_MIGRATION_FEE_ADDRESS[config.migrationFeeOption], mint, SOL);
  if (await amm.isPoolExist(graduated)) {
    const poolState = await amm.fetchPoolState(graduated);
    const baseIsA = poolState.tokenAMint.equals(mint);
    const positions = (await amm.getPositionsByUser(treasury)).filter((p) => p.positionState.pool.equals(graduated));
    report.note(`graduated to ${graduated.toBase58()}, where the fee claimer holds ${positions.length} position${positions.length === 1 ? "" : "s"}`);
    for (const position of positions) {
      const unclaimed = getUnClaimLpFee(poolState, position.positionState);
      const inSol = BigInt((baseIsA ? unclaimed.feeTokenB : unclaimed.feeTokenA).toString());
      report.note(`${solText(inSol, 6)} SOL to claim from the Meteora pool${inSol > 0n && inSol < least ? `, below the smallest claim of ${solText(least)}: left there for now` : ""}`);
      if (inSol < least || inSol === 0n) continue;
      const built = await amm.claimPositionFee({
        pool: graduated,
        tokenAMint: poolState.tokenAMint,
        tokenBMint: poolState.tokenBMint,
        tokenAVault: poolState.tokenAVault,
        tokenBVault: poolState.tokenBVault,
        tokenAProgram: getTokenProgram(poolState.tokenAFlag),
        tokenBProgram: getTokenProgram(poolState.tokenBFlag),
        owner: treasury,
        feePayer: payer,
        position: position.position,
        positionNftAccount: position.positionNftAccount,
      });
      claimed += await claim(treasury, payer, built.instructions, "the Meteora pool", inSol);
    }
  } else if (filled >= fillsAt) report.note("the curve is full and its Meteora pool is not there yet: Meteora moves it within a few minutes");

  if (claimed > 0n) {
    console.log(`\n${send ? "Claimed" : "A run with --send would claim"} ${solText(claimed, 6)} SOL. By the token's terms that is:`);
    run.split = {};
    for (const [name, tenths] of PARTS) {
      const part = (claimed * tenths) / 24n;
      run.split[name] = part.toString();
      console.log(`  ${name.padEnd(17)} ${solText(part, 6)} SOL`);
    }
  } else console.log("\nNothing to claim right now.");
  run.claimed = claimed.toString();

  // Product fees reach the treasury on their own: the 1% prediction fee in USDC. Shown so a buyback can spend them.
  if (!otherPool) {
    const usdc = await connection.getTokenAccountBalance(getAssociatedTokenAddressSync(new PublicKey(USDC_MINT), treasury, true)).catch(() => null);
    if (usdc) console.log(`Treasury USDC from product fees: ${usdc.value.uiAmountString} (spend with buy-and-burn.mjs --usdc)`);
  }
  const total = readJson(CLAIMS, []).reduce((sum, entry) => sum + BigInt(entry.lamports), 0n);
  if (total > 0n) console.log(`Claimed so far, all runs: ${solText(total, 6)} SOL (scripts/token/claims.json)`);
  if (!send) console.log("Nothing was signed or sent.");
  done(0);
} catch (e) {
  report.fail(`stopped: ${clean(e)}`);
  done(1);
}
