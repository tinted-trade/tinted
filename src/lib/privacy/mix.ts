/**
 * How money leaves the privacy pool so that it does not line up with what went in.
 *
 * The pool hides which deposit paid for which withdrawal, but amounts and times are public. A deposit of 500 USDC
 * followed a minute later by a withdrawal of 500 USDC to a fresh wallet links the two wallets for anyone who looks.
 * So every move out of the pool after a deposit (add funds, cash out) is:
 *   - held for a random while first, so it does not sit next to the deposit in time;
 *   - split into a few parts of random size (larger amounts only, each part pays the relayer's flat fee);
 *   - spread out, with a random gap between the parts.
 * "Extra privacy" stretches the waits from minutes to hours.
 */

export type PrivacyLevel = "standard" | "extra";

const MIN = 60_000;
const HOUR = 60 * MIN;

/** [shortest, longest] wait before the first part, and between parts, per level. */
const WAITS: Record<PrivacyLevel, { first: [number, number]; gap: [number, number] }> = {
  standard: { first: [8 * MIN, 25 * MIN], gap: [6 * MIN, 20 * MIN] },
  extra: { first: [1 * HOUR, 4 * HOUR], gap: [20 * MIN, 90 * MIN] },
};

const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

/** How many parts an amount leaves the pool in. Each part pays the relayer's flat fee, so small amounts stay whole. */
export function partsFor(amount: number, minimumPart: number): number {
  const n = amount >= 200 ? 3 : amount >= 30 ? 2 : 1;
  // Never so many parts that one would fall under the relayer's minimum.
  return Math.max(1, Math.min(n, Math.floor(amount / Math.max(minimumPart * 1.5, 1e-9))));
}

/**
 * Splits `total` into `n` parts of random size, in cents, that add up to `total` exactly. No part is under
 * `minimumPart`, and no part is a whole number, so none of them repeats a round deposit.
 */
export function splitAmount(total: number, n: number, minimumPart: number): number[] {
  const cents = Math.round(total * 100);
  if (n <= 1) return [cents / 100];
  const floor = Math.ceil(minimumPart * 100);
  const spare = cents - floor * n;
  if (spare <= 0) return [cents / 100];
  // Random weights, kept from being too lopsided so every part is a real share of the whole.
  const w = Array.from({ length: n }, () => rand(0.6, 1.4));
  const sum = w.reduce((a, b) => a + b, 0);
  const parts = w.map((x) => floor + Math.floor((spare * x) / sum));
  parts[n - 1] = cents - parts.slice(0, -1).reduce((a, b) => a + b, 0);
  // Nudge whole-number parts off the round figure, keeping the total.
  for (let i = 0; i < n - 1; i++) {
    if (parts[i] % 100 === 0) {
      const d = 1 + Math.floor(Math.random() * 98);
      if (parts[i] - d >= floor) {
        parts[i] -= d;
        parts[n - 1] += d;
      }
    }
  }
  return parts.map((c) => c / 100);
}

/** When each of `n` parts may leave the pool, counted from `from`. */
export function scheduleParts(from: number, n: number, level: PrivacyLevel): number[] {
  const w = WAITS[level];
  const at: number[] = [];
  let t = from + rand(w.first[0], w.first[1]);
  for (let i = 0; i < n; i++) {
    at.push(Math.round(t));
    t += rand(w.gap[0], w.gap[1]);
  }
  return at;
}

/** The longest the first part can wait, for copy that says "within ...". */
export function firstWaitMax(level: PrivacyLevel): number {
  return WAITS[level].first[1];
}

/** One random number per page load, so the padding below stays the same for the same amount while a form re-renders. */
const SALT = Math.random();

/**
 * A little more than an order needs, so a withdrawal never mirrors the order's size or a deposit: a random 3 to 12
 * percent on top, at least one USDC, in cents. The same amount gets the same padding until the page reloads.
 */
export function padOrderTopUp(gross: number): number {
  const x = Math.sin((SALT * 1000 + Math.round(gross * 100)) * 12.9898) * 43758.5453;
  const r = x - Math.floor(x);
  const extra = Math.max(1, gross * (0.03 + r * 0.09));
  return Math.ceil((gross + extra) * 100) / 100;
}
