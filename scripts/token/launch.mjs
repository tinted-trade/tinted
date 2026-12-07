/**
 * Launches $TINTED on Meteora's Dynamic Bonding Curve: first the pool config that holds its terms, then the mint,
 * its metadata and its pool, with an optional dev buy that is burned in the same transaction.
 *
 * A dry run by default: everything is built and simulated against mainnet, nothing is signed or sent.
 *   node scripts/token/launch.mjs --modules <folder>
 *   node scripts/token/launch.mjs --modules <folder> --simulate-as <any funded address>   before the launch wallet holds SOL
 *   node scripts/token/launch.mjs --modules <folder> --stand-in-config <config address>   also simulates the pool step
 * The launch, for the owner only. It signs with the wallets file, creates the config, reads its terms back from
 * the chain and stops unless they match, then sends mint + pool (+ dev buy + burn) as one transaction:
 *   node scripts/token/launch.mjs --modules <folder> --send
 *
 * Fixed terms (never changed by a flag):
 *   name Tinted, ticker TINTED, supply 1,000,000,000 with 6 decimals; nobody can mint more or change the metadata
 *   trading fee 3% in SOL, on the curve and in the pool it graduates to. Meteora keeps a fifth (0.6% of volume),
 *   the treasury claims the rest (2.4%). Creator share 0. The graduated pool's liquidity is locked for good and
 *   its fees go to the treasury too. The curve is pump style: 79.3% of the supply is sold on it.
 * Open terms, flags with defaults:
 *   --open-fee <percent>  fee at the first block, falling in a straight line to 3% (40)
 *   --decay <seconds>     how long the fall takes (60)
 *   --graduate <SOL>      SOL the curve takes in before it moves to its Meteora pool (85)
 *   --buy <SOL>           dev buy in the launch transaction, burned at once; 0 for none (0)
 * Other options:
 *   --env-file <path>     wallets file (default ~/.config/solana/tinted-wallets.env)
 *   --rpc <url>           RPC endpoint (else SOLANA_RPC_URL, else the public mainnet one)
 *   --metadata-from <url> check the metadata at this address instead of tinted.trade (dry runs only)
 *   --config              create only the config: holds the terms, moves no money beyond its rent
 *   --rehearsal           throwaway config and mint, nothing written to the site (for devnet with --rpc)
 *
 * Wallets: TINTED_LAUNCH_ADDRESS/_SECRET pays and creates; TINTED_TREASURY_ADDRESS claims the fees;
 * TINTED_MINT_ADDRESS/_SECRET is the mint (optional: without it a fresh one is made when sending).
 * Writes src/data/token.json, which the /token page reads, and adds every run to scripts/token/log/launch.json.
 */
import {
  LAUNCH_RECORD, SOL_MINT, TOKEN, addressOf, clean, connect, envPathLabel, flag, logRun, modules, option, readJson,
  readVar, reporter, sendAndConfirm, signerOf, simulate, solText, stop, tokenText, writeJson,
} from "./lib.mjs";

const tools = modules();
const {
  ActivationType, BaseFeeMode, CollectFeeMode, DammV2DynamicFeeMode, DynamicBondingCurveClient, MigratedCollectFeeMode,
  MigrationFeeOption, MigrationOption, TokenAuthorityOption, TokenType, buildCurve, deriveDbcPoolAddress, getPriceFromSqrtPrice,
} = tools("@meteora-ag/dynamic-bonding-curve-sdk");
const { ComputeBudgetProgram, Keypair, PublicKey, TransactionMessage, VersionedTransaction, Connection } = tools("@solana/web3.js");
const { AccountLayout, createBurnCheckedInstruction, createCloseAccountInstruction, getAssociatedTokenAddressSync } = tools("@solana/spl-token");
const BN = tools("bn.js");

