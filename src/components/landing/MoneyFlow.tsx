"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { brand } from "@/brand";
import { Tick } from "./Numbers";
import { useInView } from "./useInView";

/**
 * The explainer. USDC leaves your wallet, lands in the Privacy Cash pool among
 * other people's deposits, and a smaller amount (after the relayer's fee)
 * comes out later in the Tinted wallet, which then trades. Below, the
 * transactions as the chain records them; the two wallet buttons filter them,
 * so you can see that no transaction carries both addresses.
 *
 * Plays while on screen; any click on a wallet stops the autoplay and shows
 * the finished state. Reduced motion: finished state, no autoplay.
 */

const MAIN = "9mR2…kQ4p";
const TINTED = "4Fq9…T7wE";
const POOL = "Privacy Cash";
const NET = 497.87; // 500 - 0.35% - 0.376 USDC

type Who = "main" | "tinted" | "other";
type PoolRow = { id: string; kind: "Deposit" | "Withdrawal"; amount: number };
type Tx = { id: string; time: string; action: string; from: string; to: string; amount: string; who: Who };

type State = {
  step: number;
  main: number;
  tinted: number;
  position: string | null;
  pool: PoolRow[];
  txs: Tx[];
  filter: Who | null;
  pulse: { id: string; leg: "in" | "out" } | null;
};

const START: State = {
  step: 0,
  main: 2000,
  tinted: 0,
  position: null,
  pool: [
    { id: "p4", kind: "Withdrawal", amount: 742.1 },
    { id: "p3", kind: "Deposit", amount: 250 },
    { id: "p2", kind: "Deposit", amount: 1200 },
    { id: "p1", kind: "Withdrawal", amount: 64.3 },
    { id: "p0", kind: "Deposit", amount: 120 },
    { id: "pz", kind: "Withdrawal", amount: 1180.4 },
  ],
  txs: [
    { id: "t1", time: "13:55", action: "Withdrawal", from: POOL, to: "Bx91…uP0d", amount: "742.10 USDC", who: "other" },
    { id: "t0", time: "13:48", action: "Deposit", from: "7Hq2…mZ1c", to: POOL, amount: "250.00 USDC", who: "other" },
    { id: "tc", time: "13:40", action: "Withdrawal", from: POOL, to: "Dt6n…a1Mz", amount: "64.30 USDC", who: "other" },
    { id: "tb", time: "13:31", action: "Deposit", from: "Ws8a…f3Kb", to: POOL, amount: "1,200.00 USDC", who: "other" },
    { id: "ta", time: "13:20", action: "Withdrawal", from: POOL, to: "Lz5r…x0Ty", amount: "1,180.40 USDC", who: "other" },
    { id: "t9", time: "13:12", action: "Deposit", from: "Qm3c…8Hnd", to: POOL, amount: "120.00 USDC", who: "other" },
  ],
  filter: null,
  pulse: null,
};

const POOL_ROWS = 6;
const FIRST = new Set([...START.pool.map((r) => r.id), ...START.txs.map((t) => t.id)]);
const fresh = (id: string) => (FIRST.has(id) ? "" : "is-new");
const TX_ROWS = 6;

