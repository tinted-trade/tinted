import { Connection } from "@solana/web3.js";

/** RPC URL for browser code: the local proxy, so no key reaches the client. */
export function browserRpcUrl(): string {
  if (typeof window === "undefined") {
    return process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
  }
  return `${window.location.origin}/api/rpc`;
}

let cached: Connection | null = null;

export function getConnection(): Connection {
  if (!cached) {
    // The proxy is HTTP only and confirmations are polled. A websocket endpoint is still named so web3.js does not
    // derive one from the proxy URL.
    cached = new Connection(browserRpcUrl(), {
      commitment: "confirmed",
      disableRetryOnRateLimit: false,
      wsEndpoint: "wss://api.mainnet-beta.solana.com",
    });
  }
  return cached;
}

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