// Fixed by the token's terms.
const FIXED = { supply: 1_000_000_000, decimals: TOKEN.decimals, curveShare: 0.793, feeBps: 300 };
const num = (name, fallback) => {
  const text = option(name);
  const n = text === undefined ? fallback : Number(text);
  if (!Number.isFinite(n)) stop(`--${name} takes a number.`);
  return n;
};
// Open terms: the owner's decisions, defaults as in docs/token-launch.md.
const TERMS = {
  ...FIXED,
  openBps: Math.round(num("open-fee", 40) * 100),
  decaySec: Math.round(num("decay", 60)),
  graduateSol: num("graduate", 85),
  buySol: num("buy", 0),
};
if (TERMS.openBps < FIXED.feeBps || TERMS.openBps > 9900) stop("--open-fee is a percent from 3 to 99.");
if (TERMS.openBps > FIXED.feeBps && !(TERMS.decaySec >= 1 && TERMS.decaySec <= 3600)) stop("--decay is 1 to 3600 seconds.");
if (!(TERMS.graduateSol >= 10 && TERMS.graduateSol <= 10_000)) stop("--graduate is an amount of SOL, 10 or more.");
if (!(TERMS.buySol >= 0 && TERMS.buySol <= 100)) stop("--buy is an amount of SOL, 0 for none.");

const send = flag("send"), onlyConfig = flag("config"), rehearsal = flag("rehearsal");
const signs = send || onlyConfig;
if (signs && option("simulate-as")) stop("--simulate-as is for dry runs.");
if (signs && option("metadata-from")) stop("--metadata-from is for dry runs: a launch checks the address the mint points at.");
if (signs && option("stand-in-config")) stop("--stand-in-config is for dry runs.");

const SOL = new PublicKey(SOL_MINT);
const connection = connect(Connection);
const dbc = new DynamicBondingCurveClient(connection, "confirmed");
const report = reporter();
const record = readJson(LAUNCH_RECORD, {});
const run = { mode: send ? "send" : onlyConfig ? "config" : "dry-run", terms: TERMS };
const done = (code, extra = {}) => {
  const path = logRun("launch", { ...run, ...extra, report: report.lines });
  console.log(`\nLogged to ${path}`);
  process.exit(code);
};
const halt = (text) => {
  console.log(text);
  done(1, { stopped: text });
};

// Keys are read only by a run that signs.
const launchKey = signs ? signerOf("LAUNCH", Keypair) : null;
if (signs && !launchKey) stop(`TINTED_LAUNCH_SECRET is not in ${envPathLabel()}.`);
const launchAddress = launchKey?.publicKey ?? addressOf("LAUNCH", PublicKey);
const treasury = addressOf("TREASURY", PublicKey) ?? stop(`TINTED_TREASURY_ADDRESS is not in ${envPathLabel()}.`);
const simulateAs = option("simulate-as") ? new PublicKey(option("simulate-as")) : null;
const payer = simulateAs ?? launchAddress ?? stop(`No launch wallet: set TINTED_LAUNCH_ADDRESS in ${envPathLabel()}, or pass --simulate-as <address>.`);
const creator = launchAddress ?? payer;

// The mint: the owner's own (a vanity address, say), or a fresh one. In a dry run a fresh one is only a stand-in.
const mintKey = signs && !rehearsal ? signerOf("MINT", Keypair) : null;
const mintAddress = rehearsal ? null : mintKey?.publicKey ?? addressOf("MINT", PublicKey);
const mint = mintKey ?? (send || !mintAddress ? Keypair.generate() : null);
const mintPublic = mint?.publicKey ?? mintAddress;
if (send && !mintKey && mintAddress) stop("TINTED_MINT_ADDRESS is set but TINTED_MINT_SECRET is not: the launch needs the mint's key to create it.");

// The config: the one a run with --config or an earlier --send already made, else a new one.
const recorded = !rehearsal && record.config && !record.mint ? new PublicKey(record.config) : null;
const configKey = recorded ? null : Keypair.generate();
const config = recorded ?? configKey.publicKey;
const pool = deriveDbcPoolAddress(SOL, mintPublic, config);

