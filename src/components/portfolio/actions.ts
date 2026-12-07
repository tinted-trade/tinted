"use client";

import type { ActiveAccount } from "@/lib/account";
import { refreshBalances } from "@/lib/balances";
import { buildClose } from "@/lib/perps/actions";
import { noteRouted } from "@/lib/perps/flight";
import { useMarkets } from "@/lib/perps/market-store";
import { refreshTrader, type Position } from "@/lib/perps/trader";
import { predictions } from "@/lib/predictions";
import type { PredictionPosition } from "@/lib/predictions/types";
import { getConnection } from "@/lib/solana/connection";
import { sendInstructions } from "@/lib/solana/tx";
import { withToast } from "@/lib/toasts";

/** Market-closes all or part of a perp position with a reduce-only order. */
export async function closePerp(active: ActiveAccount, p: Position, fraction = 1) {
  const m = useMarkets.getState().markets[p.symbol];
  if (!m || !active.signer || !active.address) return;
  await withToast(
    `Closing ${fraction < 1 ? "half of " : ""}${p.symbol}`,
    async () => {
      const sig = await sendInstructions(getConnection(), active.signer!, await buildClose(active.address!, m, p.size, fraction));
      noteRouted(active.address!);
      return sig;
    },
    { done: `${p.symbol} ${fraction < 1 ? "reduced" : "closed"}` },
  );
  refreshTrader();
  refreshBalances();
}

/** Sells a prediction position at the market, or claims it once it has won. */
export async function sellPrediction(active: ActiveAccount, p: PredictionPosition) {
  if (!active.signer) return;
  await withToast(p.claimable ? "Claiming" : "Selling", () => predictions.sell({ connection: getConnection(), signer: active.signer!, position: p }), {
    done: p.claimable ? "Claimed" : "Sold",
    signatureOf: (x) => x.signature,
  });
  window.dispatchEvent(new Event("predictions:refresh"));
  refreshBalances();
}
