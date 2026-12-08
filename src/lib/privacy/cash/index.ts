/**
 * The Privacy Cash backend as the UI sees it. Light on purpose: terms, quotes and status load nothing heavy; the
 * moves and the private balance load ./engine, which carries the prover, on first use.
 *
 * Copy here is shown to people. It must stay true to what Privacy Cash does (see ./core): the chain shows no link
 * between the main wallet and the desk, but deposits and withdrawals are public, amounts and timing can pair them
 * up, and the Privacy Cash relayer sees enough to link them.
 */
import { PublicKey, type Connection } from "@solana/web3.js";
import { desk } from "../desk";
import { numberToUnits, unitsToNumber } from "../amount";
import type { PrivacyActionParams, PrivacyBalances, PrivacyModule, PrivacyMove, PrivacyQuote, PrivacyQuoteLeg, PrivacyTerms } from "../types";
import { history, lastRead, type Entry } from "./local";
import { publicUnits } from "./public";
import { quoteWithdrawal, readTerms, type Terms } from "./terms";

const engine = () => import("./engine");

const HIDES = [
  "No transaction on chain connects your wallet to the desk wallet. Withdrawals from the pool are signed and paid by the Privacy Cash relayer and carry a zero-knowledge proof in place of the depositor.",
  "Your private balance exists on chain only as encrypted notes that the desk's key alone can open.",
];

const REVEALS = [
  "Deposits are public: anyone can see that your wallet put an amount into the pool, and when.",
  "Withdrawals are public too: anyone can see the desk wallet take an amount out, and when. Matching amounts and close timing are how people pair them up.",
  "The Privacy Cash relayer checks every depositing wallet, and it answers the requests your device makes to find and spend its notes. From those it could link your deposits to your withdrawals. It cannot move your funds.",
  "Everything the desk wallet does after a withdrawal is public, like any wallet.",
];

const ADVICE = [
  "Leave funds in the pool for a while. The longer they sit while others deposit and withdraw, the more deposits each withdrawal could have come from.",
  "Use round amounts such as 10, 50 or 100 USDC, and take out a different amount than you put in.",
  "Withdraw in parts at different times rather than all at once right after a deposit.",
  "Return to your wallet in two steps: move desk USDC into the private balance first, and withdraw to your wallet later.",
  "Never send funds straight between your wallet and the desk wallet.",
];

/* ------------------------------------------------------------------------------------------------------------ */
/* Terms                                                                                                          */
/* ------------------------------------------------------------------------------------------------------------ */

let read: { at: number; value: Promise<Terms> } | null = null;

/** The relayer's terms through this site's server (cached there), or straight from the relayer when that fails. */
function liveTerms(): Promise<Terms> {
  if (read && Date.now() - read.at < 60_000) return read.value;
  const value = fetch("/api/privacy/cash/terms", { cache: "no-store" })
    .then(async (r) => {
      if (!r.ok) throw new Error(`terms ${r.status}`);
      return (await r.json()) as Terms;
    })
    .catch(() => readTerms(null));
  read = { at: Date.now(), value };
  value.catch(() => (read = null));
  return value;
}

async function terms(): Promise<PrivacyTerms> {
  const t = await liveTerms().catch(() => null);
  return {
    backend: "cash",
    hides: HIDES,
    reveals: REVEALS,
    advice: ADVICE,
    fees: t && { depositRate: t.depositRate, withdrawRate: t.withdrawRate, withdrawFlatUsdc: t.withdrawFlat.usdc, withdrawFlatSol: t.withdrawFlat.sol },
    minimums: t && { usdc: t.minimumWithdrawal.usdc, sol: t.minimumWithdrawal.sol },
    depositLimits: t && { usdc: t.depositLimit.usdc, sol: t.depositLimit.sol },
    poolNotes: t && { usdc: t.poolNotes.usdc, sol: t.poolNotes.sol },
  };
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Quotes                                                                                                         */
/* ------------------------------------------------------------------------------------------------------------ */

const usdc = (units: bigint) => unitsToNumber(units, 6);
const ago = (ms: number) => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 120) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  return `${hours} hours ago`;
};
const SOON_MS = 6 * 3_600_000;

