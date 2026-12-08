"use client";

import { useEffect, useState } from "react";
import { useActiveAccount, useMainSigner } from "@/lib/account";
import { NEEDS_SOL, currentCtx, planPrediction, runPlan, suggestTopUp, useTradingBalance, type FlowStep } from "@/lib/funds";
import { ensureUnlocked, getStarted, openMoney } from "@/lib/money-ui";
import { refreshBalances } from "@/lib/balances";
import { fmtCloseDate, fmtCompact, fmtSize, fmtUsd, fmtUsdc } from "@/lib/format";
import { cents } from "@/lib/pnl";
import { predictions } from "@/lib/predictions";
import { predictionFeeRate } from "@/lib/predictions/tinted-fee";
import { fmtRate } from "@/lib/fees";
import type { PredictionEvent, PredictionMarket, PredictionQuote, PredictionSide } from "@/lib/predictions/types";
import { getConnection } from "@/lib/solana/connection";
import { cleanError, toast } from "@/lib/toasts";
import { useMinWidth, usePalette, usePredictionsUi, useSlipSheet } from "@/lib/ui-store";
import { BottomBar, MobileSheet } from "../MobileSheet";
import { Kbd } from "../Palette";
import { AssetIcon } from "../AssetIcon";
import { Btn, Caps, Empty, Field, Progress, Row, Seg } from "../ui";
import { PredictionLedger } from "../portfolio/PredictionLedger";

type Sel = { event: PredictionEvent; market: PredictionMarket; side: PredictionSide };

export function PredictionsView() {
  const [events, setEvents] = useState<PredictionEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { cat, focus, setFocus } = usePredictionsUi();
  const [sel, setSel] = useState<Sel | null>(null);
  const tablet = useMinWidth(768);
  const sheet = useSlipSheet((s) => s.open);
  const setSheet = useSlipSheet((s) => s.setOpen);

  useEffect(() => {
    let live = true;
    setEvents(null);
    setError(null);
    predictions
      .listEvents({ category: cat || undefined, limit: 50 })
      .then((e) => live && setEvents(e))
      .catch((e) => live && setError(cleanError((e as Error).message)));
    return () => {
      live = false;
    };
  }, [cat]);

  const card = (ev: PredictionEvent, all?: boolean) => (
    <EventCard
      key={ev.id}
      ev={ev}
      all={all}
      selected={sel?.event.id === ev.id ? sel.market.id : null}
      side={sel?.event.id === ev.id ? sel.side : null}
      onPick={(market, side) => {
        setSel({ event: ev, market, side });
        // On phones the slip is a sheet: picking Yes or No opens it straight away.
        if (!tablet) setSheet(true);
      }}
    />
  );
  const slip = <PredictionSlip sel={sel} onSide={(side) => sel && setSel({ ...sel, side })} />;

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(0,1fr)_300px] lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_348px]">
      <main className="flex min-h-0 min-w-0 flex-col">
        <div className="flex items-end gap-6 border-b border-line px-4 pb-3 pt-3 lg:px-5 lg:pb-4 lg:pt-4">
          <div className="min-w-0">
            {focus ? (
              <button onClick={() => setFocus(null)} className="flex min-h-11 items-center text-[12px] text-muted transition-colors hover:text-text md:min-h-0 md:text-[11.5px]">
                &larr; {cat ? <span className="capitalize">{cat}</span> : "All events"}
              </button>
            ) : (
              <div className="display text-[30px] capitalize leading-[0.9] lg:text-[40px]">{cat || "Predictions"}</div>
            )}
            <div className="mt-1.5 text-[11.5px] text-muted">Each contract pays 1 USDC if right.</div>
          </div>
          <button
            onClick={() => usePalette.getState().setOpen(true)}
            className="mb-0.5 ml-auto hidden h-8 w-56 shrink items-center md:flex gap-2 border-b border-line-strong text-left text-[13px] text-faint transition-colors hover:border-text hover:text-muted"
          >
            Search events
            <span className="ml-auto flex gap-0.5">
              <Kbd>/</Kbd>
            </span>
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {focus ? (
            <div className="border-b border-line">{card(focus, true)}</div>
          ) : error ? (
            <Empty>{error}</Empty>
          ) : !events ? (
            <Empty>Loading markets</Empty>
          ) : events.length === 0 ? (
            <Empty>No events</Empty>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-px border-b border-line bg-line">
              {events.map((ev) => card(ev))}
            </div>
          )}
          {!tablet && (
            <div className="border-t border-line">
              <PredictionLedger />
            </div>
          )}
        </div>
        {!tablet && sel && (
          <BottomBar>
            <Btn size="lg" tone={sel.side === "yes" ? "up" : "down"} className="min-h-12 min-w-0 flex-1" onClick={() => setSheet(true)}>
              <span className="shrink-0">Buy {sel.side === "yes" ? "Yes" : "No"} {cents(sel.side === "yes" ? sel.market.yesPrice : sel.market.noPrice)}</span>
              <span className="truncate font-normal opacity-75">{sel.event.markets.length > 1 ? sel.market.title : sel.event.title}</span>
            </Btn>
          </BottomBar>
        )}
      </main>
      {tablet ? (
        <aside className="flex min-h-0 flex-col overflow-y-auto border-l border-line">
          <div className="shrink-0 border-b border-line">{slip}</div>
          <PredictionLedger />
        </aside>
      ) : (
        sheet &&
        sel && (
          <MobileSheet
            onClose={() => setSheet(false)}
            title={
              // The slip shows the event title in full; the header names only the kind of market.
              <>
                <AssetIcon symbol={sel.event.title} src={sel.event.imageUrl} square size={18} />
                <span className="truncate capitalize">{sel.event.category || "Prediction"}</span>
              </>
            }
          >
            {slip}
          </MobileSheet>
        )
      )}
    </div>
  );
}

