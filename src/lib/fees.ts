/**
 * Tinted's own fees, in one place. Change a rate here and the terminal, the landing and the scripts follow.
 * No imports, so the Node scripts in scripts/ can load this file directly.
 *
 * Perps      A Phoenix Flight builder fee on every order the terminal routes, on top of Phoenix's own fees.
 *            Flight takes it inside the order; the builder state on chain holds the rate that applies
 *            (scripts/flight-register.ts sets it, `--update-fee` changes it). Flight caps it at 10 bps today.
 * Predictions  A transfer of USDC from the trading wallet to the treasury after a buy or sell fills,
 *            on top of Jupiter's own fee. Jupiter builds and co-signs the order transaction, so it is never touched.
 */

export const TINTED_FEES = {
  /** Perps: Flight builder fee in basis points (5 = 0.05%). */
  perpsBps: 5,
  /** Predictions: share of the filled cost on a buy, of the proceeds on a sell (0.01 = 1%). */
  predictionsRate: 0.01,
} as const;

export const PERPS_FEE_RATE = TINTED_FEES.perpsBps / 10_000;
export const PREDICTIONS_FEE_RATE = TINTED_FEES.predictionsRate;

/**
 * Builder authority for Phoenix Flight (the treasury address). Unset means orders go out without Flight.
 * Written out in full so Next.js inlines it into the browser bundle.
 */
export const FLIGHT_BUILDER: string | null = process.env.NEXT_PUBLIC_TINTED_FLIGHT_BUILDER || null;

/** Owner address of the treasury that receives prediction fees in USDC. Unset means no prediction fee. */
export const FEE_WALLET: string | null = process.env.NEXT_PUBLIC_TINTED_FEE_WALLET || null;

/** The prediction fee rate in force: 0 when no fee wallet is configured. */
export const predictionFeeRate = () => (FEE_WALLET ? PREDICTIONS_FEE_RATE : 0);

/** "0.05%", "1%": a rate as people read it. */
export function fmtRate(rate: number): string {
  return `${Number((rate * 100).toFixed(4))}%`;
}

/** USDC amounts are moved in whole micro units: fees round down, so nobody pays more than the rate. */
export function feeMicro(amountMicro: bigint, rate: number = PREDICTIONS_FEE_RATE): bigint {
  const ppm = BigInt(Math.round(rate * 1_000_000));
  return (amountMicro * ppm) / 1_000_000n;
}

/**
 * Splits a prediction spend so the order and Tinted's fee together never exceed it:
 * order = spend / (1 + rate), fee at most order x rate.
 */
export function splitSpend(spendUsd: number, rate: number = PREDICTIONS_FEE_RATE): { order: number; fee: number } {
  const order = Math.floor((spendUsd / (1 + rate)) * 1_000_000 + 1e-6) / 1_000_000;
  return { order, fee: Math.max(0, spendUsd - order) };
}
