/**
 * The privacy backends speak of "the desk" and, for Rings, "the ring". People see "Tinted wallet" and
 * "privacy pool". Every backend sentence shown in the UI goes through `uiText`.
 */
const SWAPS: [RegExp, string][] = [
  [/\bthe desk wallet's\b/gi, "the Tinted wallet's"],
  [/\bthe desk's\b/gi, "the Tinted wallet's"],
  [/\bdesk wallet\b/gi, "Tinted wallet"],
  [/\bTinted desk\b/g, "Tinted wallet"],
  [/\bdesk key\b/gi, "Tinted wallet key"],
  [/\bdesk USDC\b/gi, "Tinted wallet USDC"],
  [/\bthe desk\b/gi, "the Tinted wallet"],
  [/\bThis desk\b/g, "This Tinted wallet"],
  [/\bthis desk\b/g, "this Tinted wallet"],
  [/\bto desk\b/gi, "to the Tinted wallet"],
  [/\bon the desk\b/gi, "in the Tinted wallet"],
  [/\bprivacy rings?\b/gi, "privacy pool"],
  [/\bthe ring\b/gi, "the pool"],
  [/\bring\b/g, "pool"],
];

export function uiText(s: string): string {
  let out = s;
  for (const [re, to] of SWAPS) out = out.replace(re, to);
  // Sentence starts stay capitalised after a swap.
  return out.replace(/(^|[.!?]\s+)the Tinted wallet/g, (_m, p) => `${p}The Tinted wallet`).replace(/(^|[.!?]\s+)the pool/g, (_m, p) => `${p}The pool`);
}

/** Said once, where the Tinted wallet is created. */
export const TINTED_WALLET_NOTE =
  "A separate wallet for trading, kept encrypted in this browser. It is funded through a privacy pool, so no transaction links it to your main wallet.";
