/**
 * Buys $TINTED with the treasury's fees and burns what was bought.
 *
 * A dry run by default. It prices the buy and simulates it, nothing is signed or sent:
 *   node scripts/token/buy-and-burn.mjs --modules <folder> --sol 1
 *   node scripts/token/buy-and-burn.mjs --modules <folder> --usdc 100
 * For the owner only, the buyback itself, signed by the treasury:
 *   node scripts/token/buy-and-burn.mjs --modules <folder> --sol 1 --send
 *
 * Options:
 *   --sol <amount>          spend exactly this much SOL (claimed token fees). Bought on Meteora: on the curve,
 *                           or after graduation in its pool
 *   --usdc <amount>         spend exactly this much USDC (product fees). Routed by Jupiter
 *   --slippage <bps>        how far the price may move before the buy is called off, in hundredths of a percent (100)
 *   --from launch           the launch wallet buys instead of the treasury
 *   --simulate-as <address> dry runs only: simulate as another wallet that holds the SOL or USDC
 *   --pool <address>        dry runs only: buy the token of another bonding curve pool, to check the path
 *   --env-file, --rpc       as in launch.mjs
 *
 * The buy and the burn are one transaction: it spends exactly the amount asked and burns the least the buy may
 * receive, so the buy cannot land without the burn. A price that moved in the buyer's favour leaves a little more,
 * which a second transaction burns at once before closing the token account. The wallet ends with none of the token.
 * Sent buybacks are added to src/data/token-buybacks.json, which the /token page shows; every run, dry runs
 * included, to scripts/token/log/buy-and-burn.json.
 */
import {
  BUYBACK_LOG, LAUNCH_RECORD, SOL_MINT, TOKEN, USDC_MINT, addressOf, clean, connect, envPathLabel, flag, logRun, modules,
  option, readJson, readVar, reporter, sendAndConfirm, signerOf, simulate, solText, stop, toBase58, tokenText, writeJson,
} from "./lib.mjs";

const tools = modules();
const { DAMM_V2_MIGRATION_FEE_ADDRESS, DynamicBondingCurveClient, SwapMode: DbcSwapMode, deriveDammV2PoolAddress, getCurrentPoint: dbcPoint } = tools("@meteora-ag/dynamic-bonding-curve-sdk");
const { CpAmm, SwapMode, getCurrentPoint, getTokenProgram } = tools("@meteora-ag/cp-amm-sdk");
const { ComputeBudgetProgram, Connection, Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } = tools("@solana/web3.js");
const { AccountLayout, createBurnCheckedInstruction, createCloseAccountInstruction, getAssociatedTokenAddressSync } = tools("@solana/spl-token");
const BN = tools("bn.js");

const send = flag("send");
const otherPool = option("pool");
for (const name of ["simulate-as", "pool"]) if (send && option(name)) stop(`--${name} is for dry runs.`);
const solAmount = option("sol"), usdcAmount = option("usdc");
if ((solAmount === undefined) === (usdcAmount === undefined)) stop("Pass one of --sol <amount> or --usdc <amount>.");
const spendToken = solAmount !== undefined ? "SOL" : "USDC";
const spend = Number(solAmount ?? usdcAmount);
if (!(spend > 0)) stop(`--${spendToken.toLowerCase()} is an amount above zero.`);
const slippage = Number(option("slippage") ?? 100);
if (!(slippage >= 0 && slippage <= 2000)) stop("--slippage is from 0 to 2000 hundredths of a percent.");
const units = BigInt(Math.round(spend * (spendToken === "SOL" ? 1e9 : 1e6)));

const SOL = new PublicKey(SOL_MINT), USDC = new PublicKey(USDC_MINT);
const connection = connect(Connection);
const dbc = new DynamicBondingCurveClient(connection, "confirmed");
const amm = new CpAmm(connection);
const report = reporter();
const run = { mode: send ? "send" : "dry-run", spend, spendToken, slippageBps: slippage };
const done = (code, extra = {}) => {
  const path = logRun("buy-and-burn", { ...run, ...extra, report: report.lines });
  console.log(`\nLogged to ${path}`);
  process.exit(code);
};

const record = readJson(LAUNCH_RECORD, {});
const poolAddress = otherPool ? new PublicKey(otherPool) : record.pool ? new PublicKey(record.pool) : null;
if (!poolAddress) {
  console.log("$TINTED has not been launched: src/data/token.json holds no pool. There is nothing to buy.");
  done(0, { notLaunched: true });
}

