/**
 * $TINTED in one place. The /token page reads everything from here.
 * Launch state comes from src/data/token.json, which scripts/token/launch.mjs writes when it sends the launch:
 * once that file holds a mint, the page shows the token as trading. Buybacks come from src/data/token-buybacks.json,
 * which scripts/token/buy-and-burn.mjs appends to. Deploy after either changes.
 * Product fee rates come from src/lib/fees.ts (the code that charges them); the token's own fee split is set here.
 * Numbers on the page are never invented: anything null shows as "at launch" or "none yet".
 */

import launch from "@/data/token.json";
import buybackLog from "@/data/token-buybacks.json";
import { TINTED_FEES } from "@/lib/fees";

/** One buyback: fees spent, $TINTED bought and burned. */
export type Buyback = {
  /** Transaction signature of the buy, which burns in the same transaction. */
  signature: string;
  /** Unix time in milliseconds. */
  time: number;
  /** What the treasury spent. */
  spent: number;
  spentToken: "SOL" | "USDC";
  /** $TINTED bought and burned, in whole tokens. */
  burned: number;
};

type LaunchRecord = { mint: string | null; pool: string | null; treasury: string | null; launchedAt: string | null };
const record = launch as LaunchRecord;
const buybacks = (buybackLog as Buyback[]).slice().sort((a, b) => b.time - a.time);
const sum = (token: Buyback["spentToken"]) => buybacks.filter((b) => b.spentToken === token).reduce((n, b) => n + b.spent, 0);

export type TokenStatus = "not-launched" | "live";

export const token = {
  symbol: "$TINTED",
  ticker: "TINTED",
  status: (record.mint ? "live" : "not-launched") as TokenStatus,
  chain: "Solana",
  /** Mint address. Null until launch. */
  mint: record.mint,
  /** Meteora Dynamic Bonding Curve pool. Null until launch. */
  pool: record.pool,
  /** Treasury (buyback wallet): claims the token fees, receives product fees, buys and burns. Null until launch. */
  treasury: record.treasury,
  launchedAt: record.launchedAt,
  /** Totals of the buyback log. Null while there is none. */
  stats: {
    totalBurned: buybacks.length ? buybacks.reduce((n, b) => n + b.burned, 0) : null,
    spentSol: sum("SOL"),
    spentUsdc: sum("USDC"),
  },
  /** Price and chart live elsewhere: no price feed is read here. */
  market: {
    chart: (mint: string) => `https://dexscreener.com/solana/${mint}`,
    buy: (mint: string) => `https://jup.ag/swap/SOL-${mint}`,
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
  /** Every buyback, newest first. Empty until the first one. */
  buybacks,
};

/** 5 -> "0.05%", 300 -> "3%". */
export function bpsLabel(bps: number): string {
  return `${Number((bps / 100).toFixed(4))}%`;
}

/** 0.01 -> "1%". */
export function rateLabel(rate: number): string {
  return `${Number((rate * 100).toFixed(4))}%`;
}
