/**
 * Order-line cost arithmetic (pure, no floats). Money is kept as scaled
 * integers (4 decimals), the same convention the rest of the codebase uses.
 */
const PATTERN = /^\d+(\.\d{1,4})?$/;
const SCALE = BigInt(10_000);

export function parseScaled(value: string): bigint | null {
  const t = value.trim();
  if (!PATTERN.test(t)) return null;
  const [i, f = ""] = t.split(".");
  return BigInt(i) * SCALE + BigInt(f.padEnd(4, "0"));
}

export function formatScaled(v: bigint, minDecimals = 0): string {
  const i = v / SCALE;
  let f = (v % SCALE).toString().padStart(4, "0").replace(/0+$/, "");
  if (f.length < minDecimals) f = f.padEnd(minDecimals, "0");
  return f.length > 0 ? `${i}.${f}` : `${i}`;
}

/** quantity x unit cost, shown to 2 decimals (rounded half up), or null when either is not a number. */
export function totalCost(quantity: string, unitCost: string): string | null {
  const q = parseScaled(quantity);
  const u = parseScaled(unitCost);
  if (q === null || u === null) return null;
  const cents = (q * u + BigInt(500_000)) / BigInt(1_000_000); // 4dp x 4dp = 8dp -> 2dp
  return formatScaled(cents * BigInt(100), 2);
}

/** The unit cost implied by a typed total (total / quantity, 4 decimals, rounded half up); null when quantity is zero or a value is not a number. */
export function unitCostFromTotal(quantity: string, total: string): string | null {
  const q = parseScaled(quantity);
  const t = parseScaled(total);
  if (q === null || t === null || q === BigInt(0)) return null;
  const scaled = (t * SCALE * BigInt(2) + q) / (q * BigInt(2));
  return formatScaled(scaled);
}

/** A cost on file applies to a line only when it is priced in the line's own unit. */
export function costUnitMatches(costUnit: string, lineUnit: string): boolean {
  return costUnit.trim().toUpperCase() === lineUnit.trim().toUpperCase() && lineUnit.trim() !== "";
}
