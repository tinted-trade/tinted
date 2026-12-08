"use client";

/**
 * Money on the Tinted side moves by itself.
 *
 * Adding funds is one job: the main wallet approves one deposit into the privacy pool (USDC, plus a little SOL for
 * the Tinted wallet's network fees, both in the same approval), then the Privacy Cash relayer moves both to the
 * Tinted wallet, the Phoenix account opens on first use and the USDC goes in as margin. Cashing out is the same job
 * backwards and the main wallet never signs. Jobs are kept in localStorage, so a closed tab or a failed step can
 * continue where it stopped. Every step checks the chain before it acts, so continuing never repeats a move.
 *
 * Orders still top themselves up through the planners below (pool or Phoenix into the Tinted wallet) when needed.
 */
import { PublicKey } from "@solana/web3.js";
import { useEffect } from "react";
import { create } from "zustand";
import { useDesk, useMainSigner, useMode } from "@/lib/account";
import { activateTrader, buildDeposit, buildWithdraw } from "@/lib/perps/actions";
import { refreshTrader, useTrader, type TraderAccount } from "@/lib/perps/trader";
import { privacy } from "@/lib/privacy";
import { padOrderTopUp, partsFor, scheduleParts, splitAmount, type PrivacyLevel } from "@/lib/privacy/mix";
import type { MainWalletSigner, PrivacyBalances, PrivacyStep, PrivacyStepStatus, PrivacyTerms } from "@/lib/privacy/types";
import { getConnection } from "@/lib/solana/connection";
import { confirm, sendInstructions, type TxSigner } from "@/lib/solana/tx";
import { refreshBalances } from "./balances";
import { cleanError } from "./toasts";

/** Below this the Tinted wallet cannot pay its own network fees for long. */
export const SOL_LOW = 0.003;
/** Rent for a Phoenix trader account (5,360 bytes, read from a live account), paid once by the Tinted wallet. */
export const PHOENIX_RENT_SOL = 0.0385;
/** SOL the Tinted wallet keeps for network fees and token accounts: a few hundred transactions. */
export const FEE_FLOAT_SOL = 0.012;
/** SOL the main wallet keeps for its own network fees on top of what it adds. */
const MAIN_SOL_RESERVE = 0.006;

const EMPTY: PrivacyBalances = { mainUsdc: null, shieldedUsdc: null, deskUsdc: null, deskSol: null };

interface FundsStore {
  b: PrivacyBalances;
  terms: PrivacyTerms | null;
}

export const useFunds = create<FundsStore>(() => ({ b: EMPTY, terms: null }));

let mainKey: MainWalletSigner["publicKey"] | null = null;

export async function refreshFunds() {
  try {
    const b = await privacy.getBalances({ connection: getConnection(), main: mainKey });
    useFunds.setState({ b });
  } catch {
    // keep the last read
  }
}

/** Mounted once by the terminal: keeps pool, Tinted wallet and main wallet balances fresh, and resumes waiting jobs. */
export function useFundsFeed() {
  const main = useMainSigner();
  const desk = useDesk();
  useEffect(() => {
    mainKey = main?.publicKey ?? null;
    refreshFunds();
    const t = setInterval(refreshFunds, 15_000);
    return () => clearInterval(t);
  }, [main?.publicKey, desk.state, desk.address]);
  useEffect(() => {
    privacy.terms?.().then((terms) => useFunds.setState({ terms })).catch(() => {});
  }, []);
  useEffect(() => hydrateJob(), []);
  // A job that waits in the pool continues by itself once the wait is over, while this tab is open and unlocked.
  const job = useJob((s) => s.job);
  useEffect(() => {
    if (job?.state !== "waiting" || !job.until || desk.state !== "unlocked") return;
    const t = setTimeout(() => void runJob(main), Math.max(0, job.until - Date.now()) + 500);
    return () => clearTimeout(t);
  }, [job?.state, job?.until, desk.state, main]);
}

export interface Balance {
  pool: number;
  wallet: number;
  /** Phoenix account value: cash plus open positions. */
  phoenix: number;
  /** Everything, wherever it sits: the one number people see. */
  total: number;
  /** What a new order can use now: pool, Tinted wallet and Phoenix cash not tied up in positions. */
  free: number;
  sol: number | null;
}

/** The one number: everything the active wallet holds, wherever it sits right now. */
export function tradingBalance(b: PrivacyBalances, trader: TraderAccount | null, privateMode: boolean): Balance {
  const pool = privateMode ? b.shieldedUsdc ?? 0 : 0;
  const wallet = (privateMode ? b.deskUsdc : b.mainUsdc) ?? 0;
  const cash = trader?.exists ? Math.max(0, trader.cash) : 0;
  const phoenix = trader?.exists ? Math.max(cash, trader.equity) : 0;
  return { pool, wallet, phoenix, total: pool + wallet + phoenix, free: pool + wallet + cash, sol: privateMode ? b.deskSol : null };
}

