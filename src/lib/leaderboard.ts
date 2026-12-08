/**
 * The Tinted leaderboard: each week's top traders share 0.5% of $TINTED's volume, paid in SOL to their Tinted wallets.
 * Used by the site (/api/leaderboard) and by scripts/token/leaderboard.mjs, which pays a finished week. No runtime
 * imports, so Node loads this file directly.
 *
 * Joining. A Tinted wallet joins by sending one transaction of its own: a transfer of 0 SOL to REGISTRY with the memo
 * JOIN_MEMO (LEAVE_MEMO to leave). Nothing is stored anywhere else; the registry's history is the list. The latest
 * of a wallet's two memos counts.
 *
 * A week runs from Monday 00:00 UTC to the next Monday. For every wallet that had joined before the week ended:
 *   P&L        realized P&L of its Phoenix fills in the week, less Phoenix's fees, plus the realized P&L of its
 *              Jupiter predictions closed in the week; less Tinted's own fees in the week
 *   Tinted fees  the Flight builder fee on its fills whose transaction went through Tinted (the builder's fee account
 *              is in every such transaction), plus the prediction fees it sent to the treasury
 *   trades     Phoenix fills plus prediction fills in the week
 * Wallets with at least RULES.minTrades trades, RULES.minFeesUsd in Tinted fees and a P&L above zero are ranked by
 * P&L. The top RULES.shares.length split the pot by RULES.shares. No one is paid more than RULES.capMultiple times
 * the Tinted fees they paid that week, so trading against yourself from two wallets costs more than it can win.
 * What the cap holds back stays in the pot for the next week.
 */

/** A program address nobody holds a key to (seed "tinted-leaderboard" under the Memo program). Only ever receives 0 SOL. */
export const REGISTRY = "AJHgmp8xkRQmLP9DqMQuvCTFmdJE9zZc2RVa5QicB1bQ";
export const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const JOIN_MEMO = "tinted leaderboard join";
export const LEAVE_MEMO = "tinted leaderboard leave";

export const RULES = {
  /** Share of the pot per rank, in percent. Adds up to 100. */
  shares: [25, 18, 14, 11, 9, 7, 5, 4, 4, 3],
  minTrades: 3,
  minFeesUsd: 0.5,
  capMultiple: 3,
} as const;

const PHOENIX_API = "https://perp-api.phoenix.trade";
const JUPITER_API = "https://api.jup.ag/prediction/v1";
const WEEK = 7 * 86_400_000;

/** Monday 00:00 UTC of the week holding `t`. */
export function weekStart(t: number): number {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
}
export const weekEnd = (start: number) => start + WEEK;
/** "2026-12-07": the week's Monday, which names it. */
export const weekId = (start: number) => new Date(start).toISOString().slice(0, 10);

export interface Sources {
  rpcUrl: string;
  /** The Flight builder's Phoenix trader account, where Tinted's perps fee lands in every routed transaction. */
  feeAccount: string | null;
  /** Tinted's Flight fee in basis points. */
  feeBps: number;
  /** The treasury's USDC account, which receives the prediction fee. */
  treasuryUsdc: string | null;
  jupiterKey?: string | null;
  /** Jupiter's prediction API base. The site passes its own; scripts use Jupiter's. */
  jupiterUrl?: string;
}

export interface Standing {
  wallet: string;
  pnl: number;
  perpsPnl: number;
  predictionsPnl: number;
  tintedFees: number;
  trades: number;
  eligible: boolean;
  /** Why a wallet is not ranked: "trades", "fees" or "pnl". */
  short?: "trades" | "fees" | "pnl";
}

export interface WeekResult {
  week: string;
  start: number;
  end: number;
  /** Every joined wallet with a trade in the week, ranked ones first, best first. */
  standings: Standing[];
  /** Every wallet on the leaderboard when the figures were read, traded or not. */
  members: string[];
  at: number;
}