/** Each step: how long to wait before it, and what it changes. */
const STEPS: { wait: number; run: (s: State) => Partial<State> }[] = [
  {
    wait: 900,
    run: (s) => ({
      main: 1500,
      pulse: { id: "d1", leg: "in" },
      pool: [{ id: "p5", kind: "Deposit", amount: 500 }, ...s.pool],
      txs: [{ id: "t2", time: "14:02", action: "Deposit", from: MAIN, to: POOL, amount: "500.00 USDC", who: "main" }, ...s.txs],
    }),
  },
  {
    wait: 1500,
    run: (s) => ({
      pool: [{ id: "p6", kind: "Deposit", amount: 1000 }, ...s.pool],
      txs: [{ id: "t3", time: "14:19", action: "Deposit", from: "Hx7d…c2Lk", to: POOL, amount: "1,000.00 USDC", who: "other" }, ...s.txs],
    }),
  },
  {
    wait: 1200,
    run: (s) => ({
      pool: [{ id: "p7", kind: "Withdrawal", amount: 310.55 }, ...s.pool],
      txs: [{ id: "t4", time: "15:06", action: "Withdrawal", from: POOL, to: "Ce2P…9vQa", amount: "310.55 USDC", who: "other" }, ...s.txs],
    }),
  },
  {
    wait: 1300,
    run: (s) => ({
      tinted: NET,
      pulse: { id: "w1", leg: "out" },
      pool: [{ id: "p8", kind: "Withdrawal", amount: NET }, ...s.pool],
      txs: [{ id: "t5", time: "16:40", action: "Withdrawal", from: POOL, to: TINTED, amount: "497.87 USDC", who: "tinted" }, ...s.txs],
    }),
  },
  {
    wait: 1300,
    run: (s) => ({
      position: "Long 39.70 SOL",
      txs: [{ id: "t6", time: "16:41", action: "Long SOL-PERP", from: TINTED, to: "Phoenix", amount: "39.70 SOL", who: "tinted" }, ...s.txs],
    }),
  },
  { wait: 1500, run: () => ({ filter: "main" }) },
  { wait: 2800, run: () => ({ filter: "tinted" }) },
  { wait: 2800, run: () => ({ filter: null }) },
];
const LOOP_REST = 2200;

function finished(): State {
  let s: State = { ...START };
  for (const st of STEPS.slice(0, 5)) s = { ...s, ...st.run(s) };
  return { ...s, step: STEPS.length, pulse: null };
}

const CAPTION: Record<"none" | Who, string> = {
  none: `Example. 500 in, 497.87 out after the pool fee.`,
  main: `${MAIN} shows up once: the deposit into the pool.`,
  tinted: `${TINTED} starts at the pool. No transaction shows both.`,
  other: "",
};

/** Your wallet is marked in paper, the Tinted wallet in ember: ember only ever means the Tinted wallet. */
const mine = (a: string) => (a === MAIN ? "mine mine-main" : a === TINTED ? "mine mine-tinted" : "");

