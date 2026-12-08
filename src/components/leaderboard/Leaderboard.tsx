"use client";

import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { useCallback, useEffect, useState } from "react";
import { useActiveAccount, useDesk, useMode } from "@/lib/account";
import { explorerTx, fmtSignedUsd, fmtUsd, shortAddr } from "@/lib/format";
import { JOIN_MEMO, LEAVE_MEMO, MEMO_PROGRAM, REGISTRY, RULES, type Standing, type WeekResult } from "@/lib/leaderboard";
import { getConnection } from "@/lib/solana/connection";
import { sendInstructions } from "@/lib/solana/tx";
import { withToast } from "@/lib/toasts";
import { Btn, Caps, Empty } from "../ui";

type PaidWeek = {
  week: string;
  start: number;
  end: number;
  potLamports: string;
  solUsd: number;
  payouts: { rank: number; wallet: string; pnl: number; lamports: string; signature: string | null }[];
};
type Board = { current: WeekResult; weeks: PaidWeek[]; reserveLamports: string };

const sol = (lamports: string | number) => `${(Number(lamports) / 1e9).toLocaleString("en-US", { maximumFractionDigits: 4 })} SOL`;
const day = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { month: "short", day: "numeric", timeZone: "UTC" });

function useBoard() {
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState(false);
  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/leaderboard");
      if (!res.ok) throw new Error(String(res.status));
      setBoard((await res.json()) as Board);
      setError(false);
    } catch {
      setError(true);
    }
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 5 * 60_000);
    return () => clearInterval(t);
  }, [load]);
  return { board, error, load };
}

/** One transaction from the Tinted wallet: 0 SOL to the registry, with the join or leave memo. */
function membershipIxs(wallet: PublicKey, join: boolean) {
  return [
    SystemProgram.transfer({ fromPubkey: wallet, toPubkey: new PublicKey(REGISTRY), lamports: 0 }),
    new TransactionInstruction({ programId: new PublicKey(MEMO_PROGRAM), keys: [{ pubkey: wallet, isSigner: true, isWritable: false }], data: new TextEncoder().encode(join ? JOIN_MEMO : LEAVE_MEMO) as Buffer }),
  ];
}

