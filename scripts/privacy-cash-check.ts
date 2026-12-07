/**
 * Runs the Privacy Cash desk flow against mainnet as far as it goes without real funds. Nothing is signed or sent.
 *
 *   node --experimental-strip-types scripts/privacy-cash-check.ts [--main <funded wallet>] [--usd 10] [--sol 0.03] [--scan 20000]
 *
 *  1. the relayer's terms: fees, minimums, pool sizes; the program, its lookup table and deposit limits on chain
 *  2. withdrawal quotes for a few amounts
 *  3. the desk's account: derived from the desk key the way a wallet on privacycash.org derives it, deterministic,
 *     notes open only with the right key
 *  4. a private balance scan of the latest notes in the USDC pool, timed
 *  5. shield USDC: main wallet -> desk's private balance. Real proof, real transaction, simulated on mainnet
 *  6. shield SOL the same way
 *  7. withdraw: quotes, and the SDK path with an empty private balance, which must stop before the relayer
 *
 * --main defaults to a wallet from Jupiter's public prediction trade feed holding enough USDC and SOL, used only as
 * the payer of a simulation (no signature is needed to simulate).
 */
import path from "node:path";
import { registerHooks } from "node:module";
import { Connection, Keypair, PublicKey, type VersionedTransaction } from "@solana/web3.js";
import nacl from "tweetnacl";
import { EncryptionService } from "privacycash/utils";

// The app's modules import each other without extensions, as the bundler allows. Node needs the ".ts".
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (e) {
      if (specifier.startsWith(".") && !specifier.endsWith(".ts")) return next(`${specifier}.ts`, context);
      throw e;
    }
  },
});

const cash = await import("../src/lib/privacy/cash/core.ts");

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i]!.replace(/^--/, ""), process.argv[i + 1] ?? "");
const RPC = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const connection = new Connection(RPC, "confirmed");
const CIRCUIT = path.join(process.cwd(), "node_modules/privacycash/circuit2/transaction2");

let failures = 0;
const check = (label: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
};
const show = (units: bigint, decimals: number) => (Number(units) / 10 ** decimals).toFixed(decimals === 6 ? 6 : 9).replace(/0+$/, "").replace(/\.$/, "");
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/* ---------------------------------------------------------------------------------------------------------- */
console.log("== 1. the relayer's terms and the program on chain");
const terms = await cash.readTerms(connection);
console.log(`      withdraw fee: ${(terms.withdrawRate * 100).toFixed(2)}% + ${terms.withdrawFlat.usdc.toFixed(4)} USDC or ${terms.withdrawFlat.sol} SOL; deposit fee rate ${terms.depositRate}`);
console.log(`      minimum withdrawal: ${terms.minimumWithdrawal.usdc} USDC, ${terms.minimumWithdrawal.sol} SOL`);
console.log(`      notes in the pools: USDC ${terms.poolNotes.usdc}, SOL ${terms.poolNotes.sol}`);
console.log(`      largest single deposit: USDC ${terms.depositLimit.usdc ?? "unread"}, SOL ${terms.depositLimit.sol ?? "unread"}`);
check("relayer fee schedule read", terms.withdrawRate > 0 && terms.withdrawRate < 0.05);
const program = await connection.getAccountInfo(new PublicKey(cash.PROGRAM_ID));
check("program is deployed and executable", !!program?.executable);
const alt = await connection.getAddressLookupTable(new PublicKey("HEN49U2ySJ85Vc78qprSW9y6mFDhs1NczRxyppNHjofe"));
check("the SDK's lookup table exists", !!alt.value, `${alt.value?.state.addresses.length ?? 0} addresses`);