/** Round enough to look like many other deposits: whole tens from 10 up, whole units below. */
const isRound = (units: bigint) => (units >= 10_000_000n ? units % 10_000_000n === 0n : units % 1_000_000n === 0n);

function warningsFor(move: PrivacyMove, amount: bigint, entries: Entry[], net: bigint): string[] {
  const out: string[] = [];
  const now = Date.now();
  const ins = entries.filter((e) => e.kind === "in" && e.token === "usdc");
  const lastIn = ins.at(-1);
  if ((move === "shield" || move === "depositFromDesk") && amount > 0n && !isRound(amount)) {
    out.push("Round amounts such as 10, 50 or 100 USDC look like many other deposits. An unusual amount is easier to follow.");
  }
  if ((move === "withdrawToDesk" || move === "returnToMain") && lastIn && now - lastIn.at < SOON_MS) {
    out.push(`Your last deposit went in ${ago(now - lastIn.at)}. Taking money out this soon makes the two easy to pair up. Waiting hours or days, while others use the pool, helps.`);
  }
  if (move === "withdrawToDesk" || move === "returnToMain") {
    const tolerance = 1_000_000n;
    const close = ins.slice(-5).find((e) => {
      const units = BigInt(e.units);
      const d = (x: bigint) => (x > units ? x - units : units - x);
      return d(amount) <= tolerance || d(net) <= tolerance;
    });
    if (close) out.push(`This is about the ${usdc(BigInt(close.units))} USDC you deposited. A clearly different amount is harder to pair with it.`);
  }
  return out;
}

const leg = (amountIn: bigint, fee: bigint, amountOut: bigint, decimals: number): PrivacyQuoteLeg => ({
  amountIn: unitsToNumber(amountIn, decimals),
  fee: unitsToNumber(fee, decimals),
  amountOut: unitsToNumber(amountOut, decimals),
});

