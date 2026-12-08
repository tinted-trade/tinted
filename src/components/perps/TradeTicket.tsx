"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { useActiveAccount, useMainSigner, useMode } from "@/lib/account";
import { fmtPct, fmtPrice, fmtSize, fmtUsd, fmtUsdc } from "@/lib/format";
import { NEEDS_SOL, currentCtx, jobOpen, planPerp, runPlan, suggestTopUp, useJob, useTradingBalance, type FlowStep } from "@/lib/funds";
import { ensureUnlocked, getStarted, openMoney, useMoneyUi } from "@/lib/money-ui";
import { buildOrder, floorTo, marginAtoms, type OrderInput } from "@/lib/perps/actions";
import { flightRate, flightRoute, noteRouted, useFlight } from "@/lib/perps/flight";
import { fmtRate } from "@/lib/fees";
import { useMarkets } from "@/lib/perps/market-store";
import { useTicket } from "@/lib/perps/ticket-store";
import { refreshTrader } from "@/lib/perps/trader";
import { getConnection } from "@/lib/solana/connection";
import { explainSimulation, sendInstructions, simulate } from "@/lib/solana/tx";
import { cleanError, toast } from "@/lib/toasts";
import { Btn, Caps, Field, Progress, Row, Seg, Tabs } from "../ui";
import { AssetIcon } from "../AssetIcon";

/** Fees under a dollar get a third decimal; nothing to pay reads $0.00. */
const fmtFee = (v: number | null | undefined) => fmtUsd(v, v && Math.abs(v) < 1 ? 3 : 2);

/** Average fill price for `qty` walking the book; null when the book is too thin. */
function walk(levels: [number, number][] | undefined, qty: number): number | null {
  if (!levels?.length || qty <= 0) return levels?.[0]?.[0] ?? null;
  let left = qty;
  let cost = 0;
  for (const [p, s] of levels) {
    const take = Math.min(left, s);
    cost += take * p;
    left -= take;
    if (left <= 1e-12) return cost / qty;
  }
  return null;
}

/**
 * The order slip, in two steps: fill it in, then review and place. Placing runs everything the order
 * needs by itself (USDC out of the pool, the Phoenix account, the margin) and shows it as one list.
 */
