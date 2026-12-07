/** Token amounts as whole base units. Money that moves is never held in a float. */

/** What someone typed, in base units. Null when it is not an amount this token can express. */
export function toUnits(text: string, decimals: number): bigint | null {
  const m = /^(\d*)(?:\.(\d*))?$/.exec(text.trim());
  if (!m || (!m[1] && !m[2])) return null;
  const frac = m[2] ?? "";
  if (frac.length > decimals) return null;
  return BigInt((m[1] || "0") + frac.padEnd(decimals, "0"));
}

/** A UI number (1.5 = 1.5 USDC) in base units, rounded down to what the token can express. */
export function numberToUnits(value: number, decimals: number): bigint {
  if (!Number.isFinite(value) || value <= 0) return 0n;
  const text = value.toFixed(Math.min(decimals, 20));
  const [whole = "0", frac = ""] = text.split(".");
  return BigInt(whole + frac.padEnd(decimals, "0").slice(0, decimals));
}

/** Base units as a UI number. Exact up to 2^53 base units, which is far beyond any desk balance. */
export function unitsToNumber(units: bigint, decimals: number): number {
  return Number(fromUnits(units, decimals));
}

/** Base units as plain digits, exact, for filling an input. */
export function fromUnits(units: bigint, decimals: number): string {
  const negative = units < 0n;
  const s = (negative ? -units : units).toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  const frac = decimals ? s.slice(-decimals).replace(/0+$/, "") : "";
  return `${negative ? "-" : ""}${frac ? `${whole}.${frac}` : whole}`;
}

/** Base units for reading: grouped thousands, cut (never rounded up) to a few decimals. */
export function showUnits(units: bigint, decimals: number, places = 6): string {
  const [whole = "0", frac = ""] = fromUnits(units, decimals).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const cut = frac.slice(0, places).replace(/0+$/, "");
  if (cut) return `${grouped}.${cut}`;
  return frac && whole === "0" ? `<0.${"0".repeat(Math.max(0, places - 1))}1` : grouped;
}
