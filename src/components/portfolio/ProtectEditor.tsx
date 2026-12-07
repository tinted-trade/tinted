"use client";

import { useState } from "react";
import { useActiveAccount } from "@/lib/account";
import { buildSetProtection } from "@/lib/perps/actions";
import { useMarkets } from "@/lib/perps/market-store";
import { refreshTrader, type Position } from "@/lib/perps/trader";
import { getConnection } from "@/lib/solana/connection";
import { sendInstructions } from "@/lib/solana/tx";
import { withToast } from "@/lib/toasts";

/** Take profit and stop loss for an open position, written on two rules and signed in one go. */
export function ProtectEditor({ p, onDone }: { p: Position; onDone: () => void }) {
  const m = useMarkets((s) => s.markets[p.symbol]);
  const active = useActiveAccount();
  const [tp, setTp] = useState(p.tp ? String(p.tp) : "");
  const [sl, setSl] = useState(p.sl ? String(p.sl) : "");
  const mark = useMarkets((s) => s.stats[p.symbol]?.markPrice);
  const long = p.size > 0;
  const tpNum = Number(tp) || 0;
  const slNum = Number(sl) || 0;
  // A trigger on the wrong side of the price would close the position at once.
  const problem = !mark
    ? null
    : tpNum && (long ? tpNum <= mark : tpNum >= mark)
      ? `Take profit must be ${long ? "above" : "below"} ${mark}.`
      : slNum && (long ? slNum >= mark : slNum <= mark)
        ? `Stop loss must be ${long ? "below" : "above"} ${mark}.`
        : null;
  const save = async () => {
    if (!m || !active.signer || !active.address || problem) return;
    const r = await withToast(
      `Setting TP and SL on ${p.symbol}`,
      async () => {
        const ixs = await buildSetProtection(active.address!, m, long ? "buy" : "sell", p.subaccountIndex, tpNum || null, slNum || null);
        return sendInstructions(getConnection(), active.signer!, ixs);
      },
      { done: "TP and SL set" },
    );
    if (r) {
      onDone();
      refreshTrader();
    }
  };
  const input = "num h-7 w-full border-b border-line-strong bg-transparent text-[12px] outline-none placeholder:text-faint focus:border-text";
  return (
    <div className="slip-in mt-2 grid grid-cols-[1fr_1fr_auto_auto] items-end gap-3">
      <input value={tp} onChange={(e) => setTp(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" placeholder="Take profit" className={input} />
      <input value={sl} onChange={(e) => setSl(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" placeholder="Stop loss" className={input} />
      <button onClick={onDone} className="h-7 text-[11.5px] text-muted transition-colors hover:text-text">
        Cancel
      </button>
      <button onClick={save} disabled={!active.signer || !!problem} className="h-7 rounded-sm bg-text px-3 text-[11.5px] font-medium text-bg disabled:opacity-40">
        Sign
      </button>
      {problem && <p className="col-span-4 text-[11.5px] text-down">{problem}</p>}
    </div>
  );
}
