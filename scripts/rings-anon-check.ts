/**
 * Can Privacy Rings move funds from the main wallet to the desk wallet without a public link between the two?
 * Checks it against mainnet as it is today. Nothing is signed or sent. Findings: docs/privacy-rings.md.
 *
 *   node scripts/rings-anon-check.ts [--scan 60]
 *
 *  1. The anonymous rail (`proveAnonymousRingTransact`) hides the spender only for UTXOs bound to a ring program,
 *     and every ring instruction is refused unless governance has activated that ring. Reads the pool's protocol
 *     config and every ring config on mainnet and says whether any ring is usable.
 *  2. The default rail's deposit, built with the SDK (main wallet -> desk's private balance): where the desk's
 *     public key sits in the bytes.
 *  3. The default rail's transfers as they land on mainnet: decodes recent `transact` instructions of the pool and
 *     lists which public keys they carry in plain (spender, output owner tags), checked against the Rings registry.
 *  4. Only with HELIUS_API_KEY in the environment: whether the mainnet prover holds the anonymous ring circuit.
 *
 * The key's value is never printed. RPC: SOLANA_RPC_URL, else the public mainnet endpoint.
 */
import {
  address,
  generateKeyPair,
  getAddressDecoder,
  getAddressFromPublicKey,
  getBase58Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  type Address,
} from "@solana/kit";
import { buildDepositTransaction, createSprClient, initializePoseidon, ShieldedKeypair, SigningKey, type Bytes32 } from "@heliuslabs/spr";
import { decodeProtocolConfig, decodeRingConfig, SHIELDED_POOL_PROGRAM_ID } from "@heliuslabs/spr/interface";
import { getProtocolConfigAddress, getUserRecordAddress } from "@heliuslabs/spr/addresses";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i]!.replace(/^--/, ""), process.argv[i + 1] ?? "");
const RPC = process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
const SCAN = Math.max(1, Math.min(300, Number(args.get("scan") ?? 60) || 60));
const POOL = SHIELDED_POOL_PROGRAM_ID as string;
/** `circuitTag` in the SDK's codecs, by wire number. */
const CIRCUITS = ["confidentialSigner", "confidentialRingEddsa", "ringAuthority", "anonymousRingEddsa", "confidentialSignerCached", "confidentialRingEddsaCached", "anonymousRingEddsaCached", "confidentialEddsa", "confidentialEddsaCached"];
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const b58 = getAddressDecoder();

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const body = (await res.json().catch(() => ({}))) as { result?: T; error?: { code: number; message: string } };
    if ((res.status === 429 || body.error?.code === 429) && attempt < 6) {
      await pause(1_500 * (attempt + 1));
      continue;
    }
    if (body.error || body.result === undefined) throw new Error(`${method}: ${body.error?.message ?? res.status}`);
    return body.result;
  }
}

const verdict: string[] = [];

/* ---------------------------------------------------------------------------------------------------------- */
console.log("== 1. the anonymous rail's precondition: an activated ring program");
const protocol = decodeProtocolConfig(
  Buffer.from((await rpc<{ value: { data: [string, string] } }>("getAccountInfo", [await getProtocolConfigAddress(), { encoding: "base64" }])).value.data[0], "base64"),
);
console.log(`   ring activation permissionless: ${protocol.ringActivationIsPermissionless}  (activation authority ${protocol.ringCreationAuthority})`);
const ringAccounts = await rpc<{ pubkey: string; account: { data: [string, string] } }[]>("getProgramAccounts", [
  POOL,
  { encoding: "base64", filters: [{ memcmp: { offset: 0, bytes: "5" } }, { dataSize: 69 }] },
]);
const rings = ringAccounts.map((a) => ({ config: a.pubkey, ...decodeRingConfig(Buffer.from(a.account.data[0], "base64")) }));
for (const r of rings) console.log(`   ring program ${r.programId}  activated=${r.activated}  paused=${r.paused}`);
const usable = rings.filter((r) => r.activated && !r.paused);
console.log(`   ${rings.length} ring configs, ${usable.length} usable`);
verdict.push(
  usable.length
    ? `anonymous rail: ${usable.length} activated ring(s) on mainnet (${usable.map((r) => r.programId).join(", ")}); check that one accepts deposits and transfers from anyone`
    : "anonymous rail: NOT available on mainnet (no activated ring program; activation is governance-only)",
);

