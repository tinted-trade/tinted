"use client";

import { createPhoenixClient, type PhoenixClient } from "@ellipsis-labs/rise";
import { browserRpcUrl } from "@/lib/solana/connection";

export const PHOENIX_API = "https://perp-api.phoenix.trade";

let client: PhoenixClient | null = null;

/** One Phoenix client per tab: HTTP, WebSocket streams and instruction builders. */
export function phoenix(): PhoenixClient {
  if (!client) {
    client = createPhoenixClient({
      apiUrl: PHOENIX_API,
      rpcUrl: browserRpcUrl(),
      pdaCache: { maxEntries: 1024 },
      exchangeMetadata: { stream: true },
    });
  }
  return client;
}

export function streams() {
  const s = phoenix().streams;
  if (!s) throw new Error("Phoenix streams unavailable");
  return s;
}
