/**
 * $TINTED buybacks read from the chain, shared by every visitor of /api/token/buybacks.
 * A buyback buys $TINTED into the treasury's token account and burns it from there, so the signatures of that
 * account are the buybacks (plus the odd transfer, which burns nothing and is skipped).
 * Transactions never change once confirmed, so each is fetched once and kept; a refresh only reads the new ones.
 * SOLANA_RPC_URL when set, else the public endpoint. Rate limits and errors keep the last good list.
 */
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { token, type Buyback } from "@/lib/token";
import { scrub } from "@/server/guard";
import { parseBurn, type ParsedBurn, type ParsedTx } from "./parse";

const RPC = process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
const FRESH_MS = 60_000;
/** Time one refresh may spend fetching transactions; the rest wait for the next. */
const BUDGET_MS = 8_000;
const PAGE = 1000;
const MAX_PAGES = 5;
/** A burn without a buy this soon after a buyback is the burn of what that buy left over. */
const REST_MS = 15 * 60_000;

class RateLimited extends Error {}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    cache: "no-store",
    signal: AbortSignal.timeout(6_000),
  });
  if (res.status === 429) throw new RateLimited(method);
  if (!res.ok) throw new Error(`rpc ${method} ${res.status}`);
  const body = (await res.json()) as { result?: T; error?: { code?: number; message?: string } };
  if (body.error) {
    if (body.error.code === 429 || /rate|too many/i.test(body.error.message ?? "")) throw new RateLimited(method);
    throw new Error(`rpc ${method}: ${body.error.message ?? body.error.code}`);
  }
  return body.result as T;
}

type Signature = { signature: string; err: unknown; blockTime?: number | null };

/** Every signature parsed so far: its burn, or null when it burned nothing. */
const seen = new Map<string, ParsedBurn | null>();
let cache: { at: number; list: Buyback[] } | null = null;
/** Newest transaction version to ask for; dropped to 0 for a node that does not know version 1. */
let txVersion = 1;
let inflight: Promise<Buyback[]> | null = null;

async function signaturesOf(address: string): Promise<Signature[]> {
  const out: Signature[] = [];
  let before: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const got = await rpc<Signature[]>("getSignaturesForAddress", [address, { limit: PAGE, commitment: "confirmed", ...(before ? { before } : {}) }]);
    out.push(...got);
    if (got.length < PAGE) break;
    before = got[got.length - 1].signature;
  }
  return out;
}

/** Fetches and parses the signatures not seen yet, a few at a time, until done, out of time or rate limited too often. */
async function fill(signatures: string[], mint: string, wallet: string) {
  const start = Date.now();
  const todo = signatures.filter((s) => !seen.has(s));
  let limited = 0;
  let pausedUntil = 0;
  let pause = Promise.resolve();
  const worker = async () => {
    while (limited < 4 && todo.length && Date.now() - start < BUDGET_MS) {
      await pause;
      const signature = todo.shift()!;
      try {
        const tx = await rpc<ParsedTx | null>("getTransaction", [signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: txVersion, commitment: "confirmed" }]);
        // Null means the node does not have it yet: try again next time.
        if (tx) seen.set(signature, parseBurn(tx, mint, wallet));
      } catch (e) {
        if (e instanceof RateLimited) {
          // Back off for everyone, then try this one again. Workers that hit the same limit count once.
          todo.unshift(signature);
          if (Date.now() >= pausedUntil) {
            limited++;
            pausedUntil = Date.now() + 1_000 * limited;
            pause = new Promise((r) => setTimeout(r, 1_000 * limited));
          }
        } else if (txVersion === 1 && e instanceof Error && /maxSupportedTransactionVersion|version/i.test(e.message)) {
          txVersion = 0;
          todo.unshift(signature);
        }
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}

/** One buyback per buy; a burn without a buy right after one is added to it. Newest first. */
function group(burns: ParsedBurn[]): Buyback[] {
  const out: Buyback[] = [];
  for (const b of burns.slice().sort((x, y) => x.time - y.time)) {
    const burned = Number(b.burned) / 10 ** b.decimals;
    const last = out[out.length - 1];
    if (b.spentSol === 0n && b.spentUsdc === 0n && last && last.spent > 0 && b.time - last.time <= REST_MS) {
      last.burned += burned;
      last.signatures = [...(last.signatures ?? [last.signature]), b.signature];
      continue;
    }
    const usdc = b.spentUsdc > 0n && b.spentSol === 0n;
    out.push({
      signature: b.signature,
      time: b.time,
      spent: usdc ? Number(b.spentUsdc) / 1e6 : Number(b.spentSol) / 1e9,
      spentToken: usdc ? "USDC" : "SOL",
      burned,
      signatures: [b.signature],
    });
  }
  return out.reverse();
}

async function read(mint: string, wallet: string): Promise<Buyback[]> {
  // $TINTED is a classic SPL token (launch.mjs), so its account is the standard associated one.
  const account = getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(wallet));
  const signatures = (await signaturesOf(account.toBase58())).filter((s) => !s.err).map((s) => s.signature);
  await fill(signatures, mint, wallet);
  return group(signatures.map((s) => seen.get(s)).filter((b): b is ParsedBurn => !!b));
}

/** The treasury's buybacks on the chain, at most a minute old. Empty before launch; the last good list when the RPC says no. */
export async function chainBuybacks(): Promise<Buyback[]> {
  if (!token.mint || !token.treasury) return [];
  if (cache && Date.now() - cache.at < FRESH_MS) return cache.list;
  if (!inflight) inflight = read(token.mint, token.treasury).finally(() => (inflight = null));
  try {
    cache = { at: Date.now(), list: await inflight };
  } catch (e) {
    if (!(e instanceof RateLimited)) console.error("[token buybacks]", scrub(e instanceof Error ? e.message : String(e)));
    // Ask again in half a minute, keeping what is known.
    cache = { at: Date.now() - FRESH_MS / 2, list: cache?.list ?? [] };
  }
  return cache.list;
}
