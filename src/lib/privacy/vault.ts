/**
 * The desk wallet's key at rest: a 32-byte ed25519 seed made in this browser, encrypted with AES-256-GCM and kept in
 * localStorage. The key that encrypts it comes either from a passphrase (PBKDF2-SHA256, 600,000 rounds) or from the
 * main wallet's signature over a fixed Tinted message (HKDF-SHA256). Ed25519 signatures are deterministic, so the
 * same wallet signing the same text always opens the same desk, and nothing but the ciphertext is stored.
 *
 * The record also keeps the desk's public address and its Privacy Rings address. Both are public: the main wallet
 * needs the Rings address to shield into the desk while the desk is still locked.
 */
import { Keypair } from "@solana/web3.js";
import { getBase58Decoder, getBase58Encoder, getPublicKeyFromAddress, verifySignature, address as toAddress, type SignatureBytes } from "@solana/kit";
import type { Bytes32 } from "@heliuslabs/spr";

export type Lock = { kind: "passphrase"; passphrase: string } | { kind: "wallet"; owner: string; signMessage(message: Uint8Array): Promise<Uint8Array> };

/** What sits in localStorage, and in a backup file. Holds nothing secret in the clear. */
export type StoredDesk = {
  v: 1;
  app: "tinted";
  /** The desk wallet's Solana address. */
  address: string;
  /** The desk's Privacy Rings address (ShieldedAddress bytes), base64. Public. */
  shielded: string;
  lock: "passphrase" | "wallet";
  /** The main wallet that locks it, for `lock: "wallet"`. */
  owner: string | null;
  salt: string;
  iv: string;
  ciphertext: string;
  createdAt: number;
};

export type Opened = { stored: StoredDesk; seed: Uint8Array; keypair: Keypair };

export class VaultError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "VaultError";
    this.code = code;
  }
}

const STORE_KEY = "tinted.desk.v1";
const PBKDF2_ROUNDS = 600_000;
const utf8 = new TextEncoder();

/**
 * What the main wallet signs to lock and unlock the desk. The key is derived from the signature, so this text must
 * never change: other words would give another key and the stored desk would no longer open. Wallets such as Phantom
 * refuse to sign bare derivation bytes, so it is plain, readable text. `Key: tinted-wallet-2` names this version of
 * the text; the Privacy Cash sign-in text is separate.
 */
export const unlockText = (owner: string) =>
  `Tinted\n\nSign to open your Tinted wallet in this browser. This does not send a transaction or move funds.\n\nMain wallet: ${owner}\nKey: tinted-wallet-2`;

const b64 = (bytes: Uint8Array) => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};
const unb64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

const storage = (): Storage | null => (typeof window !== "undefined" && window.localStorage ? window.localStorage : null);