export function useTradingBalance(): Balance {
  const b = useFunds((s) => s.b);
  const trader = useTrader((s) => s.account);
  const privateMode = useMode((s) => s.privateMode);
  return tradingBalance(b, trader, privateMode);
}

/* -------------------------------------------------------------------------------------------------------- */
/* Prices of a move, before it is made                                                                       */
/* -------------------------------------------------------------------------------------------------------- */

const cents = (v: number) => Math.ceil(v * 100 - 1e-6) / 100;
export const floor2 = (v: number) => Math.floor(v * 100 + 1e-6) / 100;
const up = (v: number, step: number) => Math.ceil(v / step - 1e-9) * step;

/** What `gross` USDC leaving the pool in `parts` withdrawals costs and delivers, with the relayer's current terms. */
export function poolExit(gross: number, terms: PrivacyTerms | null, parts = 1): { fee: number; arrives: number; minimum: number } {
  const f = terms?.fees;
  const fee = f ? gross * f.withdrawRate + f.withdrawFlatUsdc * parts : 0;
  const minimum = f ? ((terms?.minimums?.usdc ?? 2) + f.withdrawFlatUsdc) / (1 - f.withdrawRate) : 2;
  return { fee, arrives: Math.max(0, gross - fee), minimum: cents(minimum) };
}

/** The privacy level chosen in Settings. */
export const privacyLevel = (): PrivacyLevel => (useMode.getState().extraPrivacy ? "extra" : "standard");

/** How many parts `amount` leaves the pool in, given the relayer's minimum per withdrawal. One when moving now. */
export function exitParts(amount: number, terms: PrivacyTerms | null, now = useMode.getState().moveNow): number {
  return now ? 1 : partsFor(amount, poolExit(0, terms).minimum);
}

export interface FundQuote {
  /** USDC the relayer keeps on the way to the Tinted wallet. */
  fee: number;
  /** USDC that lands in Phoenix (or the Tinted wallet). */
  arrives: number;
  /** SOL the main wallet adds in the same approval, for the Tinted wallet's fees. 0 when it has enough. */
  solAdd: number;
  /** SOL taken out of the pool to the Tinted wallet. */
  solTake: number;
  /** True when this adds the rent for the Phoenix account. */
  opensPhoenix: boolean;
  /** How many withdrawals the USDC leaves the pool in. */
  parts: number;
  /** Why it cannot go, in a few words. */
  problem: string | null;
}

/**
 * Everything one "Add funds" moves and costs. The Tinted wallet needs SOL for its own network fees, and once for the
 * Phoenix account's rent. That SOL never comes from the main wallet directly (a transfer would link the two): it goes
 * through the pool with the USDC, in the same approval, and the relayer sends it on.
 */
export function quoteFund(amount: number, target: "perps" | "wallet"): FundQuote {
  const { b, terms } = useFunds.getState();
  const trader = useTrader.getState().account;
  const opensPhoenix = target === "perps" && !trader?.exists;
  const parts = exitParts(amount, terms);
  const exit = poolExit(amount, terms, parts);
  const f = terms?.fees;
  const deskSol = b.deskSol ?? 0;
  const needNet = (opensPhoenix ? PHOENIX_RENT_SOL : 0) + FEE_FLOAT_SOL;
  let solTake = 0;
  let solAdd = 0;
  // An unread balance counts as empty: a fresh Tinted wallet holds no SOL, and too little would stall the job.
  if (deskSol + 1e-9 < needNet) {
    const net = Math.max(needNet - deskSol, terms?.minimums?.sol ?? 0.01);
    solTake = Number(up(f ? (net + f.withdrawFlatSol) / (1 - f.withdrawRate) : net + 0.006, 0.01).toFixed(2));
    solAdd = Number(Math.max(0, up(solTake - (b.shieldedSol ?? 0), 0.01)).toFixed(2));
  }
  const mainSol = b.mainSol ?? null;
  const problem = !(amount > 0)
    ? "Enter an amount"
    : b.mainUsdc != null && amount > b.mainUsdc + 1e-9
      ? "More than in your wallet"
      : amount < exit.minimum
        ? `At least ${exit.minimum} USDC`
        : terms?.depositLimits?.usdc != null && amount > terms.depositLimits.usdc
          ? `At most ${terms.depositLimits.usdc} USDC at once`
          : mainSol != null && mainSol < solAdd + MAIN_SOL_RESERVE
            ? `Needs ${(solAdd + MAIN_SOL_RESERVE).toFixed(3)} SOL in your wallet`
            : null;
  return { fee: exit.fee, arrives: exit.arrives, solAdd, solTake, opensPhoenix, parts, problem };
}

