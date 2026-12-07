import { Connection } from "@solana/web3.js";
import { answer, limit } from "@/server/guard";
import { readTerms, type Terms } from "@/lib/privacy/cash/terms";

export const dynamic = "force-dynamic";

let kept: { at: number; value: Promise<Terms> } | null = null;

/** Privacy Cash's fees, minimums, pool sizes and deposit limits, read from its relayer and the chain, kept a minute. */
export const GET = (req: Request) =>
  answer(async () => {
    limit(req, "privacy-cash-terms", 120);
    if (!kept || Date.now() - kept.at > 60_000) {
      const connection = new Connection(process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com", "confirmed");
      const value = readTerms(connection);
      kept = { at: Date.now(), value };
      value.catch(() => {
        if (kept?.value === value) kept = null;
      });
    }
    return kept.value;
  });