export function TradeTicket() {
  const t = useTicket();
  const account = useActiveAccount();
  const main = useMainSigner();
  const meta = useMarkets((s) => s.markets[s.selected]);
  const stat = useMarkets((s) => s.stats[s.selected]);
  const book = useMarkets((s) => s.book);
  const bal = useTradingBalance();
  const [stage, setStage] = useState<"compose" | "review">("compose");
  const [simError, setSimError] = useState<string | null | "running">(null);
  const [steps, setSteps] = useState<FlowStep[] | null>(null);
  const [busy, setBusy] = useState(false);
  // Tinted's fee applies only once its Flight builder is live on chain; until then orders go out without it.
  const tintedRate = flightRate(useFlight((s) => s.route));
  useEffect(() => {
    void flightRoute();
  }, []);

  const isBuy = t.side === "buy";
  const mark = stat?.markPrice ?? null;
  const sizeNum = Number(t.size) || 0;
  const limitNum = Number(t.limitPrice) || 0;
  const leverage = Math.min(t.leverage, meta?.maxLeverage ?? 1);
  const sideWord = isBuy ? "Long" : "Short";

  useEffect(() => {
    setStage("compose");
    setSteps(null);
  }, [meta?.symbol]);

  const calc = useMemo(() => {
    if (!meta || !mark) return null;
    const refForUnits = t.type === "limit" && limitNum > 0 ? limitNum : mark;
    const rawQty = t.unit === "usd" ? sizeNum / refForUnits : sizeNum;
    const qty = floorTo(rawQty, meta.sizeStep);
    const est = t.type === "limit" ? (limitNum > 0 ? limitNum : null) : walk(isBuy ? book?.asks : book?.bids, qty) ?? mark;
    const ref = est ?? mark;
    const notional = qty * ref;
    const margin = qty > 0 ? marginAtoms(meta, notional, leverage, tintedRate) / 1e6 : 0;
    const feeRate = t.type === "limit" && t.postOnly ? meta.makerFee : meta.takerFee;
    const slippage = t.type === "market" && est && mark ? (est - mark) / mark : null;
    const exchangeFee = notional * feeRate;
    const tintedFee = notional * tintedRate;
    return { qty, est, ref, notional, margin, exchangeFee, tintedFee, fee: exchangeFee + tintedFee, feeRate, slippage };
  }, [meta, mark, t.unit, t.type, t.postOnly, sizeNum, limitNum, isBuy, book, leverage, tintedRate]);

  // Margin (which already carries the opening fee), the closing fee, and a little room for the price to move.
  const need = calc && calc.qty > 0 ? calc.margin + calc.fee + 0.05 : 0;
  const plan = planPerp(need, currentCtx(account.signer, account.address, main));
  const tpNum = Number(t.tp) || 0;
  const slNum = Number(t.sl) || 0;

  /*
   * Without an account or without funds the button does the next thing itself: connect, get started, unlock, or
   * Add funds with the missing amount filled in. After funding, the person comes back to this order.
   */
  const job = useJob((s) => s.job);
  const privateMode = useMode((s) => s.privateMode);
  const signing = useMoneyUi((s) => s.signing);
  const orderTick = useMoneyUi((s) => s.orderTick);
  const reviewRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (orderTick) setTimeout(() => reviewRef.current(), 0);
  }, [orderTick]);
  const missing = need - bal.free;
  const fillable = !!meta && !!calc && calc.qty > 0 && calc.est != null && (t.type !== "limit" || limitNum > 0);
  const action: { label: string; run: () => void } | null = (() => {
    if (!meta) return null;
    // Trading from your own wallet needs only the connect; everything after it is for the Tinted wallet.
    if (account.need === "connect" || (privateMode && account.need === "create-desk" && !main)) return { label: "Connect wallet", run: () => openMoney("connect") };
    if (!privateMode) return null;
    if (account.need === "create-desk") return { label: "Get started", run: () => getStarted(main, fillable && missing > 0 ? { prefill: suggestTopUp(missing), returnTo: "order" } : undefined) };
    if (!fillable) return null;
    if (jobOpen(job) && missing > 1e-6) return { label: job!.state === "stopped" ? "Continue adding funds" : "Adding funds", run: () => openMoney("add") };
    if (account.need === "unlock-desk") {
      return {
        label: "Unlock and review",
        run: async () => {
          const next = () => setTimeout(() => reviewRef.current(), 0);
          if (await ensureUnlocked(main, next)) next();
        },
      };
    }
    if (missing > 1e-6 || plan.problem === NEEDS_SOL) return { label: "Add funds", run: () => openMoney("add", { prefill: suggestTopUp(missing), returnTo: "order" }) };
    return null;
  })();

  // Take profit and stop loss must sit on the right side of entry. Checked before a wallet is connected too.
  const protectProblem = (() => {
    if (!t.protect || !calc?.ref) return null;
    if (tpNum && (isBuy ? tpNum <= calc.ref : tpNum >= calc.ref)) return `Take profit ${isBuy ? "above" : "below"} entry`;
    if (slNum && (isBuy ? slNum >= calc.ref : slNum <= calc.ref)) return `Stop loss ${isBuy ? "below" : "above"} entry`;
    return null;
  })();

  const problem = (() => {
    if (!meta) return "Loading market";
    if (account.need === "connect") return "Connect wallet";
    if (account.need === "create-desk") return "Create your Tinted wallet";
    if (!calc || calc.qty <= 0) return "Enter a size";
    if (account.need === "unlock-desk") return "Unlock your Tinted wallet";
    if (t.type === "limit" && !(limitNum > 0)) return "Enter a limit price";
    if (calc.est == null) return "Not enough liquidity";
    if (protectProblem) return protectProblem;
    if (need > bal.free + 1e-6) return "Not enough USDC";
    return plan.problem;
  })();

  const input = (): OrderInput | null =>
    meta && calc && account.address
      ? {
          authority: account.address,
          market: meta,
          side: t.side,
          quantity: calc.qty,
          leverage,
          refPrice: calc.ref,
          type: t.type,
          limitPrice: limitNum,
          postOnly: t.postOnly,
          tp: t.protect ? tpNum || null : null,
          sl: t.protect ? slNum || null : null,
        }
      : null;

  /**
   * To step two. When no funding is needed the exact order is simulated now; otherwise each
   * transaction is simulated right before it is signed.
   */
  const review = async () => {
    const o = input();
    if (!o) return;
    setStage("review");
    setSteps(null);
    setSimError(null);
    if (plan.steps.length) return;
    setSimError("running");
    try {
      const r = await simulate(getConnection(), new PublicKey(o.authority), await buildOrder(o));
      setSimError(r.ok ? null : explainSimulation(r));
    } catch (e) {
      setSimError(cleanError((e as Error).message));
    }
  };
  reviewRef.current = review;

  const place = async () => {
    const o = input();
    if (!o || !account.signer) return;
    setBusy(true);
    const verb = `${sideWord.toLowerCase()} ${fmtSize(o.quantity, meta?.sizeDecimals)} ${meta?.symbol}`;
    const ok = await runPlan(
      [
        ...plan.steps,
        {
          label: `Placing ${verb}`,
          run: async () => {
            await sendInstructions(getConnection(), account.signer!, await buildOrder(o));
            noteRouted(o.authority);
            await refreshTrader();
          },
        },
      ],
      setSteps,
    );
    setBusy(false);
    if (ok) {
      toast({ kind: "ok", title: `${verb} placed` });
      t.set({ size: "" });
      setStage("compose");
      setSteps(null);
    }
  };

  const pctOf = (entry: number | null, v: number) => (entry && v ? (v / entry - 1) * (isBuy ? 1 : -1) : null);
  const maxNotional = bal.free * leverage * 0.95;
  const setPct = (p: number) => {
    if (!mark || maxNotional <= 0) return;
    const usd = maxNotional * p;
    t.set(t.unit === "usd" ? { size: usd.toFixed(2) } : { size: String(floorTo(usd / mark, meta?.sizeStep ?? 0.01)) });
  };

  if (stage === "review" && calc && meta) {
    const failed = steps?.some((s) => s.status === "error");
    return (
      <section className="slip-in flex flex-col px-4 pb-4 pt-3">
        <Caps>Review</Caps>
        <div className="mt-3">
          <div className="display text-[28px] leading-[1.05]">
            <span className={isBuy ? "text-up" : "text-down"}>{sideWord}</span> {fmtSize(calc.qty, meta.sizeDecimals)}{" "}
            <AssetIcon symbol={meta.symbol} size={20} className="-mt-1" /> {meta.symbol}
          </div>
          <div className="mt-1 text-[12px] text-muted">
            {t.type === "market" ? "Market" : `Limit ${fmtPrice(limitNum, meta.priceDecimals)}${t.postOnly ? ", post only" : ""}`}, {leverage}x
          </div>
        </div>
        <div className="mt-4 border-t border-line pt-2">
          <Row leader k={t.type === "market" ? "Est. entry" : "Entry"} v={fmtPrice(calc.est, meta.priceDecimals)} />
          {t.type === "market" && calc.slippage != null && Math.abs(calc.slippage) > 0.0005 && (
            <Row leader k="Price impact" v={fmtPct(Math.abs(calc.slippage), 2, false)} tone={Math.abs(calc.slippage) > 0.01 ? "warn" : "muted"} />
          )}
          <Row leader k="Value" v={fmtUsd(calc.notional)} />
          <Row leader k="Margin" v={fmtUsd(calc.margin)} />
          {calc.tintedFee > 0 ? (
            <>
              <Row leader k="Exchange fee" v={fmtFee(calc.exchangeFee)} tone="muted" />
              <Row leader k={`Tinted fee ${fmtRate(tintedRate)}`} v={fmtFee(calc.tintedFee)} tone="muted" />
            </>
          ) : (
            <Row leader k="Fee" v={fmtFee(calc.fee)} tone="muted" />
          )}
          {t.protect && tpNum > 0 && <Row leader k="Take profit" v={fmtPrice(tpNum, meta.priceDecimals)} tone="up" />}
          {t.protect && slNum > 0 && <Row leader k="Stop loss" v={fmtPrice(slNum, meta.priceDecimals)} tone="down" />}
          <Row leader k="From" v={account.mode === "desk" ? "Tinted wallet" : "Your wallet"} tone={account.mode === "desk" ? "accent" : undefined} />
        </div>
        {(steps || plan.steps.length > 0) && (
          <div className="mt-4">
            <Caps>{steps ? "Progress" : "First"}</Caps>
            <div className="mt-2">
              <Progress steps={steps ?? plan.steps.map((s) => ({ label: s.label, status: "pending" }))} />
            </div>
          </div>
        )}
        {typeof simError === "string" && simError !== "running" && <p className="mt-3 text-[11.5px] leading-snug text-down">{simError}</p>}
        <div className="mt-4 grid grid-cols-[auto_1fr] gap-2">
          <Btn size="lg" onClick={() => setStage("compose")} disabled={busy}>
            Edit
          </Btn>
          <Btn
            size="lg"
            tone={isBuy ? "up" : "down"}
            onClick={place}
            busy={busy || simError === "running"}
            disabled={!!problem || !account.signer || (simError !== null && simError !== "running")}
          >
            {problem ?? (failed ? "Try again" : `Place ${sideWord.toLowerCase()}`)}
          </Btn>
        </div>
      </section>
    );
  }

  return (
    <section className="flex flex-col px-4 pb-4 pt-3">
      <div className="flex items-baseline justify-between">
        <span className="flex items-center gap-1.5">
          <Caps>Order</Caps>
          {meta && <AssetIcon symbol={meta.symbol} size={13} className="self-center" />}
          {meta && <span className="caps text-muted">{meta.symbol}</span>}
        </span>
      </div>
      <Seg
        size="lg"
        className="mt-3"
        value={t.side}
        onChange={(v) => t.set({ side: v })}
        options={[
          { value: "buy", label: "Long", tone: "up" },
          { value: "sell", label: "Short", tone: "down" },
        ]}
      />
      <div className="mt-3 flex h-7 items-stretch border-b border-line max-md:h-[45px]">
        <Tabs
          value={t.type}
          onChange={(v) => t.set({ type: v })}
          options={[
            { value: "market", label: "Market" },
            { value: "limit", label: "Limit" },
          ]}
        />
      </div>

      <div className="mt-4 space-y-4">
        {t.type === "limit" && (
          <Field
            label="Limit price"
            suffix="USD"
            value={t.limitPrice}
            onChange={(v) => t.set({ limitPrice: v })}
            right={
              <button
                className="hover:text-text"
                onClick={() => {
                  const b = book?.bids[0]?.[0];
                  const a = book?.asks[0]?.[0];
                  if (a && b) t.set({ limitPrice: fmtPrice((a + b) / 2, meta?.priceDecimals).replace(/,/g, "") });
                }}
              >
                Mid
              </button>
            }
          />
        )}
        <div>
          <Field
            big
            label="Size"
            value={t.size}
            onChange={(v) => t.set({ size: v })}
            right={<span className="num"><span className="text-faint">Available</span> {fmtUsdc(bal.free)} USDC</span>}
            suffix={
              <button
                className="rounded-xs border border-line px-1.5 py-0.5 text-[11px] text-text transition-colors hover:border-line-strong max-md:min-h-11 max-md:px-3 max-md:text-[12px]"
                onClick={() => t.set({ unit: t.unit === "usd" ? "base" : "usd", size: "" })}
                title="Switch between USD and contracts"
              >
                {t.unit === "usd" ? "USD" : meta?.symbol ?? ""}
              </button>
            }
          />
          <div className="mt-1.5 flex gap-3 max-md:mt-2.5 max-md:grid max-md:grid-cols-4 max-md:gap-2">
            {[0.25, 0.5, 0.75, 1].map((p) => (
              <button
                key={p}
                onClick={() => setPct(p)}
                className="num text-[11px] text-faint transition-colors hover:text-text max-md:min-h-11 max-md:rounded-xs max-md:border max-md:border-line max-md:text-[12.5px] max-md:text-muted"
              >
                {p === 1 ? "Max" : `${p * 100}%`}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="flex items-baseline justify-between">
            <Caps>Leverage</Caps>
            <span className="num text-[13px]">{leverage}x</span>
          </div>
          <input
            type="range"
            min={1}
            max={meta?.maxLeverage ?? 20}
            step={1}
            value={leverage}
            onChange={(e) => t.set({ leverage: Number(e.target.value) })}
            className="rule mt-1 w-full"
            aria-label="Leverage"
          />
        </div>

        <div className="flex items-center gap-4 text-[11.5px]">
          <label className="flex cursor-pointer items-center gap-1.5 text-muted max-md:min-h-11 max-md:text-[12.5px]">
            <input type="checkbox" checked={t.protect} onChange={(e) => t.set({ protect: e.target.checked })} className="accent-[var(--t-text)]" />
            TP and SL
          </label>
          {t.type === "limit" && (
            <label className="flex cursor-pointer items-center gap-1.5 text-muted max-md:min-h-11 max-md:text-[12.5px]">
              <input type="checkbox" checked={t.postOnly} onChange={(e) => t.set({ postOnly: e.target.checked })} className="accent-[var(--t-text)]" />
              Post only
            </label>
          )}
        </div>
        {t.protect && (
          <div className="grid grid-cols-2 gap-4">
            <Field
              label="Take profit"
              value={t.tp}
              onChange={(v) => t.set({ tp: v })}
              right={<span className="num text-up">{fmtPct(pctOf(calc?.ref ?? null, tpNum), 1)}</span>}
            />
            <Field
              label="Stop loss"
              value={t.sl}
              onChange={(v) => t.set({ sl: v })}
              right={<span className="num text-down">{fmtPct(pctOf(calc?.ref ?? null, slNum), 1)}</span>}
            />
          </div>
        )}
        {/* The order button names this itself; while it does something else (connect, add funds), say it here. */}
        {protectProblem && (action || problem !== protectProblem) && <p className="text-[11.5px] text-warn">{protectProblem}</p>}
      </div>

      <div className="mt-4 border-t border-line pt-2">
        <Row k={t.type === "market" ? "Est. entry" : "Entry"} v={fmtPrice(calc?.est, meta?.priceDecimals)} />
        <Row k="Margin" v={fmtUsd(calc?.margin)} />
        <Row k="Fee" v={fmtFee(calc?.fee)} tone="muted" />
      </div>

      {action ? (
        <Btn size="lg" tone={action.label === "Connect wallet" ? "paper" : "accent"} className="mt-4 w-full" onClick={action.run} busy={signing}>
          {action.label}
        </Btn>
      ) : (
        <Btn size="lg" tone="paper" className="mt-4 w-full" onClick={review} disabled={!!problem || !account.address}>
          {problem ?? "Review"}
        </Btn>
      )}
      {action?.label === "Add funds" && missing > 0 && (
        <p className="mt-2 text-center text-[11px] text-faint">{fmtUsd(missing)} more needed for this order</p>
      )}
    </section>
  );
}
