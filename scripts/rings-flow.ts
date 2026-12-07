/**
 * Runs the privacy desk's Rings flow as far as it goes without a Helius key, against mainnet. Nothing is sent.
 *
 *   node scripts/rings-flow.ts [--main <funded wallet>] [--usd 1] [--sol 0.02]
 *
 *  1. desk key: generation, passphrase lock, wallet-signature lock, wrong keys refused, export and import, backup
 *  2. the desk's Rings address from its seed
 *  3. shield: main wallet -> desk's private balance (USDC + SOL in one version 0 transaction), simulated
 *  4. return, first half: desk wallet -> its private balance (version 1, desk signs), simulated
 *  5. what needs the Helius key: the indexer and the prover
 *
 * --main defaults to a wallet from Jupiter's public prediction trade feed holding enough USDC and SOL, used only as
 * the fee payer of a simulation (no signature is needed to simulate).
 */
import { Keypair } from "@solana/web3.js";
import { address, generateKeyPair, getAddressFromPublicKey, getBase58Encoder, partiallySignTransaction, createKeyPairFromPrivateKeyBytes, signBytes, type Address } from "@solana/kit";
import { buildDepositTransaction } from "@heliuslabs/spr";

// The vault keeps the desk in localStorage; Node gets an in-memory one.
const mem = new Map<string, string>();
(globalThis as { window?: unknown }).window = { localStorage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) } };

const vault = await import("../src/lib/privacy/vault.ts");
const rings = await import("../src/lib/privacy/rings.ts");
const amount = await import("../src/lib/privacy/amount.ts");

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i]!.replace(/^--/, ""), process.argv[i + 1] ?? "");
const RPC = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (label: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
};
async function refuses(label: string, run: () => Promise<unknown>, code: string) {
  try {
    await run();
    check(label, false, "was accepted");
  } catch (e) {
    check(label, (e as { code?: string }).code === code, (e as { code?: string }).code);
  }
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const body = (await res.json()) as { result?: T; error?: { code: number; message: string } };
    if (body.error?.code === 429 && attempt < 5) {
      await pause(1_500 * (attempt + 1));
      continue;
    }
    if (body.error || body.result === undefined) throw new Error(`${method}: ${body.error?.message ?? res.status}`);
    return body.result;
  }
}

