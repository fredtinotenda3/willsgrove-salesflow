import { costUnitMatches } from "@/lib/costs/line-cost-math";
import { Prisma } from "@prisma/client";

/**
 * Milestone 17B -- product cost history and import (pure).
 *
 * A product's cost is a DATED fact per currency. The cost that applies to a
 * sale is the row with the latest effectiveFrom on or before the sale date;
 * for two rows on the same date the most recently entered wins (a correction
 * is a newer row, history is never edited). When no row applies the answer
 * is "cost not loaded" (null) -- never zero -- and true margin is not
 * computed for that line.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

export type CostRow = { currency: string; unitCost: Prisma.Decimal.Value; unitOfMeasure: string; effectiveFrom: Date | string; enteredAt: Date | string };

function dateOnly(value: Date | string): string {
  return (typeof value === "string" ? value : value.toISOString()).slice(0, 10);
}

/** The cost row that applies on `onDate` for `currency`, or null ("cost not loaded"). */
export function resolveEffectiveCost<R extends CostRow>(rows: readonly R[], currency: string, onDate: Date | string): R | null {
  const day = dateOnly(onDate);
  let best: R | null = null;
  for (const row of rows) {
    if (row.currency !== currency) continue;
    const eff = dateOnly(row.effectiveFrom);
    if (eff > day) continue;
    if (!best) {
      best = row;
      continue;
    }
    const bestEff = dateOnly(best.effectiveFrom);
    if (eff > bestEff || (eff === bestEff && new Date(row.enteredAt).getTime() > new Date(best.enteredAt).getTime())) best = row;
  }
  return best;
}

export type LineCostResult =
  | { status: "COSTED"; unitCost: string; cost: string }
  | { status: "COST_NOT_LOADED" }
  | { status: "UNIT_MISMATCH"; costUnit: string; lineUnit: string };

/** Cost of `quantity` of a line sold in `lineUnit`; only computed when the cost row is in the same unit. */
export function costLine(row: CostRow | null, quantity: Prisma.Decimal.Value, lineUnit: string): LineCostResult {
  if (!row) return { status: "COST_NOT_LOADED" };
  if (!costUnitMatches(row.unitOfMeasure, lineUnit)) return { status: "UNIT_MISMATCH", costUnit: row.unitOfMeasure, lineUnit };
  const unitCost = D(row.unitCost);
  return { status: "COSTED", unitCost: unitCost.toFixed(4), cost: unitCost.times(D(quantity)).toFixed(2) };
}

// ---------------------------------------------------------------------------
// Import: operator-confirmed column mapping
// ---------------------------------------------------------------------------

import { COST_IMPORT_FIELD_LABELS, COST_IMPORT_FIELDS, type CostColumnMapping, type CostImportField } from "@/lib/costs/import-fields";
export { COST_IMPORT_FIELD_LABELS, COST_IMPORT_FIELDS, type CostColumnMapping, type CostImportField };

const HEADER_HINTS: Record<CostImportField, RegExp> = {
  itemCode: /^(item\s*(no\.?|code|number)?|sap\s*item\s*code|item_code|itemcode|sku|product\s*code)$/i,
  unitCost: /^(unit\s*cost|cost|cost\s*price|landed\s*cost|item\s*cost|unitcost|unit_cost)$/i,
  currency: /^(currency|curr|ccy)$/i,
  unitOfMeasure: /^(uom|unit|unit\s*of\s*measure|unitofmeasure)$/i,
  effectiveFrom: /^(effective\s*(from|date)?|valid\s*from|date|effectivefrom)$/i,
  note: /^(note|notes|comment|remarks)$/i,
};

/**
 * Suggests a mapping from header names. This is only a SUGGESTION: the
 * operator sees it and confirms or changes every column before anything is
 * imported. A header used for one field is not reused for another.
 */
export function suggestCostColumnMapping(headers: readonly string[]): CostColumnMapping {
  const mapping: CostColumnMapping = {};
  const used = new Set<number>();
  for (const field of COST_IMPORT_FIELDS) {
    const index = headers.findIndex((h, i) => !used.has(i) && HEADER_HINTS[field].test(h.trim()));
    if (index >= 0) {
      mapping[field] = index;
      used.add(index);
    }
  }
  return mapping;
}

export function checkMapping(mapping: CostColumnMapping, columnCount: number): string | null {
  if (mapping.itemCode === undefined) return "Choose the column that holds the item code.";
  if (mapping.unitCost === undefined) return "Choose the column that holds the unit cost.";
  const seen = new Set<number>();
  for (const field of COST_IMPORT_FIELDS) {
    const index = mapping[field];
    if (index === undefined) continue;
    if (!Number.isInteger(index) || index < 0 || index >= columnCount) return `The column chosen for ${COST_IMPORT_FIELD_LABELS[field]} does not exist in the file.`;
    if (seen.has(index)) return "The same column cannot be used for two fields.";
    seen.add(index);
  }
  return null;
}

