/**
 * The server side of the privacy desk. The Rings SDK runs in the browser, because the desk's keys must never leave
 * it, but it needs an RPC, the Rings indexer and the prover, and the last two need the Helius key. These relays add
 * the key here and pass on only what the SDK is known to send. Proof requests are encrypted to the prover's enclave
 * before they arrive; the relay cannot read them.
 *
 * Optional: a sponsor wallet (TINTED_SPONSOR_KEY) that pays the network fee of a ring withdrawal for a desk that
 * has no SOL yet. It signs only Rings transactions, and only after a dry run shows what it would cost.
 */
import {
  createKeyPairFromBytes,
  getAddressFromPublicKey,
  getBase58Decoder,
  getBase58Encoder,
  getTransactionDecoder,
  getTransactionEncoder,
  partiallySignTransaction,
} from "@solana/kit";
import { programsOf, RINGS_PROGRAM, RINGS_REGISTRY } from "@/lib/privacy/rings";
import { Refusal, scrub } from "../guard";

const NO_STORE = { "cache-control": "no-store" };

const NO_KEY =
  "Privacy Rings needs a Helius API key on the server. Set HELIUS_API_KEY (a free key from dashboard.helius.dev works) and restart. Shielding still works without it; withdrawals and private balances do not.";

const heliusKey = () => process.env.HELIUS_API_KEY?.trim() || null;

/** The Solana RPC: Helius when the key is set, else SOLANA_RPC_URL, else the public mainnet endpoint. */
function rpcUrl(): string {
  const key = heliusKey();
  if (key) return `https://mainnet.helius-rpc.com/?api-key=${key}`;
  return process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
}

function sprUrl(path: string): URL {
  const key = heliusKey();
  if (!key) throw new Refusal(NO_KEY, 503);
  return new URL(`https://mainnet.helius-rpc.com/v1/spr/${path}?api-key=${key}`);
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(rpcUrl(), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), cache: "no-store" });
  const body = (await res.json()) as { result?: T; error?: { message?: string } };
  if (body.error || body.result === undefined) throw new Error(`${method}: ${body.error?.message ?? res.status}`);
  return body.result;
}

/* ------------------------------------------------------------------------------------------------------------ */

/** The JSON-RPC methods the SDK and the privacy engine call. */
const RPC_METHODS = new Set([
  "getAccountInfo",
  "getBalance",
  "getBlockHeight",
  "getEpochInfo",
  "getLatestBlockhash",
  "getMultipleAccounts",
  "getProgramAccounts",
  "getSignatureStatuses",
  "getSlot",
  "getTokenAccountsByOwner",
  "getTransaction",
  "isBlockhashValid",
  "sendTransaction",
  "simulateTransaction",
]);

const RING_PROGRAMS = new Set<string>([RINGS_PROGRAM, RINGS_REGISTRY]);

const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
const ASSOCIATED = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
/** Programs a shield, withdrawal or return may touch. The guard is what some wallets add before signing. */
const TX_PROGRAMS = new Set<string>([
  ...RING_PROGRAMS,
  COMPUTE_BUDGET,
  "11111111111111111111111111111111",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  ASSOCIATED,
  "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95",
]);

const MAX_RPC_BODY = 64_000;
const MAX_SPR_BODY = 2_000_000;

const decode64 = (text: string) => new Uint8Array(Buffer.from(text, "base64"));

/** Refuses a transaction that is not a Rings one, so the relay cannot be used to send anything else. */
function checkRingTransaction(params: unknown) {
  const [wire, options] = Array.isArray(params) ? (params as [unknown, { encoding?: string } | undefined]) : [];
  if (typeof wire !== "string" || options?.encoding !== "base64") throw new Refusal("Send the transaction as base64.");
  let programs: string[];
  try {
    programs = programsOf(decode64(wire)).programs;
  } catch {
    throw new Refusal("That is not a transaction.");
  }
  if (!programs.some((p) => RING_PROGRAMS.has(p)) || !programs.every((p) => TX_PROGRAMS.has(p))) {
    throw new Refusal("This relay only sends Privacy Rings transactions.", 403);
  }
}

/** One JSON-RPC call, passed on as the text it arrived as: the SDK writes integers a JSON parser would round. */
export async function relayRpc(text: string): Promise<Response> {
  if (text.length > MAX_RPC_BODY) throw new Refusal("Request too large.", 413);
  let call: { method?: unknown; params?: unknown };
  try {
    call = JSON.parse(text);
  } catch {
    throw new Refusal("Not JSON.");
  }
  if (!call || typeof call !== "object" || Array.isArray(call) || typeof call.method !== "string" || !RPC_METHODS.has(call.method)) {
    throw new Refusal("Method not available here.", 403);
  }
  if (call.method === "getProgramAccounts") {
    const program = Array.isArray(call.params) ? call.params[0] : null;
    if (typeof program !== "string" || !RING_PROGRAMS.has(program)) throw new Refusal("Method not available here.", 403);
  }
  if (call.method === "sendTransaction" || call.method === "simulateTransaction") checkRingTransaction(call.params);
  const res = await fetch(rpcUrl(), { method: "POST", headers: { "content-type": "application/json" }, body: text, cache: "no-store" });
  return new Response(scrub(await res.text()), { status: res.status, headers: { ...NO_STORE, "content-type": "application/json" } });
}

