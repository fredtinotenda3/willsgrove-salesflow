export type LineUnitInput = { lineUnit: string | null | undefined; productUnit: string | null | undefined };
export type LineUnitDecision = "FILL" | "OK" | "MISMATCH" | "PRODUCT_HAS_NO_UNIT";

const norm = (u: string | null | undefined) => (u ?? "").trim().toUpperCase();

/**
 * What to do with one order line that is linked to a catalogue product:
 *  - FILL: the line's unit is blank and the product has one -> copy it.
 *  - OK: the line already uses the product's unit.
 *  - MISMATCH: the person typed another unit. Never changed here (the quantity and price were entered in that unit); only reported.
 *  - PRODUCT_HAS_NO_UNIT: nothing to copy.
 */
export function decideLineUnit({ lineUnit, productUnit }: LineUnitInput): LineUnitDecision {
  const p = norm(productUnit);
  const l = norm(lineUnit);
  if (!p) return "PRODUCT_HAS_NO_UNIT";
  if (!l) return "FILL";
  return l === p ? "OK" : "MISMATCH";
}
