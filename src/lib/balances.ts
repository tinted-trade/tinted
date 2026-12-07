"use client";

import { PublicKey } from "@solana/web3.js";
import { useEffect, useState } from "react";
import { getConnection, USDC_MINT } from "@/lib/solana/connection";

export interface WalletBalances {
  sol: number | null;
  usdc: number | null;
}

export async function readBalances(address: string): Promise<WalletBalances> {
  const c = getConnection();
  const owner = new PublicKey(address);
  const [lamports, tokens] = await Promise.all([
    c.getBalance(owner).catch(() => null),
    c.getParsedTokenAccountsByOwner(owner, { mint: new PublicKey(USDC_MINT) }).catch(() => null),
  ]);
  const usdc = tokens
    ? tokens.value.reduce((s, a) => s + Number(a.account.data.parsed?.info?.tokenAmount?.uiAmount ?? 0), 0)
    : null;
  return { sol: lamports == null ? null : lamports / 1e9, usdc };
}

const listeners = new Set<() => void>();
/** Ask every balance hook to refetch, e.g. after a transaction lands. */
export const refreshBalances = () => listeners.forEach((l) => l());

export function useWalletBalances(address: string | null, everyMs = 15_000): WalletBalances {
  const [b, setB] = useState<WalletBalances>({ sol: null, usdc: null });
  useEffect(() => {
    setB({ sol: null, usdc: null });
    if (!address) return;
    let live = true;
    const load = () => readBalances(address).then((r) => live && setB(r)).catch(() => {});
    load();
    const t = setInterval(load, everyMs);
    listeners.add(load);
    return () => {
      live = false;
      clearInterval(t);
      listeners.delete(load);
    };
  }, [address, everyMs]);
  return b;
}