const money = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function MoneyFlow() {
  const { ref, inView } = useInView<HTMLDivElement>(0.35);
  const [s, setS] = useState<State>(START);
  const [auto, setAuto] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  useEffect(() => {
    if (reduced) {
      setS(finished());
      setAuto(false);
    }
  }, [reduced]);

  // Autoplay while visible. Leaving the screen rewinds, so it always starts from the top. With reduced motion the
  // effect above has already put the finished state in place; rewinding here would wipe it.
  useEffect(() => {
    if (!auto || reduced) return;
    setS(START);
    if (!inView) return;
    let state = START;
    let alive = true;
    const schedule = () => {
      const next = STEPS[state.step];
      timer.current = setTimeout(
        () => {
          if (!alive) return;
          state = next ? { ...state, ...next.run(state), step: state.step + 1 } : START;
          setS(state);
          schedule();
        },
        next ? next.wait : LOOP_REST,
      );
    };
    schedule();
    return () => {
      alive = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [auto, inView, reduced]);

  const choose = useCallback(
    (who: Who) => {
      if (timer.current) clearTimeout(timer.current);
      setAuto(false);
      setS((cur) => {
        const base = cur.step >= 5 ? cur : finished();
        return { ...base, pulse: null, filter: cur.filter === who ? null : who };
      });
    },
    [],
  );

  const pool = s.pool.slice(0, POOL_ROWS + 1);
  const txs = s.txs.slice(0, TX_ROWS + 1);
  const caption = CAPTION[s.filter ?? "none"];

  return (
    <div ref={ref} className="mf">
      <div className="mf-top">
        <div className={`mf-wallet ${s.filter === "main" ? "is-on" : ""}`}>
          <div className="mf-wallet-head">
            <span>Your wallet</span>
            <span className="addr">{MAIN}</span>
          </div>
          <div className="mf-bal">
            <Tick value={s.main} />
            <span className="mf-unit">USDC</span>
          </div>
          <div className="mf-wallet-foot faint">Phantom, Solflare or Backpack</div>
        </div>

        <div className="mf-wire mf-wire-in" aria-hidden="true">
          {s.pulse?.leg === "in" && <span key={s.pulse.id} className="mf-pulse" />}
        </div>

        <div className="mf-pool">
          <div className="mf-pool-head">
            <span>Privacy Cash pool</span>
            <span className="faint">USDC, many wallets</span>
          </div>
          <ol className="mf-list" style={{ ["--rows" as string]: POOL_ROWS }}>
            {pool.map((r, i) => (
              <li
                key={r.id}
                className={`mf-item ${fresh(r.id)} ${i >= POOL_ROWS ? "is-out" : ""}`}
                style={{ ["--i" as string]: Math.min(i, POOL_ROWS) }}
              >
                <span className="mf-item-in">
                  <span className="muted">{r.kind}</span>
                  <span className="tnum">{money(r.amount)}</span>
                </span>
              </li>
            ))}
          </ol>
        </div>

        <div className="mf-wire mf-wire-out" aria-hidden="true">
          {s.pulse?.leg === "out" && <span key={s.pulse.id} className="mf-pulse" />}
        </div>

        <div className={`mf-wallet mf-wallet-tinted ${s.filter === "tinted" ? "is-on" : ""}`}>
          <div className="mf-wallet-head">
            <span>
              <span className="dot" aria-hidden="true" />
              {brand.walletName}
            </span>
            <span className="addr">{TINTED}</span>
          </div>
          <div className="mf-bal">
            <Tick value={s.tinted} />
            <span className="mf-unit">USDC</span>
          </div>
          <div className={`mf-wallet-foot ${s.position ? "up" : "faint"}`}>{s.position ? `${s.position}, Phoenix` : "Kept encrypted in this browser"}</div>
        </div>
      </div>

      <div className="mf-chain">
        <div className="mf-chain-bar">
          <span className="mf-chain-title">On chain</span>
          <div className="mf-chips" role="group" aria-label="Show transactions for">
            <button type="button" className={`mf-chip ${s.filter === "main" ? "is-on" : ""}`} aria-pressed={s.filter === "main"} onClick={() => choose("main")}>
              Your wallet <span className="addr">{MAIN}</span>
            </button>
            <button
              type="button"
              className={`mf-chip mf-chip-tinted ${s.filter === "tinted" ? "is-on" : ""}`}
              aria-pressed={s.filter === "tinted"}
              onClick={() => choose("tinted")}
            >
              {brand.walletName} <span className="addr">{TINTED}</span>
            </button>
          </div>
        </div>
        <div className="mf-tx mf-tx-head" aria-hidden="true">
          <span>Time</span>
          <span>Action</span>
          <span>From</span>
          <span>To</span>
          <span>Amount</span>
        </div>
        <ol className="mf-txs" style={{ ["--rows" as string]: TX_ROWS }}>
          {txs.map((t, i) => {
            const dim = s.filter !== null && t.who !== s.filter;
            const hit = s.filter !== null && t.who === s.filter;
            return (
              <li
                key={t.id}
                className={`mf-tx mf-item ${fresh(t.id)} ${i >= TX_ROWS ? "is-out" : ""} ${dim ? "is-dim" : ""} ${hit ? "is-hit" : ""}`}
                style={{ ["--i" as string]: Math.min(i, TX_ROWS) }}
              >
                <span className="tnum faint">{t.time}</span>
                <span>{t.action}</span>
                <span className={`addr ${mine(t.from)}`}>{t.from}</span>
                <span className={`addr ${mine(t.to)}`}>{t.to}</span>
                <span className="tnum">{t.amount}</span>
              </li>
            );
          })}
        </ol>
        <p className="mf-caption" aria-live="polite">
          {caption}
        </p>
      </div>
    </div>
  );
}
