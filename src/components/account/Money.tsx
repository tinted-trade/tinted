"use client";

import { PublicKey } from "@solana/web3.js";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { useDesk, useMainSigner, useMode } from "@/lib/account";
import { fmtSize, fmtUsdc, shortAddr } from "@/lib/format";
import {
  cashOutMax,
  clearJob,
  floor2,
  jobOpen,
  newCashOutJob,
  newFundJob,
  quoteCashOut,
  quoteFund,
  runJob,
  useFunds,
  useJob,
  type Job,
} from "@/lib/funds";
import { backToOrder, ensureUnlocked, useMoneyUi } from "@/lib/money-ui";
import { useTrader } from "@/lib/perps/trader";
import { privacy } from "@/lib/privacy";
import { getConnection } from "@/lib/solana/connection";
import { toast } from "@/lib/toasts";
import { Btn, Caps, Field, Progress, Row, Seg } from "../ui";

/** Now: at once and whole. Private: spread out over time (see privacy/mix). */
function Speed({ now, onChange }: { now: boolean; onChange: (now: boolean) => void }) {
  return (
    <Seg
      value={now ? "now" : "private"}
      onChange={(v) => onChange(v === "now")}
      options={[
        { value: "private", label: "Private" },
        { value: "now", label: "Now" },
      ]}
    />
  );
}

/** Said once in each money sheet: when the money arrives, and why it takes a while. */
function exitNote(extra: boolean, parts: number, now: boolean): string {
  if (now) return "Arrives in about a minute.";
  const when = extra ? (parts > 1 ? "in parts over a few hours" : "within a few hours") : parts > 1 ? "in parts over about an hour" : "within half an hour";
  return `Arrives ${when}, so it does not line up with your deposit.`;
}

const usdc = (v: number) => `${fmtUsdc(v)} USDC`;
const sol = (v: number) => `${Number(v.toFixed(3))} SOL`;
const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** Re-renders when balances, terms or the Phoenix account change, so quotes stay current. */
function useQuoteInputs() {
  useFunds((s) => s.b);
  useFunds((s) => s.terms);
  useTrader((s) => s.account);
}

/** A Solana address someone typed or pasted. */
function isAddress(v: string): boolean {
  try {
    return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v.trim()) && new PublicKey(v.trim()).toBase58() === v.trim();
  } catch {
    return false;
  }
}