/* ---------------------------------------------------------------------------------------------------------- */
console.log("\n== 2. withdrawal quotes");
for (const [token, amount] of [["usdc", 2_000_000n], ["usdc", 10_000_000n], ["usdc", 100_000_000n], ["sol", 30_000_000n], ["sol", 1_000_000_000n]] as const) {
  const q = cash.quoteWithdrawal(terms, token, amount);
  const d = cash.DECIMALS[token];
  console.log(`      ${show(amount, d)} ${token.toUpperCase()} out: fee ${show(q.fee, d)}, arrives ${show(q.net, d)}${q.ok ? "" : `  (under the minimum; at least ${show(q.minimumGross, d)} must leave)`}`);
}
const ten = cash.quoteWithdrawal(terms, "usdc", 10_000_000n);
check("fee = 10 x rate + flat", ten.fee === BigInt(Math.floor(10_000_000 * terms.withdrawRate + 1_000_000 * terms.withdrawFlat.usdc)));
check("2 USDC out is refused (arrives under the minimum)", !cash.quoteWithdrawal(terms, "usdc", 2_000_000n).ok);
const edge = cash.quoteWithdrawal(terms, "usdc", ten.minimumGross);
check("the quoted minimum is enough", edge.ok && !cash.quoteWithdrawal(terms, "usdc", ten.minimumGross - 1n).ok, `${show(ten.minimumGross, 6)} USDC`);

/* ---------------------------------------------------------------------------------------------------------- */
console.log("\n== 3. the desk's account");
const desk = Keypair.generate();
const account = cash.accountOf(desk);
const again = cash.accountOf(Keypair.fromSecretKey(desk.secretKey));
check("same desk key, same note key", account.keys.getUtxoPrivateKeyV2() === again.keys.getUtxoPrivateKeyV2());
const asWallet = new EncryptionService();
asWallet.deriveEncryptionKeyFromSignature(nacl.sign.detached(new TextEncoder().encode("Privacy Money account sign in"), desk.secretKey));
check("a wallet holding the desk key opens the same balance on privacycash.org", asWallet.getUtxoPrivateKeyV2() === account.keys.getUtxoPrivateKeyV2());
const sealed = account.keys.encrypt("100|12345|7|" + cash.USDC);
check("a note opens with the desk's key", account.keys.decrypt(sealed).toString() === "100|12345|7|" + cash.USDC);
const other = cash.accountOf(Keypair.generate());
let opened = true;
try {
  other.keys.decrypt(sealed);
} catch {
  opened = false;
}
check("and not with another key", !opened);

/* ---------------------------------------------------------------------------------------------------------- */
console.log("\n== 4. private balance scan");
const back = Number(args.get("scan") ?? "20000");
const storage = cash.memoryStorage();
await cash.primeScan(storage, desk.publicKey, "usdc", back);
let started = Date.now();
const notes = await cash.privateNotes({ connection, account, token: "usdc", storage });
console.log(`      read and tried ${back} USDC notes in ${secs(Date.now() - started)}; this desk owns ${notes.notes.length}`);
check("a fresh desk has an empty private balance", notes.total === 0n);
// Later deposits start where this scan stopped, as in the browser.
await cash.primeScan(storage, desk.publicKey, "sol", 0);

/* ---------------------------------------------------------------------------------------------------------- */
const usd = BigInt(Math.round(Number(args.get("usd") ?? "10") * 1e6));
const sol = BigInt(Math.round(Number(args.get("sol") ?? "0.03") * 1e9));
let main = args.get("main") ?? "";
if (!main) {
  const trades = (await fetch("https://api.jup.ag/prediction/v1/trades").then((r) => r.json())) as { data: { ownerPubkey: string }[] };
  for (const candidate of [...new Set(trades.data.map((t) => t.ownerPubkey))].slice(0, 20)) {
    const owner = new PublicKey(candidate);
    if (!PublicKey.isOnCurve(owner.toBytes())) continue;
    const tokens = await connection.getParsedTokenAccountsByOwner(owner, { mint: new PublicKey(cash.USDC) });
    const held = tokens.value.reduce((s, a) => s + BigInt((a.account.data as { parsed: { info: { tokenAmount: { amount: string } } } }).parsed.info.tokenAmount.amount), 0n);
    const lamports = BigInt(await connection.getBalance(owner));
    if (held >= usd && lamports >= sol + 20_000_000n) {
      main = candidate;
      break;
    }
  }
}
if (!main) throw new Error("no funded wallet found; pass --main");
const payer = new PublicKey(main);
console.log(`\n      main wallet for the simulations: ${main}`);