export function readStored(): StoredDesk | null {
  const raw = storage()?.getItem(STORE_KEY);
  if (!raw) return null;
  try {
    return parseRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writeStored(stored: StoredDesk) {
  const store = storage();
  if (!store) throw new VaultError("This browser has no local storage, so the desk key cannot be kept.", "NO_STORAGE");
  store.setItem(STORE_KEY, JSON.stringify(stored));
}

export function forgetStored(): void {
  storage()?.removeItem(STORE_KEY);
}

function parseRecord(value: unknown): StoredDesk {
  const r = value as Partial<StoredDesk> | null;
  const text = (v: unknown) => typeof v === "string" && v.length > 0;
  if (!r || r.v !== 1 || r.app !== "tinted" || !text(r.address) || !text(r.shielded) || !text(r.salt) || !text(r.iv) || !text(r.ciphertext) || (r.lock !== "passphrase" && r.lock !== "wallet")) {
    throw new VaultError("This is not a Tinted desk backup.", "BAD_BACKUP");
  }
  toAddress(r.address!);
  return {
    v: 1,
    app: "tinted",
    address: r.address!,
    shielded: r.shielded!,
    lock: r.lock,
    owner: typeof r.owner === "string" ? r.owner : null,
    salt: r.salt!,
    iv: r.iv!,
    ciphertext: r.ciphertext!,
    createdAt: typeof r.createdAt === "number" ? r.createdAt : Date.now(),
  };
}

/** The encrypted record as a backup file's text. */
export const backupText = (stored: StoredDesk) => JSON.stringify(stored, null, 2);

/** A backup file's text as a record, checked. */
export const parseBackup = (text: string): StoredDesk => {
  try {
    return parseRecord(JSON.parse(text));
  } catch (e) {
    if (e instanceof VaultError) throw e;
    throw new VaultError("This is not a Tinted desk backup.", "BAD_BACKUP");
  }
};

/** The desk's Rings address for a seed, as stored. */
export async function shieldedOf(seed: Uint8Array): Promise<string> {
  // The Rings SDK is large; it loads only when a desk is created or imported.
  const { initializePoseidon, ShieldedKeypair, SigningKey } = await import("@heliuslabs/spr");
  await initializePoseidon();
  const keypair = ShieldedKeypair.fromKeypair(SigningKey.fromEd25519Bytes(seed.slice() as Bytes32));
  return b64(keypair.shieldedAddress().toBytes());
}

export const shieldedBytes = (stored: StoredDesk) => unb64(stored.shielded);

/** The AES key for a record. With a wallet lock the wallet signs the unlock text here. */
async function keyFor(lock: Lock, salt: Uint8Array, owner: string | null): Promise<CryptoKey> {
  if (lock.kind === "passphrase") {
    if (lock.passphrase.length < 8) throw new VaultError("Use a passphrase of at least 8 characters.", "WEAK_PASSPHRASE");
    const material = await crypto.subtle.importKey("raw", utf8.encode(lock.passphrase.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations: PBKDF2_ROUNDS }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  if (owner && owner !== lock.owner) throw new VaultError("This desk is locked by another wallet. Connect the wallet that created it.", "OTHER_WALLET");
  const message = utf8.encode(unlockText(lock.owner));
  let signature: Uint8Array;
  try {
    signature = await lock.signMessage(message);
  } catch {
    throw new VaultError("Your wallet did not sign the unlock message.", "CANCELLED");
  }
  try {
    const ok = signature.length === 64 && (await verifySignature(await getPublicKeyFromAddress(toAddress(lock.owner)), signature as SignatureBytes, message));
    if (!ok) throw new VaultError("The signature is not this wallet's over the unlock message.", "SIGNATURE_MISMATCH");
    const material = await crypto.subtle.importKey("raw", signature as BufferSource, "HKDF", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: utf8.encode("tinted/wallet-lock/2") }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  } finally {
    signature.fill(0);
  }
}

/** What the ciphertext is bound to: the desk's address and how it is locked. */
const aad = (address: string, lock: string, owner: string | null) => utf8.encode(`tinted/desk/1|${address}|${lock}|${owner ?? ""}`);

/** Zeroes a Keypair's secret key in place. `Keypair.secretKey` returns a fresh copy, so this clears the array it holds. */
export function wipeKeypair(keypair: Keypair): void {
  (keypair as unknown as { _keypair?: { secretKey?: Uint8Array } })._keypair?.secretKey?.fill(0);
}

const opened = (stored: StoredDesk, seed: Uint8Array): Opened => ({ stored, seed, keypair: Keypair.fromSeed(seed) });

/** Encrypts a seed under a lock and stores it. Replaces any desk stored before. */
async function seal(seed: Uint8Array, lock: Lock): Promise<Opened> {
  if (seed.length !== 32) throw new VaultError("A desk key is 32 bytes.", "BAD_KEY");
  const keypair = Keypair.fromSeed(seed);
  const address = keypair.publicKey.toBase58();
  const owner = lock.kind === "wallet" ? lock.owner : null;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await keyFor(lock, salt, null);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(address, lock.kind, owner) }, key, seed as BufferSource));
  const stored: StoredDesk = {
    v: 1,
    app: "tinted",
    address,
    shielded: await shieldedOf(seed),
    lock: lock.kind,
    owner,
    salt: b64(salt),
    iv: b64(iv),
    ciphertext: b64(ciphertext),
    createdAt: Date.now(),
  };
  writeStored(stored);
  return { stored, seed, keypair };
}

/** A fresh desk wallet, sealed and stored. */
export function createDesk(lock: Lock): Promise<Opened> {
  return seal(crypto.getRandomValues(new Uint8Array(32)), lock);
}

/** Decrypts a record. Does not store anything. */
export async function openDesk(stored: StoredDesk, lock: Lock): Promise<Opened> {
  if (lock.kind !== stored.lock) {
    throw new VaultError(stored.lock === "wallet" ? "This Tinted wallet opens with a signature from your wallet, not a passphrase." : "This Tinted wallet opens with its passphrase.", "WRONG_LOCK");
  }
  const key = await keyFor(lock, unb64(stored.salt), stored.owner);
  let seed: Uint8Array;
  try {
    seed = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(stored.iv) as BufferSource, additionalData: aad(stored.address, stored.lock, stored.owner) }, key, unb64(stored.ciphertext) as BufferSource));
  } catch {
    throw new VaultError(stored.lock === "wallet" ? "This wallet's signature does not open this desk." : "Wrong passphrase.", "WRONG_KEY");
  }
  const desk = opened(stored, seed);
  if (desk.keypair.publicKey.toBase58() !== stored.address) {
    seed.fill(0);
    wipeKeypair(desk.keypair);
    throw new VaultError("The saved Tinted wallet is damaged.", "DAMAGED");
  }
  return desk;
}

