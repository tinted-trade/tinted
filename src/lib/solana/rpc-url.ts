/** RPC URL for browser code: the local proxy, so no key reaches the client. Kept apart from web3.js for light pages. */
export function browserRpcUrl(): string {
  if (typeof window === "undefined") {
    return process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
  }
  return `${window.location.origin}/api/rpc`;
}
