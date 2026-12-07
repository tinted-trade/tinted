/**
 * Jupiter prediction markets for the terminal. Every call goes through this site's relay at /api/predictions, which
 * adds JUPITER_API_KEY on the server. Orders come back as transactions Jupiter has already signed for its own part;
 * the desk wallet adds its signature and Jupiter lands them through /execute.
 */
import { VersionedTransaction, type Connection } from "@solana/web3.js";
import { createPredictionsApi, MIN_ORDER_MICRO_USD, PredictionsError, type RawOrderBuild } from "./api";
import { estimateQuote, toEvent, toMarket, toPosition } from "./map";
import { predictionFeeRate, recordOrder } from "./tinted-fee";
import { splitSpend } from "@/lib/fees";
import type { PredictionEvent, PredictionPosition, PredictionsModule, PredictionSigner } from "./types";

export const api = createPredictionsApi({ base: "/api/predictions" });

export const CATEGORIES = ["crypto", "sports", "politics", "esports", "culture", "economics", "tech", "finance", "weather", "mentions"];

const toBase64 = (bytes: Uint8Array) => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

const microUsd = (amount: number) => BigInt(Math.floor(amount * 1_000_000 + 1e-6));

/** Adds the signer's signature to a transaction Jupiter built, keeping Jupiter's own. */
async function signBuilt(signer: PredictionSigner, base64: string): Promise<string> {
  const tx = VersionedTransaction.deserialize(fromBase64(base64));
  const signed = await signer.signTransaction(tx);
  return toBase64(signed.serialize());
}

/** Signs an order build and hands it to Jupiter's executor. Accepted orders are remembered for Tinted's fee. */
async function signAndExecute(signer: PredictionSigner, build: RawOrderBuild): Promise<{ signature: string }> {
  if (!build.transaction) throw new PredictionsError("Jupiter did not return a transaction for this order.", 502);
  const signed = await signBuilt(signer, build.transaction);
  const done = await api.execute(signed, build.execution?.context);
  if (done.status !== "Success" || !done.signature) throw new PredictionsError(done.error || "The order did not land. Nothing was spent.", 502, "execute_failed");
  recordOrder(signer.publicKey.toBase58(), build, done.signature);
  return { signature: done.signature };
}

/** What of a spend goes to the order: Tinted's fee is kept back so the wallet can pay it once the order fills. */
const orderPart = (amountUsdc: number) => splitSpend(amountUsdc, predictionFeeRate());

async function listEvents(params: { category?: string; query?: string; limit?: number } = {}): Promise<PredictionEvent[]> {
  const limit = Math.min(50, Math.max(1, params.limit ?? 20));
  const page = params.query?.trim()
    ? await api.search(params.query.trim(), limit)
    : await api.events({ category: params.category && params.category !== "all" ? params.category : undefined, sortBy: "volume", sortDirection: "desc", start: 0, end: limit });
  return page.data
    .filter((e) => e.isActive !== false)
    .map(toEvent)
    .filter((e) => e.markets.some((m) => m.status === "open"));
}

async function getPositions(owner: string): Promise<PredictionPosition[]> {
  const page = await api.positions(owner);
  return page.data.map(toPosition).filter((p) => p.contracts > 0 || p.claimable);
}

export const predictions: PredictionsModule = {
  listEvents,
  categories: async () => CATEGORIES,
  getPositions,

  async quote({ marketId, side, amountUsdc, owner }) {
    const { order, fee } = orderPart(amountUsdc);
    const parts = { orderUsd: order, tintedFeeUsd: fee };
    if (owner) {
      try {
        const build = await api.buildBuy({ ownerPubkey: owner, marketId, isYes: side === "yes", depositAmount: microUsd(order) });
        const contracts = Number(build.order.contractsDecimal ?? 0);
        return { contracts, avgPrice: Number(build.order.newAvgPriceUsd) / 1_000_000, feeUsd: Number(build.order.estimatedTotalFeeUsd) / 1_000_000, ...parts };
      } catch {
        // The wallet cannot fund it yet: fall back to the estimate.
      }
    }
    return { ...estimateQuote(await api.market(marketId), side, order), ...parts };
  },

  async buy({ signer, marketId, side, amountUsdc }) {
    const deposit = microUsd(orderPart(amountUsdc).order);
    if (deposit < MIN_ORDER_MICRO_USD) throw new PredictionsError(`The smallest prediction order is ${minSpendLabel()}.`, 400, "min_order");
    const build = await api.buildBuy({ ownerPubkey: signer.publicKey.toBase58(), marketId, isYes: side === "yes", depositAmount: deposit });
    return signAndExecute(signer, build);
  },

  async sell({ connection, signer, position }) {
    const owner = signer.publicKey.toBase58();
    if (position.claimable) return claim(connection, signer, position.id, owner);
    return signAndExecute(signer, await api.buildClose(position.id, owner));
  },

  getEvent: async (eventId) => toEvent(await api.event(eventId)),
  getMarket: async (marketId) => toMarket(await api.market(marketId)),
  async getOrderbook(marketId) {
    const book = await api.orderbook(marketId);
    if (!book) return null;
    const levels = (side: [string, number][]) => side.map(([p, size]) => [Number(p), size] as [number, number]).sort((a, b) => b[0] - a[0]);
    return { yes: levels(book.yes_dollars), no: levels(book.no_dollars) };
  },
  tradingActive: async () => (await api.tradingStatus()).trading_active,
};

/** A claim is sent straight to Solana: Jupiter's executor is for orders. */
async function claim(connection: Connection, signer: PredictionSigner, positionPubkey: string, owner: string): Promise<{ signature: string }> {
  const build = await api.buildClaim(positionPubkey, owner);
  const signed = fromBase64(await signBuilt(signer, build.transaction));
  const signature = await connection.sendRawTransaction(signed, { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 3 });
  const result = await connection.confirmTransaction({ signature, blockhash: build.txMeta.blockhash, lastValidBlockHeight: build.txMeta.lastValidBlockHeight }, "confirmed");
  if (result.value.err) throw new PredictionsError("The claim failed on Solana. Nothing moved.", 502, "claim_failed");
  return { signature };
}

/** Smallest amount the slip accepts: Jupiter's $5 plus Tinted's fee on it. */
export const minSpend = () => Math.ceil(5 * (1 + predictionFeeRate()) * 100 - 1e-6) / 100;
const minSpendLabel = () => {
  const v = minSpend();
  return Number.isInteger(v) ? `$${v}` : `$${v.toFixed(2)}`;
};

export { PredictionsError, MIN_ORDER_MICRO_USD };
export * from "./types";