async function quote({ move, amountUsdc, amountSol }: { move: PrivacyMove; amountUsdc: number; amountSol?: number }): Promise<PrivacyQuote> {
  const t = await liveTerms();
  const amount = numberToUnits(amountUsdc, 6);
  const address = desk.address();
  const entries = history(address);
  const sol = amountSol === undefined ? null : numberToUnits(amountSol, 9);

  if (move === "shield" || move === "depositFromDesk") {
    // A deposit costs only the network fee. Less than the smallest withdrawal could never come out again.
    const minimum = quoteWithdrawal(t, "usdc", 0n).minimumGross;
    const limit = t.depositLimit.usdc === null ? null : numberToUnits(t.depositLimit.usdc, 6);
    const reason =
      amount <= 0n ? "Enter an amount." : amount < minimum ? `Deposit at least ${usdc(minimum)} USDC, or it could not be withdrawn again.` : limit !== null && amount > limit ? `Privacy Cash takes at most ${usdc(limit)} USDC per deposit.` : null;
    return {
      ...leg(amount, 0n, amount, 6),
      minimum: usdc(minimum),
      ok: reason === null,
      reason,
      sol: sol && sol > 0n ? leg(sol, 0n, sol, 9) : null,
      warnings: warningsFor(move, amount, entries, amount),
    };
  }

  const q = quoteWithdrawal(t, "usdc", amount);
  const known = address ? lastRead.get(address) : undefined;
  let reason: string | null = null;
  if (amount <= 0n) reason = "Enter an amount.";
  else if (!q.ok) reason = `Take out at least ${usdc(q.minimumGross)} USDC. Less would not cover the relayer's fee and minimum.`;
  else if (move === "withdrawToDesk" && known?.usdc != null && amount > known.usdc) reason = "Not enough USDC in the private balance for this amount.";
  const warnings = warningsFor(move, amount, entries, q.net);
  if (move === "returnToMain" && known?.usdc != null && amount > known.usdc) {
    warnings.push("Part of this has to go from the desk into the pool first, and both halves would happen together, which makes them easy to pair up. Move desk USDC into the private balance first and return it later.");
  }
  let solLeg: PrivacyQuoteLeg | null = null;
  if (sol && sol > 0n && move === "withdrawToDesk") {
    const s = quoteWithdrawal(t, "sol", sol);
    solLeg = leg(sol, s.fee, s.net, 9);
  }
  return { ...leg(amount, q.fee, q.net, 6), minimum: usdc(q.minimumGross), ok: reason === null, reason, sol: solLeg, warnings };
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Status                                                                                                         */
/* ------------------------------------------------------------------------------------------------------------ */

async function status() {
  const [relayer, circuit] = await Promise.all([
    liveTerms().then(
      () => true,
      () => false,
    ),
    fetch("/privacy-cash/transaction2.wasm", { method: "HEAD", cache: "no-store" }).then(
      (r) => r.ok,
      () => false,
    ),
  ]);
  const reason = !relayer ? "Privacy Cash cannot be reached right now." : !circuit ? "The proving files are missing on this server." : null;
  // The relayer pays every withdrawal's network fee, so `sponsor` is always true while it is reachable.
  return { shield: relayer && circuit, withdraw: relayer && circuit, sponsor: relayer, reason };
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Balances                                                                                                       */
/* ------------------------------------------------------------------------------------------------------------ */

const usdcNumber = (units: bigint | null) => (units === null ? null : unitsToNumber(units, 6));
const solNumber = (units: bigint | null) => (units === null ? null : unitsToNumber(units, 9));

/** Public balances read here; the private balance loads ./engine only while the desk is unlocked. */
async function getBalances({ connection, main }: { connection: Connection; main: PublicKey | null }): Promise<PrivacyBalances> {
  const address = desk.address();
  const deskAt = address ? new PublicKey(address) : null;
  const shielded = desk.state() === "unlocked" ? engine().then((e) => e.privateTotals(connection)) : { usdc: null, sol: null };
  const [mainUsdc, mainSol, deskUsdc, deskSol, priv] = await Promise.all([
    main ? publicUnits(connection, main, "usdc") : null,
    main ? publicUnits(connection, main, "sol") : null,
    deskAt ? publicUnits(connection, deskAt, "usdc") : null,
    deskAt ? publicUnits(connection, deskAt, "sol") : null,
    shielded,
  ]);
  return {
    mainUsdc: usdcNumber(mainUsdc),
    mainSol: solNumber(mainSol),
    shieldedUsdc: usdcNumber(priv.usdc),
    shieldedSol: solNumber(priv.sol),
    deskUsdc: usdcNumber(deskUsdc),
    deskSol: solNumber(deskSol),
  };
}

/* ------------------------------------------------------------------------------------------------------------ */
/* The module                                                                                                     */
/* ------------------------------------------------------------------------------------------------------------ */

export const cashPrivacy: PrivacyModule = {
  backend: "cash",
  desk,
  feeNote:
    "Deposits cost only the Solana network fee. Each withdrawal pays the Privacy Cash relayer a small share plus a flat fee, and the relayer pays the network fee. Tinted adds none.",
  getBalances,
  shield: async (params: PrivacyActionParams) => (await engine()).shield(params),
  withdrawToDesk: async (params: PrivacyActionParams) => (await engine()).withdrawToDesk(params),
  returnToMain: async (params: PrivacyActionParams) => (await engine()).returnToMain(params),
  depositFromDesk: async (params: PrivacyActionParams) => (await engine()).depositFromDesk(params),
  status,
  terms,
  quote,
};

/** Makes the next private balance read scan both pools from the first note: for a desk key used elsewhere before. */
export const rescanPrivateBalance = async () => (await engine()).rescanFromStart();
