/**
 * Keeps the Tinted wallet unlocked for the rest of a browser session, so a reload does not ask for another signature.
 *
 * While unlocked, the 32-byte seed is encrypted with a fresh AES-GCM key that cannot be exported: the key lives in
 * IndexedDB as a CryptoKey, the ciphertext in sessionStorage. sessionStorage belongs to the tab and is cleared when
 * the tab closes, so what remains on disk afterwards (the key alone) opens nothing. Locking clears both.
 */
const SESSION_KEY = "tinted.session.v1";
const DB_NAME = "tinted-session";
const STORE = "keys";
const SLOT = "desk";

type SessionRecord = { address: string; iv: string; ct: string };

const b64 = (bytes: Uint8Array) => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};
const unb64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const aad = (address: string) => new TextEncoder().encode(`tinted/session/1|${address}`);

const available = () => typeof window !== "undefined" && !!window.sessionStorage && !!window.indexedDB && !!crypto?.subtle;

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idb<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const conn = await db();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = run(conn.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    conn.close();
  }
}

/** Stores the seed for this session. Takes a copy; the caller may wipe its own. */
export async function saveSession(address: string, seed: Uint8Array): Promise<void> {
  if (!available()) return;
  const copy = seed.slice();
  try {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(address) }, key, copy as BufferSource));
    await idb("readwrite", (s) => s.put(key, SLOT));
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ address, iv: b64(iv), ct: b64(ct) } satisfies SessionRecord));
  } catch {
    // Without a session copy the next reload asks for one signature. Nothing else changes.
  } finally {
    copy.fill(0);
  }
}

/** The seed saved for `address` in this session, or null. */
export async function loadSession(address: string): Promise<Uint8Array | null> {
  if (!available()) return null;
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const rec = JSON.parse(raw) as SessionRecord;
    if (rec.address !== address) return null;
    const key = await idb<CryptoKey | undefined>("readonly", (s) => s.get(SLOT) as IDBRequest<CryptoKey | undefined>);
    if (!key) return null;
    const seed = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(rec.iv) as BufferSource, additionalData: aad(address) }, key, unb64(rec.ct) as BufferSource));
    return seed.length === 32 ? seed : null;
  } catch {
    return null;
  }
}

/** Whether this tab holds a session copy for `address` (cheap, no decryption). */
export function hasSession(address: string | null): boolean {
  if (!address || !available()) return false;
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    return !!raw && (JSON.parse(raw) as SessionRecord).address === address;
  } catch {
    return false;
  }
}

export function clearSession(): void {
  if (!available()) return;
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
  idb("readwrite", (s) => s.delete(SLOT)).catch(() => undefined);
}
