/**
 * Privacy Rings building blocks that run the same in the browser and in Node: transaction assembly, the desk's ring
 * identity, and readable errors. Nothing here signs with the main wallet or sends; ./engine does that.
 *
 * Runtime imports are packages only, so scripts can load this file directly. The Rings SDK itself (megabytes, with its
 * hasher) loads on first use, so the error helpers below can sit in any page's first scripts.
 */
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  decompileTransactionMessage,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Base64EncodedWireTransaction,
  type Instruction,
  type Transaction,
} from "@solana/kit";
import type { Bytes32, createSprClient, LocalKeys, ShieldedAddress, ShieldedKeypair, SprClientConfig } from "@heliuslabs/spr";

const spr = () => import("@heliuslabs/spr");

export const SOL = "11111111111111111111111111111111";
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const RINGS_PROGRAM = "ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW";
export const RINGS_REGISTRY = "regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ";

/** The largest legacy or version 0 transaction. Browser wallets sign these, not version 1. */
export const WIRE_LIMIT = 1232;

export type Client = Awaited<ReturnType<typeof createSprClient>>;

export async function makeClient(config: SprClientConfig): Promise<Client> {
  return (await spr()).createSprClient(config);
}

/** The desk's ring identity: the same seed gives its Solana key and its private balance's keys. */
export async function deskIdentity(seed: Uint8Array): Promise<ShieldedKeypair> {
  const { initializePoseidon, ShieldedKeypair, SigningKey } = await spr();
  await initializePoseidon();
  return ShieldedKeypair.fromKeypair(SigningKey.fromEd25519Bytes(seed.slice() as Bytes32));
}

export async function deskKeys(identity: ShieldedKeypair, c: Client): Promise<LocalKeys> {
  return (await spr()).LocalKeys.fromKeypair(identity, c.proofService);
}

export async function shieldedAddressFrom(bytes: Uint8Array): Promise<ShieldedAddress> {
  const { initializePoseidon, ShieldedAddress } = await spr();
  await initializePoseidon();
  return ShieldedAddress.fromBytes(bytes);
}

/** An error with a sentence a person can act on. `signature` is set once something was broadcast. */
export class PrivacyError extends Error {
  readonly code?: string;
  readonly signature?: string;
  constructor(message: string, code?: string, signature?: string) {
    super(message);
    this.name = "PrivacyError";
    this.code = code;
    this.signature = signature;
  }
}

export const parts = (tx: Transaction) => decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(tx.messageBytes));

/** The programs a wire transaction calls, for any message version. */
export function programsOf(wire: Uint8Array): { feePayer: string; programs: string[]; version: number | "legacy"; signers: string[] } {
  const tx = getTransactionDecoder().decode(wire);
  const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as {
    version: number | "legacy";
    staticAccounts: string[];
    instructions?: { programAddressIndex: number }[];
    instructionHeaders?: { programAccountIndex: number }[];
  };
  const keys = message.staticAccounts;
  const indexes = message.instructionHeaders ? message.instructionHeaders.map((h) => h.programAccountIndex) : (message.instructions ?? []).map((i) => i.programAddressIndex);
  return { feePayer: keys[0]!, programs: indexes.map((i) => keys[i] ?? "?"), version: message.version, signers: Object.keys(tx.signatures) };
}

export function base64(bytes: Uint8Array): Base64EncodedWireTransaction {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text) as Base64EncodedWireTransaction;
}

export const unbase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export const wireOf = (tx: Transaction) => new Uint8Array(getTransactionEncoder().encode(tx));

const COMPUTE_BUDGET = address("ComputeBudget111111111111111111111111111111");
const ASSOCIATED = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const TOKEN_2022 = address("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");

function computeLimit(units: number): Instruction {
  return { programAddress: COMPUTE_BUDGET, accounts: [], data: new Uint8Array([2, units & 255, (units >> 8) & 255, (units >> 16) & 255, (units >> 24) & 255]) };
}

/** The bid for inclusion, in micro-lamports per compute unit. */
function computePrice(microLamports: number): Instruction {
  const data = new Uint8Array(9);
  data[0] = 3;
  new DataView(data.buffer).setBigUint64(1, BigInt(Math.max(0, Math.round(microLamports))), true);
  return { programAddress: COMPUTE_BUDGET, accounts: [], data };
}

/** The token account an instruction opens, when opening one is what it does. */
export function opened(ix: Instruction): Address | undefined {
  if (ix.programAddress !== ASSOCIATED || (ix.data?.length ?? 0) > 1 || (ix.data?.[0] ?? 0) > 1) return undefined;
  return ix.accounts?.[1]?.address;
}