/**
 * A round amount to add so that at least `missing` USDC arrives after the pool's fee. Round amounts look like many
 * other deposits.
 */
export function suggestTopUp(missing: number): number {
  const f = useFunds.getState().terms?.fees;
  const gross = f ? (Math.max(0, missing) + f.withdrawFlatUsdc) / (1 - f.withdrawRate) : Math.max(0, missing) + 0.5;
  const step = gross <= 50 ? 5 : gross <= 250 ? 10 : 50;
  return Math.max(10, Math.ceil(gross / step - 1e-9) * step);
}

/** Everything that can go back to the main wallet now. */
export function cashOutMax(): number {
  const { b } = useFunds.getState();
  const trader = useTrader.getState().account;
  return floor2((b.shieldedUsdc ?? 0) + (b.deskUsdc ?? 0) + (trader?.exists ? trader.withdrawable : 0));
}

export function quoteCashOut(amount: number): { fee: number; arrives: number; parts: number; problem: string | null } {
  const { b, terms } = useFunds.getState();
  const fromDesk = amount - (b.shieldedUsdc ?? 0) > 1e-6;
  // Money that goes into the pool from the Tinted wallet leaves it in parts; money already in the pool goes whole.
  const parts = fromDesk ? exitParts(amount, terms) : 1;
  const exit = poolExit(amount, terms, parts);
  const deskSol = b.deskSol ?? 0;
  const problem = !(amount > 0)
    ? "Enter an amount"
    : amount > cashOutMax() + 1e-9
      ? "More than available"
      : amount < exit.minimum
        ? `At least ${exit.minimum} USDC`
        : fromDesk && b.deskSol != null && deskSol < SOL_LOW
          ? "Tinted wallet needs SOL. Add funds first"
          : null;
  return { fee: exit.fee, arrives: exit.arrives, parts, problem };
}

/* -------------------------------------------------------------------------------------------------------- */
/* Jobs: add funds and cash out, persisted and resumable                                                     */
/* -------------------------------------------------------------------------------------------------------- */

export type JobKind = "fund" | "cashout";
/** running: steps are moving. waiting: held in the pool until `until`. stopped: failed or interrupted. */
export type JobState = "running" | "waiting" | "stopped" | "done";

export interface JobStep {
  key: "add" | "move" | "open" | "deposit" | "phoenix" | "pool" | "send";
  label: string;
  status: PrivacyStepStatus;
  detail?: string;
  error?: string;
}

export interface Job {
  v: 1;
  id: string;
  kind: JobKind;
  /** The Tinted wallet that runs it. */
  desk: string;
  /** The main wallet that adds (fund) or receives (cash out). */
  main: string;
  /** USDC added or cashed out. */
  amount: number;
  /** fund: where the money ends. */
  target: "perps" | "wallet";
  solAdd: number;
  solTake: number;
  createdAt: number;
  state: JobState;
  until?: number;
  steps: JobStep[];
  /** Checkpoints written as steps progress: balances before, signatures after. */
  marks: Record<string, number | string>;
  /** Where to send the person when it is done. */
  returnTo: "order" | null;
  /** USDC that arrived at the end. */
  arrived?: number;
  /** The parts (gross USDC) the money leaves the pool in, and when each may go (ms). Set once it is in the pool. */
  parts?: number[];
  at?: number[];
  /** Chosen "Now": the money leaves the pool at once and whole. */
  now?: boolean;
}

const JOB_KEY = "tinted.job.v1";

interface JobStore {
  job: Job | null;
}

export const useJob = create<JobStore>(() => ({ job: null }));

let hydrated = false;
/** Reads the saved job once, on the client. A job that was running when the tab closed is offered as "Continue". */
function hydrateJob() {
  if (hydrated || typeof window === "undefined") return;
  hydrated = true;
  try {
    const raw = localStorage.getItem(JOB_KEY);
    const job = raw ? (JSON.parse(raw) as Job) : null;
    if (job?.v === 1 && Array.isArray(job.steps)) {
      if (job.state === "running") {
        job.state = "stopped";
        job.steps = job.steps.map((s) => (s.status === "active" ? { ...s, status: "pending", detail: undefined } : s));
      }
      useJob.setState({ job });
    }
  } catch {
    // a damaged record is dropped
  }
  useJob.subscribe(({ job }) => {
    try {
      if (job) localStorage.setItem(JOB_KEY, JSON.stringify(job));
      else localStorage.removeItem(JOB_KEY);
    } catch {
      // storage full: the job still runs, it only cannot be resumed after a reload
    }
  });
}