/** A record opened with a seed kept for this browser session (see ./session). Checks that the seed is this desk's. */
export function openWithSeed(stored: StoredDesk, seed: Uint8Array): Opened {
  const desk = opened(stored, seed);
  if (desk.keypair.publicKey.toBase58() !== stored.address) {
    wipeKeypair(desk.keypair);
    throw new VaultError("The saved session does not match this desk.", "DAMAGED");
  }
  return desk;
}

/** Stores a backup's record after checking that the lock opens it. */
export async function restoreDesk(stored: StoredDesk, lock: Lock): Promise<Opened> {
  const desk = await openDesk(stored, lock);
  writeStored(stored);
  return desk;
}

/** Imports a secret key (base58, 64 or 32 bytes, or a JSON byte array) as the desk, sealed under a lock. */
export function importDesk(secret: string, lock: Lock): Promise<Opened> {
  const text = secret.trim();
  let bytes: Uint8Array;
  try {
    bytes = text.startsWith("[") ? byteArray(JSON.parse(text)) : Uint8Array.from(getBase58Encoder().encode(text));
  } catch {
    throw new VaultError("That is not a Solana secret key.", "BAD_KEY");
  }
  try {
    if (bytes.length !== 64 && bytes.length !== 32) throw new VaultError("That is not a Solana secret key.", "BAD_KEY");
    const seed = bytes.slice(0, 32);
    if (bytes.length === 64) {
      const keypair = Keypair.fromSeed(seed);
      const matches = keypair.publicKey.toBytes().every((b, i) => b === bytes[32 + i]);
      wipeKeypair(keypair);
      if (!matches) throw new VaultError("That secret key does not match its own public key.", "BAD_KEY");
    }
    return seal(seed, lock);
  } finally {
    bytes.fill(0);
  }
}

/** A JSON byte array, as `solana-keygen` writes it. Anything that is not a list of bytes is refused. */
function byteArray(value: unknown): Uint8Array {
  if (!Array.isArray(value) || !value.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) throw new Error("not a byte array");
  return Uint8Array.from(value as number[]);
}

/** The 64-byte secret key in base58, as Phantom and Solflare import it. */
export function secretText(seed: Uint8Array): string {
  const keypair = Keypair.fromSeed(seed);
  const full = keypair.secretKey;
  try {
    return getBase58Decoder().decode(full);
  } finally {
    full.fill(0);
    wipeKeypair(keypair);
  }
}
