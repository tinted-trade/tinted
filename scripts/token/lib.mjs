/**
 * Shared by the $TINTED scripts in this folder: flags, the wallets file, the chain connection, the borrowed
 * modules, sending, and the JSON files every run is written to.
 *
 * Modules. The Meteora SDKs are not dependencies of the site. The scripts load them, with web3.js and spl-token,
 * from the folder given by --modules <path> or TINTED_TOKEN_MODULES: any project folder whose node_modules holds
 * @meteora-ag/dynamic-bonding-curve-sdk, @meteora-ag/cp-amm-sdk, @solana/web3.js, @solana/spl-token and bn.js.
 * Unset, they look in this project.
 *
 * Wallets. Read from the file given by --env-file <path> (default ~/.config/solana/tinted-wallets.env), one
 * NAME=value a line, or from the environment. Only the names a script asks for are read, and a secret only when
 * the script is about to sign. Nothing here writes a key anywhere or prints one.
 *
 * RPC. --rpc <url>, else SOLANA_RPC_URL, else the public mainnet endpoint. Only its host is ever printed.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, "../..");
/** What the site reads: the launch record and the buyback log. Committed, so a deploy shows them. */
export const LAUNCH_RECORD = join(ROOT, "src/data/token.json");
export const BUYBACK_LOG = join(ROOT, "src/data/token-buybacks.json");
/** Every run of every script, dry runs included. Local only. */
export const RUN_LOG_DIR = join(HERE, "log");

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const TOKEN = { name: "Tinted", symbol: "TINTED", decimals: 6, uri: "https://tinted.trade/token/tinted.json" };

const argv = process.argv.slice(2);
export const flag = (name) => argv.includes(`--${name}`);
export const option = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
};
export const ARGS = argv;

const RPC = option("rpc") ?? process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
export const RPC_HOST = (() => {
  try {
    return new URL(RPC).host;
  } catch {
    return "the RPC";
  }
})();
/** An error as text, with the RPC address (which may hold a key) taken out. */
export function clean(e) {
  const text = e instanceof Error ? e.message : String(e);
  return text.split(RPC).join(RPC_HOST);
}
export function stop(text) {
  console.error(text);
  process.exit(1);
}

/** require() rooted in the folder that holds the Meteora SDKs. */
export function modules() {
  const root = option("modules") ?? process.env.TINTED_TOKEN_MODULES ?? ROOT;
  const req = createRequire(join(resolve(root), "package.json"));
  try {
    req.resolve("@meteora-ag/dynamic-bonding-curve-sdk");
  } catch {
    stop(
      "The Meteora SDK was not found. Pass --modules <folder> or set TINTED_TOKEN_MODULES to a project folder whose\n" +
        "node_modules holds @meteora-ag/dynamic-bonding-curve-sdk and @meteora-ag/cp-amm-sdk.",
    );
  }
  return req;
}