const curve = buildCurve({
  token: {
    tokenType: TokenType.SPLToken,
    tokenBaseDecimal: TERMS.decimals,
    tokenQuoteDecimal: 9,
    tokenAuthorityOption: TokenAuthorityOption.Immutable,
    totalTokenSupply: TERMS.supply,
    leftover: 0,
  },
  fee: {
    baseFeeParams:
      TERMS.openBps > TERMS.feeBps
        ? {
            baseFeeMode: BaseFeeMode.FeeSchedulerLinear,
            // One step a second, so the fee falls smoothly and there is no jump for a bot to time.
            feeSchedulerParam: { startingFeeBps: TERMS.openBps, endingFeeBps: TERMS.feeBps, numberOfPeriod: TERMS.decaySec, totalDuration: TERMS.decaySec },
          }
        : {
            baseFeeMode: BaseFeeMode.FeeSchedulerLinear,
            feeSchedulerParam: { startingFeeBps: TERMS.feeBps, endingFeeBps: TERMS.feeBps, numberOfPeriod: 0, totalDuration: 0 },
          },
    dynamicFeeEnabled: false,
    collectFeeMode: CollectFeeMode.QuoteToken,
    creatorTradingFeePercentage: 0,
    poolCreationFee: 0,
    // A dev buy rides in the launch transaction and pays the fee the curve settles at, not the one it opens at.
    enableFirstSwapWithMinFee: TERMS.buySol > 0,
  },
  migration: {
    migrationOption: MigrationOption.MET_DAMM_V2,
    migrationFeeOption: MigrationFeeOption.Customizable,
    migrationFee: { feePercentage: 0, creatorFeePercentage: 0 },
    migratedPoolFee: { collectFeeMode: MigratedCollectFeeMode.QuoteToken, dynamicFee: DammV2DynamicFeeMode.Disabled, poolFeeBps: TERMS.feeBps },
  },
  // All of the graduated pool's liquidity is locked for good. It keeps earning fees, which the treasury claims.
  liquidityDistribution: {
    partnerPermanentLockedLiquidityPercentage: 100,
    partnerLiquidityPercentage: 0,
    creatorPermanentLockedLiquidityPercentage: 0,
    creatorLiquidityPercentage: 0,
  },
  lockedVesting: { totalLockedVestingAmount: 0, numberOfVestingPeriod: 0, cliffUnlockAmount: 0, totalVestingDuration: 0, cliffDurationFromMigrationTime: 0 },
  activationType: ActivationType.Timestamp,
  percentageSupplyOnMigration: +((1 - TERMS.curveShare) * 100).toFixed(4),
  migrationQuoteThreshold: TERMS.graduateSol,
});

const PRIORITY = 200_000; // microlamports a compute unit
async function build(instructions, units, payerKey = payer) {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const all = [ComputeBudgetProgram.setComputeUnitLimit({ units }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY }), ...instructions];
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey, recentBlockhash: blockhash, instructions: all }).compileToV0Message());
  return { tx, blockhash, lastValidBlockHeight };
}
const size = (tx) => {
  try {
    return tx.serialize().length;
  } catch {
    return Infinity;
  }
};