const setJob = (patch: Partial<Job>) => {
  const job = useJob.getState().job;
  if (job) useJob.setState({ job: { ...job, ...patch } });
};
const patchStep = (key: JobStep["key"], patch: Partial<JobStep>) => {
  const job = useJob.getState().job;
  if (job) useJob.setState({ job: { ...job, steps: job.steps.map((s) => (s.key === key ? { ...s, ...patch } : s)) } });
};
const mark = (k: string, v: number | string) => {
  const job = useJob.getState().job;
  if (job) useJob.setState({ job: { ...job, marks: { ...job.marks, [k]: v } } });
};
const current = () => useJob.getState().job!;

/** True while a job is unfinished: new money moves wait for it. */
export const jobOpen = (job: Job | null) => !!job && job.state !== "done";

export function clearJob() {
  if (running) return;
  useJob.setState({ job: null });
}

const FUND_LABELS: Record<string, string> = {
  add: "Add to the privacy pool",
  move: "Move to your Tinted wallet",
  open: "Open your Phoenix account",
  deposit: "Deposit to Phoenix",
};
const CASH_LABELS: Record<string, string> = {
  phoenix: "Withdraw from Phoenix",
  pool: "Move into the privacy pool",
  send: "Send to your wallet",
};

export function newFundJob(p: { desk: string; main: string; amount: number; target: "perps" | "wallet"; returnTo: "order" | null }): Job {
  const q = quoteFund(p.amount, p.target);
  const keys: JobStep["key"][] = ["add", "move", ...(q.opensPhoenix ? (["open"] as const) : []), ...(p.target === "perps" ? (["deposit"] as const) : [])];
  const job: Job = {
    v: 1,
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    kind: "fund",
    desk: p.desk,
    main: p.main,
    amount: p.amount,
    target: p.target,
    solAdd: q.solAdd,
    solTake: q.solTake,
    createdAt: Date.now(),
    state: "stopped",
    steps: keys.map((key) => ({ key, label: FUND_LABELS[key]!, status: "pending" })),
    marks: {},
    returnTo: p.returnTo,
    now: useMode.getState().moveNow,
  };
  hydrateJob();
  useJob.setState({ job });
  return job;
}

export function newCashOutJob(p: { desk: string; main: string; amount: number }): Job {
  const { b } = useFunds.getState();
  const pool = b.shieldedUsdc ?? 0;
  const desk = b.deskUsdc ?? 0;
  const fromPhoenix = cents(p.amount - pool - desk);
  const keys: JobStep["key"][] = [...(fromPhoenix > 0 ? (["phoenix"] as const) : []), ...(p.amount - pool > 1e-6 ? (["pool"] as const) : []), "send"];
  const job: Job = {
    v: 1,
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    kind: "cashout",
    desk: p.desk,
    main: p.main,
    amount: p.amount,
    target: "wallet",
    solAdd: 0,
    solTake: 0,
    createdAt: Date.now(),
    state: "stopped",
    steps: keys.map((key) => ({ key, label: CASH_LABELS[key]!, status: "pending" })),
    marks: { fromPhoenix: Math.max(0, fromPhoenix) },
    returnTo: null,
    now: useMode.getState().moveNow,
  };
  hydrateJob();
  useJob.setState({ job });
  return job;
}

/** The engine's own step names, said plainly. */
function plain(steps: PrivacyStep[]): string {
  const a = steps.find((s) => s.status === "active")?.label ?? "";
  if (/approve/i.test(a)) return "Approve in your wallet";
  if (/prove/i.test(a)) return "Preparing a private proof";
  if (/relayer/i.test(a)) return "The Privacy Cash relayer is sending it";
  if (/signs/i.test(a)) return "Signing in this browser";
  if (/confirm/i.test(a)) return "Confirming on Solana";
  return "";
}

/** Stand-in for the main wallet where it only receives. It is never asked to sign. */
const receiver = (address: string): MainWalletSigner => ({
  publicKey: new PublicKey(address),
  signTransaction: () => Promise.reject(new Error("Your wallet does not sign this.")),
});

function deskSigner(job: Job): TxSigner {
  const s = privacy.desk.signer();
  if (!s || s.publicKey.toBase58() !== job.desk) throw new Error("Unlock your Tinted wallet to continue.");
  return { publicKey: s.publicKey, signTransaction: (tx) => s.signTransaction(tx) };
}

async function fresh(): Promise<PrivacyBalances> {
  await refreshFunds();
  return useFunds.getState().b;
}

type Detail = (text: string) => void;

