/**
 * Builds Phoenix mainnet transactions the same way the terminal does and runs
 * them through simulateTransaction. Nothing is signed, nothing is sent.
 *
 *   npm run simulate
 *   npm run simulate -- --symbol ETH --side sell --qty 0.01 --lev 5
 *
 * 1. A fresh desk wallet (random keypair, kept in memory only):
 *    builds the Phoenix activation and a market order with TP/SL.
 * 2. Because a fresh wallet holds no SOL, no USDC and no Phoenix account,
 *    the same order is also built for a funded, active Phoenix trader taken
 *    from recent public fills, to prove the instructions execute on mainnet.
 *
 * 3. With `--builder <address>`, the funded trader's orders are routed through Phoenix Flight with that builder
 *    authority, the way the terminal routes them once NEXT_PUBLIC_TINTED_FLIGHT_BUILDER is set and registered.
 *    Any registered, active builder proves the path before Tinted's own is registered.
 *
 * RPC: SOLANA_RPC_URL from the environment, else the public endpoint.
 */
import { createPhoenixClient, flight } from "@ellipsis-labs/rise";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";

const RPC = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ""), process.argv[i + 1]);
const SYMBOL = args.get("symbol") ?? "SOL";
const SIDE = (args.get("side") ?? "buy") as "buy" | "sell";
const LEV = Number(args.get("lev") ?? 5);
const BUILDER = args.get("builder") ?? null;

type KitIx = { programAddress: string; accounts?: readonly { address: string; role: number }[]; data?: Uint8Array };
const toWeb3 = (ix: KitIx) =>
  new TransactionInstruction({
    programId: new PublicKey(ix.programAddress),
    keys: (ix.accounts ?? []).map((a) => ({ pubkey: new PublicKey(a.address), isSigner: a.role >= 2, isWritable: (a.role & 1) === 1 })),
    data: Buffer.from(ix.data ?? new Uint8Array()),
  });
const fromApi = (ix: { programId: string; keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: number[] }) =>
  new TransactionInstruction({
    programId: new PublicKey(ix.programId),
    keys: ix.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })),
    data: Buffer.from(ix.data),
  });

const connection = new Connection(RPC, "confirmed");
const phoenix = createPhoenixClient({ ws: false, rpcUrl: RPC });

async function sim(label: string, payer: PublicKey, ixs: TransactionInstruction[]) {
  const { blockhash } = await connection.getLatestBlockhash();
  const msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs],
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  const size = tx.serialize().length;
  const res = await connection.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true });
  const v = res.value;
  console.log(`\n== ${label}`);
  console.log(`   payer ${payer.toBase58()}  instructions ${ixs.length}  size ${size} bytes`);
  console.log(`   result: ${v.err ? "FAILED " + JSON.stringify(v.err) : "OK"}  units: ${v.unitsConsumed ?? "?"}`);
  const logs = v.logs ?? [];
  const interesting = logs.filter((l) => /Error|error|failed|Instruction:|success|consumed/.test(l)).slice(-14);
  for (const l of interesting) console.log("   | " + l);
  return v;
}

async function activeTrader(): Promise<string | null> {
  const fills = (await phoenix.api.trades().getMarketFills(SYMBOL)) as unknown as { data: { transactionSignature: string; instructionType: string }[] };
  for (const f of fills.data.filter((x) => x.instructionType === "PlaceMarketOrder").slice(0, 8)) {
    const tx = await connection.getTransaction(f.transactionSignature, { maxSupportedTransactionVersion: 0 });
    const key = tx?.transaction.message.staticAccountKeys[0]?.toBase58();
    if (!key) continue;
    const state = await phoenix.api.traders().getTraderStateSnapshot(key);
    const cross = state.snapshot.subaccounts.find((s) => s.subaccountIndex === 0);
    if (cross && Number(cross.collateral) / 1e6 > 50) return key;
  }
  return null;
}

