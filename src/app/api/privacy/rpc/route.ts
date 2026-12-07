import { answer, limit } from "@/server/guard";
import { relayRpc } from "@/server/privacy/rings";

export const dynamic = "force-dynamic";

/** The Solana RPC for the Rings SDK in the browser. Only the calls it makes, and only Rings transactions. */
export const POST = (req: Request) =>
  answer(async () => {
    // Opening and syncing a private balance reads in bursts, so this is set well above what one tab does.
    limit(req, "privacy-rpc", 600);
    return relayRpc(await req.text());
  });