/* ---------------------------------------------------------------------------------------------------------- */
console.log("\n== 2. default rail deposit: main wallet -> desk's private balance (built, not sent)");
await initializePoseidon();
const mainKeys = await generateKeyPair();
const main = await getAddressFromPublicKey(mainKeys.publicKey);
const deskSeed = crypto.getRandomValues(new Uint8Array(32)) as Bytes32;
const desk = ShieldedKeypair.fromKeypair(SigningKey.fromEd25519Bytes(deskSeed.slice() as Bytes32));
const deskAddress = desk.shieldedAddress().solanaAddress();
const client = await createSprClient({ solanaRpcUrl: RPC });
const deposit = await buildDepositTransaction({ client, feePayer: main, recipient: desk.shieldedAddress(), amount: 10_000_000n });
const depositMessage = getCompiledTransactionMessageDecoder().decode(deposit.messageBytes) as unknown as CompiledMessage;
const depositIx = instructionsOf(depositMessage).find((ix) => ix.program === POOL && ix.data[0] === 15);
if (!depositIx) throw new Error("no deposit instruction in the SDK's deposit transaction");
const deskKey = new Uint8Array(getBase58Encoder().encode(deskAddress));
const deskAt = Buffer.from(depositIx.data).indexOf(Buffer.from(deskKey));
const ownerHash = desk.shieldedAddress().ownerHash();
const hashAt = Buffer.from(depositIx.data).indexOf(Buffer.from(ownerHash));
console.log(`   signer and depositor: main ${main === depositMessage.staticAccounts[0] ? "(fee payer, account 0)" : "?"}`);
console.log(`   desk's Solana public key in plain in the instruction data: ${deskAt >= 0 ? `yes, at byte ${deskAt} (the view tag)` : "no"}`);
console.log(`   recipient owner hash (Poseidon of the desk's key and its registered nullifier key) at byte ${hashAt}`);
verdict.push(deskAt >= 0 ? "default deposit: names the recipient's public key in plain (main -> desk is public)" : "default deposit: recipient key not found in plain");