async function runStep(key: JobStep["key"], main: MainWalletSigner | null, detail: Detail): Promise<"wait" | void> {
  const connection = getConnection();
  const job = current();
  const sendDetail = (steps: PrivacyStep[]) => detail(plain(steps));

  switch (key) {
    case "add": {
      if (!main || main.publicKey.toBase58() !== job.main) throw new Error("Connect the wallet you started with to continue.");
      const b = await fresh();
      // The pool balance is the checkpoint that keeps a continued job from adding twice, so it has to be readable.
      if (b.shieldedUsdc == null) throw new Error(privacy.desk.state() === "unlocked" ? "The privacy pool could not be read. Try again." : "Unlock your Tinted wallet to continue.");
      let usdc = job.amount;
      let sol = job.solAdd;
      if (job.marks.addTried) {
        // Continuing: whatever already reached the pool is not added again.
        if (b.shieldedUsdc >= Number(job.marks.poolUsdc ?? 0) + job.amount - 0.01) usdc = 0;
        if (sol > 0 && (b.shieldedSol ?? 0) >= Number(job.marks.poolSol ?? 0) + sol - 0.0001) sol = 0;
      } else {
        mark("poolUsdc", b.shieldedUsdc);
        mark("poolSol", b.shieldedSol ?? 0);
      }
      if (usdc <= 0 && sol <= 0) return;
      mark("addTried", Date.now());
      detail("Preparing a private proof");
      const res = await privacy.shield({ connection, main, amountUsdc: usdc, amountSol: sol, onSteps: sendDetail });
      if (res.signatures[0]) mark("addSig", res.signatures[0]);
      useMode.getState().setLastAddAt(Date.now());
      planExit(job.amount, Date.now(), true);
      return;
    }
    case "move": {
      // Out of the pool in parts, each at its own random time, so nothing lines up with the deposit.
      const { parts, at } = current().parts ? (current() as Required<Pick<Job, "parts" | "at">>) : planExit(job.amount, Date.now(), true);
      let b = await fresh();
      if (b.shieldedUsdc == null) throw new Error("The privacy pool could not be read. Try again.");
      if (job.solTake > 0 && !current().marks.solMoved) {
        if (Date.now() < at[0]) return holdUntil(at[0]);
        const take = Math.floor(Math.min(job.solTake, b.shieldedSol ?? 0) * 1000) / 1000;
        if (take >= (useFunds.getState().terms?.minimums?.sol ?? 0.01) + 0.006 && (b.deskSol ?? 0) < FEE_FLOAT_SOL + (job.target === "perps" ? PHOENIX_RENT_SOL : 0)) {
          detail("SOL for network fees");
          await privacy.withdrawToDesk({ connection, main: receiver(job.main), amountUsdc: 0, amountSol: take, onSteps: sendDetail });
        }
        mark("solMoved", Date.now());
        b = await fresh();
      }
      for (let i = 0; i < parts.length; i++) {
        if (current().marks[`part${i}`]) continue;
        if (Date.now() < at[i]) return holdUntil(at[i]);
        if (alreadyLeft(`pool${i}`, b.shieldedUsdc ?? 0, parts[i])) {
          mark(`part${i}`, Date.now());
          continue;
        }
        mark(`pool${i}`, b.shieldedUsdc ?? 0);
        const take = floor2(Math.min(parts[i], b.shieldedUsdc ?? 0));
        if (take >= poolExit(0, useFunds.getState().terms).minimum) {
          if (parts.length > 1) detail(`Part ${i + 1} of ${parts.length}`);
          await privacy.withdrawToDesk({ connection, main: receiver(job.main), amountUsdc: take, amountSol: 0, onSteps: sendDetail });
        }
        mark(`part${i}`, Date.now());
        b = await fresh();
      }
      mark("usdcMoved", Date.now());
      return;
    }
    case "open": {
      await refreshTrader(job.desk);
      if (useTrader.getState().account?.exists) return;
      const b = await fresh();
      if (b.deskSol != null && b.deskSol < PHOENIX_RENT_SOL + 0.002) {
        throw new Error(`Opening the Phoenix account needs about ${PHOENIX_RENT_SOL + 0.002} SOL in the Tinted wallet. Add funds to bring more.`);
      }
      detail("Signing in this browser");
      const sig = await activateTrader(connection, deskSigner(job));
      const { lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
      detail("Confirming on Solana");
      await confirm(connection, sig, lastValidBlockHeight);
      mark("openSig", sig);
      await new Promise((r) => setTimeout(r, 1500));
      await refreshTrader(job.desk);
      return;
    }
    case "deposit": {
      const b = await fresh();
      const amount = floor2(b.deskUsdc ?? 0);
      if (amount < 0.01) return;
      detail("Signing in this browser");
      const sig = await sendInstructions(connection, deskSigner(job), await buildDeposit(job.desk, amount));
      mark("depositSig", sig);
      setJob({ arrived: amount });
      await refreshTrader(job.desk);
      return;
    }
    case "phoenix": {
      const amount = Number(job.marks.fromPhoenix ?? 0);
      if (amount <= 0 || job.marks.phoenixSig) return;
      await refreshTrader(job.desk);
      const free = useTrader.getState().account?.withdrawable ?? 0;
      const take = Math.min(amount, floor2(free));
      if (take <= 0) throw new Error("Nothing can be withdrawn from Phoenix right now. Close positions first.");
      detail("Signing in this browser");
      const sig = await sendInstructions(connection, deskSigner(job), await buildWithdraw(job.desk, take));
      mark("phoenixSig", sig);
      await refreshTrader(job.desk);
      await fresh();
      return;
    }
    case "pool": {
      if (job.marks.poolSig) return;
      const b = await fresh();
      if (b.shieldedUsdc == null) throw new Error("The privacy pool could not be read. Try again.");
      const missing = Math.min(job.amount - b.shieldedUsdc, b.deskUsdc ?? 0);
      if (missing <= 1e-6) return;
      if (!privacy.depositFromDesk) throw new Error("This privacy backend cannot take funds back yet.");
      const res = await privacy.depositFromDesk({ connection, main: receiver(job.main), amountUsdc: Math.floor(missing * 1e6) / 1e6, onSteps: sendDetail });
      mark("poolSig", res.signatures[0] ?? "done");
      planExit(job.amount, Date.now(), false);
      await fresh();
      return;
    }
    case "send": {
      // Whatever went into the pool from the Tinted wallet leaves it in parts at random times; money that was
      // already in the pool goes back whole and at once.
      const { parts, at } = current().parts
        ? (current() as Required<Pick<Job, "parts" | "at">>)
        : { parts: [job.amount], at: [Date.now()] };
      let arrived = Number(current().marks.arrived ?? 0);
      for (let i = 0; i < parts.length; i++) {
        if (current().marks[`send${i}`]) continue;
        if (Date.now() < at[i]) return holdUntil(at[i]);
        const b = await fresh();
        if (b.shieldedUsdc == null) throw new Error("The privacy pool could not be read. Try again.");
        const last = i === parts.length - 1;
        // The last part takes what is left of this cash out, so rounding never strands cents in the pool.
        const want = last ? job.amount - parts.slice(0, -1).reduce((a, c) => a + c, 0) : parts[i];
        const gross = Math.floor(Math.min(want, b.shieldedUsdc) * 1e6) / 1e6;
        if (alreadyLeft(`spool${i}`, b.shieldedUsdc, want)) {
          arrived += poolExit(want, useFunds.getState().terms).arrives;
          mark("arrived", arrived);
          mark(`send${i}`, Date.now());
          continue;
        }
        mark(`spool${i}`, b.shieldedUsdc);
        if (gross >= poolExit(0, useFunds.getState().terms).minimum) {
          if (parts.length > 1) detail(`Part ${i + 1} of ${parts.length}`);
          await privacy.returnToMain({ connection, main: receiver(job.main), amountUsdc: gross, onSteps: sendDetail });
          arrived += poolExit(gross, useFunds.getState().terms).arrives;
        }
        mark("arrived", arrived);
        mark(`send${i}`, Date.now());
      }
      setJob({ arrived });
      await fresh();
      return;
    }
  }
}

/**
 * Splits the job's amount into parts and gives each a random time to leave the pool, counted from `from`, or one
 * part at once when the person chose "Now". Funding also holds orders back until the first part may go, so an order
 * cannot pull money out right after the deposit.
 */
function planExit(amount: number, from: number, funding: boolean): { parts: number[]; at: number[] } {
  const terms = useFunds.getState().terms;
  const now = !!current().now;
  const parts = now ? [amount] : splitAmount(amount, exitParts(amount, terms, false), poolExit(0, terms).minimum);
  const at = now ? [from] : scheduleParts(from, parts.length, privacyLevel());
  setJob({ parts, at });
  // "Now" also frees orders to use the pool at once.
  if (funding) useMode.getState().setPoolReadyAt(at[0]);
  return { parts, at };
}

/**
 * True when a part already left the pool on an earlier try: the pool is down by about its size since the balance
 * noted just before it. Keeps a continued job from sending the same part twice.
 */
function alreadyLeft(key: string, pool: number, part: number): boolean {
  const before = current().marks[key];
  return before != null && pool <= Number(before) - part + 0.01;
}

/** Parks the job in the pool until `until`; it continues by itself while this tab is open. */
function holdUntil(until: number): "wait" {
  setJob({ until });
  return "wait";
}

let running = false;

/**
 * Runs the saved job from its first unfinished step. Only the "add" step asks the main wallet for anything; every
 * other step is signed in this browser by the Tinted wallet or sent by the Privacy Cash relayer.
 */
export async function runJob(main: MainWalletSigner | null): Promise<boolean> {
  const start = useJob.getState().job;
  if (!start || start.state === "done" || running) return false;
  running = true;
  setJob({ state: "running", until: undefined, steps: start.steps.map((s) => (s.status === "done" ? s : { ...s, status: "pending", error: undefined, detail: undefined })) });
  try {
    for (const step of current().steps) {
      if (step.status === "done") continue;
      patchStep(step.key, { status: "active" });
      const r = await runStep(step.key, main, (d) => patchStep(step.key, { detail: d || undefined }));
      if (r === "wait") {
        patchStep(step.key, { status: "pending", detail: undefined });
        setJob({ state: "waiting" });
        return false;
      }
      patchStep(step.key, { status: "done", detail: undefined });
    }
    setJob({ state: "done" });
    return true;
  } catch (e) {
    const active = current().steps.find((s) => s.status === "active");
    if (active) patchStep(active.key, { status: "error", detail: undefined, error: cleanError((e as Error)?.message ?? String(e)) });
    setJob({ state: "stopped" });
    return false;
  } finally {
    running = false;
    refreshBalances();
    refreshFunds();
  }
}

/* -------------------------------------------------------------------------------------------------------- */
/* Plans before an order                                                                                     */
/* -------------------------------------------------------------------------------------------------------- */

export interface FlowStep {
  label: string;
  status: PrivacyStepStatus;
  detail?: string;
  error?: string;
}

export interface PlanStep {
  label: string;
  run(detail: (s: string) => void): Promise<void>;
}

export interface Plan {
  steps: PlanStep[];
  /** Why the plan cannot run, in a few words. */
  problem: string | null;
}

interface Ctx {
  privateMode: boolean;
  poolReadyAt: number;
  b: PrivacyBalances;
  terms: PrivacyTerms | null;
  trader: TraderAccount | null;
  address: string | null;
  signer: TxSigner | null;
  main: MainWalletSigner | null;
}

export function currentCtx(signer: TxSigner | null, address: string | null, main: MainWalletSigner | null): Ctx {
  const m = useMode.getState();
  const f = useFunds.getState();
  return {
    privateMode: m.privateMode,
    poolReadyAt: m.poolReadyAt,
    b: f.b,
    terms: f.terms,
    trader: useTrader.getState().account,
    address,
    signer,
    main,
  };
}

const usd = (v: number) => `${v.toLocaleString("en-US", { maximumFractionDigits: 2 })} USDC`;
const time = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * What to take out of the pool so that `net` arrives: grossed up for the pool's fee, padded by a random few percent
 * (so withdrawals do not mirror an exact order size), at least the pool's minimum, at most what is there.
 */
function poolGross(net: number, ctx: Ctx): number | null {
  const pool = ctx.b.shieldedUsdc ?? 0;
  const f = ctx.terms?.fees;
  const min = ctx.terms?.minimums?.usdc ?? 0;
  const raw = f ? (net + f.withdrawFlatUsdc) / (1 - f.withdrawRate) : net;
  let gross = Math.max(padOrderTopUp(raw), Math.ceil(min));
  if (gross > pool) gross = Math.floor(pool * 100) / 100;
  const out = f ? gross * (1 - f.withdrawRate) - f.withdrawFlatUsdc : gross;
  return out + 1e-6 >= net && gross >= min ? gross : null;
}

function poolStep(gross: number, ctx: Ctx): PlanStep {
  return {
    label: `Moving ${usd(gross)} from the pool`,
    run: async (detail) => {
      await privacy.withdrawToDesk({
        connection: getConnection(),
        main: ctx.main ?? receiver(ctx.address!),
        amountUsdc: gross,
        onSteps: (s) => detail(plain(s)),
      });
      await refreshFunds();
    },
  };
}

function waitProblem(ctx: Ctx): string | null {
  return Date.now() < ctx.poolReadyAt ? `Funds wait in the pool until ${time(ctx.poolReadyAt)}` : null;
}

/** Gets `need` USDC into the active wallet: from the pool first, then from Phoenix. */
function fillWallet(need: number, ctx: Ctx, steps: PlanStep[]): string | null {
  let missing = need - ((ctx.privateMode ? ctx.b.deskUsdc : ctx.b.mainUsdc) ?? 0);
  if (missing <= 1e-6) return null;
  const pool = ctx.privateMode ? ctx.b.shieldedUsdc ?? 0 : 0;
  if (pool > 0) {
    const gross = poolGross(Math.min(missing, pool), ctx);
    if (gross != null) {
      const wait = waitProblem(ctx);
      if (wait) return wait;
      // Privacy Cash withdrawals are paid by its relayer; Rings may ask the main wallet to pay the fee.
      if (privacy.backend === "rings" && !ctx.main) return "Connect your wallet";
      steps.push(poolStep(gross, ctx));
      const f = ctx.terms?.fees;
      missing -= f ? gross * (1 - f.withdrawRate) - f.withdrawFlatUsdc : gross;
    }
  }
  if (missing <= 1e-6) return null;
  const free = ctx.trader?.exists ? ctx.trader.withdrawable : 0;
  if (free + 1e-6 >= missing) {
    const amt = cents(missing);
    steps.push({
      label: `Taking ${usd(amt)} from Phoenix`,
      run: async () => {
        await sendInstructions(getConnection(), ctx.signer!, await buildWithdraw(ctx.address!, amt));
        await refreshTrader();
      },
    });
    return null;
  }
  return "Not enough USDC";
}

/** "Tinted wallet needs SOL" when it cannot pay the next transactions. Add funds brings SOL along. */
export const NEEDS_SOL = "Tinted wallet needs SOL";

function solProblem(ctx: Ctx, steps: PlanStep[]): string | null {
  if (!ctx.privateMode) return null;
  const sol = ctx.b.deskSol;
  const floatComing = steps.some((s) => s.label.includes("from the pool")) && (ctx.b.shieldedSol ?? 0) > 0;
  return sol != null && sol < SOL_LOW && !floatComing ? NEEDS_SOL : null;
}

function base(ctx: Ctx): string | null {
  if (!ctx.address || !ctx.signer) return ctx.privateMode ? "Unlock your Tinted wallet" : "Connect a wallet";
  return null;
}

/** Steps before a perp order: margin into Phoenix, opening the account on first use. */
export function planPerp(margin: number, ctx: Ctx): Plan {
  const steps: PlanStep[] = [];
  const p = base(ctx);
  if (p) return { steps, problem: p };
  const exists = !!ctx.trader?.exists;
  const missing = margin - (exists ? ctx.trader!.cash : 0);
  if (missing > 1e-6) {
    const deposit = cents(missing);
    const problem = fillWallet(deposit, { ...ctx, trader: null }, steps);
    if (problem) return { steps, problem };
    if (!exists) steps.push(activationStep(ctx));
    steps.push({
      label: `Depositing ${usd(deposit)} margin`,
      run: async () => {
        await sendInstructions(getConnection(), ctx.signer!, await buildDeposit(ctx.address!, deposit));
        await refreshTrader();
      },
    });
  } else if (!exists) {
    steps.push(activationStep(ctx));
  }
  return { steps, problem: solProblem(ctx, steps) };
}

function activationStep(ctx: Ctx): PlanStep {
  return {
    label: "Opening your Phoenix account",
    run: async () => {
      const conn = getConnection();
      const sig = await activateTrader(conn, ctx.signer!);
      const { lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
      await confirm(conn, sig, lastValidBlockHeight);
      await new Promise((r) => setTimeout(r, 1500));
      await refreshTrader();
    },
  };
}

/** Steps before a prediction buy: `amount` USDC in the active wallet. */
export function planPrediction(amount: number, ctx: Ctx): Plan {
  const steps: PlanStep[] = [];
  const p = base(ctx);
  if (p) return { steps, problem: p };
  const problem = fillWallet(amount, ctx, steps);
  return { steps, problem: problem ?? solProblem(ctx, steps) };
}

/** Runs steps in order and reports each one. Returns false at the first failure. */
export async function runPlan(steps: PlanStep[], onSteps: (s: FlowStep[]) => void): Promise<boolean> {
  const list: FlowStep[] = steps.map((s) => ({ label: s.label, status: "pending" }));
  const emit = () => onSteps(list.map((x) => ({ ...x })));
  emit();
  for (let i = 0; i < steps.length; i++) {
    list[i].status = "active";
    emit();
    try {
      await steps[i].run((d) => {
        list[i].detail = d || undefined;
        emit();
      });
      list[i].status = "done";
      list[i].detail = undefined;
      emit();
    } catch (e) {
      list[i].status = "error";
      list[i].error = cleanError((e as Error)?.message ?? String(e));
      emit();
      refreshBalances();
      return false;
    }
  }
  refreshBalances();
  return true;
}

// Development only: lets a local screenshot script preview funded states. Never shipped in a production build.
if (process.env.NODE_ENV === "development" && typeof window !== "undefined") {
  (window as unknown as { __tintedDev?: object }).__tintedDev = {
    ...((window as unknown as { __tintedDev?: object }).__tintedDev ?? {}),
    useFunds,
    useTrader,
    useJob,
  };
}
