/** Pure reading of a SAP "average cost by item" list (ItemCode, Description, Avg_Cost). */

export type SapCostRow = { code: string; name: string; cost: string };
export type SapCostRead = { rows: SapCostRow[]; skipped: { line: number; code: string; reason: string }[] };

const COST_PATTERN = /^\d{1,14}(\.\d{1,4})?$/;

/** A cost as the system stores it: up to 4 decimals, greater than zero. Null when it is blank, zero, negative or not a number. */
export function readCost(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === "number" ? value : Number(String(value).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n) || n <= 0) return null;
  const fixed = n.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  return COST_PATTERN.test(fixed) ? fixed : null;
}

/** Rows as a CSV parser gives them (first row = headings) become one object per data row. */
export function rowsToRecords(grid: readonly (readonly string[])[]): Record<string, string>[] {
  const [head, ...body] = grid;
  if (!head) return [];
  return body.filter((r) => r.some((c) => (c ?? "").trim() !== "")).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

export function readSapCosts(records: readonly Record<string, string>[]): SapCostRead {
  const rows: SapCostRow[] = [];
  const skipped: SapCostRead["skipped"] = [];
  const seen = new Set<string>();
  records.forEach((rec, i) => {
    const line = i + 2;
    const pick = (...names: string[]) => {
      for (const key of Object.keys(rec)) if (names.includes(key.trim().toLowerCase().replace(/[\s_]+/g, ""))) return (rec[key] ?? "").trim();
      return "";
    };
    const code = pick("itemcode", "code", "sapitemcode");
    const name = pick("description", "itemdescription", "name");
    if (code === "") return void skipped.push({ line, code: "", reason: "No item code." });
    const cost = readCost(pick("avgcost", "averagecost", "cost"));
    if (cost === null) return void skipped.push({ line, code, reason: "No usable average cost (blank, zero or not a number)." });
    if (seen.has(code)) return void skipped.push({ line, code, reason: "The same item code appears twice; the first row is used." });
    seen.add(code);
    rows.push({ code, name, cost });
  });
  return { rows, skipped };
}