/** The indexer and prover endpoints the SDK calls under `/v1/spr`. */
const SPR_PATHS = new Set([
  "getEncryptedUtxosByTags",
  "getMerkleProofs",
  "getNonInclusionProofs",
  "getShieldedTransactionsByNullifiers",
  "getShieldedTransactionsBySignature",
  "getShieldedTransactionsByTags",
  "getUserRecords",
  "health",
  "proving-keys",
  "attestation",
]);

/** A proof goes to its proving key's own path: `prove/<key>`, then `indexed` or `status` under it. */
const PROVE_PATH = /^prove\/[A-Za-z0-9_.-]{1,96}(\/(indexed|status))?$/;

const SPR_REQUEST_HEADERS = ["content-type", "spr-tee", "spr-tee-enc", "spr-tee-ciphertext", "x-sync", "x-async"];
const SPR_RESPONSE_HEADERS = ["content-type", "spr-tee", "retry-after"];

/** One indexer or prover call, with its body and the enclave headers passed through untouched. */
export async function relaySpr(path: string[], req: Request): Promise<Response> {
  const name = path.join("/");
  if (path.some((p) => p === "." || p === "..") || (!SPR_PATHS.has(name) && !PROVE_PATH.test(name))) throw new Refusal("Not available here.", 404);
  const url = sprUrl(name);
  for (const [key, value] of new URL(req.url).searchParams) if (key !== "api-key") url.searchParams.append(key, value);
  const headers = new Headers();
  for (const h of SPR_REQUEST_HEADERS) {
    const value = req.headers.get(h);
    if (value) headers.set(h, value);
  }
  const body = req.method === "POST" ? await req.arrayBuffer() : undefined;
  if (body && body.byteLength > MAX_SPR_BODY) throw new Refusal("Request too large.", 413);
  const res = await fetch(url, { method: req.method, headers, body, cache: "no-store", signal: AbortSignal.timeout(90_000) });
  const out = new Headers(NO_STORE);
  for (const h of SPR_RESPONSE_HEADERS) {
    const value = res.headers.get(h);
    if (value) out.set(h, value);
  }
  return new Response(await res.arrayBuffer(), { status: res.status, headers: out });
}

/* ------------------------------------------------------------------------------------------------------------ */

const FLOOR = 10_000;
const CEILING = 1_000_000;
const FALLBACK = 100_000;

let price: { at: number; value: number } | null = null;

/** What a version 0 transaction bids, in micro-lamports per compute unit. */
async function priorityPrice(): Promise<number> {
  if (price && Date.now() - price.at < 10_000) return price.value;
  let value = FALLBACK;
  try {
    if (heliusKey()) {
      const { priorityFeeEstimate } = await rpc<{ priorityFeeEstimate?: number }>("getPriorityFeeEstimate", [{ accountKeys: [RINGS_PROGRAM], options: { priorityLevel: "High" } }]);
      if (typeof priorityFeeEstimate === "number" && Number.isFinite(priorityFeeEstimate)) value = priorityFeeEstimate;
    } else {
      const recent = await rpc<{ prioritizationFee: number }[]>("getRecentPrioritizationFees", [[RINGS_PROGRAM]]);
      const fees = recent.map((r) => r.prioritizationFee).sort((a, b) => a - b);
      if (fees.length) value = fees[Math.floor(fees.length * 0.75)]!;
    }
  } catch {
    value = FALLBACK;
  }
  value = Math.min(CEILING, Math.max(FLOOR, Math.ceil(value)));
  price = { at: Date.now(), value };
  return value;
}

const NEVER = BigInt("0xffffffffffffffff");
let table: { at: number; value: { address: string; addresses: string[] } | null } | null = null;