/* ---------------------------------------------------------------------------------------------------- */
/* Chain                                                                                                  */
/* ---------------------------------------------------------------------------------------------------- */

async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    if (res.status === 429 && attempt < 5) {
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      continue;
    }
    const json = (await res.json()) as { result?: T; error?: { message?: string } };
    if (json.error) throw new Error(`${method}: ${json.error.message ?? "RPC error"}`);
    return json.result as T;
  }
}

type SigInfo = { signature: string; blockTime: number | null; err: unknown };

/** Successful signatures touching `address` with blockTime in [from, to), newest first. */
async function signatures(url: string, address: string, from: number, to: number): Promise<SigInfo[]> {
  const out: SigInfo[] = [];
  let before: string | undefined;
  for (let page = 0; page < 50; page++) {
    const rows = await rpc<SigInfo[]>(url, "getSignaturesForAddress", [address, { limit: 1000, ...(before ? { before } : {}), commitment: "confirmed" }]);
    if (!rows.length) break;
    let older = false;
    for (const r of rows) {
      const t = (r.blockTime ?? 0) * 1000;
      if (t < from) older = true;
      else if (t < to && !r.err) out.push(r);
    }
    if (older || rows.length < 1000) break;
    before = rows[rows.length - 1].signature;
  }
  return out;
}

type ParsedIx = { programId: string; program?: string; parsed?: unknown };
type ParsedTx = {
  blockTime: number | null;
  meta: { err: unknown; innerInstructions?: { instructions: ParsedIx[] }[] } | null;
  transaction: { message: { instructions: ParsedIx[] } };
};

/** Confirmed transactions never change, so each is read once per process. */
const txCache = new Map<string, Promise<ParsedTx | null>>();
function parsedTx(url: string, signature: string): Promise<ParsedTx | null> {
  let p = txCache.get(signature);
  if (!p) {
    // Version 1 transactions are on mainnet now; a node that does not know version 1 is asked again for version 0.
    const read = (version: number) => rpc<ParsedTx | null>(url, "getTransaction", [signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: version, commitment: "confirmed" }]);
    p = read(1).catch((e: unknown) => (e instanceof Error && /maxSupportedTransactionVersion|version/i.test(e.message) ? read(0) : Promise.reject(e)));
    p.catch(() => txCache.delete(signature));
    txCache.set(signature, p);
  }
  return p;
}

async function inBatches<T, R>(items: T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(run))));
  return out;
}

const allIxs = (tx: ParsedTx): ParsedIx[] => [...tx.transaction.message.instructions, ...(tx.meta?.innerInstructions ?? []).flatMap((i) => i.instructions)];

/** Who is in at `until`: each wallet's latest join or leave memo sent to the registry before then. */
export async function members(url: string, until: number): Promise<Map<string, { joined: boolean; at: number }>> {
  const sigs = await signatures(url, REGISTRY, 0, until);
  const txs = await inBatches(sigs, 8, (s) => parsedTx(url, s.signature));
  const state = new Map<string, { joined: boolean; at: number }>();
  for (const tx of txs) {
    if (!tx || tx.meta?.err) continue;
    const ixs = allIxs(tx);
    const transfer = ixs.find((i) => i.program === "system" && (i.parsed as { type?: string; info?: { destination?: string } })?.info?.destination === REGISTRY);
    const memo = ixs.find((i) => i.programId === MEMO_PROGRAM)?.parsed;
    const wallet = (transfer?.parsed as { info?: { source?: string } } | undefined)?.info?.source;
    if (!wallet || (memo !== JOIN_MEMO && memo !== LEAVE_MEMO)) continue;
    const at = (tx.blockTime ?? 0) * 1000;
    const prev = state.get(wallet);
    if (!prev || prev.at <= at) state.set(wallet, { joined: memo === JOIN_MEMO, at });
  }
  return state;
}