function EventCard({
  ev,
  all,
  selected,
  side,
  onPick,
}: {
  ev: PredictionEvent;
  all?: boolean;
  selected: string | null;
  side: PredictionSide | null;
  onPick: (m: PredictionMarket, side: PredictionSide) => void;
}) {
  const open = ev.markets.filter((m) => m.status === "open");
  const shown = all ? ev.markets : (open.length ? open : ev.markets).slice(0, 4);
  const price = (on: boolean, tone: "up" | "down") =>
    `num w-[58px] shrink-0 rounded-xs border py-[3px] text-center text-[11px] transition-colors disabled:opacity-35 max-md:min-h-11 max-md:w-[72px] max-md:text-[12px] ${
      on
        ? tone === "up"
          ? "border-up text-up"
          : "border-down text-down"
        : `border-line ${tone === "up" ? "text-up/85 hover:border-up/60" : "text-down/85 hover:border-down/60"}`
    }`;
  return (
    <article className={`bg-bg px-4 py-3.5 ${selected ? "shadow-[inset_2px_0_0_var(--t-text)]" : ""}`}>
      <div className="flex items-start gap-3">
        <AssetIcon symbol={ev.title} src={ev.imageUrl} square size={36} />
        <div className="min-w-0">
          <h3 className="display line-clamp-2 text-[16px] md:min-h-[2.4em] leading-[1.2]">{ev.title}</h3>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 whitespace-nowrap text-[10.5px] text-faint">
            {ev.category && <span className="capitalize">{ev.category}</span>}
            {ev.volumeUsd != null && <span className="num">${fmtCompact(ev.volumeUsd)} vol</span>}
            {ev.closeTime && <span className="num">Closes {fmtCloseDate(ev.closeTime)}</span>}
          </div>
        </div>
      </div>
      <div className="mt-3 divide-y divide-line border-t border-line">
        {shown.map((m) => (
          <div key={m.id} className="flex items-center gap-2 py-1.5">
            <span className="min-w-0 flex-1 truncate text-[11.5px] text-muted" title={m.title}>
              {ev.markets.length > 1 ? m.title : "Outcome"}
            </span>
            <button disabled={m.status !== "open"} onClick={() => onPick(m, "yes")} className={price(selected === m.id && side === "yes", "up")}>
              Yes {cents(m.yesPrice)}
            </button>
            <button disabled={m.status !== "open"} onClick={() => onPick(m, "no")} className={price(selected === m.id && side === "no", "down")}>
              No {cents(m.noPrice)}
            </button>
          </div>
        ))}
      </div>
      {ev.markets.length > shown.length && (
        <button onClick={() => usePredictionsUi.getState().setFocus(ev)} className="pt-1 text-[10.5px] text-faint transition-colors hover:text-text max-md:flex max-md:min-h-11 max-md:items-center max-md:text-[12px]">
          {ev.markets.length - shown.length} more {ev.markets.length - shown.length === 1 ? "outcome" : "outcomes"}
        </button>
      )}
    </article>
  );
}

