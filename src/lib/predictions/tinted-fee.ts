"use client";

/**
 * Tinted's prediction fee (rate in src/lib/fees.ts): after a buy or sell fills, the trading wallet sends that
 * share of the filled cost (buy) or of the proceeds (sell) to the treasury in USDC, as its own transaction.
 * Jupiter's order transaction is never touched.
 *
 *   1. recordOrder: every order this browser places is remembered with its order account.
 *   2. Jupiter's history shows the fills. Once an order is done, the fee is fixed on what actually filled.
 *      An order with no fill (cancelled, failed, never filled) is dropped and costs nothing.
 *   3. The fee is sent once per order. The signature is stored before broadcasting, so a reload or a second tab
 *      checks that signature instead of paying again. Failures retry with a growing wait.
 *
 * Without NEXT_PUBLIC_TINTED_FEE_WALLET nothing here runs and the rate is 0.
 */
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { PublicKey, type Connection, type TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import { useEffect } from "react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { brand } from "@/brand";
import { FEE_WALLET, PREDICTIONS_FEE_RATE, feeMicro } from "@/lib/fees";
import { compile, confirm, explainSimulation, simulate, type TxSigner } from "@/lib/solana/tx";
import { createPredictionsApi, USDC_MINT, type RawHistoryEvent, type RawOrderBuild } from "./api";

/** The prediction fee rate in force: 0 when no fee wallet is configured. */
export const predictionFeeRate = () => (FEE_WALLET ? PREDICTIONS_FEE_RATE : 0);

interface PlacedOrder {
  id: string;
  owner: string;
  orderPubkey: string | null;
  signature: string;
  positionPubkey: string;
  isBuy: boolean;
  placedAt: number;
  /** Jupiter's own estimate, used only for instant (atomic) orders whose fill never shows in history. */
  estimateMicro: string | null;
  /** Contracts Jupiter quoted for that estimate, so the fee can still be spread over the contracts it bought. */
  estimateContracts?: number;
}

export interface FeeCharge {
  id: string;
  owner: string;
  positionPubkey: string;
  isBuy: boolean;
  /** Filled cost (buy) or proceeds (sell), micro USD. */
  basisMicro: string;
  feeMicro: string;
  contracts: number;
  status: "due" | "sending" | "paid";
  signature?: string;
  lastValidBlockHeight?: number;
  attempts: number;
  nextAt: number;
  at: number;
}

interface FeeStore {
  orders: Record<string, PlacedOrder>;
  charges: Record<string, FeeCharge>;
}

export const useTintedFees = create<FeeStore>()(
  persist(() => ({ orders: {}, charges: {} }) as FeeStore, {
    name: `${brand.storagePrefix}.prediction-fees`,
    storage: createJSONStorage(() => localStorage),
  }),
);

const api = createPredictionsApi({ base: "/api/predictions" });
const micro = (v: string | null | undefined) => {
  try {
    return v ? BigInt(v) : 0n;
  } catch {
    return 0n;
  }
};

/** Remembers an order that Jupiter accepted, so its fee can be charged once it fills. */
export function recordOrder(owner: string, build: RawOrderBuild, signature: string) {
  if (!FEE_WALLET) return;
  const id = build.order.orderPubkey ?? signature;
  const isBuy = build.order.isBuy;
  const estimate = isBuy ? build.order.orderCostUsd : null;
  const estimateContracts = isBuy ? Number(build.order.contractsDecimal ?? 0) || 0 : 0;
  useTintedFees.setState((s) => ({
    orders: {
      ...s.orders,
      [id]: { id, owner, orderPubkey: build.order.orderPubkey, signature, positionPubkey: build.order.positionPubkey, isBuy, placedAt: Date.now(), estimateMicro: estimate ?? null, estimateContracts },
    },
  }));
}

/** Tinted fees on one position: buys, sells, and the contracts those buys filled. */
export function tintedFeesFor(positionPubkey: string, charges = useTintedFees.getState().charges) {
  let buy = 0;
  let sell = 0;
  let bought = 0;
  for (const c of Object.values(charges)) {
    if (c.positionPubkey !== positionPubkey) continue;
    const fee = Number(c.feeMicro) / 1e6;
    if (c.isBuy) {
      buy += fee;
      bought += c.contracts;
    } else sell += fee;
  }
  return { buy, sell, bought };
}

/**
 * The fee charged on one order (its order account, or its signature for instant orders), in USD. With `contracts`,
 * only the share of it for those contracts, so an order that filled in several parts is not counted once per part.
 */
export function tintedFeeForOrder(orderId: string | null | undefined, contracts?: number): number {
  if (!orderId) return 0;
  const c = useTintedFees.getState().charges[orderId];
  if (!c) return 0;
  const fee = Number(c.feeMicro) / 1e6;
  return contracts != null && c.contracts > 0 ? fee * Math.min(1, contracts / c.contracts) : fee;
}

/* ---------------------------------------------------------------------------------------------------------- */
/* Fills -> charges                                                                                             */
/* ---------------------------------------------------------------------------------------------------------- */

const SETTLE_MS = 60_000;
const GIVE_UP_MS = 24 * 3600_000;
const INSTANT_FALLBACK_MS = 10 * 60_000;

function settle(orders: PlacedOrder[], history: RawHistoryEvent[]): { charges: FeeCharge[]; drop: string[] } {
  const charges: FeeCharge[] = [];
  const drop: string[] = [];
  const now = Date.now();
  for (const o of orders) {
    const mine = history.filter((e) => (o.orderPubkey ? e.orderPubkey === o.orderPubkey : e.signature === o.signature) && e.isBuy === o.isBuy);
    const fills = mine.filter((e) => e.eventType === "order_filled");
    const failed = mine.some((e) => e.eventType === "order_failed");
    const lastFill = Math.max(0, ...fills.map((e) => e.timestamp * 1000));
    const age = now - o.placedAt;
    let basis = 0n;
    let contracts = 0;
    if (fills.length) {
      // Done when it failed after a partial fill, or when no new fill came for a minute.
      if (!failed && now - lastFill < SETTLE_MS) continue;
      const seen = new Set<number>();
      for (const e of fills) {
        if (seen.has(e.id)) continue;
        seen.add(e.id);
        basis += micro(o.isBuy ? e.totalCostUsd : e.netProceedsUsd);
        contracts += Number(e.filledContractsDecimal ?? 0) || 0;
      }
    } else if (!o.orderPubkey && o.estimateMicro && age > INSTANT_FALLBACK_MS) {
      // An instant order landed (Jupiter confirmed it) but its fill is not in history: use Jupiter's own cost.
      basis = micro(o.estimateMicro);
      contracts = o.estimateContracts ?? 0;
    } else if (failed || age > GIVE_UP_MS) {
      drop.push(o.id);
      continue;
    } else continue;

    const fee = feeMicro(basis);
    if (fee <= 0n) {
      drop.push(o.id);
      continue;
    }
    charges.push({
      id: o.id,
      owner: o.owner,
      positionPubkey: o.positionPubkey,
      isBuy: o.isBuy,
      basisMicro: basis.toString(),
      feeMicro: fee.toString(),
      contracts,
      status: "due",
      attempts: 0,
      nextAt: 0,
      at: now,
    });
  }
  return { charges, drop };
}

/* ---------------------------------------------------------------------------------------------------------- */
/* Sending                                                                                                      */
/* ---------------------------------------------------------------------------------------------------------- */

const usdc = new PublicKey(USDC_MINT);
let treasuryAtaReady = false;

async function feeInstructions(connection: Connection, owner: PublicKey, amount: bigint): Promise<TransactionInstruction[]> {
  const treasury = new PublicKey(FEE_WALLET!);
  const to = getAssociatedTokenAddressSync(usdc, treasury, true);
  const from = getAssociatedTokenAddressSync(usdc, owner, true);
  const ixs: TransactionInstruction[] = [];
  if (!treasuryAtaReady) {
    treasuryAtaReady = !!(await connection.getAccountInfo(to));
    // Normally created once by scripts/treasury-setup.ts; if not, the first fee creates it (a little SOL, once).
    if (!treasuryAtaReady) ixs.push(createAssociatedTokenAccountIdempotentInstruction(owner, to, treasury, usdc));
  }
  ixs.push(createTransferCheckedInstruction(from, usdc, to, owner, amount, 6));
  return ixs;
}

function patch(id: string, p: Partial<FeeCharge>) {
  useTintedFees.setState((s) => (s.charges[id] ? { charges: { ...s.charges, [id]: { ...s.charges[id], ...p } } } : s));
}

const retryAt = (attempts: number) => Date.now() + Math.min(3600_000, 30_000 * 2 ** Math.min(attempts, 7));

/** Settles a charge that was broadcast earlier: paid, back to due, or still waiting. */
async function reconcile(connection: Connection, c: FeeCharge) {
  if (c.status !== "sending" || !c.signature) return;
  const { value } = await connection.getSignatureStatuses([c.signature], { searchTransactionHistory: true });
  const st = value[0];
  if (st && !st.err && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return patch(c.id, { status: "paid" });
  if (st?.err) return patch(c.id, { status: "due", signature: undefined, attempts: c.attempts + 1, nextAt: retryAt(c.attempts + 1) });
  if (!st && c.lastValidBlockHeight != null && (await connection.getBlockHeight("confirmed")) > c.lastValidBlockHeight) {
    patch(c.id, { status: "due", signature: undefined, nextAt: 0 });
  }
}

async function pay(connection: Connection, signer: TxSigner, c: FeeCharge) {
  const ixs = await feeInstructions(connection, signer.publicKey, BigInt(c.feeMicro));
  const sim = await simulate(connection, signer.publicKey, ixs);
  if (!sim.ok) throw new Error(explainSimulation(sim));
  const units = Math.min(200_000, Math.ceil((sim.unitsConsumed ?? 40_000) * 1.3) + 5_000);
  const latest = await connection.getLatestBlockhash("confirmed");
  const signed = await signer.signTransaction(compile(signer.publicKey, ixs, latest.blockhash, { units, microLamports: 50_000 }));
  const signature = bs58.encode(signed.signatures[0]);
  // Stored before broadcasting: whatever happens next, this charge is checked by signature, never paid twice.
  patch(c.id, { status: "sending", signature, lastValidBlockHeight: latest.lastValidBlockHeight });
  await connection.sendRawTransaction(signed.serialize(), { skipPreflight: true, maxRetries: 3 });
  await confirm(connection, signature, latest.lastValidBlockHeight, signed);
  patch(c.id, { status: "paid" });
  treasuryAtaReady = true;
}

let running = false;
/** Charges already asked of a main wallet in this page load: it signs in a popup, so it is asked once per visit. */
const askedThisVisit = new Set<string>();

async function run(connection: Connection, owner: string, signer: TxSigner | null, interactive: boolean) {
  // Another tab may have charged since this one loaded: read the stored state first.
  await useTintedFees.persist.rehydrate();
  const s = useTintedFees.getState();
  const orders = Object.values(s.orders).filter((o) => o.owner === owner);
  if (orders.length) {
    const page = await api.history(owner, 0, 100);
    const { charges, drop } = settle(orders, page.data);
    if (charges.length || drop.length) {
      useTintedFees.setState((st) => {
        const nextOrders = { ...st.orders };
        const nextCharges = { ...st.charges };
        for (const c of charges) {
          delete nextOrders[c.id];
          if (!nextCharges[c.id]) nextCharges[c.id] = c;
        }
        for (const id of drop) delete nextOrders[id];
        return { orders: nextOrders, charges: nextCharges };
      });
    }
  }
  if (!signer || signer.publicKey.toBase58() !== owner) return;
  for (const c of Object.values(useTintedFees.getState().charges)) {
    if (c.owner !== owner || c.status === "paid") continue;
    if (c.status === "sending") {
      await reconcile(connection, c);
      continue;
    }
    if (Date.now() < c.nextAt) continue;
    if (interactive) {
      if (askedThisVisit.has(c.id)) continue;
      askedThisVisit.add(c.id);
    }
    try {
      await pay(connection, signer, c);
    } catch {
      const now = useTintedFees.getState().charges[c.id];
      if (now?.status === "sending") await reconcile(connection, now).catch(() => {});
      else patch(c.id, { attempts: c.attempts + 1, nextAt: retryAt(c.attempts + 1) });
    }
  }
}

/**
 * One pass: turns finished orders into charges and pays what is due. Safe to call often; one pass at a time
 * across tabs. `interactive` is true when the signer is a browser wallet that shows a popup.
 */
export async function processTintedFees(connection: Connection, owner: string | null, signer: TxSigner | null, interactive: boolean) {
  if (!FEE_WALLET || !owner || running || typeof window === "undefined") return;
  const pending = useTintedFees.getState();
  const hasWork = Object.values(pending.orders).some((o) => o.owner === owner) || Object.values(pending.charges).some((c) => c.owner === owner && c.status !== "paid");
  if (!hasWork) return;
  running = true;
  try {
    const locks = (navigator as Navigator & { locks?: LockManager }).locks;
    if (locks) await locks.request(`${brand.storagePrefix}-prediction-fees`, { ifAvailable: true }, (lock) => (lock ? run(connection, owner, signer, interactive) : undefined));
    else await run(connection, owner, signer, interactive);
  } catch {
    // Network trouble: the next pass picks it up.
  } finally {
    running = false;
  }
}

/* ---------------------------------------------------------------------------------------------------------- */
/* Loop                                                                                                         */
/* ---------------------------------------------------------------------------------------------------------- */

/**
 * Keeps charging while the terminal is open: every 15 seconds, and shortly after each prediction trade.
 * The Tinted wallet signs silently; a main wallet is asked once per charge per visit.
 */
export function useTintedFeeLoop(connection: () => Connection, owner: string | null, signer: TxSigner | null, interactive: boolean) {
  useEffect(() => {
    if (!FEE_WALLET || !owner) return;
    const tick = () => void processTintedFees(connection(), owner, signer, interactive);
    const pending = new Set<ReturnType<typeof setTimeout>>();
    const soon = () => {
      const t = setTimeout(() => {
        pending.delete(t);
        tick();
      }, 5_000);
      pending.add(t);
    };
    tick();
    const timer = setInterval(tick, 15_000);
    window.addEventListener("predictions:refresh", soon);
    return () => {
      clearInterval(timer);
      for (const t of pending) clearTimeout(t);
      window.removeEventListener("predictions:refresh", soon);
    };
  }, [connection, owner, signer, interactive]);
}
