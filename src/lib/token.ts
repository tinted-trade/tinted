/**
 * $TINTED in one place. The /token page reads everything from here.
 * Launch state comes from src/data/token.json, which scripts/token/launch.mjs writes when it sends the launch:
 * once that file holds a mint, the page shows the token as trading (deploy after it changes). Buybacks come from
 * src/data/token-buybacks.json, which scripts/token/buy-and-burn.mjs appends to, merged with the burns the page reads
 * from the chain through /api/token/buybacks, so a new buyback shows without a deploy.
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
  /** Every transaction of the buyback: the buy, and the burn of what it left over if there was one. */
  signatures?: string[];
};

/** Totals of a list of buybacks. totalBurned is null while there is none. */
export type BuybackStats = { totalBurned: number | null; spentSol: number; spentUsdc: number };

export function buybackStats(list: Buyback[]): BuybackStats {
  const sum = (t: Buyback["spentToken"]) => list.filter((b) => b.spentToken === t).reduce((n, b) => n + b.spent, 0);
  return { totalBurned: list.length ? list.reduce((n, b) => n + b.burned, 0) : null, spentSol: sum("SOL"), spentUsdc: sum("USDC") };
}

/** The logged buybacks and the ones read from the chain, each once, newest first. The log wins where both have one. */
export function mergeBuybacks(logged: Buyback[], chain: Buyback[]): Buyback[] {
  const known = new Set(logged.flatMap((b) => [b.signature, ...(b.signatures ?? [])]));
  const fresh = chain.filter((b) => ![b.signature, ...(b.signatures ?? [])].some((s) => known.has(s)));
  return [...logged, ...fresh].sort((a, b) => b.time - a.time);
}

type LaunchRecord = { mint: string | null; pool: string | null; treasury: string | null; launchedAt: string | null };
const record = launch as LaunchRecord;
const buybacks = mergeBuybacks(buybackLog as Buyback[], []);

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
  /** Totals of the buyback log. totalBurned is null while there is none. */
  stats: buybackStats(buybacks),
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
  /**
   * The token's own trading fee on Meteora, in basis points of volume. The parts add up to the total:
   * buyback and burn, the week's top traders on the leaderboard (paid in SOL to their Tinted wallets), Meteora, team.
   */
  tradingFee: {
    totalBps: 300,
    buybackBps: 50,
    tradersBps: 50,
    meteoraBps: 60,
    teamBps: 140,
  },
  /** Holder discount on Tinted's fees for $TINTED held in the Tinted wallet. Not built yet. */
  holderDiscount: { planned: true },
  /** Every logged buyback, newest first. Empty until the first one. The page adds the chain's through useBuybacks. */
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