/* ---------------------------------------------------------------------------------------------------------- */
console.log(`\n== 3. default rail transfers on mainnet: the last ${SCAN} pool transactions`);
const sigs = (await rpc<{ signature: string; err: unknown }[]>("getSignaturesForAddress", [POOL, { limit: Math.min(1000, SCAN * 4) }])).filter((s) => !s.err);
type Seen = { signature: string; circuit: string; spender: string[]; inlineTags: string[]; withdrawal: boolean };
const transfers: Seen[] = [];
const deposits: { signature: string; depositor: string; viewTags: string[] }[] = [];
let read = 0;
for (const s of sigs) {
  if (read >= SCAN) break;
  const t = await rpc<{ transaction: [string, string] } | null>("getTransaction", [s.signature, { encoding: "base64", maxSupportedTransactionVersion: 1, commitment: "confirmed" }]).catch(() => null);
  read++;
  if (!t) continue;
  const tx = getTransactionDecoder().decode(Buffer.from(t.transaction[0], "base64"));
  const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as CompiledMessage;
  const signers = message.staticAccounts.slice(0, message.header.numSignerAccounts);
  for (const ix of instructionsOf(message)) {
    if (ix.program !== POOL) continue;
    try {
      if (ix.data[0] === 16) {
        const d = decodeTransact(ix.data.subarray(1));
        const spender = new Set<string>();
        // Owner signers: every signer except the fee payer authorizes a spend of its own UTXOs.
        for (const signer of signers.slice(1)) spender.add(`${signer} (owner signer)`);
        if (d.eddsaOwner) spender.add(`${b58.decode(d.eddsaOwner)} (in-proof owner)`);
        if (d.anonymousDefaultOwner) spender.add(`${b58.decode(d.anonymousDefaultOwner)} (anonymous rail, default-ring owner tag)`);
        for (const index of d.accountTags) {
          const at = ix.accounts[index];
          if (at) spender.add(`${at} (change tagged by account ${index})`);
        }
        transfers.push({ signature: s.signature, circuit: d.circuit, spender: [...spender], inlineTags: d.inlineTags.map((k) => b58.decode(k)), withdrawal: d.withdrawal });
      } else if (ix.data[0] === 15) {
        deposits.push({ signature: s.signature, depositor: signers[0]!, viewTags: decodeDepositTags(ix.data.subarray(1)).map((k) => b58.decode(k)) });
      }
    } catch (e) {
      console.log(`   could not decode ${s.signature.slice(0, 12)}: ${(e as Error).message}`);
    }
  }
}
// Which plain keys belong to registered Rings users: their registry record exists at the PDA of that key.
const plainKeys = [...new Set([...transfers.flatMap((t) => t.inlineTags), ...deposits.flatMap((d) => d.viewTags)])];
const registered = new Set<string>();
for (let i = 0; i < plainKeys.length; i += 100) {
  const batch = plainKeys.slice(i, i + 100);
  const records = await Promise.all(batch.map((k) => getUserRecordAddress(address(k))));
  const found = await rpc<{ value: (object | null)[] }>("getMultipleAccounts", [records, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }]);
  found.value.forEach((v, j) => v && registered.add(batch[j]!));
}
const circuits = new Map<string, number>();
for (const t of transfers) circuits.set(t.circuit, (circuits.get(t.circuit) ?? 0) + 1);
const named = transfers.filter((t) => t.spender.length > 0).length;
const tagged = transfers.filter((t) => t.inlineTags.length > 0).length;
console.log(`   read ${read} transactions: ${transfers.length} transact, ${deposits.length} deposit`);
console.log(`   transact circuits: ${[...circuits].map(([k, v]) => `${k} x${v}`).join(", ") || "none"}`);
console.log(`   transacts that name the spender's public key: ${named} of ${transfers.length}`);
console.log(`   transacts with inline output owner tags: ${tagged} of ${transfers.length}; ${plainKeys.length} distinct plain keys, ${registered.size} of them registered Rings users`);
// A transfer that names its spender and, inline, a different owner shows a link between two wallets on its own.
const linking = transfers.filter((t) => t.spender.length > 0 && t.inlineTags.some((k) => !t.spender.some((sp) => sp.startsWith(k))));
console.log(`   transacts that name a spender and a different recipient, both in plain: ${linking.length} of ${transfers.length}`);
for (const t of [...linking, ...transfers.filter((t) => !linking.includes(t))].slice(0, 3)) {
  console.log(`   e.g. ${t.signature.slice(0, 16)}… ${t.circuit}${t.withdrawal ? " +withdrawal" : ""}`);
  for (const sp of t.spender) console.log(`        spender ${sp}`);
  for (const k of t.inlineTags) console.log(`        output owner tag ${k}${registered.has(k) ? " (registered)" : ""}`);
}
const anonymous = transfers.filter((t) => t.circuit.startsWith("anonymousRingEddsa")).length;
verdict.push(
  `default transfers: ${named}/${transfers.length} name the spender, ${tagged}/${transfers.length} name an output owner in plain, ${linking.length} link two wallets outright; ${anonymous} anonymous-rail transacts seen`,
);