const TOKEN_PROGRAMS = new Set(["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]);

/** Why `address` cannot receive a cash out: a token account, a mint or a program. Null when it looks like a wallet. */
async function receiverProblem(address: string): Promise<string | null> {
  const info = await getConnection().getAccountInfo(new PublicKey(address));
  if (!info) return null;
  if (TOKEN_PROGRAMS.has(info.owner.toBase58())) return "That's a token account. Paste the wallet address instead.";
  if (info.executable) return "That's a program. Paste a wallet address instead.";
  return null;
}

/** The main wallet money goes back to: the connected one, else the one that locks the Tinted wallet. */
function useReceiver(): string | null {
  const main = useMainSigner();
  return main?.publicKey.toBase58() ?? privacy.desk.owner?.() ?? null;
}

function Head({ title, sub }: { title: string; sub?: React.ReactNode }) {
  return (
    <div>
      <div className="display text-[22px] leading-tight">{title}</div>
      {sub && <p className="mt-1 text-[11.5px] leading-relaxed text-muted">{sub}</p>}
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------------------- */
/* Add funds                                                                                                    */
/* ---------------------------------------------------------------------------------------------------------- */

/**
 * Amount, one approval, then the progress of everything after it. The main wallet signs once (USDC and the SOL for
 * the Tinted wallet's fees go into the pool together); the rest moves by itself.
 */
export function AddFunds() {
  const job = useJob((s) => s.job);
  const prefill = useMoneyUi((s) => s.prefill);
  const returnTo = useMoneyUi((s) => s.returnTo);
  const main = useMainSigner();
  const desk = useDesk();
  const b = useFunds((s) => s.b);
  const target = usePathname()?.startsWith("/trade/predictions") ? "wallet" : "perps";
  const [amount, setAmount] = useState(prefill ? String(prefill) : "");
  const { extraPrivacy: extra, moveNow, setMoveNow } = useMode();
  const [busy, setBusy] = useState(false);
  useQuoteInputs();

  useEffect(() => {
    if (prefill) setAmount(String(prefill));
  }, [prefill]);

  if (job && (jobOpen(job) || job.kind === "fund")) return <JobView job={job} />;

  const amt = Number(amount) || 0;
  const q = quoteFund(amt, target);
  const note = exitNote(extra, q.parts, moveNow);
  const problem = !main ? "Connect your wallet" : q.problem;

  const start = async () => {
    if (!main) return;
    setBusy(true);
    const go = async () => {
      const address = privacy.desk.address();
      if (!address) return;
      newFundJob({ desk: address, main: main.publicKey.toBase58(), amount: amt, target, returnTo });
      await runJob(main);
    };
    if (await ensureUnlocked(main, () => void go())) await go();
    setBusy(false);
  };

  return (
    <div className="w-full space-y-4 p-4 sm:w-[360px]">
      <Head title="Add funds" sub="From your wallet. One approval, then it moves by itself." />
      <div>
        <Field
          big
          label="Amount"
          suffix="USDC"
          value={amount}
          onChange={setAmount}
          right={
            b.mainUsdc != null && (
              <button className="num transition-colors hover:text-text" onClick={() => setAmount(String(floor2(b.mainUsdc!)))}>
                {fmtUsdc(b.mainUsdc)} in wallet
              </button>
            )
          }
        />
        <div className="mt-1.5 flex gap-3">
          {[50, 100, 250, 500, 1000].map((v) => (
            <button key={v} onClick={() => setAmount(String(v))} className={`num text-[11px] transition-colors hover:text-text ${amt === v ? "text-text" : "text-faint"}`}>
              {v}
            </button>
          ))}
        </div>
      </div>
      <Speed now={moveNow} onChange={setMoveNow} />
      {amt > 0 && (
        <div className="border-t border-line pt-2">
          <Row leader k="Pool fee" v={usdc(q.fee)} tone="muted" />
          {q.solAdd > 0 && <Row leader k={q.opensPhoenix ? "SOL for fees and account" : "SOL for fees"} v={sol(q.solAdd)} tone="muted" />}
          <Row leader k={target === "perps" ? "In Phoenix" : "In your Tinted wallet"} v={usdc(q.arrives)} />
        </div>
      )}
      <Btn tone="accent" size="lg" className="w-full" busy={busy} disabled={!!problem || desk.state === "none"} onClick={start}>
        {problem ?? `Add ${fmtSize(amt, 2)} USDC`}
      </Btn>
      <p className="text-[11px] leading-relaxed text-faint">
        {q.solAdd > 0 && "The SOL covers network fees. "}
        {note}
      </p>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------------------- */
/* Cash out                                                                                                     */
/* ---------------------------------------------------------------------------------------------------------- */

/** Everything back to the main wallet in one click. The main wallet does not sign. */
export function CashOut() {
  const job = useJob((s) => s.job);
  const main = useMainSigner();
  const own = useReceiver();
  const [other, setOther] = useState<string | null>(null);
  const ownDesk = other != null && other.trim() === privacy.desk.address();
  const otherValid = other != null && isAddress(other) && !ownDesk;
  const receiver = other == null ? own : otherValid ? other.trim() : null;
  // Set when the pasted address turns out to be a token account, a mint or a program.
  const [refused, setRefused] = useState<{ to: string; text: string } | null>(null);
  const [amount, setAmount] = useState("");
  const [touched, setTouched] = useState(false);
  const { extraPrivacy: extra, moveNow, setMoveNow } = useMode();
  const [busy, setBusy] = useState(false);
  useQuoteInputs();
  const max = cashOutMax();

  // Max by default, and it follows the balances until the person types.
  useEffect(() => {
    if (!touched) setAmount(max > 0 ? String(max) : "");
  }, [max, touched]);

  if (job && (jobOpen(job) || job.kind === "cashout")) return <JobView job={job} />;

  const amt = Number(amount) || 0;
  const q = quoteCashOut(amt);
  // Money already in the pool goes back at once; only what goes into the pool from the Tinted wallet waits.
  const viaPool = amt - (useFunds.getState().b.shieldedUsdc ?? 0) > 1e-6;
  const note = viaPool ? exitNote(extra, q.parts, moveNow) : "Arrives in about a minute.";
  const problem =
    other != null && !otherValid
      ? ownDesk
        ? "That's your Tinted wallet"
        : other.trim()
          ? "Not a Solana address"
          : "Enter an address"
      : refused && refused.to === receiver
        ? refused.text
        : !receiver
          ? "Connect your wallet"
          : q.problem;

  const start = async () => {
    if (!receiver) return;
    setBusy(true);
    if (other != null) {
      let text: string | null;
      try {
        text = await receiverProblem(receiver);
      } catch {
        toast({ kind: "error", title: "Cash out", body: "Could not check that address. Try again." });
        setBusy(false);
        return;
      }
      if (text) {
        setRefused({ to: receiver, text });
        setBusy(false);
        return;
      }
    }
    const go = async () => {
      const address = privacy.desk.address();
      if (!address) return;
      newCashOutJob({ desk: address, main: receiver, amount: amt });
      await runJob(main);
    };
    if (await ensureUnlocked(main, () => void go())) await go();
    setBusy(false);
  };

  return (
    <div className="w-full space-y-4 p-4 sm:w-[360px]">
      <Head title="Cash out" sub="No approval needed." />
      <Field
        big
        label="Amount"
        suffix="USDC"
        value={amount}
        onChange={(v) => {
          setTouched(true);
          setAmount(v);
        }}
        right={
          <button
            className="num transition-colors hover:text-text"
            onClick={() => {
              setTouched(false);
              setAmount(String(max));
            }}
          >
            Max {fmtUsdc(max)}
          </button>
        }
      />
      <div>
        <div className="flex items-center justify-between text-[11px]">
          <Caps className="text-faint">To</Caps>
          <button className="text-muted transition-colors hover:text-text" onClick={() => setOther(other == null ? "" : null)}>
            {other == null ? "Another address" : "Your wallet"}
          </button>
        </div>
        {other == null ? (
          <div className="mt-1 font-[family-name:var(--t-font-addr)] text-[12px] text-text">{own ? `Your wallet ${shortAddr(own)}` : "Your wallet"}</div>
        ) : (
          <input
            autoFocus
            value={other}
            onChange={(e) => setOther(e.target.value)}
            placeholder="Solana address"
            spellCheck={false}
            className="mt-1 h-9 w-full border-b border-line-strong bg-transparent font-[family-name:var(--t-font-addr)] text-[12px] outline-none placeholder:text-smoke focus:border-text"
          />
        )}
      </div>
      {viaPool && <Speed now={moveNow} onChange={setMoveNow} />}
      {amt > 0 && (
        <div className="border-t border-line pt-2">
          <Row leader k="Pool fee" v={usdc(q.fee)} tone="muted" />
          <Row leader k="Arrives" v={usdc(q.arrives)} />
        </div>
      )}
      <Btn tone="paper" size="lg" className="w-full" busy={busy} disabled={!!problem} onClick={start}>
        {problem ?? `Cash out ${fmtSize(amt, 2)} USDC`}
      </Btn>
      <p className="text-[11px] leading-relaxed text-faint">{note}</p>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------------------- */
/* Progress                                                                                                     */
/* ---------------------------------------------------------------------------------------------------------- */

/** One view for a job from start to finish: steps, then the result. Survives closing the sheet and reloading. */
export function JobView({ job }: { job: Job }) {
  const main = useMainSigner();
  const desk = useDesk();
  const close = useMoneyUi((s) => s.close);
  const [busy, setBusy] = useState(false);
  const fund = job.kind === "fund";
  const failed = job.steps.find((s) => s.status === "error");
  const interrupted = job.state === "stopped" && !failed;
  // A waiting job only continues while the Tinted wallet is open, so after a reload it needs an unlock.
  const waitingLocked = job.state === "waiting" && desk.state !== "unlocked";

  const resume = async () => {
    setBusy(true);
    if (await ensureUnlocked(main, () => void runJob(main))) await runJob(main);
    setBusy(false);
  };

  if (job.state === "done") {
    const arrived = job.arrived;
    return (
      <div className="w-full space-y-4 p-4 sm:w-[360px]">
        <Head
          title={fund ? "Ready to trade" : "On its way"}
          sub={
            fund
              ? arrived != null
                ? `${usdc(arrived)} ${job.target === "perps" ? "in Phoenix" : "in your Tinted wallet"}.`
                : "Your funds are in place."
              : `${arrived != null ? usdc(arrived) : "Your USDC"} to ${shortAddr(job.main)}. It can take a minute to show.`
          }
        />
        <Progress steps={job.steps} />
        <Btn
          tone={fund ? "accent" : "default"}
          size="lg"
          className="w-full"
          onClick={() => {
            const back = job.returnTo === "order";
            clearJob();
            if (back) backToOrder();
            else close();
          }}
        >
          {job.returnTo === "order" ? "Back to your order" : "Done"}
        </Btn>
      </div>
    );
  }

  const title = `${fund ? "Adding" : "Cashing out"} ${usdc(job.amount)}`;
  return (
    <div className="w-full space-y-4 p-4 sm:w-[360px]">
      <Head
        title={title}
        sub={
          waitingLocked
            ? job.until
              ? `Next part leaves the pool at ${clock(job.until)}. Unlock to continue.`
              : "Unlock to continue."
            : job.state === "waiting" && job.until
            ? `Next part leaves the pool at ${clock(job.until)}. Keep this tab open.`
            : interrupted
              ? "Paused. Continue where it stopped."
              : failed
                ? "Stopped partway. Your funds are safe. Continue to finish."
                : fund
                  ? "Keep this tab open. You can close this panel."
                  : "No approval needed. Keep this tab open."
        }
      />
      <Progress steps={job.steps} />
      {(interrupted || failed) && (
        <div className="grid grid-cols-[auto_1fr] gap-2">
          <Btn size="lg" tone="ghost" onClick={clearJob} title="Stop here. Funds stay where they are now and show in your balance.">
            Dismiss
          </Btn>
          <Btn tone="accent" size="lg" busy={busy} onClick={resume}>
            {failed ? "Try again" : "Continue"}
          </Btn>
        </div>
      )}
      {waitingLocked && (
        <Btn tone="accent" size="lg" className="w-full" busy={busy} onClick={resume}>
          Unlock to continue
        </Btn>
      )}
      {job.state === "running" && <Caps className="block text-faint">Step {job.steps.findIndex((s) => s.status === "active") + 1} of {job.steps.length}</Caps>}
    </div>
  );
}