const ENV_PATH = option("env-file") ?? option("env") ?? join(homedir(), ".config/solana/tinted-wallets.env");
let envLines = null;
/** One variable from the environment or the wallets file. Never printed by this file. */
export function readVar(name) {
  if (process.env[name]) return process.env[name].trim();
  if (envLines === null) {
    try {
      envLines = readFileSync(ENV_PATH, "utf8").split("\n");
    } catch {
      envLines = [];
    }
  }
  const line = envLines.find((l) => l.startsWith(`${name}=`));
  if (!line) return null;
  const value = line.slice(name.length + 1).trim().replace(/^["']|["']$/g, "");
  return value || null;
}
export const envPathLabel = () => ENV_PATH.replace(homedir(), "~");

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function fromBase58(text) {
  let n = 0n;
  for (const c of text) {
    const v = B58.indexOf(c);
    if (v < 0) throw new Error("not base58");
    n = n * 58n + BigInt(v);
  }
  const bytes = [];
  for (; n > 0n; n >>= 8n) bytes.unshift(Number(n & 0xffn));
  for (const c of text) {
    if (c !== "1") break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}
/** Base58 text of bytes: a transaction's signature, known once it is signed and before it is sent. */
export function toBase58(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) + BigInt(b);
  let text = "";
  for (; n > 0n; n /= 58n) text = B58[Number(n % 58n)] + text;
  for (const b of bytes) {
    if (b !== 0) break;
    text = `1${text}`;
  }
  return text;
}

/** The public address of TINTED_<name>, or null. */
export function addressOf(name, PublicKey) {
  const text = readVar(`TINTED_${name}_ADDRESS`);
  if (!text) return null;
  try {
    return new PublicKey(text);
  } catch {
    stop(`TINTED_${name}_ADDRESS is not a Solana address.`);
  }
}

/**
 * The keypair of TINTED_<name>, from TINTED_<name>_SECRET: base58, or the JSON byte array solana-keygen writes.
 * Checked against TINTED_<name>_ADDRESS when that is set. Called only by a run that signs.
 */
export function signerOf(name, Keypair) {
  const secret = readVar(`TINTED_${name}_SECRET`);
  if (!secret) return null;
  let pair;
  try {
    pair = Keypair.fromSecretKey(secret.startsWith("[") ? Uint8Array.from(JSON.parse(secret)) : fromBase58(secret));
  } catch {
    stop(`TINTED_${name}_SECRET in ${envPathLabel()} is not a secret key.`);
  }
  const address = readVar(`TINTED_${name}_ADDRESS`);
  if (address && pair.publicKey.toBase58() !== address) stop(`TINTED_${name}_SECRET does not give TINTED_${name}_ADDRESS.`);
  return pair;
}

export function readJson(path, fallback) {
  try {
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback;
  } catch {
    return fallback;
  }
}
export function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}
/** Adds one run to scripts/token/log/<name>.json. */
export function logRun(name, entry) {
  const path = join(RUN_LOG_DIR, `${name}.json`);
  const runs = readJson(path, []);
  runs.push({ at: new Date().toISOString(), rpc: RPC_HOST, ...entry });
  writeJson(path, runs);
  return path.replace(`${ROOT}/`, "");
}

/** Lines printed and kept for the run log. `ok` true, false or null (a note). */
export function reporter() {
  const lines = [];
  return {
    lines,
    ok(text, detail) {
      lines.push({ ok: true, text, ...(detail ? { detail } : {}) });
      console.log(`ok   ${text}`);
    },
    fail(text, detail) {
      lines.push({ ok: false, text, ...(detail ? { detail } : {}) });
      console.log(`FAIL ${text}${detail ? `: ${detail}` : ""}`);
    },
    note(text) {
      lines.push({ ok: null, text });
      console.log(`     ${text}`);
    },
    check(passed, text, detail) {
      if (passed) this.ok(text);
      else this.fail(text, detail);
      return passed;
    },
  };
}

export function connect(Connection) {
  return new Connection(RPC, "confirmed");
}

/** Runs a transaction against the chain unsigned. Reads back the listed accounts as they would be after it. */
export async function simulate(connection, tx, addresses = []) {
  const { value } = await connection.simulateTransaction(tx, {
    sigVerify: false,
    replaceRecentBlockhash: true,
    accounts: { encoding: "base64", addresses: addresses.map((a) => a.toBase58()) },
  });
  return {
    ok: !value.err,
    error: value.err ? `${JSON.stringify(value.err)} ${(value.logs ?? []).slice(-4).join(" | ")}` : null,
    units: value.unitsConsumed ?? null,
    accounts: value.accounts ?? [],
  };
}

/** Signs, sends, and sends again every two seconds until it is confirmed or its blockhash has expired. */
export async function sendAndConfirm(connection, { tx, lastValidBlockHeight }, signers) {
  tx.sign(signers);
  const raw = tx.serialize();
  const signature = await connection.sendRawTransaction(raw, { maxRetries: 0, skipPreflight: false });
  for (;;) {
    const { value } = await connection.getSignatureStatuses([signature]);
    const status = value[0];
    if (status?.err) throw new Error(`the transaction failed on chain: ${JSON.stringify(status.err)} (${signature})`);
    if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) return signature;
    if ((await connection.getBlockHeight("confirmed")) > lastValidBlockHeight) {
      throw new Error(`the transaction expired before it landed: ${signature}. Nothing changed; run the same command again.`);
    }
    await new Promise((r) => setTimeout(r, 2000));
    await connection.sendRawTransaction(raw, { maxRetries: 0, skipPreflight: true }).catch(() => {});
  }
}

export const solText = (lamports, digits = 4) => (Number(lamports) / 1e9).toFixed(digits);
export const tokenText = (units, decimals = TOKEN.decimals) =>
  (Number(units) / 10 ** decimals).toLocaleString("en-US", { maximumFractionDigits: decimals });
