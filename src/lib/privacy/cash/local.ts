/**
 * What this browser remembers about a desk's private balance, so the UI can warn before a move that would be easy
 * to pair up: when money last went into the pool, how much, and the last private balance read. Kept per desk in
 * localStorage. Nothing here is secret, but it never leaves the browser.
 */
import type { Token } from "./terms";

export type Entry = { at: number; token: Token; units: string; kind: "in" | "out" };

const KEY = (desk: string) => `tinted.cash.v1.history.${desk}`;
const KEEP = 50;

const store = (): Storage | null => (typeof window !== "undefined" && window.localStorage ? window.localStorage : null);

export function history(desk: string | null): Entry[] {
  if (!desk) return [];
  try {
    const list = JSON.parse(store()?.getItem(KEY(desk)) ?? "[]") as Entry[];
    return Array.isArray(list) ? list.filter((e) => typeof e?.at === "number" && typeof e.units === "string") : [];
  } catch {
    return [];
  }
}

export function remember(desk: string, entry: Omit<Entry, "at">): void {
  const list = [...history(desk), { ...entry, at: Date.now() }].slice(-KEEP);
  try {
    store()?.setItem(KEY(desk), JSON.stringify(list));
  } catch {
    // A full storage only costs the warnings.
  }
}

export function forget(desk: string): void {
  store()?.removeItem(KEY(desk));
}

/** The last private balance read in this session, per desk, in base units. */
export const lastRead = new Map<string, { usdc: bigint | null; sol: bigint | null; at: number }>();