const walletName = option("from") === "launch" ? "LAUNCH" : "TREASURY";
const buyerKey = send ? signerOf(walletName, Keypair) ?? stop(`TINTED_${walletName}_SECRET is not in ${envPathLabel()}.`) : null;
const buyer = buyerKey?.publicKey ?? (option("simulate-as") ? new PublicKey(option("simulate-as")) : addressOf(walletName, PublicKey)) ?? stop(`TINTED_${walletName}_ADDRESS is not in ${envPathLabel()}.`);

async function build(instructions, computeUnits, tables = []) {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const all = [ComputeBudgetProgram.setComputeUnitLimit({ units: computeUnits }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 }), ...instructions.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId))];
  return { tx: new VersionedTransaction(new TransactionMessage({ payerKey: buyer, recentBlockhash: blockhash, instructions: all }).compileToV0Message(tables)), blockhash, lastValidBlockHeight };
}

/** Jupiter's route for an exact amount in, as instructions this script can add the burn to. */
async function jupiter(mint) {
  const key = (readVar("JUPITER_API_KEY") ?? "").trim();
  const base = key ? "https://api.jup.ag/swap/v1" : "https://lite-api.jup.ag/swap/v1";
  const headers = { "content-type": "application/json", ...(key ? { "x-api-key": key } : {}) };
  const quote = await fetch(`${base}/quote?inputMint=${USDC_MINT}&outputMint=${mint.toBase58()}&amount=${units}&slippageBps=${slippage}&swapMode=ExactIn`, { headers }).then((r) => r.json());
  if (!quote?.outAmount) throw new Error(`Jupiter has no route: ${quote?.error ?? "no answer"}`);
  const res = await fetch(`${base}/swap-instructions`, { method: "POST", headers, body: JSON.stringify({ quoteResponse: quote, userPublicKey: buyer.toBase58(), wrapAndUnwrapSol: true, dynamicComputeUnitLimit: false }) }).then((r) => r.json());
  if (!res?.swapInstruction) throw new Error(`Jupiter would not build the swap: ${res?.error ?? "no answer"}`);
  const ix = (i) => new TransactionInstruction({ programId: new PublicKey(i.programId), keys: i.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })), data: Buffer.from(i.data, "base64") });
  const instructions = [...(res.setupInstructions ?? []), res.swapInstruction, ...(res.cleanupInstruction ? [res.cleanupInstruction] : [])].map(ix);
  const tables = (await Promise.all((res.addressLookupTableAddresses ?? []).map((a) => connection.getAddressLookupTable(new PublicKey(a))))).map((t) => t.value).filter(Boolean);
  return { expected: BigInt(quote.outAmount), least: BigInt(quote.otherAmountThreshold), route: quote.routePlan.map((r) => r.swapInfo.label).join(" > "), instructions, tables };
}