export type ImportProduct = { id: string; unitOfMeasure: string | null };
export type ValidCostRow = { rowNumber: number; productId: string; itemCode: string; currency: string; unitCost: string; unitOfMeasure: string; effectiveFrom: string; note: string | null };
export type CostRowError = { rowNumber: number; message: string };

const MONEY = /^\d{1,14}(\.\d{1,4})?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function parseCostDate(raw: string): string | null {
  const v = raw.trim();
  if (ISO_DATE.test(v)) {
    const d = new Date(`${v}T00:00:00Z`);
    return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : v;
  }
  // dd/mm/yyyy (the business's own date format in SAP exports)
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v);
  if (m) {
    const iso = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
    return parseCostDate(iso);
  }
  return null;
}

/**
 * Validates every data row against the confirmed mapping. A row is imported
 * only if it is entirely valid; every rejected row is reported with its row
 * number (1 = first data row after the header) and reason. Duplicate
 * (item, currency, date) pairs inside one file are rejected rather than
 * silently resolved by file order.
 */
export function validateCostImportRows(
  rows: readonly (readonly string[])[],
  mapping: CostColumnMapping,
  productsByCode: ReadonlyMap<string, ImportProduct>,
  defaults: { currency: string; effectiveFrom: string }
): { valid: ValidCostRow[]; errors: CostRowError[] } {
  const valid: ValidCostRow[] = [];
  const errors: CostRowError[] = [];
  const seen = new Map<string, number>();
  const cell = (row: readonly string[], field: CostImportField) => {
    const index = mapping[field];
    return index === undefined ? "" : (row[index] ?? "").trim();
  };
  rows.forEach((row, i) => {
    const rowNumber = i + 1;
    if (row.every((c) => (c ?? "").trim() === "")) return;
    const itemCode = cell(row, "itemCode");
    if (!itemCode) return errors.push({ rowNumber, message: "Item code is empty." });
    // SAP item codes are zero-padded numbers; Excel strips the zeros ("12" for "0012").
    const product = productsByCode.get(itemCode.toUpperCase()) ?? (/^\d+$/.test(itemCode) ? productsByCode.get(itemCode.padStart(4, "0")) : undefined);
    if (!product) return errors.push({ rowNumber, message: `Item code ${itemCode} is not in the product catalogue.` });
    const costRaw = cell(row, "unitCost").replace(/,/g, "");
    if (!MONEY.test(costRaw)) return errors.push({ rowNumber, message: `Unit cost "${cell(row, "unitCost")}" is not a number with up to 4 decimals.` });
    if (D(costRaw).lessThanOrEqualTo(0)) return errors.push({ rowNumber, message: "Unit cost must be greater than zero. Leave the product out instead: a missing cost is shown as \"cost not loaded\"." });
    const currency = (cell(row, "currency") || defaults.currency).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) return errors.push({ rowNumber, message: `Currency "${currency}" is not a three-letter code.` });
    const uomCell = cell(row, "unitOfMeasure");
    const productUom = product.unitOfMeasure?.trim() ?? "";
    if (!uomCell && !productUom) return errors.push({ rowNumber, message: "No unit of measure in the file and none on the product." });
    if (uomCell && productUom && uomCell.toUpperCase() !== productUom.toUpperCase()) return errors.push({ rowNumber, message: `Unit ${uomCell} does not match the product's selling unit ${productUom}.` });
    const unitOfMeasure = (uomCell || productUom).toUpperCase();
    const dateCell = cell(row, "effectiveFrom");
    const effectiveFrom = dateCell ? parseCostDate(dateCell) : defaults.effectiveFrom;
    if (!effectiveFrom) return errors.push({ rowNumber, message: `Effective date "${dateCell}" is not a date (use YYYY-MM-DD or DD/MM/YYYY).` });
    const key = `${product.id}|${currency}|${effectiveFrom}`;
    const earlier = seen.get(key);
    if (earlier !== undefined) return errors.push({ rowNumber, message: `Duplicate of row ${earlier} (same item, currency and date).` });
    seen.set(key, rowNumber);
    const note = cell(row, "note");
    valid.push({ rowNumber, productId: product.id, itemCode, currency, unitCost: D(costRaw).toFixed(4), unitOfMeasure, effectiveFrom, note: note ? note.slice(0, 500) : null });
  });
  // A duplicate's first occurrence must not be imported either.
  const dupKeys = new Set(errors.filter((e) => e.message.startsWith("Duplicate of row")).map((e) => Number(/row (\d+)/.exec(e.message)?.[1])));
  const kept = valid.filter((v) => !dupKeys.has(v.rowNumber));
  for (const v of valid) if (dupKeys.has(v.rowNumber)) errors.push({ rowNumber: v.rowNumber, message: "Has a duplicate later in the file (same item, currency and date)." });
  errors.sort((a, b) => a.rowNumber - b.rowNumber);
  return { valid: kept, errors };
}