/** A lookup table: accounts a transaction can name by one byte each. */
export type Lookup = { [table: Address]: Address[] };
export type Terms = { price: number; lookup: Lookup | null };

export function lookupOf(table: unknown): Lookup | null {
  const { address: at, addresses } = (table ?? {}) as { address?: unknown; addresses?: unknown };
  if (typeof at !== "string" || !Array.isArray(addresses) || !addresses.length || addresses.length > 256) return null;
  try {
    return { [address(at)]: addresses.map((a) => address(String(a))) };
  } catch {
    return null;
  }
}

/**
 * The instructions without the openings of token accounts that are already there. An account that cannot be read
 * counts as missing, so its opening stays in.
 */
export async function lean(c: Client, instructions: readonly Instruction[]): Promise<Instruction[]> {
  const asked = [...new Set(instructions.map(opened).filter((at): at is Address => !!at))];
  if (!asked.length) return [...instructions];
  const found = await c.solanaRpc
    .getMultipleAccounts(asked, { commitment: "confirmed", encoding: "base64", dataSlice: { offset: 0, length: 0 } })
    .send()
    .then((answer) => answer.value)
    .catch(() => []);
  const there = new Set(asked.filter((_, i) => !!found[i]));
  return instructions.filter((ix) => !there.has(opened(ix) as Address));
}

/**
 * Instructions as the version 0 bytes a browser wallet signs: on a fresh blockhash, with a compute limit and a bid,
 * and through the lookup table when there is one. The SDK builds version 1, which wallets do not sign yet.
 */
export async function legacyWire(c: Client, payer: Address, instructions: Instruction[], limit: number, terms: Terms): Promise<Uint8Array> {
  const { value: recent } = await c.solanaRpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const compiled = compileTransaction(
    pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(payer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(recent, m),
      (m) => appendTransactionMessageInstructions([computeLimit(limit), computePrice(terms.price), ...instructions], m),
      (m) => (terms.lookup ? compressTransactionMessageUsingAddressLookupTables(m, terms.lookup) : m),
    ),
  );
  return wireOf(compiled);
}

/** An SDK transaction rebuilt as version 0 for a browser wallet. `extra` goes last. */
export async function asLegacy(c: Client, tx: Transaction, terms: Terms, extra: Instruction[] = [], units?: number): Promise<Uint8Array> {
  const message = parts(tx);
  const limit = units ?? (message as { config?: { computeUnitLimit?: number } }).config?.computeUnitLimit ?? 450_000;
  return legacyWire(c, message.feePayer.address, await lean(c, [...message.instructions, ...extra]), limit, terms);
}

const mints = new Map<string, Promise<boolean>>();

/** Whether a mint belongs to Token-2022. Read once per mint. */
function isToken2022(c: Client, mint: string): Promise<boolean> {
  let read = mints.get(mint);
  if (!read) {
    read = c.solanaRpc
      .getAccountInfo(address(mint), { encoding: "base64", dataSlice: { offset: 0, length: 0 } })
      .send()
      .then((found) => found.value?.owner === TOKEN_2022);
    read.catch(() => mints.delete(mint));
    mints.set(mint, read);
  }
  return read;
}

/** A token as a deposit or a withdrawal needs it: with the token program that owns its mint. */
export async function settled(c: Client, mint: string): Promise<{ asset?: Address; splTokenProgram?: Address }> {
  if (mint === SOL) return {};
  const at = address(mint);
  return (await isToken2022(c, mint)) ? { asset: at, splTokenProgram: TOKEN_2022 } : { asset: at };
}

/**
 * The token account a deposit takes from: the one the owner holds the most in. Left to the SDK (the associated
 * account) when the accounts cannot be read.
 */
export async function holding(c: Client, owner: Address, mint: string, units: bigint): Promise<{ splTokenAccount?: Address }> {
  if (mint === SOL) return {};
  const found = await c.solanaRpc
    .getTokenAccountsByOwner(owner, { mint: address(mint) }, { encoding: "jsonParsed", commitment: "confirmed" })
    .send()
    .catch(() => null);
  // Unreadable: the SDK falls back to the associated account, and the dry run says whether it holds enough.
  if (!found) return {};
  const accounts = found.value
    .map(({ pubkey, account }) => ({ at: pubkey, units: BigInt(account.data.parsed.info.tokenAmount.amount), shown: account.data.parsed.info.tokenAmount.uiAmountString }))
    .sort((a, b) => (a.units > b.units ? -1 : a.units < b.units ? 1 : 0));
  const most = accounts[0];
  if (!most) throw new PrivacyError("This wallet holds none of this token.", "NO_TOKEN_ACCOUNT");
  if (most.units < units) {
    const total = accounts.reduce((sum, a) => sum + a.units, 0n);
    throw total >= units
      ? new PrivacyError(`This balance sits in more than one token account. The most you can move at once is ${most.shown}.`, "SPLIT_BALANCE")
      : new PrivacyError("Not enough of this token in the wallet for this amount.", "INSUFFICIENT_TOKEN");
  }
  return { splTokenAccount: most.at };
}

