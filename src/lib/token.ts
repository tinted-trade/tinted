/**
 * $TINTED in one place. The /token page reads everything from here, so going live is a config change:
 * set `status` to "live", fill in `mint`, `pool` and `treasury`, and add buybacks as the keeper logs them.
 * Product fee rates come from src/lib/fees.ts (the code that charges them); the token's own fee split is set here.
 * Numbers on the page are never invented: anything null shows as "at launch" or "none yet".
 */

import { TINTED_FEES } from "@/lib/fees";

/** One keeper run: fees spent, $TINTED bought on Jupiter and burned. */
export type Buyback = {
  /** Transaction signature of the burn (or the buy and burn, if they share one). */
  signature: string;
  /** Unix time in milliseconds. */
  time: number;
  /** What the treasury spent, in USDC. */
  spentUsdc: number;
  /** $TINTED bought and burned, in whole tokens. */
  burned: number;
};

export type TokenStatus = "not-launched" | "live";

export const token = {
  symbol: "$TINTED",
  ticker: "TINTED",
  status: "not-launched" as TokenStatus,
  chain: "Solana",
  /** Mint address. Null until launch. */
  mint: null as string | null,
  /** Meteora Dynamic Bonding Curve pool. Null until launch. */
  pool: null as string | null,
  /** Treasury (buyback wallet): every product fee lands here, the keeper spends it on buybacks. Null until it is published. */
  treasury: null as string | null,
  /** Live figures, filled in by whatever reads the chain once the token trades. */
  stats: {
    priceUsd: null as number | null,
    totalBurned: null as number | null,
    totalSpentUsdc: null as number | null,
  },
  venue: {
    name: "Meteora",
    product: "Dynamic Bonding Curve",
    href: "https://www.meteora.ag",
  },
  /** Where an address or a signature opens. */
  explorer: {
    account: (a: string) => `https://solscan.io/account/${a}`,
    token: (a: string) => `https://solscan.io/token/${a}`,
    tx: (s: string) => `https://solscan.io/tx/${s}`,
  },
  /** Tinted's product fees. 100% of them goes to buybacks. */
  productFees: {
    perpsBps: TINTED_FEES.perpsBps,
    predictionsRate: TINTED_FEES.predictionsRate,
    toBuyback: 1,
  },
  /** The token's own trading fee on Meteora, in basis points of volume. The parts add up to the total. */
  tradingFee: {
    totalBps: 300,
    buybackBps: 50,
    meteoraBps: 60,
    teamBps: 190,
  },
  /** Holder discount on Tinted's fees for $TINTED held in the Tinted wallet. Not built yet. */
  holderDiscount: { planned: true },
  /** Every buyback the keeper has made, newest first. Empty until the token is live. */
  buybacks: [] as Buyback[],
};

/** 5 -> "0.05%", 300 -> "3%". */
export function bpsLabel(bps: number): string {
  return `${Number((bps / 100).toFixed(4))}%`;
}

/** 0.01 -> "1%". */
export function rateLabel(rate: number): string {
  return `${Number((rate * 100).toFixed(4))}%`;
}
