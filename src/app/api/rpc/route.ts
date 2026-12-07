/**
 * JSON-RPC proxy so the browser never sees the RPC key.
 * SOLANA_RPC_URL (server env) is used when set, otherwise the public endpoint.
 * Only read, simulate and send methods are forwarded.
 */
import { answer, limit, Refusal, scrub } from "@/server/guard";

const UPSTREAM = process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";

const ALLOWED = new Set([
  "getAccountInfo",
  "getBalance",
  "getBlockHeight",
  "getFeeForMessage",
  "getLatestBlockhash",
  "getMinimumBalanceForRentExemption",
  "getMultipleAccounts",
  "getParsedAccountInfo",
  "getParsedTokenAccountsByOwner",
  "getRecentPrioritizationFees",
  "getSignatureStatuses",
  "getSignaturesForAddress",
  "getSlot",
  "getTokenAccountBalance",
  "getTokenAccountsByOwner",
  "getTransaction",
  "getEpochInfo",
  "getVersion",
  "getGenesisHash",
  "getAddressLookupTable",
  "isBlockhashValid",
  "sendTransaction",
  "simulateTransaction",
]);

type RpcRequest = { method?: unknown };

export const POST = (req: Request) =>
  answer(async () => {
    limit(req, "rpc", 1200);
    let body: RpcRequest | RpcRequest[];
    try {
      body = await req.json();
    } catch {
      throw new Refusal("bad json");
    }
    const calls = Array.isArray(body) ? body : [body];
    if (calls.length === 0 || calls.length > 50) throw new Refusal("bad batch");
    for (const c of calls) {
      if (typeof c?.method !== "string" || !ALLOWED.has(c.method)) {
        throw new Refusal(`method not allowed: ${String(c?.method).slice(0, 64)}`, 403);
      }
    }
    const upstream = await fetch(UPSTREAM, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    return new Response(scrub(await upstream.text()), {
      status: upstream.status,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  });