/** The lookup table named by TINTED_LOOKUP_TABLE, when it is set, active and readable. */
async function lookupTable(): Promise<{ address: string; addresses: string[] } | null> {
  if (table && Date.now() - table.at < 10 * 60_000) return table.value;
  const at = process.env.TINTED_LOOKUP_TABLE?.trim();
  let value: { address: string; addresses: string[] } | null = null;
  if (at) {
    try {
      const found = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [at, { encoding: "base64" }]);
      const data = found.value ? decode64(found.value.data[0]) : null;
      if (data && data.length > 56 && new DataView(data.buffer, data.byteOffset).getBigUint64(4, true) === NEVER) {
        const b58 = getBase58Decoder();
        const addresses: string[] = [];
        for (let o = 56; o + 32 <= data.length; o += 32) addresses.push(b58.decode(data.subarray(o, o + 32)));
        value = addresses.length ? { address: at, addresses } : null;
      }
    } catch {
      value = null;
    }
  }
  table = { at: Date.now(), value };
  return value;
}

export async function terms() {
  const [p, t] = await Promise.all([priorityPrice(), lookupTable()]);
  return { price: p, table: t };
}

/* ------------------------------------------------------------------------------------------------------------ */

type Sponsor = { address: string; key: CryptoKeyPair };
let sponsorMade: Promise<Sponsor | null> | null = null;

/** The sponsor wallet from TINTED_SPONSOR_KEY (base58 64-byte secret), or null when none is set. */
function sponsor(): Promise<Sponsor | null> {
  if (!sponsorMade) {
    sponsorMade = (async () => {
      const text = process.env.TINTED_SPONSOR_KEY?.trim();
      if (!text) return null;
      const bytes = new Uint8Array(getBase58Encoder().encode(text));
      const key = await createKeyPairFromBytes(bytes);
      bytes.fill(0);
      return { address: await getAddressFromPublicKey(key.publicKey), key };
    })();
    sponsorMade.catch(() => (sponsorMade = null));
  }
  return sponsorMade;
}

export async function status() {
  const s = await sponsor().catch(() => null);
  const withdraw = !!heliusKey();
  return { shield: true, withdraw, sponsor: !!s && withdraw, sponsorAddress: s?.address ?? null, reason: withdraw ? null : NO_KEY };
}

/** The most one sponsored transaction may cost the sponsor: the fee and, once per desk, opening its USDC account. */
const SPONSOR_MAX_LAMPORTS = 2_600_000n;
/** Programs a sponsored transaction may call. */
const SPONSOR_PROGRAMS = new Set<string>([...RING_PROGRAMS, COMPUTE_BUDGET, ASSOCIATED, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]);

/**
 * Pays the fee of a ring withdrawal: checks that the sponsor is only the fee payer of a Rings transaction, runs it
 * against the chain to see what it would cost the sponsor, then signs and sends it.
 * Off unless TINTED_SPONSOR_KEY is set. The check measures the sponsor's SOL only, so the sponsor wallet should hold
 * a little SOL and nothing else.
 */
export async function sponsorTransaction(wireText: unknown): Promise<{ signature: string }> {
  const s = await sponsor();
  if (!s) throw new Refusal("No fee sponsor is set up on this server.", 404);
  if (typeof wireText !== "string" || wireText.length > 8_000) throw new Refusal("Send the transaction as base64.");
  const wire = decode64(wireText);
  let shape: ReturnType<typeof programsOf>;
  try {
    shape = programsOf(wire);
  } catch {
    throw new Refusal("That is not a transaction.");
  }
  if (shape.feePayer !== s.address) throw new Refusal("The sponsor is not this transaction's fee payer.");
  if (!shape.programs.some((p) => RING_PROGRAMS.has(p)) || !shape.programs.every((p) => SPONSOR_PROGRAMS.has(p))) {
    throw new Refusal("The sponsor only pays for Privacy Rings withdrawals.", 403);
  }
  const before = BigInt(await rpc<{ value: number }>("getBalance", [s.address, { commitment: "confirmed" }]).then((r) => r.value));
  const dry = await rpc<{ value: { err: unknown; logs?: string[]; accounts?: ({ lamports: number } | null)[] } }>("simulateTransaction", [
    wireText,
    { encoding: "base64", sigVerify: false, replaceRecentBlockhash: false, commitment: "confirmed", accounts: { encoding: "base64", addresses: [s.address] } },
  ]);
  if (dry.value.err) throw new Refusal("This transaction would fail, so the sponsor did not send it.");
  const after = dry.value.accounts?.[0]?.lamports;
  if (typeof after !== "number") throw new Refusal("The sponsor could not check what this transaction costs.");
  if (before - BigInt(after) > SPONSOR_MAX_LAMPORTS) throw new Refusal("This transaction would cost the sponsor more than a network fee.", 403);

  const tx = getTransactionDecoder().decode(wire);
  const signed = await partiallySignTransaction([s.key], tx);
  const bytes = new Uint8Array(getTransactionEncoder().encode(signed));
  const signature = await rpc<string>("sendTransaction", [Buffer.from(bytes).toString("base64"), { encoding: "base64", preflightCommitment: "confirmed" }]);
  return { signature };
}