/** The deposit instructions for one or more legs into a ring address, paid by `payer`, each as the SDK builds it. */
export async function depositInstructions(c: Client, payer: Address, recipient: ShieldedAddress, legs: { mint: string; units: bigint }[]): Promise<Instruction[]> {
  const { buildDepositTransaction } = await spr();
  const out: Instruction[] = [];
  for (const leg of legs) {
    const built = await buildDepositTransaction({
      client: c,
      feePayer: payer,
      recipient,
      ...(await settled(c, leg.mint)),
      ...(await holding(c, payer, leg.mint, leg.units)),
      amount: leg.units,
    });
    out.push(...parts(built).instructions);
  }
  return out;
}

/** Compute for one deposit, with room to spare. Measured at about 40,000 on mainnet. */
export const DEPOSIT_UNITS = 120_000;

const MESSAGES: Record<string, string> = {
  WALLET_INSUFFICIENT_BALANCE: "Not enough in the desk's private balance for this amount.",
  WALLET_NOTE_RESERVED: "The last move is still settling. Try again in a moment.",
  WALLET_INVALID_ADDRESS: "That is not a Solana address.",
  WALLET_INVALID_AMOUNT: "That amount cannot be moved.",
  WALLET_UNRESOLVED_ASSET: "Privacy Rings does not know this token yet.",
  WALLET_MISSING_SPL_TOKEN_ACCOUNT: "The wallet has no account for this token.",
  WALLET_TOO_MANY_INPUTS: "The private balance is spread over too many small notes. Try a smaller amount.",
  TRANSACTION_TOO_MANY_INPUTS: "The private balance is spread over too many small notes. Try a smaller amount.",
  WALLET_MULTIPLE_INPUT_TREES: "The private balance is spread over too many small notes. Try a smaller amount.",
  CLIENT_INDEXER_PROOF_DATA_NOT_READY: "The network is still catching up with the last move. Try again in a few seconds.",
  CLIENT_PROVER_REQUEST: "The prover did not answer. Nothing was sent. Try again.",
  CLIENT_PROVING_KEY_SET: "The prover does not support this kind of private transaction yet.",
};

/** Every code an SDK error carries, outermost first. */
export function codes(e: unknown): string[] {
  const found: string[] = [];
  for (let at = e, depth = 0; at && typeof at === "object" && depth < 6; at = (at as { cause?: unknown }).cause, depth++) {
    const { code, causeCode, causeCodes } = at as { code?: unknown; causeCode?: unknown; causeCodes?: unknown };
    for (const one of [code, causeCode, ...(Array.isArray(causeCodes) ? causeCodes : [])]) {
      if (typeof one === "string" && !found.includes(one)) found.push(one);
    }
  }
  return found;
}

/** Turns whatever went wrong into a sentence. Raw messages go to the console, never to the screen. */
export function readable(e: unknown, stage = "UNKNOWN"): PrivacyError {
  if (e instanceof PrivacyError) return e;
  console.error(`[privacy] ${stage}`, e);
  const text = e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : String(e);
  if ((e as { code?: unknown } | null)?.code === 4001 || /reject|denied|declin|cancel/i.test(text)) return new PrivacyError("Cancelled in your wallet.", "CANCELLED");
  if (/HELIUS_API_KEY/.test(text)) return new PrivacyError("Privacy Rings is not set up on this server yet: it needs a Helius API key (HELIUS_API_KEY).", "NO_HELIUS_KEY");
  const found = codes(e);
  for (const code of found) {
    const message = MESSAGES[code];
    if (message) return new PrivacyError(message, code);
  }
  if (/blockhash not found|block height exceeded/i.test(text)) return new PrivacyError("The approval took too long. Nothing was sent. Try again.", "EXPIRED");
  if (/insufficient (lamports|funds)/i.test(text)) return new PrivacyError("Not enough SOL for this and the network fee.", "NO_SOL");
  if (found.includes("CLIENT_RPC") || /failed to fetch|network|timed? ?out/i.test(text)) return new PrivacyError("The network did not answer. Nothing was sent. Try again.", found[0] ?? "NETWORK");
  return new PrivacyError("Something went wrong and nothing was sent. Try again.", found[0] ?? stage);
}
