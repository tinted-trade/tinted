import { token } from "@/lib/token";

/* Formatting shared by the server-rendered page and the buyback log, which updates in the browser. */

export const num = (n: number, d = 0) => n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
/** "1.5 SOL, 120.00 USDC": what the buybacks spent, by token. */
export const spentLabel = (sol: number, usdc: number) =>
  [sol ? `${num(sol, sol < 10 ? 4 : 2)} SOL` : null, usdc ? `${num(usdc, 2)} USDC` : null].filter(Boolean).join(", ");

export function Addr({ value, kind }: { value: string | null; kind: "token" | "account" }) {
  if (!value) return <span className="faint">At launch</span>;
  return (
    <a className="tk-addr" href={kind === "token" ? token.explorer.token(value) : token.explorer.account(value)} target="_blank" rel="noopener noreferrer">
      <span className="addr">{short(value)}</span>
    </a>
  );
}
