/**
 * Public balances for the Privacy Cash backend: what a wallet holds in the open, read over RPC. No SDK, so the
 * balance feed can run before (and without) the prover loading.
 */
import { PublicKey, type Connection } from "@solana/web3.js";
import { USDC, type Token } from "./terms";

export async function publicUnits(connection: Connection, owner: PublicKey, token: Token): Promise<bigint | null> {
  try {
    if (token === "sol") return BigInt(await connection.getBalance(owner, "confirmed"));
    const found = await connection.getParsedTokenAccountsByOwner(owner, { mint: new PublicKey(USDC) }, "confirmed");
    return found.value.reduce((sum, { account }) => sum + BigInt((account.data as { parsed: { info: { tokenAmount: { amount: string } } } }).parsed.info.tokenAmount.amount), 0n);
  } catch {
    return null;
  }
}
