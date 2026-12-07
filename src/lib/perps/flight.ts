"use client";

/**
 * Phoenix Flight routing: Tinted's builder fee on perps (rate in src/lib/fees.ts).
 *
 * With NEXT_PUBLIC_TINTED_FLIGHT_BUILDER set and that builder registered and active on chain, every order the
 * terminal builds carries the builder authority and its fee-collector trader account; Phoenix's order API then
 * wraps the order in a Flight proxy instruction, and Flight takes the fee inside the same transaction.
 * Without the variable, or before the builder exists on chain, orders go out exactly as before.
 */
import { flight } from "@ellipsis-labs/rise";
import { PublicKey } from "@solana/web3.js";
import { create } from "zustand";
import { brand } from "@/brand";
import { FLIGHT_BUILDER, TINTED_FEES } from "@/lib/fees";
import { getConnection } from "@/lib/solana/connection";

export interface FlightRoute {
  builderAuthority: string;
  /** The builder's Phoenix trader account, where direct fees land. */
  feeCollectorTrader: string;
  /** Rate the builder state holds on chain, in basis points. */
  feeBps: number;
}

export const useFlight = create<{ route: FlightRoute | null; checked: boolean }>(() => ({ route: null, checked: !FLIGHT_BUILDER }));

const FRESH_MS = 5 * 60_000;
let pending: Promise<FlightRoute | null> | null = null;
let loadedAt = 0;

async function load(builder: string): Promise<FlightRoute | null> {
  const stateAddress = await flight.getFlightBuilderStateAddress(builder as never);
  const acc = await getConnection().getAccountInfo(new PublicKey(stateAddress));
  if (!acc || acc.owner.toBase58() !== flight.FLIGHT_PROGRAM_ADDRESS) return null;
  const st = flight.decodeBuilderState(acc.data);
  if (!st.isActive || st.authorityKey !== builder) return null;
  return { builderAuthority: builder, feeCollectorTrader: st.traderKey, feeBps: Number(st.feeBps) };
}

/** The active Flight route, or null when orders should go out without Flight. Checked on chain, cached for 5 minutes. */
export function flightRoute(): Promise<FlightRoute | null> {
  const builder = FLIGHT_BUILDER;
  if (!builder) return Promise.resolve(null);
  if (pending && Date.now() - loadedAt < FRESH_MS) return pending;
  loadedAt = Date.now();
  const p = load(builder).catch(() => {
    // An RPC hiccup: route without Flight this time and look again on the next order.
    loadedAt = 0;
    return null;
  });
  pending = p;
  p.then((route) => useFlight.setState({ route, checked: true }));
  return p;
}

/** Extra fields for Phoenix's order endpoints: empty when Flight is off. */
export async function flightFields(): Promise<{ flightBuilderAuthority?: string; flightFeeCollectorTrader?: string }> {
  const route = await flightRoute();
  return route ? { flightBuilderAuthority: route.builderAuthority, flightFeeCollectorTrader: route.feeCollectorTrader } : {};
}

/** Tinted's perps rate as a fraction, 0 while Flight is off. */
export const flightRate = (route: FlightRoute | null) => (route ? route.feeBps / 10_000 : 0);

/*
 * When this browser first sent a Flight-routed order for a wallet. Fills from then on carry Tinted's fee, which
 * Phoenix's trade and position records do not show, so the ledger and portfolio add it from here.
 */
const sinceKey = (authority: string) => `${brand.storagePrefix}.flight.since.${authority}`;

export function noteRouted(authority: string) {
  if (typeof window === "undefined" || !useFlight.getState().route) return;
  try {
    if (!localStorage.getItem(sinceKey(authority))) localStorage.setItem(sinceKey(authority), String(Date.now()));
  } catch {
    // Private mode without storage: the ledger simply cannot add the fee.
  }
}

/** Ms timestamp from which this wallet's fills were routed through Flight, or null. */
export function routedSince(authority: string | null): number | null {
  if (!authority || typeof window === "undefined") return null;
  try {
    const v = Number(localStorage.getItem(sinceKey(authority)));
    return v > 0 ? v : null;
  } catch {
    return null;
  }
}

/**
 * Tinted's fee on a fill or on a position's traded notional, for trades from the first routed order on.
 * Uses the rate on chain when known, else the configured one.
 */
export function tintedPerpFee(notional: number, at: number, since: number | null): number {
  if (since == null || at < since) return 0;
  const bps = useFlight.getState().route?.feeBps ?? TINTED_FEES.perpsBps;
  return Math.abs(notional) * (bps / 10_000);
}
