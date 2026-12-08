import { flight } from "@ellipsis-labs/rise";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, PublicKey } from "@solana/web3.js";
import paid from "@/data/leaderboard.json";
import { FEE_WALLET, FLIGHT_BUILDER, TINTED_FEES } from "@/lib/fees";
import { computeWeek, weekStart, type Sources, type WeekResult } from "@/lib/leaderboard";
import { USDC_MINT } from "@/lib/predictions/api";

const RPC = process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";

/** Where the week's figures come from: the Flight builder's fee account and the treasury's USDC account. */
let sourcesP: { at: number; p: Promise<Sources> } | null = null;
function sources(): Promise<Sources> {
  // An inactive or missing builder is read again after a few minutes, so it is never stuck at "no fee account".
  if (sourcesP && Date.now() - sourcesP.at < 5 * 60_000) return sourcesP.p;
  const entry = {
    at: Date.now(),
    p: (async (): Promise<Sources> => {
      let feeAccount: string | null = null;
      let feeBps: number = TINTED_FEES.perpsBps;
      if (FLIGHT_BUILDER) {
        const state = await flight.getFlightBuilderStateAddress(FLIGHT_BUILDER as never);
        const acc = await new Connection(RPC, "confirmed").getAccountInfo(new PublicKey(state));
        if (acc) {
          const st = flight.decodeBuilderState(acc.data);
          if (st.isActive) {
            feeAccount = st.traderKey;
            feeBps = Number(st.feeBps);
          }
        }
      }
      const treasuryUsdc = FEE_WALLET ? getAssociatedTokenAddressSync(new PublicKey(USDC_MINT), new PublicKey(FEE_WALLET), true).toBase58() : null;
      return { rpcUrl: RPC, feeAccount, feeBps, treasuryUsdc, jupiterKey: process.env.JUPITER_API_KEY?.trim() || null };
    })(),
  };
  // A builder that is active stays cached for the life of the process.
  entry.p.then((s) => s.feeAccount && (entry.at = Infinity)).catch(() => sourcesP === entry && (sourcesP = null));
  sourcesP = entry;
  return entry.p;
}

const FRESH_MS = 5 * 60_000;
let last: WeekResult | null = null;
let refreshing: Promise<WeekResult> | null = null;

function refresh(start: number): Promise<WeekResult> {
  refreshing ??= sources()
    .then((src) => computeWeek(src, start, { skipFailed: true }))
    .then((week) => (last = week))
    .finally(() => (refreshing = null));
  return refreshing;
}

/**
 * The running week, worked out at most every five minutes per server process. Once there is a result, callers get it
 * straight away while a newer one is worked out, and keep getting it if that fails.
 */
export function currentWeek(): Promise<WeekResult> {
  const start = weekStart(Date.now());
  if (last && last.start === start) {
    if (Date.now() - last.at >= FRESH_MS) refresh(start).catch(() => {});
    return Promise.resolve(last);
  }
  return refresh(start);
}

export type PaidWeek = {
  week: string;
  start: number;
  end: number;
  potLamports: string;
  solUsd: number;
  payouts: { rank: number; wallet: string; pnl: number; lamports: string; signature: string | null }[];
};

/** Finished weeks that scripts/token/leaderboard.mjs paid, newest first, and the top traders' SOL not paid out yet. */
export const paidWeeks = () => ({ weeks: [...(paid.weeks as unknown as PaidWeek[])].sort((a, b) => b.start - a.start), reserveLamports: paid.reserveLamports });
