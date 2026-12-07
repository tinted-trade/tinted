import { answer, limit } from "@/server/guard";
import { sponsorTransaction } from "@/server/privacy/rings";

export const dynamic = "force-dynamic";

/** Pays the network fee of a ring withdrawal for a desk that has no SOL yet. */
export const POST = (req: Request) =>
  answer(async () => {
    limit(req, "privacy-sponsor", 6);
    const body = (await req.json().catch(() => null)) as { transaction?: unknown } | null;
    return sponsorTransaction(body?.transaction);
  });