export function Leaderboard() {
  const { board, error, load } = useBoard();
  const active = useActiveAccount();
  const privateMode = useMode((s) => s.privateMode);
  const hasDesk = !!useDesk().address;
  const [busy, setBusy] = useState(false);
  // What this browser just sent, until the next read of the chain shows it.
  const [sent, setSent] = useState<boolean | null>(null);

  const me = privateMode ? active.address : null;
  const listed = board && me ? board.current.members.includes(me) : false;
  const joined = sent ?? listed;
  // Keep what was just sent until the chain shows it (the board can lag by a few minutes), and forget it on a wallet change.
  useEffect(() => {
    if (sent !== null && listed === sent) setSent(null);
  }, [listed, sent]);
  useEffect(() => setSent(null), [me]);

  const toggle = async () => {
    if (!active.signer) return;
    setBusy(true);
    const join = !joined;
    const sig = await withToast(join ? "Joining the leaderboard" : "Leaving the leaderboard", () => sendInstructions(getConnection(), active.signer!, membershipIxs(active.signer!.publicKey, join)), {
      done: join ? "You're on the leaderboard" : "You left the leaderboard",
    });
    setBusy(false);
    if (sig) {
      setSent(join);
      setTimeout(load, 4000);
    }
  };

  const cur = board?.current;
  const ranked = cur?.standings.filter((s) => s.eligible) ?? [];
  const mine = cur && me ? cur.standings.find((s) => s.wallet === me) : undefined;
  const pot = board ? BigInt(board.reserveLamports || "0") : 0n;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[1040px] px-4 pb-16 md:px-10">
        <section className="grid gap-8 border-b border-line pb-9 pt-8 md:pt-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)] lg:gap-16">
          <div className="min-w-0">
            <Caps>Leaderboard</Caps>
            <h1 className="display mt-3 text-[34px] leading-[1.02] md:text-[48px]">The week’s top traders share 0.5% of $TINTED volume.</h1>
            <p className="mt-4 max-w-[560px] text-[13px] leading-relaxed text-muted">
              Paid in SOL to your Tinted wallet every Monday. Ranked by P&amp;L after fees, from at least {RULES.minTrades} trades and {fmtUsd(RULES.minFeesUsd)} in Tinted fees. A payout is never more than {RULES.capMultiple} times
              the fees you paid on Tinted that week.
            </p>
          </div>
          <div className="flex flex-col justify-end gap-4">
            <div className="flex flex-wrap gap-x-10 gap-y-3">
              {cur && (
                <Figure label="This week ends">
                  {day(cur.end)}, 00:00 UTC
                </Figure>
              )}
              {pot > 0n && <Figure label="Pot">{sol(pot.toString())}</Figure>}
            </div>
            <Join me={me} joined={joined} busy={busy} canSign={!!active.signer} need={active.need} privateMode={privateMode} hasDesk={hasDesk} onToggle={toggle} mine={mine} />
          </div>
        </section>

        <section className="pt-6">
          <Caps>This week</Caps>
          {!board ? (
            <Empty>{error ? "Could not load the leaderboard. It tries again in a few minutes." : "Loading"}</Empty>
          ) : ranked.length === 0 ? (
            <div className="py-14 text-center text-[13px] text-faint">No one ranks yet this week.</div>
          ) : (
            <Table rows={ranked} me={me} />
          )}
        </section>

        {board && board.weeks.length > 0 && (
          <section className="pt-10">
            <Caps>Paid</Caps>
            <ul className="mt-3 divide-y divide-line border-y border-line">
              {board.weeks.map((w) => (
                <li key={w.week} className="grid gap-2 py-4 md:grid-cols-[180px_minmax(0,1fr)]">
                  <div className="text-[12.5px] text-muted">
                    {day(w.start)} to {day(w.end)}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {w.payouts.map((p) => (
                      <div key={p.wallet} className="flex items-baseline gap-3 text-[12.5px]">
                        <span className="num w-5 text-faint">{p.rank}</span>
                        <span className="num">{shortAddr(p.wallet)}</span>
                        <span className={`num ${p.pnl >= 0 ? "text-up" : "text-down"}`}>{fmtSignedUsd(p.pnl)}</span>
                        <span className="num ml-auto">{sol(p.lamports)}</span>
                        {p.signature && (
                          <a href={explorerTx(p.signature)} target="_blank" rel="noreferrer" className="text-faint underline underline-offset-2 hover:text-text">
                            Tx
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

function Figure({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11.5px] text-muted">{label}</span>
      <span className="num text-[17px]">{children}</span>
    </div>
  );
}

function Join(props: {
  me: string | null;
  joined: boolean;
  busy: boolean;
  canSign: boolean;
  need: string | null;
  privateMode: boolean;
  hasDesk: boolean;
  onToggle: () => void;
  mine: Standing | undefined;
}) {
  const { me, joined, busy, canSign, need, privateMode, hasDesk, onToggle, mine } = props;
  if (!privateMode && hasDesk) return <p className="text-[12.5px] text-muted">Switch to your Tinted wallet in Settings to join.</p>;
  if (!me) return <p className="text-[12.5px] text-muted">Create your Tinted wallet to join.</p>;
  const reason = need === "unlock-desk" ? "Unlock your Tinted wallet to join." : !canSign ? "Unlock your Tinted wallet to join." : null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <Btn tone={joined ? "default" : "accent"} size="lg" busy={busy} disabled={!canSign} onClick={onToggle}>
          {joined ? "Leave" : "Join the leaderboard"}
        </Btn>
        {joined && <span className="text-[12.5px] text-muted">You’re on it as {shortAddr(me)}.</span>}
      </div>
      {reason && !joined && <p className="text-[12px] text-faint">{reason}</p>}
      {joined && mine && !mine.eligible && (
        <p className="text-[12px] text-faint">
          {mine.short === "trades"
            ? `Make at least ${RULES.minTrades} trades this week to rank.`
            : mine.short === "fees"
              ? `Pay at least ${fmtUsd(RULES.minFeesUsd)} in Tinted fees this week to rank.`
              : "You rank once your P&L for the week is above zero."}
        </p>
      )}
      {!joined && <p className="text-[12px] text-faint">Joining shows your Tinted wallet and its P&amp;L here.</p>}
    </div>
  );
}

function Table({ rows, me }: { rows: Standing[]; me: string | null }) {
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full min-w-[520px] text-[12.5px]">
        <thead>
          <tr className="border-b border-line text-left text-[11px] text-muted">
            <th className="py-2 pr-3 font-normal">#</th>
            <th className="py-2 pr-3 font-normal">Tinted wallet</th>
            <th className="py-2 pr-3 text-right font-normal">Trades</th>
            <th className="py-2 pr-3 text-right font-normal">P&amp;L</th>
            <th className="py-2 text-right font-normal">Share</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s, i) => (
            <tr key={s.wallet} className={`border-b border-line ${s.wallet === me ? "bg-panel" : ""}`}>
              <td className="num py-2.5 pr-3 text-faint">{i + 1}</td>
              <td className="num py-2.5 pr-3">
                {shortAddr(s.wallet)}
                {s.wallet === me && <span className="ml-2 text-[11px] text-muted">You</span>}
              </td>
              <td className="num py-2.5 pr-3 text-right text-muted">{s.trades}</td>
              <td className={`num py-2.5 pr-3 text-right ${s.pnl >= 0 ? "text-up" : "text-down"}`}>{fmtSignedUsd(s.pnl)}</td>
              <td className="num py-2.5 text-right text-muted">{i < RULES.shares.length ? `${RULES.shares[i]}%` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
