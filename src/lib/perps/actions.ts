"use client";

/**
 * Phoenix instruction building for the terminal. Every function returns
 * web3.js instructions; signing and sending happens in src/lib/solana/tx.ts
 * with whichever wallet is active (desk wallet or main wallet). Orders,
 * closes and TP/SL are routed through Phoenix Flight when Tinted's builder is
 * active (src/lib/perps/flight.ts).
 *
 * Orders are isolated-margin: each market gets its own subaccount funded
 * from the cross balance (subaccount 0) at the chosen leverage, so one bad
 * trade cannot drain the rest of the account.
 */
import { PublicKey, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";
import type { Connection } from "@solana/web3.js";
import { phoenix } from "./client";
import { compile, kitToWeb3, type KitInstruction, type TxSigner } from "@/lib/solana/tx";
import { flightFields, flightRate, flightRoute } from "./flight";
import type { MarketMeta } from "./types";

export type Side = "buy" | "sell";

const toIxs = (list: readonly unknown[]) => list.map((i) => kitToWeb3(i as KitInstruction));

export const roundTo = (v: number, step: number) => {
  const d = Math.max(0, Math.round(-Math.log10(step)));
  return Number((Math.round(v / step) * step).toFixed(d));
};
export const floorTo = (v: number, step: number) => {
  const d = Math.max(0, Math.round(-Math.log10(step)));
  return Number((Math.floor(v / step + 1e-9) * step).toFixed(d));
};

/** Slippage bound for the order a TP/SL fires when it triggers. */
const TRIGGER_SLIPPAGE = 0.015;

function trigger(m: MarketMeta, closeSide: Side, price: number) {
  const exec = closeSide === "sell" ? price * (1 - TRIGGER_SLIPPAGE) : price * (1 + TRIGGER_SLIPPAGE);
  return {
    side: closeSide,
    triggerPrice: roundTo(price, m.priceTick),
    executionPrice: roundTo(exec, m.priceTick),
  };
}

/** Maps TP/SL onto Phoenix's greater/less triggers for the position side. */
export function protection(m: MarketMeta, side: Side, tp?: number | null, sl?: number | null) {
  const close: Side = side === "buy" ? "sell" : "buy";
  const out: { greaterTrigger?: ReturnType<typeof trigger>; lessTrigger?: ReturnType<typeof trigger> } = {};
  const up = side === "buy" ? tp : sl;
  const down = side === "buy" ? sl : tp;
  if (up && up > 0) out.greaterTrigger = trigger(m, close, up);
  if (down && down > 0) out.lessTrigger = trigger(m, close, down);
  return out;
}

/**
 * USDC atoms moved into the isolated subaccount: notional / leverage plus the taker fee, Tinted's Flight fee when
 * the order is routed (`extraFeeRate`), and a small buffer.
 */
export function marginAtoms(m: MarketMeta, notional: number, leverage: number, extraFeeRate = 0) {
  const margin = notional / leverage + notional * (m.takerFee + extraFeeRate);
  return Math.ceil(margin * 1.01 * 1e6);
}

export interface OrderInput {
  authority: string;
  market: MarketMeta;
  side: Side;
  quantity: number;
  leverage: number;
  /** Reference price for margin: mark for market orders, the limit price otherwise. */
  refPrice: number;
  type: "market" | "limit";
  limitPrice?: number;
  postOnly?: boolean;
  tp?: number | null;
  sl?: number | null;
}

export async function buildOrder(o: OrderInput): Promise<TransactionInstruction[]> {
  const orders = phoenix().api.orders();
  const quantity = floorTo(o.quantity, o.market.sizeStep);
  if (quantity <= 0) throw new Error("Size is below the minimum for this market.");
  // Routed through Flight, the isolated margin also covers Tinted's fee.
  const route = await flightRoute();
  const transferAmount = marginAtoms(o.market, quantity * o.refPrice, o.leverage, flightRate(route));
  const prot = protection(o.market, o.side, o.tp, o.sl);
  const hasProt = !!(prot.greaterTrigger || prot.lessTrigger);
  const base = {
    ...(await flightFields()),
    authority: o.authority,
    symbol: o.market.symbol,
    side: o.side,
    quantity,
    transferAmount,
    allowCrossAndIsolatedForAsset: true,
  };
  if (o.type === "market") {
    const ixs = await orders.placeIsolatedMarketOrder(
      hasProt ? { ...base, ...prot, sizePercent: 100 as const } : base,
    );
    return toIxs(ixs);
  }
  const price = roundTo(o.limitPrice ?? 0, o.market.priceTick);
  if (!(price > 0)) throw new Error("Enter a limit price.");
  if (hasProt) {
    const ixs = await orders.placeIsolatedLimitOrderWithConditionals({
      ...base,
      price,
      isPostOnly: o.postOnly ?? false,
      ...prot,
    });
    return toIxs(ixs);
  }
  const ixs = await orders.placeIsolatedLimitOrder({ ...base, price, isPostOnly: o.postOnly ?? false });
  return toIxs(ixs);
}

/** Market-closes a position with a reduce-only order; freed margin returns to the cross balance. */
export async function buildClose(authority: string, market: MarketMeta, size: number, fraction = 1) {
  const qty = floorTo(Math.abs(size) * fraction, market.sizeStep);
  const ixs = await phoenix().api.orders().placeIsolatedMarketOrder({
    ...(await flightFields()),
    authority,
    symbol: market.symbol,
    side: size > 0 ? "sell" : "buy",
    quantity: qty,
    isReduceOnly: true,
    allowCrossAndIsolatedForAsset: true,
  });
  return toIxs(ixs);
}

export async function buildSetProtection(
  authority: string,
  market: MarketMeta,
  positionSide: Side,
  subaccountIndex: number,
  tp?: number | null,
  sl?: number | null,
) {
  const prot = protection(market, positionSide, tp, sl);
  if (!prot.greaterTrigger && !prot.lessTrigger) throw new Error("Set a take profit or a stop loss.");
  const ixs = await phoenix().api.orders().placePositionConditionalOrder({
    ...(await flightFields()),
    authority,
    traderPdaIndex: 0,
    traderSubaccountIndex: subaccountIndex,
    isIsolated: subaccountIndex > 0,
    symbol: market.symbol,
    sizePercent: 100,
    ...prot,
  });
  return toIxs(ixs);
}

export async function buildCancel(
  authority: string,
  symbol: string,
  subaccountIndex: number,
  orders: { priceTicks: string; orderSequenceNumber: string }[],
) {
  const ix = await phoenix().ixs.buildCancelOrdersById({
    authority: authority as never,
    symbol: symbol as never,
    traderPdaIndex: 0,
    traderSubaccountIndex: subaccountIndex,
    orders: orders.map((o) => ({ priceInTicks: o.priceTicks, orderSequenceNumber: o.orderSequenceNumber })),
  });
  return [kitToWeb3(ix as unknown as KitInstruction)];
}

/** Wallet USDC -> Phoenix cross balance (Ember wraps USDC into Phoenix's quote token). */
export async function buildDeposit(authority: string, amountUsdc: number) {
  const res = await phoenix().ixs.buildDepositIxs({
    authority: authority as never,
    amount: BigInt(Math.floor(amountUsdc * 1e6)),
  });
  return toIxs(res.instructions);
}

/** Phoenix cross balance -> wallet USDC. */
export async function buildWithdraw(authority: string, amountUsdc: number) {
  const res = await phoenix().ixs.buildWithdrawIxs({
    authority: authority as never,
    amount: BigInt(Math.floor(amountUsdc * 1e6)),
  });
  return toIxs(res.instructions);
}

/**
 * Creates the Phoenix trader account for a new wallet. Phoenix co-signs
 * (its onboarder key) and broadcasts, so the transaction is signed by the
 * wallet and handed to Phoenix's send-register endpoint.
 */
export async function activateTrader(connection: Connection, signer: TxSigner): Promise<string> {
  const authority = signer.publicKey.toBase58();
  const api = phoenix().api.exchange();
  const built = await api.buildRegisterIxs({ traderAuthority: authority, txFeePayer: authority, maxPositions: 32 });
  const ixs = built.instructions.map(
    (ix) =>
      new TransactionInstruction({
        programId: new PublicKey(ix.programId),
        keys: ix.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })),
        data: Buffer.from(ix.data),
      }),
  );
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const tx: VersionedTransaction = compile(signer.publicKey, ixs, blockhash, { units: 200_000, microLamports: 20_000 });
  const signed = await signer.signTransaction(tx);
  const res = await api.sendRegisterIxs({
    transaction: Buffer.from(signed.serialize()).toString("base64"),
    traderAuthority: authority,
    txFeePayer: authority,
    maxPositions: 32,
  });
  return res.signature;
}

/** Instructions for activation, for the "check" button: simulated, never sent. */
export async function buildActivation(authority: string) {
  const built = await phoenix().api.exchange().buildRegisterIxs({
    traderAuthority: authority,
    txFeePayer: authority,
    maxPositions: 32,
  });
  return built.instructions.map(
    (ix) =>
      new TransactionInstruction({
        programId: new PublicKey(ix.programId),
        keys: ix.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })),
        data: Buffer.from(ix.data),
      }),
  );
}
