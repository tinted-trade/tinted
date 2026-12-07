import { answer, limit } from "@/server/guard";
import { terms } from "@/server/privacy/rings";

export const dynamic = "force-dynamic";

/** The bid for inclusion (micro-lamports per compute unit) and the lookup table, for transactions a wallet signs. */
export const GET = (req: Request) =>
  answer(async () => {
    limit(req, "privacy-terms", 240);
    return terms();
  });
