import { answer, limit } from "@/server/guard";
import { relaySpr } from "@/server/privacy/rings";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ path: string[] }> };

/** The Rings indexer and prover, with the Helius key added here. */
const relay = (req: Request, { params }: Context) =>
  answer(async () => {
    const path = (await params).path;
    // Asking for a proof is the expensive call. Reading state and polling a proof's status are cheap and frequent.
    const proof = req.method === "POST" && path[0] === "prove" && path[path.length - 1] !== "status";
    limit(req, proof ? "privacy-prove" : "privacy-spr", proof ? 30 : 400);
    return relaySpr(path, req);
  });

export { relay as GET, relay as POST };
