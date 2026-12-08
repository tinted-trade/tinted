export function fmtPrice(v: number | null | undefined, decimals?: number): string {
  if (v == null || !Number.isFinite(v)) return "-";
  const d = decimals ?? autoDecimals(v);
  return v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}

export function autoDecimals(v: number): number {
  const a = Math.abs(v);
  if (a >= 1000) return 2;
  if (a >= 1) return Math.min(4, 2 + (a < 10 ? 1 : 0));
  if (a >= 0.01) return 5;
  if (a === 0) return 2;
  return Math.min(8, Math.ceil(-Math.log10(a)) + 3);
}

export function fmtUsd(v: number | null | undefined, decimals = 2): string {
  if (v == null || !Number.isFinite(v)) return "-";
  const s = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return `${v < 0 ? "-" : ""}$${s}`;
}

export function fmtSignedUsd(v: number | null | undefined, decimals = 2): string {
  if (v == null || !Number.isFinite(v)) return "-";
  return `${v >= 0 ? "+" : "-"}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

export function fmtCompact(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "-";
  return v.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 2 });
}

export function fmtPct(v: number | null | undefined, decimals = 2, signed = true): string {
  if (v == null || !Number.isFinite(v)) return "-";
  const s = (v * 100).toFixed(decimals);
  return `${signed && v >= 0 ? "+" : ""}${s}%`;
}

export function fmtSize(v: number | null | undefined, decimals = 4): string {
  if (v == null || !Number.isFinite(v)) return "-";
  return v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: decimals });
}

/** USDC and dollar balances: always two decimals, so columns of money line up. */
export function fmtUsdc(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "-";
  return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function shortAddr(a: string | null | undefined, n = 4): string {
  if (!a) return "-";
  return `${a.slice(0, n)}…${a.slice(-n)}`;
}

/** When a market closes: "24 Dec" this year, "7 Nov 2028" in another. */
export function fmtCloseDate(ms: number): string {
  const d = new Date(ms);
  const otherYear = d.getFullYear() !== new Date().getFullYear();
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(otherYear ? { year: "numeric" } : {}) });
}

export function fmtTime(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleTimeString("en-GB", { hour12: false });
}

export function fmtDateTime(ms: number): string {
  const d = new Date(ms);
  return `${d.toLocaleDateString("en-GB", { day: "2-digit", month: "short" })} ${d.toLocaleTimeString("en-GB", { hour12: false, hour: "2-digit", minute: "2-digit" })}`;
}

export const explorerTx = (sig: string) => `https://solscan.io/tx/${sig}`;
export const explorerAddr = (a: string) => `https://solscan.io/account/${a}`;

/**
 * Price in cents for prediction contracts: 0.62 is 62¢, 0.006 is 0.6¢, 0.997 is 99.7¢ (never a rounded 100¢,
 * which would read as a sure thing). The landing's example card uses the same rule.
 */
export const cents = (p: number | null | undefined) =>
  p == null || !Number.isFinite(p) ? "-" : `${(p * 100).toFixed(p < 0.1 || (p > 0.99 && p < 1) ? 1 : 0)}¢`;