class Stop extends Error {
  readonly tx: VersionedTransaction;
  constructor(tx: VersionedTransaction) {
    super("stopped before signing");
    this.tx = tx;
  }
}

async function shieldDry(token: "usdc" | "sol", units: bigint) {
  console.log(`\n== ${token === "usdc" ? 5 : 6}. shield ${show(units, cash.DECIMALS[token])} ${token.toUpperCase()}: main wallet -> desk's private balance`);
  const at: Partial<Record<string, number>> = {};
  const t0 = Date.now();
  let captured: VersionedTransaction | null = null;
  try {
    await cash.depositInto({
      connection,
      account,
      payer,
      token,
      units,
      storage,
      circuit: CIRCUIT,
      onStage: (stage) => (at[stage] ??= Date.now()),
      sign: async (tx) => {
        captured = tx;
        throw new Stop(tx);
      },
    });
    check("stopped before the relayer", false, "the deposit went through, which must not happen");
    return;
  } catch (e) {
    const stopped = e instanceof Stop || (e as { message?: string }).message === "stopped before signing";
    if (!stopped || !captured) {
      check("deposit built", false, (e as Error).message);
      return;
    }
  }
  const tx = captured as VersionedTransaction;
  const proveMs = (at.sign ?? Date.now()) - (at.prove ?? t0);
  console.log(`      scan ${secs((at.prove ?? t0) - (at.scan ?? t0))}, proof ${secs(proveMs)} (Node, multi-threaded)`);
  const wire = tx.serialize();
  const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
  const signers = keys.slice(0, tx.message.header.numRequiredSignatures);
  check("built, proven and stopped before anything was signed or sent", true);
  check("fits in one transaction", wire.length <= 1232, `${wire.length} bytes`);
  check("only the main wallet signs and pays", signers.length === 1 && signers[0] === main);
  check("calls the Privacy Cash program", keys.includes(cash.PROGRAM_ID) || tx.message.compiledInstructions.some((ix) => keys[ix.programIdIndex] === cash.PROGRAM_ID));
  check("the desk's address is not in it", !keys.includes(desk.publicKey.toBase58()) && !Buffer.from(wire).includes(Buffer.from(desk.publicKey.toBytes())));
  const sim = await cash.simulate(connection, tx);
  const tail = sim.logs.filter((l) => /Program 9fhQ|Error|error|failed/.test(l)).slice(-4);
  check("mainnet simulation accepts it (proof verified on chain)", !sim.err, sim.err ? `${JSON.stringify(sim.err)} ${tail.join(" | ")}` : `${sim.units} compute units`);
}

await shieldDry("usdc", usd);
await shieldDry("sol", sol);

/* ---------------------------------------------------------------------------------------------------------- */
console.log("\n== 7. withdraw: private balance -> desk wallet, through the relayer");
const outQuote = cash.quoteWithdrawal(terms, "usdc", usd);
console.log(`      ${show(usd, 6)} USDC out of the private balance: relayer fee ${show(outQuote.fee, 6)}, the desk receives ${show(outQuote.net, 6)}. The relayer signs and pays the network fee, so the desk needs no SOL.`);
console.log("      The withdrawal proof uses the same circuit as the deposit proofs above, so it takes as long.");
try {
  await cash.withdrawTo({ connection, account, token: "usdc", gross: usd, recipient: desk.publicKey, storage, circuit: CIRCUIT });
  check("an empty private balance stops before the relayer", false, "it was accepted");
} catch (e) {
  const code = (e as { code?: string }).code;
  check("an empty private balance stops before the relayer", code === "NO_PRIVATE_BALANCE", code);
}

console.log(`\n${failures ? `${failures} check(s) failed` : "all checks passed"}. Nothing was signed or sent.`);
process.exit(failures ? 1 : 0);
