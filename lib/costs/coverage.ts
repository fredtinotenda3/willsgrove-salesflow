import { resolveEffectiveCost, type CostRow } from "@/lib/costs/product-cost";

/**
 * Milestone 19C -- product cost coverage (pure).
 *
 * Which of the products we actually sell have a cost we can use? A product's
 * cost is usable for a sale only when a dated cost exists in USD AND it is in
 * the unit the product is sold in. Anything else blanks the contribution of
 * every order that carries it, so each gap is listed for correction: a cost
 * in the wrong unit is never converted by guesswork.
 */

export const COVERAGE_CURRENCY = "USD";

export type SoldProduct = { productId: string; itemCode: string | null; name: string; unit: string; lines: number };
export type CoverageStatus = "COSTED" | "NO_COST" | "UNIT_DIFFERS";
export type CoverageRow = SoldProduct & { status: CoverageStatus; costUnit: string | null; unitCost: string | null; costDate: string | null; costAgeDays: number | null };

export type Coverage = {
  total: number;
  costed: number;
  noCost: number;
  unitDiffers: number;
  rows: CoverageRow[];
};

function ageDays(costDate: string, onDate: string): number {
  return Math.max(0, Math.round((new Date(`${onDate}T00:00:00Z`).getTime() - new Date(`${costDate}T00:00:00Z`).getTime()) / 86_400_000));
}

export function classifyCoverage<R extends CostRow & { productId: string }>(sold: readonly SoldProduct[], costs: readonly R[], asOf: string): Coverage {
  const byProduct = new Map<string, R[]>();
  for (const c of costs) byProduct.set(c.productId, [...(byProduct.get(c.productId) ?? []), c]);
  const rows: CoverageRow[] = sold.map((p) => {
    const row = resolveEffectiveCost(byProduct.get(p.productId) ?? [], COVERAGE_CURRENCY, asOf);
    if (!row) return { ...p, status: "NO_COST", costUnit: null, unitCost: null, costDate: null, costAgeDays: null };
    const costDate = (typeof row.effectiveFrom === "string" ? row.effectiveFrom : row.effectiveFrom.toISOString()).slice(0, 10);
    const same = row.unitOfMeasure.trim().toUpperCase() === p.unit.trim().toUpperCase();
    return { ...p, status: same ? "COSTED" : "UNIT_DIFFERS", costUnit: row.unitOfMeasure, unitCost: String(row.unitCost), costDate, costAgeDays: ageDays(costDate, asOf) };
  });
  // Gaps first, so the page shows what needs fixing before what is fine.
  const rank: Record<CoverageStatus, number> = { NO_COST: 0, UNIT_DIFFERS: 1, COSTED: 2 };
  rows.sort((a, b) => rank[a.status] - rank[b.status] || b.lines - a.lines || a.name.localeCompare(b.name));
  return {
    total: rows.length,
    costed: rows.filter((r) => r.status === "COSTED").length,
    noCost: rows.filter((r) => r.status === "NO_COST").length,
    unitDiffers: rows.filter((r) => r.status === "UNIT_DIFFERS").length,
    rows,
  };
}

function csvCell(value: string): string {
  // Quote when needed, and defuse spreadsheet formulas in text the business typed (item names).
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * The cost-import template, pre-filled with item code and selling unit for
 * every product that has no usable cost. Unit Cost is left empty for the
 * business to fill. Header names are the ones the cost importer already
 * recognises, so the column mapping is suggested correctly.
 */
export function buildCostTemplateCsv(rows: readonly CoverageRow[], effectiveFrom: string): string {
  const header = ["Item Code", "Item Name", "UoM", "Unit Cost", "Currency", "Effective From", "Note"];
  const lines = [header.map(csvCell).join(",")];
  for (const r of rows) {
    if (r.status === "COSTED" || !r.itemCode) continue;
    const note = r.status === "UNIT_DIFFERS" ? `Existing cost is per ${r.costUnit}; this product is sold per ${r.unit}` : "";
    lines.push([r.itemCode, r.name, r.unit, "", COVERAGE_CURRENCY, effectiveFrom, note].map(csvCell).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}