/** Prediction fees each wallet sent to the treasury in [from, to), in USD. */
async function predictionFees(url: string, treasuryUsdc: string, from: number, to: number): Promise<Map<string, number>> {
  const sigs = await signatures(url, treasuryUsdc, from, to);
  const txs = await inBatches(sigs, 8, (s) => parsedTx(url, s.signature));
  const paid = new Map<string, number>();
  for (const tx of txs) {
    if (!tx || tx.meta?.err) continue;
    for (const ix of allIxs(tx)) {
      const p = ix.parsed as { type?: string; info?: { destination?: string; authority?: string; tokenAmount?: { uiAmount?: number }; amount?: string } } | undefined;
      if (ix.program !== "spl-token" || !p?.info || p.info.destination !== treasuryUsdc || !p.info.authority) continue;
      if (p.type !== "transferChecked" && p.type !== "transfer") continue;
      const usd = p.info.tokenAmount?.uiAmount ?? Number(p.info.amount ?? 0) / 1e6;
      paid.set(p.info.authority, (paid.get(p.info.authority) ?? 0) + usd);
    }
  }
  return paid;
}

/* ---------------------------------------------------------------------------------------------------- */
/* Phoenix and Jupiter                                                                                    */
/* ---------------------------------------------------------------------------------------------------- */

type Fill = { signature: string | null; timestamp: string | number; baseLotsDelta: string; price: string; realizedPnl: string; fees: string };

/** GET with patience: Phoenix and Jupiter limit how fast one caller may ask. */
async function getJson(url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: unknown }> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers });
    if (res.status === 429 && attempt < 6) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    return { status: res.status, body: res.ok ? await res.json() : null };
  }
}

const toMs = (t: string | number) => (typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : Date.parse(t));

async function perps(wallet: string, from: number, to: number, routed: Set<string>, feeBps: number) {
  let pnl = 0, fees = 0, trades = 0, cursor: string | null = null;
  for (let page = 0; page < 30; page++) {
    const q = new URLSearchParams({ limit: "100", ...(cursor ? { cursor } : {}) });
    const res = await getJson(`${PHOENIX_API}/v1/trader/${encodeURIComponent(wallet)}/trades-history?${q}`);
    if (res.status === 404) break;
    if (res.status !== 200) throw new Error(`Phoenix answered ${res.status} for ${wallet}`);
    const body = res.body as { data?: Fill[]; nextCursor?: string | null; hasMore?: boolean };
    let older = false;
    for (const f of body.data ?? []) {
      const t = toMs(f.timestamp);
      if (t < from) {
        older = true;
        continue;
      }
      if (t >= to) continue;
      trades++;
      pnl += Number(f.realizedPnl) - Number(f.fees);
      if (f.signature && routed.has(f.signature)) fees += (Math.abs(Number(f.baseLotsDelta)) * Number(f.price) * feeBps) / 10_000;
    }
    if (older || !body.hasMore || !body.nextCursor) break;
    cursor = body.nextCursor;
  }
  return { pnl, fees, trades };
}

type HistoryEvent = { eventType: string; timestamp: number; isBuy: boolean; realizedPnl?: string | null };

async function predictions(wallet: string, from: number, to: number, src: Sources) {
  let pnl = 0, trades = 0;
  const base = src.jupiterUrl ?? JUPITER_API;
  for (let start = 0; start < 2000; start += 100) {
    const q = new URLSearchParams({ ownerPubkey: wallet, start: String(start), end: String(start + 100) });
    const res = await getJson(`${base}/history?${q}`, src.jupiterKey ? { "x-api-key": src.jupiterKey } : {});
    if (res.status !== 200) throw new Error(`Jupiter answered ${res.status} for ${wallet}`);
    const body = res.body as { data?: HistoryEvent[] };
    const rows = body.data ?? [];
    let older = false;
    for (const e of rows) {
      const t = e.timestamp * 1000;
      if (t < from) {
        older = true;
        continue;
      }
      if (t >= to) continue;
      if (e.eventType === "order_filled") trades++;
      const closes = e.eventType === "payout_claimed" || e.eventType === "position_lost" || (e.eventType === "order_filled" && !e.isBuy);
      if (closes && e.realizedPnl != null && e.realizedPnl !== "") pnl += Number(e.realizedPnl) / 1e6;
    }
    if (older || rows.length < 100) break;
  }
  return { pnl, trades };
}