/* ---------------------------------------------------------------------------------------------------------- */
console.log("\n== 4. the mainnet prover and the anonymous circuit (needs HELIUS_API_KEY)");
const key = process.env.HELIUS_API_KEY?.trim();
if (!key) {
  console.log("   HELIUS_API_KEY is not set: skipped. Set it in the environment and run again.");
  verdict.push("prover check: skipped (no HELIUS_API_KEY)");
} else {
  try {
    const { SprClient, SignedTeePolicy } = await import("@heliuslabs/spr/client");
    const base = `https://mainnet.helius-rpc.com/v1/spr?api-key=${key}`;
    const prover = new SprClient({ solanaRpcUrl: RPC, indexerUrl: base, proverUrl: base, proverTee: SignedTeePolicy.forNetwork("mainnet") });
    const report = (await prover.checkProverProvingKeys()) as unknown;
    const text = JSON.stringify(report, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    const ring = (text.match(/transfer_eddsa_ring_[0-9_]+/g) ?? []).length;
    console.log(`   prover answered; anonymous ring circuit keys mentioned: ${ring}`);
    verdict.push(`prover check: ${ring ? "anonymous ring circuit present" : "no anonymous ring circuit key reported"}`);
  } catch (e) {
    const code = (e as { code?: string }).code ?? "";
    console.log(`   prover check failed: ${code || (e as Error).message.replace(key, "***")}`);
    verdict.push(`prover check: failed (${code || "error"})`);
  }
}

console.log("\n== verdict");
for (const line of verdict) console.log(`   ${line}`);
process.exit(0);

/* ---------------------------------------------------------------------------------------------------------- */

type CompiledMessage = {
  version: number | "legacy";
  header: { numSignerAccounts: number };
  staticAccounts: string[];
  instructions?: { programAddressIndex: number; accountIndices?: number[]; data?: Uint8Array }[];
  instructionHeaders?: { programAccountIndex: number }[];
  instructionPayloads?: { instructionAccountIndices: number[]; instructionData: Uint8Array }[];
};

/** Program, accounts and data of every top-level instruction, for legacy, version 0 and version 1 messages. */
function instructionsOf(m: CompiledMessage): { program: string; accounts: string[]; data: Uint8Array }[] {
  const keys = m.staticAccounts;
  if (m.instructionHeaders && m.instructionPayloads) {
    return m.instructionHeaders.map((h, i) => ({
      program: keys[h.programAccountIndex] ?? "?",
      accounts: (m.instructionPayloads![i]?.instructionAccountIndices ?? []).map((a) => keys[a] ?? "?"),
      data: new Uint8Array(m.instructionPayloads![i]?.instructionData ?? []),
    }));
  }
  return (m.instructions ?? []).map((ix) => ({
    program: keys[ix.programAddressIndex] ?? "?",
    accounts: (ix.accountIndices ?? []).map((a) => keys[a] ?? "?"),
    data: new Uint8Array(ix.data ?? []),
  }));
}

/** A cursor over the SDK's little-endian wire format. */
function cursor(data: Uint8Array) {
  let at = 0;
  const take = (n: number) => {
    if (at + n > data.length) throw new Error("short data");
    const out = data.subarray(at, at + n);
    at += n;
    return out;
  };
  const u8 = () => take(1)[0]!;
  const u16 = () => {
    const b = take(2);
    return b[0]! | (b[1]! << 8);
  };
  return { take, u8, u16 };
}

/** The parts of a `transact` payload that can carry public keys (mirrors `writeTransactData` in the SDK). */
function decodeTransact(data: Uint8Array) {
  const r = cursor(data);
  r.take(8 + 33 + 16); // expiry, transaction viewing key, salt
  let withdrawal = false;
  for (let n = r.u8(), i = 0; i < n; i++) {
    const kind = r.u8();
    r.take(8);
    if (kind === 2 || kind === 3) r.u8();
    if (kind === 1 || kind === 3) withdrawal = true;
  }
  if (r.u8()) r.take(32); // data hash
  if (r.u8()) r.take(32); // ring data hash
  const inlineTags: Uint8Array[] = [];
  const accountTags: number[] = [];
  for (let n = r.u8(), i = 0; i < n; i++) {
    r.take(32); // UTXO hash
    if (r.u8() === 0) inlineTags.push(new Uint8Array(r.take(32)));
    else accountTags.push(r.u8());
    if (r.u8()) r.take(r.u16()); // encrypted output data
  }
  for (let n = r.u8(), i = 0; i < n; i++) {
    r.take(32);
    r.take(r.u16());
  }
  r.take(32); // private tx hash
  const kind = r.u16();
  r.take(3);
  const circuit = CIRCUITS[kind] ?? `circuit ${kind}`;
  let eddsaOwner: Uint8Array | undefined;
  let anonymousDefaultOwner: Uint8Array | undefined;
  if (kind === 7 || kind === 8) {
    r.take(64);
    eddsaOwner = new Uint8Array(r.take(32));
  } else if (kind === 3 || kind === 6) {
    r.take(64);
    const present = r.u8();
    const tag = r.take(32);
    if (present) anonymousDefaultOwner = new Uint8Array(tag);
  }
  return { circuit, inlineTags, accountTags: [...new Set(accountTags)], eddsaOwner, anonymousDefaultOwner, withdrawal };
}

/** The view tags of a `deposit` payload (mirrors `writeDepositData`). */
function decodeDepositTags(data: Uint8Array): Uint8Array[] {
  const r = cursor(data);
  for (let n = r.u8(), i = 0; i < n; i++) if (r.u8() === 1) r.u8();
  const tags: Uint8Array[] = [];
  for (let n = r.u8(), i = 0; i < n; i++) {
    r.u8();
    tags.push(new Uint8Array(r.take(32)));
    r.take(32 + 8);
    if (r.u8()) r.take(r.u16());
  }
  return tags;
}

