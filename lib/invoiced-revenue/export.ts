import { csvCell } from "@/lib/admin/csv";
import type { ExportLine } from "./report";

/**
 * Milestone 53 -- the invoiced-lines CSV (pure). Plain decimal numbers are written as numbers (a bare number can never
 * be a spreadsheet formula, and quoting a negative one would turn it into text); every other cell goes through the
 * shared formula-safe writer. Cost columns are present only for people who may see costs: the caller decides, the
 * columns are not merely blank.
 */
const NUMBER = /^-?\d+(\.\d+)?$/;
const cell = (v: unknown) => (typeof v === "string" && NUMBER.test(v) ? v : csvCell(v));

export function invoicedLinesCsv(lines: readonly ExportLine[], withCosts: boolean): string {
  const header = ["invoice", "invoice date", "source", "customer", "currency", "item code", "description", "quantity", "unit", "net (excl. VAT)", "order", "order unit price", "invoiced unit price", "difference per unit", "difference", "price check"];
  if (withCosts) header.push("unit buying cost", "buying cost", "gross profit");
  const rows = lines.map((l) => {
    const base: unknown[] = [l.sapDocNum, l.invoiceDate, l.source === "DOCUMENT_UPLOAD" ? "verified upload" : "SAP import", l.customer, l.currency, l.code, l.description, l.quantity, l.unit, l.net, l.orderReference, l.orderUnitPrice, l.invoicedUnitPrice, l.differencePerUnit, l.difference, l.priceCheck];
    if (withCosts) base.push(l.unitCost ?? "not costed", l.cost, l.grossProfit);
    return base;
  });
  return [header.map(csvCell).join(","), ...rows.map((r) => r.map(cell).join(","))].join("\r\n");
}
