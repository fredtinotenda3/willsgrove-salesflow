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

/**
 * Units that all mean "one of the product's own pack": a price sheet that says 2.01 for "APPLES 1.5KG" is a cost
 * per pack, whether the product's unit is written EA, PKT, PNT, PAC, POC, NET, HEAD (SAP prints a 2Kg Net as PKT, a cabbage head as EA)... Weight units (KG, G) and BOX are never
 * part of this group, so a per-kg cost is never applied to a pack or the other way round.
 */
const PACK_UNITS = new Set(["EA", "EACH", "PCS", "PKT", "PNT", "PAC", "PACK", "PTN", "PNP", "POC", "BNC", "NET", "HEAD", "TUB", "BAG"]);

function normaliseUnit(unit: string): string {
  const u = unit.trim().toUpperCase();
  return PACK_UNITS.has(u) ? "EA" : u;
}

/** A cost on file applies to a line only when it is priced in the line's own unit (pack units count as one unit). */
export function costUnitMatches(costUnit: string, lineUnit: string): boolean {
  return lineUnit.trim() !== "" && normaliseUnit(costUnit) === normaliseUnit(lineUnit);
}

/**
 * Milestone 33: true when a line's unit cost is above its unit price (both valid numbers), i.e. the goods would be
 * sold below what they cost and the line's contribution is negative before any trip cost. False when either is
 * missing or not a number -- nothing is guessed.
 */
export function costAbovePrice(unitPrice: string, unitCost: string): boolean {
  const p = parseScaled(unitPrice);
  const c = parseScaled(unitCost);
  return p !== null && c !== null && c > p;
}