async function simulate(wire: Uint8Array) {
  const r = await rpc<{ value: { err: unknown; logs: string[] | null; unitsConsumed?: number } }>("simulateTransaction", [
    Buffer.from(wire).toString("base64"),
    { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" },
  ]);
  return r.value;
}

console.log("== 1. desk key at rest");
const passphrase = { kind: "passphrase" as const, passphrase: "correct horse battery staple" };
const made = await vault.createDesk(passphrase);
const stored = vault.readStored()!;
check("fresh desk stored, nothing secret in the record", !!stored && !JSON.stringify(stored).includes(Buffer.from(made.seed).toString("base64")), stored.address);
const reopened = await vault.openDesk(stored, passphrase);
check("passphrase opens it again, same key", reopened.keypair.publicKey.toBase58() === made.keypair.publicKey.toBase58() && Buffer.compare(Buffer.from(reopened.seed), Buffer.from(made.seed)) === 0);
await refuses("wrong passphrase refused", () => vault.openDesk(stored, { kind: "passphrase", passphrase: "wrong horse battery staple" }), "WRONG_KEY");
await refuses("tampered ciphertext refused", () => vault.openDesk({ ...stored, ciphertext: Buffer.from(Buffer.from(stored.ciphertext, "base64").map((b, i) => (i === 3 ? b ^ 1 : b))).toString("base64") }, passphrase), "WRONG_KEY");
await refuses("record moved to another address refused", () => vault.openDesk({ ...stored, address: Keypair.generate().publicKey.toBase58() }, passphrase), "WRONG_KEY");

// The main wallet lock: a wallet signs the Tinted unlock text; Ed25519 is deterministic, so it opens every time.
const mainKeys = await generateKeyPair();
const mainAddress = await getAddressFromPublicKey(mainKeys.publicKey);
let signed = 0;
const walletLock = { kind: "wallet" as const, owner: mainAddress, signMessage: async (m: Uint8Array) => (signed++, new Uint8Array(await signBytes(mainKeys.privateKey, m))) };
const byWallet = await vault.createDesk(walletLock);
const walletStored = vault.readStored()!;
const byWalletAgain = await vault.openDesk(walletStored, walletLock);
check("wallet-signature lock opens with the same wallet", byWalletAgain.keypair.publicKey.equals(byWallet.keypair.publicKey), `${signed} signatures`);
const otherKeys = await generateKeyPair();
const otherAddress = await getAddressFromPublicKey(otherKeys.publicKey);
await refuses("another wallet refused", () => vault.openDesk(walletStored, { kind: "wallet", owner: otherAddress, signMessage: async (m) => new Uint8Array(await signBytes(otherKeys.privateKey, m)) }), "OTHER_WALLET");
await refuses("a forged signature refused", () => vault.openDesk(walletStored, { kind: "wallet", owner: mainAddress, signMessage: async (m) => new Uint8Array(await signBytes(otherKeys.privateKey, m)) }), "SIGNATURE_MISMATCH");
console.log("      unlock text:", JSON.stringify(vault.unlockText(mainAddress)));

const secret = vault.secretText(made.seed);
const phantomFormat = Keypair.fromSecretKey(new Uint8Array(getBase58Encoder().encode(secret)));
check("exported secret is Phantom's 64-byte base58 format", phantomFormat.publicKey.toBase58() === made.keypair.publicKey.toBase58());
const imported = await vault.importDesk(secret, passphrase);
check("import of that secret gives the same desk", imported.stored.address === made.stored.address);
const backup = vault.parseBackup(vault.backupText(imported.stored));
check("backup file round trip", backup.ciphertext === imported.stored.ciphertext && (await vault.openDesk(backup, passphrase)).stored.address === made.stored.address);

console.log("\n== 2. the desk's Rings address");
const identity = await rings.deskIdentity(made.seed);
const ringAddress = Buffer.from(identity.shieldedAddress().toBytes()).toString("base64");
check("stored Rings address matches the seed's", ringAddress === made.stored.shielded, `${identity.shieldedAddress().toBytes().length} bytes`);
const signerAddress = identity.toSolanaSigner().address;
check("the Rings identity's Solana key is the desk wallet", signerAddress === made.stored.address);

console.log("\n== 3. shield: main wallet -> desk's private balance");
const usd = amount.toUnits(args.get("usd") ?? "1", 6)!;
const sol = amount.toUnits(args.get("sol") ?? "0.02", 9)!;
let main = args.get("main") ?? "";
if (!main) {
  const trades = (await fetch("https://api.jup.ag/prediction/v1/trades").then((r) => r.json())) as { data: { ownerPubkey: string }[] };
  for (const candidate of [...new Set(trades.data.map((t) => t.ownerPubkey))].slice(0, 12)) {
    const tokens = await rpc<{ value: { account: { data: { parsed: { info: { tokenAmount: { amount: string } } } } } }[] }>("getTokenAccountsByOwner", [candidate, { mint: rings.USDC }, { encoding: "jsonParsed" }]);
    const held = tokens.value.reduce((s, a) => s + BigInt(a.account.data.parsed.info.tokenAmount.amount), 0n);
    const lamports = BigInt((await rpc<{ value: number }>("getBalance", [candidate])).value);
    if (held >= usd && lamports >= sol + 10_000_000n) {
      main = candidate;
      break;
    }
  }
}
if (!main) throw new Error("no funded wallet found; pass --main");
console.log(`      main wallet for the simulation: ${main}`);
const c = await rings.makeClient({ solanaRpcUrl: RPC });
const recipient = await rings.shieldedAddressFrom(vault.shieldedBytes(made.stored));
const payer = address(main) as Address;
const legs = [
  { mint: rings.USDC, units: usd },
  { mint: rings.SOL, units: sol },
];
const instructions = await rings.depositInstructions(c, payer, recipient, legs);
const wire = await rings.legacyWire(c, payer, instructions, rings.DEPOSIT_UNITS * legs.length, { price: 100_000, lookup: null });
const shape = rings.programsOf(wire);
check("shield is one version 0 transaction a browser wallet can sign", shape.version === 0 && wire.length <= rings.WIRE_LIMIT, `${wire.length} of ${rings.WIRE_LIMIT} bytes, version ${shape.version}`);
check("only the main wallet signs it", shape.signers.length === 1 && shape.signers[0] === main, `programs ${[...new Set(shape.programs)].join(", ")}`);
// A finding, not a goal: Rings tags a deposit with the recipient's public key in plain, so the chain shows which
// wallet funded which desk. Amounts inside the ring are encrypted; who deposits to whom is not.
const tagAt = Buffer.from(wire).indexOf(Buffer.from(getBase58Encoder().encode(made.stored.address)));
console.log(`      NOTE  the desk's public key is in the deposit's instruction data in plain (byte ${tagAt}): Rings does not hide the recipient of a deposit`);
const sim = await simulate(wire);
check("SIMULATION shield (USDC + SOL into the desk's private balance)", !sim.err, sim.err ? JSON.stringify(sim.err) : `${sim.unitsConsumed} compute units`);
for (const line of (sim.logs ?? []).filter((l) => /invoke \[1\]|failed|rror/.test(l))) console.log("     ", line);

console.log("\n== 4. return, first half: desk wallet -> its private balance (version 1, desk signs)");
// The desk would pay this itself. A fresh desk holds nothing, so a funded wallet stands in as the depositor for the
// simulation, and the real desk key signs a copy addressed from itself to show the signing path.
const asDesk = await buildDepositTransaction({ client: c, feePayer: payer, recipient: identity.shieldedAddress(), asset: address(rings.USDC), ...(await rings.holding(c, payer, rings.USDC, usd)), amount: usd });
const asDeskWire = rings.wireOf(asDesk);
const sim2 = await simulate(asDeskWire);
check("SIMULATION desk-style version 1 deposit into its own private balance", !sim2.err, sim2.err ? JSON.stringify(sim2.err) : `${asDeskWire.length} bytes, version ${rings.programsOf(asDeskWire).version}, ${sim2.unitsConsumed} compute units`);
const fromDesk = await buildDepositTransaction({ client: c, feePayer: address(made.stored.address), recipient: identity.shieldedAddress(), amount: 1_000_000n });
const deskKey = await createKeyPairFromPrivateKeyBytes(made.seed);
const signedByDesk = await partiallySignTransaction([deskKey], fromDesk);
const deskSig = signedByDesk.signatures[made.stored.address as Address];
check("the desk key signs a version 1 Rings transaction", !!deskSig && deskSig.some((b) => b !== 0));
const sim3 = await simulate(rings.wireOf(signedByDesk));
check("an unfunded desk is refused by the chain (why it needs a SOL float)", !!sim3.err, JSON.stringify(sim3.err));

console.log("\n== 5. what needs the Helius key");
const health = await fetch("https://mainnet.helius-rpc.com/v1/spr/health").then((r) => r.status).catch(() => 0);
console.log(`      Rings indexer/prover without a key: HTTP ${health}. Withdrawals (desk -> desk wallet, ring -> main), private`);
console.log("      balances and syncing need HELIUS_API_KEY on the server; shielding (step 3) does not.");
if (process.env.HELIUS_API_KEY) console.log("      HELIUS_API_KEY is set in this shell: run the app and use the desk to test withdrawals.");

console.log(`\n${failures ? `${failures} check(s) failed` : "all checks passed"}. Nothing was signed by the main wallet or sent.`);
process.exit(failures ? 1 : 0);
