/**
 * Builds a real Jupiter prediction-market order for a wallet and simulates it on mainnet. Nothing is signed or sent.
 *
 *   node scripts/predictions-simulate.ts [--owner <wallet>] [--market <marketId>] [--side yes|no] [--usd 5]
 *
 * Without --owner it picks a wallet from Jupiter's public trade feed that holds at least the amount in USDC, since
 * Jupiter only builds orders a wallet can pay for. JUPITER_API_KEY and SOLANA_RPC_URL are used when set in the
 * environment; without them it runs keyless against the public endpoints (slow, rate limited).
 */
import { getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { createPredictionsApi, USDC_MINT, type RawMarket } from "../src/lib/predictions/api.ts";
import { estimateQuote, toEvent, toPosition } from "../src/lib/predictions/map.ts";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i]!.replace(/^--/, ""), process.argv[i + 1] ?? "");

const RPC = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const api = createPredictionsApi({ apiKey: process.env.JUPITER_API_KEY });
const usd = Number(args.get("usd") ?? "5");
const side = (args.get("side") ?? "yes") === "no" ? "no" : "yes";
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Keyless Jupiter allows about one call every two seconds. */
const gap = () => (process.env.JUPITER_API_KEY ? Promise.resolve() : pause(2_100));

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const body = (await res.json()) as { result?: T; error?: { code: number; message: string } };
    if (body.error?.code === 429 && attempt < 5) {
      await pause(1_500 * (attempt + 1));
      continue;
    }
    if (body.error || body.result === undefined) throw new Error(`${method}: ${body.error?.message ?? res.status}`);
    return body.result;
  }
}

async function usdcOf(owner: string): Promise<bigint> {
  const found = await rpc<{ value: { account: { data: { parsed: { info: { tokenAmount: { amount: string } } } } } }[] }>("getTokenAccountsByOwner", [
    owner,
    { mint: USDC_MINT },
    { encoding: "jsonParsed", commitment: "confirmed" },
  ]);
  return found.value.reduce((s, a) => s + BigInt(a.account.data.parsed.info.tokenAmount.amount), 0n);
}

const solOf = async (owner: string) => BigInt((await rpc<{ value: number }>("getBalance", [owner])).value);

function describe(base64: string) {
  const tx = getTransactionDecoder().decode(Buffer.from(base64, "base64"));
  const m = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as {
    version: number | string;
    staticAccounts: string[];
    instructions?: { programAddressIndex: number }[];
    addressTableLookups?: unknown[];
  };
  const signed = Object.entries(tx.signatures).map(([who, sig]) => `${who.slice(0, 6)}..:${sig && sig.some((b) => b !== 0) ? "signed" : "empty"}`);
  return {
    bytes: Buffer.from(base64, "base64").length,
    version: m.version,
    programs: [...new Set((m.instructions ?? []).map((i) => m.staticAccounts[i.programAddressIndex]))],
    lookups: m.addressTableLookups?.length ?? 0,
    signatures: signed,
  };
}