async function main() {
  const market = await phoenix.api.markets().getMarket(SYMBOL);
  const stats = await phoenix.api.markets().getLatestMarketsStats();
  const row = (stats as unknown as { markets: { symbol: string; mark_price: number }[] }).markets.find((m) => m.symbol === SYMBOL);
  const mark = row?.mark_price ?? 0;
  const step = 10 ** -market.baseLotsDecimals;
  const qty = Number(args.get("qty") ?? (Math.max(step, Math.ceil(12 / mark / step) * step)).toFixed(market.baseLotsDecimals));
  const notional = qty * mark;
  const transferAmount = Math.ceil((notional / LEV) * 1e6 * 1.02);
  const tp = SIDE === "buy" ? mark * 1.1 : mark * 0.9;
  const sl = SIDE === "buy" ? mark * 0.95 : mark * 1.05;
  const round = (p: number) => Number(p.toFixed(2));
  const close = SIDE === "buy" ? "sell" : "buy";
  // A trigger fires a closing IOC order; the execution price bounds its slippage.
  const trig = (p: number) => ({ side: close, triggerPrice: round(p), executionPrice: round(close === "sell" ? p * 0.985 : p * 1.015) });
  const triggers =
    SIDE === "buy"
      ? { greaterTrigger: trig(tp), lessTrigger: trig(sl) }
      : { greaterTrigger: trig(sl), lessTrigger: trig(tp) };

  console.log(`Market ${SYMBOL}  mark ${mark}  ${SIDE} ${qty} at ${LEV}x  notional ${notional.toFixed(2)} USD  margin ${(transferAmount / 1e6).toFixed(2)} USDC`);
  console.log(`TP ${round(tp)}  SL ${round(sl)}  RPC ${RPC.replace(/\?.*$/, "?…")}`);

  // 1. Fresh desk wallet
  const desk = Keypair.generate();
  const deskKey = desk.publicKey.toBase58();
  console.log(`\nDesk wallet (fresh, memory only): ${deskKey}`);
  const reg = await phoenix.api.exchange().buildRegisterIxs({ traderAuthority: deskKey, txFeePayer: deskKey, maxPositions: 32 });
  console.log(`Phoenix activation: trader PDA ${reg.traderPda}, co-signer ${reg.traderOnboarder}`);
  await sim("desk: activate Phoenix account (fails here: a fresh wallet has no SOL for the fee)", desk.publicKey, reg.instructions.map(fromApi));
  try {
    const order = await phoenix.api.orders().placeIsolatedMarketOrder({
      authority: deskKey, symbol: SYMBOL, side: SIDE, quantity: qty, transferAmount, sizePercent: 100, ...triggers,
    });
    await sim("desk: market order", desk.publicKey, order.map(toWeb3));
  } catch (e) {
    console.log(`\n== desk: market order\n   not built: ${(e as Error).message.split("\n").pop()}`);
  }

  // 2. Same order for a funded, active trader (simulation only)
  const trader = await activeTrader();
  if (!trader) {
    console.log("\nNo funded trader found in recent fills; skipped.");
    return;
  }
  console.log(`\nFunded Phoenix trader from recent public fills: ${trader}`);
  let route: { flightBuilderAuthority?: string; flightFeeCollectorTrader?: string } = {};
  if (BUILDER) {
    const stateAddress = await flight.getFlightBuilderStateAddress(BUILDER as never);
    const acc = await connection.getAccountInfo(new PublicKey(stateAddress));
    if (!acc) throw new Error(`No Flight builder state for ${BUILDER}`);
    const st = flight.decodeBuilderState(acc.data);
    console.log(`Flight builder ${BUILDER}: active ${st.isActive}, fee ${st.feeBps} bps, fee collector ${st.traderKey}`);
    route = { flightBuilderAuthority: BUILDER, flightFeeCollectorTrader: st.traderKey };
  }
  const tag = BUILDER ? " via Flight" : "";
  const order = await phoenix.api.orders().placeIsolatedMarketOrder({
    ...route,
    authority: trader, symbol: SYMBOL, side: SIDE, quantity: qty, transferAmount, sizePercent: 100, ...triggers,
    allowCrossAndIsolatedForAsset: true,
  });
  if (BUILDER) {
    const wrapped = order.filter((ix) => ix.programAddress === flight.FLIGHT_PROGRAM_ADDRESS).length;
    console.log(`Instructions through the Flight program: ${wrapped} of ${order.length}`);
  }
  const v = await sim(`trader: isolated market order ${SIDE} ${qty} ${SYMBOL} ${LEV}x with TP/SL${tag}`, new PublicKey(trader), order.map(toWeb3));
  const limitPrice = round(SIDE === "buy" ? mark * 0.9 : mark * 1.1);
  const limit = await phoenix.api.orders().placeIsolatedLimitOrder({
    ...route,
    authority: trader, symbol: SYMBOL, side: SIDE, quantity: qty, price: limitPrice, transferAmount, isPostOnly: true,
    allowCrossAndIsolatedForAsset: true,
  });
  await sim(`trader: isolated post-only limit ${SIDE} ${qty} ${SYMBOL} @ ${limitPrice}${tag}`, new PublicKey(trader), limit.map(toWeb3));
  const dep = await phoenix.ixs.buildDepositIxs({ authority: trader as never, amount: 1_000_000n });
  await sim("trader: deposit 1 USDC (fails if this trader holds no USDC outside Phoenix)", new PublicKey(trader), dep.instructions.map((i) => toWeb3(i as KitIx)));
  if (v.err) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