/** The mint and pool instructions, with the dev buy and its burn when there is one. Simulated twice when buying. */
async function poolStep(configAddress, mintKeyOrAddress, label) {
  const mintPk = mintKeyOrAddress.publicKey ?? mintKeyOrAddress;
  const holding = getAssociatedTokenAddressSync(mintPk, payer);
  const created = await dbc.creator.createPoolWithFirstBuy({
    createPoolParam: { name: TOKEN.name, symbol: TOKEN.symbol, uri: TOKEN.uri, payer, poolCreator: creator, config: configAddress, baseMint: mintPk },
    firstBuyParam: TERMS.buySol > 0 ? { buyer: payer, buyAmount: new BN(Math.round(TERMS.buySol * 1e9)), minimumAmountOut: new BN(1), referralTokenAccount: null } : undefined,
  });
  const before = await connection.getBalance(payer);
  let instructions = created.instructions, received = 0n;
  if (TERMS.buySol > 0) {
    const first = await simulate(connection, (await build(instructions, 600_000)).tx, [payer, holding]);
    if (!first.ok) return { ok: false, error: first.error };
    const data = first.accounts[1]?.data?.[0] ? Buffer.from(first.accounts[1].data[0], "base64") : null;
    received = data && data.length >= AccountLayout.span ? AccountLayout.decode(data.subarray(0, AccountLayout.span)).amount : 0n;
    if (received <= 0n) return { ok: false, error: "the dev buy would receive nothing" };
    // Burned in the same transaction and the emptied account closed: the wallet ends with none of the token.
    instructions = [...instructions, createBurnCheckedInstruction(holding, mintPk, payer, received, TERMS.decimals), createCloseAccountInstruction(holding, payer, payer)];
  }
  const built = await build(instructions, 600_000);
  const bytes = size(built.tx);
  const sim = await simulate(connection, built.tx, [payer, holding]);
  const after = sim.accounts[0]?.lamports ?? before;
  const emptied = TERMS.buySol > 0 ? sim.ok && (sim.accounts[1] === null || sim.accounts[1]?.lamports === 0) : true;
  return { ok: sim.ok && emptied && bytes <= 1232, error: sim.error ?? (!emptied ? "the wallet would keep some of the token" : bytes > 1232 ? `${bytes} bytes, over 1232` : null), built, bytes, units: sim.units, received, cost: before - after, label };
}

