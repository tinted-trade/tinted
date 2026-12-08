import { flight } from "@ellipsis-labs/rise";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, PublicKey } from "@solana/web3.js";
import paid from "@/data/leaderboard.json";
import { FEE_WALLET, FLIGHT_BUILDER, TINTED_FEES } from "@/lib/fees";
import { computeWeek, weekStart, type Sources, type WeekResult } from "@/lib/leaderboard";
import { USDC_MINT } from "@/lib/predictions/api";

const RPC = process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";

/** Where the week's figures come from: the Flight builder's fee account and the treasury's USDC account. */
let sourcesP: Promise<Sources> | null = null;
function sources(): Promise<Sources> {
  sourcesP ??= (async () => {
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
  })();
  sourcesP.catch(() => (sourcesP = null));
  return sourcesP;
}

const FRESH_MS = 5 * 60_000;
let running: { start: number; at: number; p: Promise<WeekResult> } | null = null;

/** The running week, worked out at most every five minutes per server process. */
export function currentWeek(): Promise<WeekResult> {
  const start = weekStart(Date.now());
  if (running && running.start === start && Date.now() - running.at < FRESH_MS) return running.p;
  const p = sources().then((src) => computeWeek(src, start));
  const entry = { start, at: Date.now(), p };
  running = entry;
  p.catch(() => {
    if (running === entry) running = null;
  });
  return p;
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