/** Pick, review, sign: the same two steps as the perps slip. */
function PredictionSlip({ sel, onSide }: { sel: Sel | null; onSide: (s: PredictionSide) => void }) {
  const active = useActiveAccount();
  const main = useMainSigner();
  const bal = useTradingBalance();
  const [steps, setSteps] = useState<FlowStep[] | null>(null);
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<PredictionQuote | null>(null);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const [stage, setStage] = useState<"compose" | "review">("compose");
  const [busy, setBusy] = useState(false);
  const amt = Number(amount) || 0;

  useEffect(() => {
    setStage("compose");
    setSteps(null);
  }, [sel?.market.id, sel?.side]);

  useEffect(() => {
    setQuote(null);
    setQuoteErr(null);
    if (!sel || !(amt > 0) || !predictions.quote) return;
    let live = true;
    const t = setTimeout(() => {
      predictions.quote!({ marketId: sel.market.id, side: sel.side, amountUsdc: amt, owner: active.address ?? undefined })
        .then((q) => live && setQuote(q))
        .catch((e) => live && setQuoteErr(cleanError((e as Error).message)));
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [sel, amt, active.address]);

  if (!sel) {
    return (
      <section className="px-4 pb-5 pt-3">
        <Caps>Order</Caps>
        <p className="display mt-6 text-[20px] leading-snug text-muted">Pick Yes or No.</p>
      </section>
    );
  }

  const yes = sel.side === "yes";
  const price = yes ? sel.market.yesPrice : sel.market.noPrice;
  const contracts = quote ? quote.contracts : price && amt ? amt / price : null;
  const signer = active.mode === "desk" ? "Tinted wallet" : "Your wallet";
  const plan = planPrediction(amt, currentCtx(active.signer, active.address, main));
  const problem =
    active.need === "connect"
      ? "Connect wallet"
      : active.need === "create-desk"
        ? "Create your Tinted wallet"
        : active.need === "unlock-desk"
          ? "Unlock your Tinted wallet"
          : !(amt > 0)
            ? "Enter an amount"
            : amt > bal.free + 1e-6
              ? "Not enough USDC"
              : plan.problem;
  // Without an account or funds the button does the next thing itself, as on the perps ticket.
  const nextStep: { label: string; run: () => void } | null =
    active.need === "connect" || (active.mode === "desk" && active.need === "create-desk" && !main)
      ? { label: "Connect wallet", run: () => openMoney("connect") }
      : active.mode !== "desk"
        ? null
        : active.need === "create-desk"
          ? { label: "Get started", run: () => getStarted(main) }
          : active.need === "unlock-desk"
            ? { label: "Unlock", run: () => void ensureUnlocked(main) }
            : amt > 0 && (amt > bal.free + 1e-6 || plan.problem === NEEDS_SOL)
              ? { label: "Add funds", run: () => openMoney("add", { prefill: suggestTopUp(amt - bal.free) }) }
              : null;

  const buy = async () => {
    if (!active.signer) return;
    setBusy(true);
    const ok = await runPlan(
      [
        ...plan.steps,
        {
          label: `Buying ${yes ? "Yes" : "No"} for ${fmtUsd(amt)}`,
          run: async () => {
            await predictions.buy({ connection: getConnection(), signer: active.signer!, marketId: sel.market.id, side: sel.side, amountUsdc: amt });
          },
        },
      ],
      setSteps,
    );
    setBusy(false);
    if (ok) {
      toast({ kind: "ok", title: `Bought ${yes ? "Yes" : "No"}` });
      setAmount("");
      setStage("compose");
      setSteps(null);
      refreshBalances();
      window.dispatchEvent(new Event("predictions:refresh"));
    }
  };

  const title = (
    <div className="mt-3">
      <div className="display text-[18px] leading-[1.2]">{sel.event.title}</div>
      {sel.event.markets.length > 1 && <div className="mt-1 text-[11.5px] text-muted">{sel.market.title}</div>}
    </div>
  );

  if (stage === "review") {
    return (
      <section className="slip-in px-4 pb-4 pt-3">
        <Caps>Review</Caps>
        {title}
        <div className="display mt-3 text-[26px] leading-none">
          <span className={yes ? "text-up" : "text-down"}>{yes ? "Yes" : "No"}</span> for {fmtUsd(amt)}
        </div>
        <div className="mt-4 border-t border-line pt-2">
          <Row leader k="Average price" v={cents(quote?.avgPrice ?? price)} />
          <Row leader k="Contracts" v={contracts == null ? "-" : `${quote ? "" : "about "}${fmtSize(contracts, 2)}`} />
          <Row leader k="Pays if right" v={contracts == null ? "-" : fmtUsd(contracts)} tone="up" />
          {quote?.tintedFeeUsd ? (
            <>
              {quote.feeUsd != null && <Row leader k="Exchange fee" v={fmtUsd(quote.feeUsd, 3)} tone="muted" />}
              <Row leader k={`Tinted fee ${fmtRate(predictionFeeRate())}`} v={fmtUsd(quote.tintedFeeUsd, 3)} tone="muted" />
            </>
          ) : (
            quote?.feeUsd != null && <Row leader k="Fee" v={fmtUsd(quote.feeUsd, 3)} tone="muted" />
          )}
          <Row leader k="From" v={signer} tone={active.mode === "desk" ? "accent" : undefined} />
        </div>
        {(steps || plan.steps.length > 0) && (
          <div className="mt-4">
            <Caps>{steps ? "Progress" : "First"}</Caps>
            <div className="mt-2">
              <Progress steps={steps ?? plan.steps.map((s) => ({ label: s.label, status: "pending" }))} />
            </div>
          </div>
        )}
        {quoteErr && <p className="mt-2 text-[11px] text-warn">{quoteErr}</p>}
        <div className="mt-4 grid grid-cols-[auto_1fr] gap-2">
          <Btn size="lg" onClick={() => setStage("compose")} disabled={busy}>
            Edit
          </Btn>
          <Btn size="lg" tone={yes ? "up" : "down"} busy={busy} disabled={!!problem || !active.signer || !!quoteErr} onClick={buy}>
            {problem ?? (steps?.some((x) => x.status === "error") ? "Try again" : `Buy ${yes ? "Yes" : "No"}`)}
          </Btn>
        </div>
      </section>
    );
  }

  return (
    <section className="px-4 pb-4 pt-3">
      <Caps>Order</Caps>
      {title}
      <Seg
        size="lg"
        className="mt-4"
        value={sel.side}
        onChange={onSide}
        options={[
          { value: "yes", label: `Yes ${cents(sel.market.yesPrice)}`, tone: "up" },
          { value: "no", label: `No ${cents(sel.market.noPrice)}`, tone: "down" },
        ]}
      />
      <div className="mt-4">
        <Field big label="Amount" suffix="USDC" value={amount} onChange={setAmount} right={<span className="num">{fmtUsdc(bal.free)} USDC</span>} />
      </div>
      <div className="mt-4 border-t border-line pt-2">
        <Row k="Contracts" v={contracts == null ? "-" : `${quote ? "" : "about "}${fmtSize(contracts, 2)}`} />
        <Row k="Pays if right" v={contracts == null ? "-" : fmtUsd(contracts)} tone="up" />
        {quote?.tintedFeeUsd ? <Row k={`Tinted fee ${fmtRate(predictionFeeRate())}`} v={fmtUsd(quote.tintedFeeUsd, 3)} tone="muted" /> : null}
        {quoteErr && <p className="mt-1 text-[11px] text-warn">{quoteErr}</p>}
      </div>
      {nextStep ? (
        <Btn size="lg" tone={nextStep.label === "Connect wallet" ? "paper" : "accent"} className="mt-4 w-full" onClick={nextStep.run}>
          {nextStep.label}
        </Btn>
      ) : (
        <Btn size="lg" tone="paper" className="mt-4 w-full" disabled={!!problem} onClick={() => setStage("review")}>
          {problem ?? "Review"}
        </Btn>
      )}
    </section>
  );
}