try {
  const balance = await connection.getBalance(payer);
  const start = getPriceFromSqrtPrice(curve.sqrtStartPrice, TERMS.decimals, 9);
  const openMcap = Number(start.mul(TERMS.supply).toSignificantDigits(4).toString());
  console.log(`${send ? "Launching" : onlyConfig ? "Creating the config of" : "Dry run of the launch of"} $${TOKEN.symbol}${rehearsal ? " (rehearsal: throwaway config and mint)" : ""}`);
  if (simulateAs) console.log(`simulated as   ${payer.toBase58()}  ${solText(balance)} SOL (nothing is signed)`);
  console.log(`launch wallet  ${launchAddress ? `${launchAddress.toBase58()}  ${solText(await connection.getBalance(launchAddress))} SOL` : "not in the wallets file yet"}`);
  console.log(`treasury       ${treasury.toBase58()}  (claims the fees, holds the locked liquidity)`);
  console.log(`config         ${config.toBase58()}${recorded ? " (from src/data/token.json)" : signs ? "" : " (stand-in)"}`);
  console.log(`mint           ${mintPublic.toBase58()}${mintAddress ? "" : signs ? " (fresh)" : " (stand-in)"}`);
  console.log(`pool           ${pool.toBase58()}`);
  console.log(`metadata       ${TOKEN.uri}`);
  // What the dev buy receives on this curve, worked out before any of it is on the chain.
  if (TERMS.buySol > 0) {
    const quote = dbc.pool.getQuoteFromInputAmount({ config: curve, swapBaseForQuote: false, amountIn: new BN(Math.round(TERMS.buySol * 1e9)), eligibleForFirstSwapWithMinFee: true });
    run.devBuyQuote = quote.outputAmount.toString();
  }
  console.log(`terms          fee ${TERMS.openBps / 100}% at the first block${TERMS.openBps > TERMS.feeBps ? `, falling to 3% over ${TERMS.decaySec} s` : ""}; graduates at ${TERMS.graduateSol} SOL; opens at a market cap of ${openMcap} SOL; dev buy ${TERMS.buySol ? `${TERMS.buySol} SOL, receives about ${tokenText(run.devBuyQuote)} ${TOKEN.symbol} (${((Number(run.devBuyQuote) / 1e6 / TERMS.supply) * 100).toFixed(2)}% of the supply), burned` : "none"}\n`);
  Object.assign(run, { payer: payer.toBase58(), simulatedAs: simulateAs?.toBase58() ?? null, treasury: treasury.toBase58(), config: config.toBase58(), mint: mintPublic.toBase58(), mintIsStandIn: !mintAddress && !signs, pool: pool.toBase58(), openMarketCapSol: openMcap });

  // The metadata the mint will point at has to be there, and say what the mint says.
  const metaFrom = option("metadata-from") ?? TOKEN.uri;
  const meta = await fetch(metaFrom).then((res) => (res.ok ? res.json() : null), () => null);
  const image = meta?.image ? await fetch(meta.image, { method: "HEAD" }).then((r) => r.ok, () => false) : false;
  const metaOk = meta !== null && meta.name === TOKEN.name && meta.symbol === TOKEN.symbol && typeof meta.image === "string";
  report.check(metaOk, `the metadata at ${metaFrom} names ${TOKEN.name} (${TOKEN.symbol})`, "not reachable, or it says something else");
  if (metaOk) report.check(image, `its image loads (${meta.image})`, "the image address does not answer yet");
  if (signs && !(metaOk && image)) halt("The metadata and its image have to be published at tinted.trade before the mint points at them. Nothing was sent.");

  if (record.mint && !rehearsal) halt(`src/data/token.json already holds the launched mint ${record.mint}. Nothing was done.`);
  const [configThere, mintThere] = await Promise.all([connection.getAccountInfo(config), connection.getAccountInfo(mintPublic)]);
  if (mintThere) halt("That mint address is already in use: the token has been launched.");
  if (recorded && !configThere) halt(`src/data/token.json names config ${config.toBase58()}, which is not on the chain. Remove "config" from that file and run again.`);

  let cost = 0;
  if (configThere) report.ok("the pool config is already on the chain");
  else {
    const created = await dbc.partner.createConfig({ ...curve, config, feeClaimer: treasury, leftoverReceiver: treasury, quoteMint: SOL, payer });
    const built = await build(created.instructions, 200_000);
    const sim = await simulate(connection, built.tx, [payer]);
    if (sim.accounts[0]) cost += balance - sim.accounts[0].lamports;
    report.check(sim.ok, `the pool config builds and passes simulation${sim.ok ? ` (${sim.units} units, ${size(built.tx)} of 1232 bytes, ${solText(balance - (sim.accounts[0]?.lamports ?? balance))} SOL with rent)` : ""}`, sim.error);
    if (!sim.ok) halt("Nothing was sent.");
    if (signs) {
      const signature = await sendAndConfirm(connection, built, [launchKey, configKey]);
      report.note(`sent: ${signature}`);
      if (!rehearsal) writeJson(LAUNCH_RECORD, { ...record, config: config.toBase58(), treasury: treasury.toBase58(), configSignature: signature });
      run.configSignature = signature;
    }
  }

  if (signs || configThere) {
    // Read back from the chain: these are the terms every trade will follow.
    const state = await dbc.state.getPoolConfig(config);
    const fees = state.poolFees.baseFee;
    const open = Number(fees.cliffFeeNumerator) / 1e7;
    const floor = (Number(fees.cliffFeeNumerator) - Number(fees.firstFactor) * Number(fees.thirdFactor)) / 1e7;
    report.note(`on chain: fee ${open}% falling to ${floor}% in ${fees.firstFactor} steps of ${fees.secondFactor} s; graduates at ${Number(state.migrationQuoteThreshold) / 1e9} SOL; creator's share ${state.creatorTradingFeePercentage}%`);
    report.note(`on chain: fee claimer ${state.feeClaimer.toBase58()}; locked liquidity ${state.partnerPermanentLockedLiquidityPercentage}% (treasury), unlocked ${state.partnerLiquidityPercentage + state.creatorLiquidityPercentage}%; quote ${state.quoteMint.toBase58()}`);
    const right =
      Math.abs(open - TERMS.openBps / 100) < 0.01 && Math.abs(floor - TERMS.feeBps / 100) < 0.01 && Number(state.migrationQuoteThreshold) === Math.round(TERMS.graduateSol * 1e9) &&
      state.feeClaimer.equals(treasury) && state.partnerPermanentLockedLiquidityPercentage === 100 && state.creatorTradingFeePercentage === 0 && state.quoteMint.equals(SOL);
    report.check(right, "the config on the chain holds the terms asked for", "run with the same flags as when the config was made");
    if (!right) halt("The pool was not created.");
    if (onlyConfig && !send) {
      console.log("\nOnly the config was created. The token is not launched: run again with --send for that.");
      done(0, { cost });
    }

    const step = await poolStep(config, mint ?? mintPublic, "the launch");
    if (!step.ok) halt(`FAIL the mint and pool did not pass simulation: ${step.error}\nThe pool was not created.`);
    cost += step.cost;
    if (TERMS.buySol > 0) report.note(`the dev buy of ${TERMS.buySol} SOL receives ${tokenText(step.received)} ${TOKEN.symbol} (${((Number(step.received) / 1e6 / TERMS.supply) * 100).toFixed(3)}% of the supply), all burned in the same transaction`);
    report.ok(`${TERMS.buySol > 0 ? "the mint, its pool, the dev buy and the burn" : "the mint and its pool"} build and pass simulation (${step.units} units, ${step.bytes} of 1232 bytes)`);
    if (send) {
      const signature = await sendAndConfirm(connection, step.built, [launchKey, mint]);
      report.note(`sent: ${signature}`);
      const supply = await connection.getTokenSupply(mintPublic);
      const info = await connection.getParsedAccountInfo(mintPublic);
      const parsed = info.value?.data?.parsed?.info;
      report.ok(`the pool is on the chain: ${pool.toBase58()}`);
      report.note(`supply ${supply.value.uiAmountString}, mint authority ${parsed?.mintAuthority ?? "none"}, freeze authority ${parsed?.freezeAuthority ?? "none"}`);
      const launched = {
        mint: mintPublic.toBase58(),
        pool: pool.toBase58(),
        config: config.toBase58(),
        treasury: treasury.toBase58(),
        launchedAt: new Date().toISOString(),
        launchSignature: signature,
        configSignature: run.configSignature ?? record.configSignature ?? null,
        terms: { openFeePercent: TERMS.openBps / 100, decaySeconds: TERMS.decaySec, graduateSol: TERMS.graduateSol, devBuySol: TERMS.buySol, devBuyBurned: step.received.toString() },
      };
      if (!rehearsal) writeJson(LAUNCH_RECORD, launched);
      Object.assign(run, { launchSignature: signature });
      console.log(`\n$${TOKEN.symbol} is launched. Contract address: ${mintPublic.toBase58()}`);
      if (!rehearsal) console.log("src/data/token.json holds it: deploy the site and /token shows it.");
      done(0, { cost });
    }
  } else {
    // The pool needs its config on the chain. A dry run simulates it against another config that is there.
    const standIn = option("stand-in-config");
    if (standIn) {
      const standInConfig = new PublicKey(standIn);
      const other = await dbc.state.getPoolConfig(standInConfig).catch(() => null);
      if (!other || !other.quoteMint.equals(SOL)) report.fail(`${standIn} is not a SOL config of the bonding curve program`);
      else {
        const step = await poolStep(standInConfig, Keypair.generate(), "stand-in");
        report.check(step.ok, `${TERMS.buySol > 0 ? "the mint, its pool, the dev buy and the burn" : "the mint and its pool"} pass simulation against the stand-in config${step.ok ? ` (${step.units} units, ${step.bytes} of 1232 bytes, ${solText(step.cost)} SOL)` : ""}`, step.error);
        if (step.ok) cost += step.cost;
      }
    } else report.note("the mint and pool are simulated once the config is on the chain, or now with --stand-in-config <address>");
  }

  console.log(`\nThis would cost about ${solText(cost)} SOL${TERMS.buySol > 0 ? `, the ${TERMS.buySol} SOL dev buy included` : ""}, plus network fees.`);
  console.log("Nothing was signed or sent.");
  done(0, { cost });
} catch (e) {
  report.fail(`stopped: ${clean(e)}`);
  done(1);
}