/* ---------------------------------------------------------------------------------------------------- */
/* The week                                                                                               */
/* ---------------------------------------------------------------------------------------------------- */

/** Standings of the week starting `start` (a Monday from weekStart). Reads up to now for the running week. */
export async function computeWeek(src: Sources, start: number, opts: { skipFailed?: boolean } = {}): Promise<WeekResult> {
  const end = weekEnd(start);
  const until = Math.min(end, Date.now());
  const [who, routedSigs, predFees] = await Promise.all([
    members(src.rpcUrl, until),
    src.feeAccount ? signatures(src.rpcUrl, src.feeAccount, start, until) : Promise.resolve([] as SigInfo[]),
    src.treasuryUsdc ? predictionFees(src.rpcUrl, src.treasuryUsdc, start, until) : Promise.resolve(new Map<string, number>()),
  ]);
  const routed = new Set(routedSigs.map((s) => s.signature));
  const wallets = [...who].filter(([, m]) => m.joined).map(([w]) => w);
  // The page skips a wallet whose history could not be read rather than failing the whole board; payouts never do.
  const rows = await inBatches(wallets, 3, (wallet) => {
    const row = scoreWallet(src, wallet, start, until, routed, predFees.get(wallet) ?? 0);
    return opts.skipFailed ? row.catch(() => null) : row;
  });
  const standings = rows.filter((r): r is Standing => !!r).sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.pnl - a.pnl);
  return { week: weekId(start), start, end, standings, members: wallets, at: Date.now() };
}

/** One wallet's week, or null when it made no trade. `routed`: Tinted's perps transactions in the week. */
export async function scoreWallet(src: Sources, wallet: string, start: number, until: number, routed: Set<string>, predFee: number): Promise<Standing | null> {
  const [p, j] = await Promise.all([perps(wallet, start, until, routed, src.feeBps), predictions(wallet, start, until, src)]);
  const trades = p.trades + j.trades;
  if (!trades) return null;
  const tintedFees = p.fees + predFee;
  const pnl = p.pnl + j.pnl - tintedFees;
  const short = trades < RULES.minTrades ? "trades" : tintedFees < RULES.minFeesUsd ? "fees" : pnl <= 0 ? "pnl" : undefined;
  return { wallet, pnl, perpsPnl: p.pnl - p.fees, predictionsPnl: j.pnl - predFee, tintedFees, trades, eligible: !short, ...(short ? { short } : {}) };
}

export interface Payout {
  rank: number;
  wallet: string;
  pnl: number;
  /** Share of the pot by rank, before the cap, and what is paid after it. */
  shareLamports: number;
  lamports: number;
  capped: boolean;
}

/** How a pot (in lamports) splits over a finished week. Amounts under `minLamports` are not paid and stay in the pot. */
export function splitPot(result: WeekResult, potLamports: number, solUsd: number, minLamports = 0): Payout[] {
  const ranked = result.standings.filter((s) => s.eligible).slice(0, RULES.shares.length);
  return ranked.map((s, i) => {
    const share = Math.floor((potLamports * RULES.shares[i]) / 100);
    const cap = Math.floor(((s.tintedFees * RULES.capMultiple) / solUsd) * 1e9);
    const lamports = Math.min(share, cap);
    return { rank: i + 1, wallet: s.wallet, pnl: s.pnl, shareLamports: share, lamports: lamports >= minLamports ? lamports : 0, capped: cap < share };
  });
}
