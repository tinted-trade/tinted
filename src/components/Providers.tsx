"use client";

import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { useMemo } from "react";
import { DevWalletAdapter, devWalletMode } from "@/lib/dev-wallet";
import { browserRpcUrl } from "@/lib/solana/connection";

/**
 * Wallets are discovered through the Wallet Standard, so Phantom, Solflare
 * and Backpack appear without per-wallet adapters. In development only, a
 * stand-in wallet can be added with ?devwallet= (see src/lib/dev-wallet.ts).
 */
export function Providers({ children }: { children: React.ReactNode }) {
  const endpoint = useMemo(() => browserRpcUrl(), []);
  const wallets = useMemo(() => {
    const mode = process.env.NODE_ENV === "development" ? devWalletMode() : null;
    return mode ? [new DevWalletAdapter(mode)] : [];
  }, []);
  return (
    <ConnectionProvider endpoint={endpoint} config={{ commitment: "confirmed" }}>
      <WalletProvider wallets={wallets} autoConnect>
        {children}
      </WalletProvider>
    </ConnectionProvider>
  );
}