try {
  const found = await dbc.state.getPool(poolAddress);
  const state = found?.poolState ?? found;
  if (!state) stop(`The pool ${poolAddress.toBase58()} is not on the chain.`);
  const config = await dbc.state.getPoolConfig(state.config);
  const mint = state.baseMint;
  const holding = getAssociatedTokenAddressSync(mint, buyer);
  const graduatedPool = deriveDammV2PoolAddress(DAMM_V2_MIGRATION_FEE_ADDRESS[config.migrationFeeOption], mint, SOL);
  const graduated = await amm.isPoolExist(graduatedPool);
  const label = otherPool ? "the token" : `$${TOKEN.symbol}`;
  const symbol = otherPool ? "tokens" : TOKEN.symbol;

  const balance = await connection.getBalance(buyer);
  const usdcAccount = getAssociatedTokenAddressSync(USDC, buyer, true);
  const usdcHeld = spendToken === "USDC" ? BigInt((await connection.getTokenAccountBalance(usdcAccount).catch(() => null))?.value.amount ?? 0) : 0n;
  console.log(`${send ? "Buying and burning" : "Dry run of buying and burning"} ${label} for exactly ${spend} ${spendToken}${otherPool ? ` (a check against the pool ${otherPool})` : ""}`);
  console.log(`buyer  ${buyer.toBase58()}  ${solText(balance)} SOL${spendToken === "USDC" ? `, ${(Number(usdcHeld) / 1e6).toFixed(2)} USDC` : ""}${option("simulate-as") ? " (simulated, nothing is signed)" : ""}`);
  console.log(`mint   ${mint.toBase58()}`);
  Object.assign(run, { buyer: buyer.toBase58(), simulatedAs: option("simulate-as") ?? null, mint: mint.toBase58(), otherPool: Boolean(otherPool) });
  const needSol = (spendToken === "SOL" ? units : 0n) + 10_000_000n;
  if (BigInt(balance) < needSol) stop(`The buyer needs ${solText(needSol)} SOL: ${spendToken === "SOL" ? "the buy, and " : ""}a little for the token account and network fees.`);
  if (spendToken === "USDC" && usdcHeld < units) stop(`The buyer holds ${(Number(usdcHeld) / 1e6).toFixed(2)} USDC, less than ${spend}.`);
  const before = await connection.getAccountInfo(holding);
  const already = before ? AccountLayout.decode(before.data.subarray(0, AccountLayout.span)).amount : null;
  if (already) report.note(`the buyer already holds ${tokenText(already)} ${symbol}, which the last step burns too`);

  // The buy, the least it may receive, and where it trades.
  let buy;
  if (spendToken === "USDC") {
    buy = await jupiter(mint);
    console.log(`venue  Jupiter: ${buy.route}\n`);
  } else if (graduated) {
    const pool = await amm.fetchPoolState(graduatedPool);
    const baseIsA = pool.tokenAMint.equals(mint);
    const quoted = amm.getQuote2({
      inputTokenMint: SOL, slippage, currentPoint: await getCurrentPoint(connection, pool.activationType), poolState: pool,
      tokenADecimal: baseIsA ? TOKEN.decimals : 9, tokenBDecimal: baseIsA ? 9 : TOKEN.decimals, hasReferral: false, swapMode: SwapMode.ExactIn, amountIn: new BN(units.toString()),
    });
    const expected = BigInt(quoted.outputAmount.toString()), least = BigInt((quoted.minimumAmountOut ?? quoted.outputAmount).toString());
    const swap = await amm.swap2({
      pool: graduatedPool, tokenAMint: pool.tokenAMint, tokenBMint: pool.tokenBMint, tokenAVault: pool.tokenAVault, tokenBVault: pool.tokenBVault,
      tokenAProgram: getTokenProgram(pool.tokenAFlag), tokenBProgram: getTokenProgram(pool.tokenBFlag), payer: buyer, inputTokenMint: SOL, outputTokenMint: mint,
      referralTokenAccount: null, swapMode: SwapMode.ExactIn, amountIn: new BN(units.toString()), minimumAmountOut: new BN(least.toString()), poolState: pool,
    });
    buy = { expected, least, instructions: swap.instructions, tables: [] };
    console.log(`venue  Meteora pool ${graduatedPool.toBase58()} (graduated)\n`);
  } else {
    const quoted = dbc.pool.swapQuote2({
      // This SDK quotes from the pool as getPool returns it, with the account under poolState.
      virtualPool: found.poolState ? found : { poolState: state }, config, swapBaseForQuote: false, hasReferral: false, eligibleForFirstSwapWithMinFee: false,
      currentPoint: await dbcPoint(connection, config.activationType), slippageBps: slippage, swapMode: DbcSwapMode.ExactIn, amountIn: new BN(units.toString()),
    });
    const expected = BigInt(quoted.outputAmount.toString()), least = BigInt((quoted.minimumAmountOut ?? quoted.outputAmount).toString());
    const swap = await dbc.pool.swap2({ owner: buyer, pool: poolAddress, swapBaseForQuote: false, referralTokenAccount: null, swapMode: DbcSwapMode.ExactIn, amountIn: new BN(units.toString()), minimumAmountOut: new BN(least.toString()) });
    buy = { expected, least, instructions: swap.instructions, tables: [] };
    console.log(`venue  Meteora bonding curve ${poolAddress.toBase58()}\n`);
  }
  report.note(`at the price now ${spend} ${spendToken} buys ${tokenText(buy.expected)} ${symbol}; called off below ${tokenText(buy.least)} (${slippage / 100}% slippage)`);
  Object.assign(run, { expected: buy.expected.toString(), least: buy.least.toString() });

  // The buy and the burn of the least it may receive, as one transaction.
  const first = await build([...buy.instructions, createBurnCheckedInstruction(holding, mint, buyer, buy.least, TOKEN.decimals)], 600_000, buy.tables);
  const watch = [buyer, holding, ...(spendToken === "USDC" ? [usdcAccount] : [])];
  const sim = await simulate(connection, first.tx, watch);
  if (!sim.ok) {
    report.fail("the buy and burn pass simulation", sim.error);
    done(1);
  }
  const leftData = sim.accounts[1]?.data?.[0] ? Buffer.from(sim.accounts[1].data[0], "base64") : null;
  const left = leftData && leftData.length >= AccountLayout.span ? AccountLayout.decode(leftData.subarray(0, AccountLayout.span)).amount - (already ?? 0n) : 0n;
  const solOut = balance - (sim.accounts[0]?.lamports ?? balance);
  const usdcOut = spendToken === "USDC" && sim.accounts[2]?.data?.[0] ? usdcHeld - AccountLayout.decode(Buffer.from(sim.accounts[2].data[0], "base64").subarray(0, AccountLayout.span)).amount : 0n;
  report.ok(
    `the buy and burn pass simulation (${sim.units} units, ${first.tx.serialize().length} of 1232 bytes): the wallet is down ${solText(solOut, 6)} SOL${spendToken === "USDC" ? ` and ${(Number(usdcOut) / 1e6).toFixed(6)} USDC` : ""}, ` +
      `${tokenText(buy.least)} ${symbol} burned in the same transaction, ${tokenText(left)} left for the second`,
  );
  if (!send) {
    console.log("\nNothing was signed or sent.");
    done(0);
  }

  const supplyBefore = BigInt((await connection.getTokenSupply(mint)).value.amount);
  // Its signature is logged even if the run stops while waiting for it, so keeper.mjs can ask the chain whether it landed.
  first.tx.sign([buyerKey]);
  Object.assign(run, { buySignature: toBase58(first.tx.signatures[0]), buyValidUntil: first.lastValidBlockHeight });
  const buySignature = await sendAndConfirm(connection, first, [buyerKey]);
  report.note(`bought and burned: ${buySignature}`);
  // Logged at once, before anything else can fail, so a buyback that spent the money is never missing from the log
  // (keeper.mjs reads it to never spend the same share twice). Completed below once the rest is burned.
  const log = readJson(BUYBACK_LOG, []);
  const entry = { signature: buySignature, time: Date.now(), spent: spend, spentToken: spendToken, burned: Number(buy.least) / 10 ** TOKEN.decimals, supplyAfter: Number(supplyBefore - buy.least) / 10 ** TOKEN.decimals, signatures: [buySignature] };
  log.push(entry);
  writeJson(BUYBACK_LOG, log);
  // Whatever the price left over, burned at once, and the emptied account closed.
  const held = async () => {
    const account = await connection.getAccountInfo(holding, "confirmed");
    return account === null ? null : AccountLayout.decode(account.data.subarray(0, AccountLayout.span)).amount;
  };
  const rest = await held();
  let restSignature = null;
  if (rest !== null) {
    const second = await build([...(rest > 0n ? [createBurnCheckedInstruction(holding, mint, buyer, rest, TOKEN.decimals)] : []), createCloseAccountInstruction(holding, buyer, buyer)], 60_000);
    restSignature = await sendAndConfirm(connection, second, [buyerKey]);
    report.note(`burned the remaining ${tokenText(rest)} ${symbol} and closed the account: ${restSignature}`);
  }
  const supplyAfter = BigInt((await connection.getTokenSupply(mint, "confirmed")).value.amount);
  const burned = supplyBefore - supplyAfter;
  report.check((await held()) === null, "the wallet holds none of the token", "some is left; run again to burn it");
  console.log(`\nBurned ${tokenText(burned)} ${symbol} for ${spend} ${spendToken}. Supply is now ${tokenText(supplyAfter)}.`);

  Object.assign(entry, { burned: Number(burned) / 10 ** TOKEN.decimals, supplyAfter: Number(supplyAfter) / 10 ** TOKEN.decimals, signatures: [buySignature, ...(restSignature ? [restSignature] : [])] });
  writeJson(BUYBACK_LOG, log);
  const total = log.reduce((sum, b) => sum + b.burned, 0);
  console.log(`Burned by buybacks so far: ${total.toLocaleString("en-US")} ${symbol} in ${log.length} run${log.length === 1 ? "" : "s"}.`);
  console.log("src/data/token-buybacks.json holds it: deploy the site and /token shows it.");
  done(0, { signatures: [buySignature, restSignature].filter(Boolean), burned: burned.toString() });
} catch (e) {
  report.fail(`stopped: ${clean(e)}`);
  done(1);
}
