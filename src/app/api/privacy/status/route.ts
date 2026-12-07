import { answer } from "@/server/guard";
import { status } from "@/server/privacy/rings";

export const dynamic = "force-dynamic";

/** What the privacy desk can do on this server: shielding needs an RPC, withdrawals the Helius key. */
export const GET = () => answer(status);
