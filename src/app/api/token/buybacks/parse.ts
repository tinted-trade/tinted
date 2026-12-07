/**
 * Reads one parsed transaction (getTransaction with jsonParsed) for a buyback: the tokens of `mint` that `wallet`
 * burned in it, and the SOL or USDC that `wallet` paid out of its own token accounts, which is what a buy spends.
 * No imports, so it runs on its own as well as in the route.
 */

export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/** What one transaction did, in base units. */
export type ParsedBurn = {
  signature: string;
  /** Unix time in milliseconds. */
  time: number;
  burned: bigint;
  decimals: number;
  /** Lamports paid in wrapped SOL. */
  spentSol: bigint;
  /** USDC base units (6 decimals). */
  spentUsdc: bigint;
};

type Info = Record<string, unknown> & { tokenAmount?: { amount?: string; decimals?: number } };
type Ix = { program?: string; parsed?: { type?: string; info?: Info } | string };
type Balance = { accountIndex: number; mint: string; owner?: string; uiTokenAmount?: { decimals?: number } };
export type ParsedTx = {
  blockTime?: number | null;
  transaction: { signatures: string[]; message: { accountKeys: ({ pubkey: string } | string)[]; instructions: Ix[] } };
  meta: {
    err: unknown;
    innerInstructions?: { instructions: Ix[] }[] | null;
    preTokenBalances?: Balance[] | null;
    postTokenBalances?: Balance[] | null;
  } | null;
};

const text = (v: unknown) => (typeof v === "string" ? v : "");
const amountOf = (info: Info) => BigInt(info.tokenAmount?.amount ?? text(info.amount) ?? "0");
/** The signer of a token instruction: a single authority, or the multisig account. */
const authorityOf = (info: Info) => text(info.authority) || text(info.multisigAuthority) || text(info.owner);

/** The burn and spend of `wallet` in `tx`, or null when it burned none of `mint`. */
export function parseBurn(tx: ParsedTx, mint: string, wallet: string): ParsedBurn | null {
  const meta = tx.meta;
  if (!meta || meta.err) return null;
  const keys = tx.transaction.message.accountKeys.map((k) => (typeof k === "string" ? k : k.pubkey));
  const all = [...tx.transaction.message.instructions, ...(meta.innerInstructions ?? []).flatMap((i) => i.instructions)];

  // Which mint each token account holds: from the balances, or from where the transaction opened it.
  const mintOf = new Map<string, string>();
  let decimals: number | null = null;
  for (const b of [...(meta.preTokenBalances ?? []), ...(meta.postTokenBalances ?? [])]) {
    const account = keys[b.accountIndex];
    if (account) mintOf.set(account, b.mint);
    if (b.mint === mint && b.uiTokenAmount?.decimals != null) decimals = b.uiTokenAmount.decimals;
  }
  for (const ix of all) {
    if (typeof ix.parsed !== "object" || !ix.parsed?.info) continue;
    const { type, info } = ix.parsed;
    const account = text(info.account) || text(info.newAccount);
    if (account && text(info.mint) && (type?.startsWith("initializeAccount") || type === "create" || type === "createIdempotent")) mintOf.set(account, text(info.mint));
  }

  let burned = 0n;
  let spentSol = 0n;
  let spentUsdc = 0n;
  for (const ix of all) {
    if (ix.program !== "spl-token" && ix.program !== "spl-token-2022") continue;
    if (typeof ix.parsed !== "object" || !ix.parsed?.info) continue;
    const { type, info } = ix.parsed;
    if (authorityOf(info) !== wallet) continue;
    if ((type === "burn" || type === "burnChecked") && text(info.mint) === mint) {
      burned += amountOf(info);
      if (info.tokenAmount?.decimals != null) decimals = info.tokenAmount.decimals;
    } else if (type === "transfer" || type === "transferChecked") {
      const paid = text(info.mint) || mintOf.get(text(info.source)) || "";
      if (paid === WSOL_MINT) spentSol += amountOf(info);
      else if (paid === USDC_MINT) spentUsdc += amountOf(info);
    }
  }
  if (burned === 0n) return null;
  return {
    signature: tx.transaction.signatures[0],
    time: (tx.blockTime ?? 0) * 1000,
    burned,
    decimals: decimals ?? 0,
    spentSol,
    spentUsdc,
  };
}