async function simulate(base64: string) {
  const r = await rpc<{ value: { err: unknown; logs: string[] | null; unitsConsumed?: number } }>("simulateTransaction", [
    base64,
    { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" },
  ]);
  return { err: r.value.err, units: r.value.unitsConsumed, logs: (r.value.logs ?? []).filter((l) => /invoke \[1\]|success|failed|Error|error/i.test(l)).slice(-12) };
}

console.log("RPC:", RPC.replace(/api-key=[^&]+/, "api-key=[key]"), "| Jupiter key:", process.env.JUPITER_API_KEY ? "set" : "none (keyless)");
console.log("trading status:", await api.tradingStatus());
await gap();

// 1. A market.
let market: RawMarket;
if (args.get("market")) {
  market = await api.market(args.get("market")!);
} else {
  const page = await api.events({ filter: "trending", start: 0, end: 10 });
  const events = page.data.map(toEvent);
  console.log(`events: ${page.data.length} trending; first: "${events[0]?.title}" with ${events[0]?.markets.length} markets`);
  const pick = page.data
    .flatMap((e) => (e.markets ?? []).map((m) => ({ e, m })))
    .find(({ m }) => m.status === "open" && m.provider !== "kalshi" && (m.pricing?.buyYesPriceUsd ?? 0) > 50_000 && (m.pricing?.buyYesPriceUsd ?? 0) < 950_000);
  if (!pick) throw new Error("no open market found");
  market = pick.m;
  console.log(`market: ${market.marketId} "${pick.e.metadata?.title} / ${market.title}" yes ${market.pricing?.buyYesPriceUsd} no ${market.pricing?.buyNoPriceUsd} (micro USD)`);
}
await gap();
const book = await api.orderbook(market.marketId);
console.log("orderbook levels:", book ? { yes: book.yes.length, no: book.no.length, bestYesBid: book.yes_dollars.at(-1), bestNoBid: book.no_dollars.at(-1) } : null);
console.log("estimated quote:", estimateQuote(market, side, usd));
await gap();

// 2. A wallet that can pay for it.
const deposit = BigInt(Math.round(usd * 1_000_000));
let owner = args.get("owner") ?? "";
if (!owner) {
  const trades = (await fetch("https://api.jup.ag/prediction/v1/trades").then((r) => r.json())) as { data: { ownerPubkey: string }[] };
  const seen = [...new Set(trades.data.map((t) => t.ownerPubkey))];
  for (const candidate of seen.slice(0, 12)) {
    const [u, s] = [await usdcOf(candidate), await solOf(candidate)];
    if (u >= deposit && s >= 10_000_000n) {
      owner = candidate;
      console.log(`owner: ${owner} (from the public trade feed; holds ${Number(u) / 1e6} USDC, ${Number(s) / 1e9} SOL)`);
      break;
    }
  }
  if (!owner) throw new Error("no funded wallet found in the trade feed; pass --owner");
  await gap();
} else {
  console.log(`owner: ${owner} holds ${Number(await usdcOf(owner)) / 1e6} USDC`);
}

// 3. Build the buy and simulate it.
const build = await api.buildBuy({ ownerPubkey: owner, marketId: market.marketId, isYes: side === "yes", depositAmount: deposit });
console.log("order:", {
  orderPubkey: build.order.orderPubkey,
  positionPubkey: build.order.positionPubkey,
  contracts: build.order.contractsDecimal,
  avgPrice: Number(build.order.newAvgPriceUsd) / 1e6,
  costUsd: Number(build.order.orderCostUsd) / 1e6,
  feeUsd: Number(build.order.estimatedTotalFeeUsd) / 1e6,
  requiredSigners: build.requiredSigners,
  execution: build.execution?.context,
  executionModel: build.executionModel,
});
console.log("transaction:", describe(build.transaction!));
const sim = await simulate(build.transaction!);
console.log("SIMULATION (buy):", sim.err ? `FAILED ${JSON.stringify(sim.err)}` : `OK, ${sim.units} compute units`);
for (const line of sim.logs) console.log("   ", line);
await gap();

// 4. The wallet's positions, and a close (sell) of one, simulated.
const positions = (await api.positions(owner)).data;
console.log(`positions: ${positions.length}`, positions.slice(0, 3).map(toPosition));
const open = positions.find((p) => !p.claimable && Number(p.contractsDecimal ?? p.contracts) > 0 && p.valueUsd !== null);
if (open) {
  await gap();
  try {
    const close = await api.buildClose(open.pubkey, owner);
    console.log("close order:", { contracts: close.order.contractsDecimal, minSellPriceUsd: close.order.minSellPriceUsd, tx: describe(close.transaction!) });
    const s2 = await simulate(close.transaction!);
    console.log("SIMULATION (sell):", s2.err ? `FAILED ${JSON.stringify(s2.err)}` : `OK, ${s2.units} compute units`);
  } catch (e) {
    console.log("close not built:", (e as Error).message);
  }
}
const winner = positions.find((p) => p.claimable && !p.claimed);
if (winner) {
  await gap();
  try {
    const claim = await api.buildClaim(winner.pubkey, owner);
    const s3 = await simulate(claim.transaction);
    console.log("SIMULATION (claim):", s3.err ? `FAILED ${JSON.stringify(s3.err)}` : `OK, payout ${Number(claim.position.payoutAmountUsd) / 1e6} USD`);
  } catch (e) {
    console.log("claim not built:", (e as Error).message);
  }
}
console.log("Nothing was signed or sent.");
