/**
 * Reads an import invoice ("HARARE INVOICE L119") into cost lines and works out
 * what each line costs per unit, WITHOUT guessing.
 *
 * An invoice line is priced per carton / box. The system prices by the product's
 * own unit (KG, EA...). The two only meet when the pack size is stated in the
 * name ("SWEET MELONS*6" = 6 each, "CARROTS RUGANI 10*1KG" = 10 kg, "DATES 10KG").
 * Fruit sold in cartons coded "T12D", "M18T", "J09T" does not say how many kg it
 * holds, so its per-unit cost stays blank until a person supplies the pack size.
 * No part of this file touches the database.
 */

export type InvoiceLine = { rowNumber: number; item: string; units: number; retail: number; costing: number };
export type Invoice = { date: string | null; reference: string | null; lines: InvoiceLine[]; problems: string[] };

const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};
const text = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

function isoDate(v: unknown): string | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  return null;
}

/** `grid[r][c]`, zero based, as read from the first sheet. */
export function parseInvoiceGrid(grid: readonly (readonly unknown[])[]): Invoice {
  const problems: string[] = [];
  let date: string | null = null;
  let reference: string | null = null;
  for (const row of grid.slice(0, 3)) {
    for (const cell of row) {
      date ??= isoDate(cell);
      const t = text(cell);
      if (!reference && /^[A-Z]{2,4}\s?\d{2,4}$/.test(t)) reference = t;
    }
  }
  const headerAt = grid.findIndex((row) => row.some((c) => text(c).toUpperCase() === "ITEM") && row.some((c) => text(c).toUpperCase().startsWith("COSTING")));
  if (headerAt < 0) return { date, reference, lines: [], problems: ["No header row with ITEM and COSTING++ was found."] };
  const header = grid[headerAt].map((c) => text(c).toUpperCase());
  const col = (name: string) => header.findIndex((h) => h.startsWith(name));
  const cItem = col("ITEM"), cUnits = col("UNITS"), cRetail = col("RETAIL"), cCost = col("COSTING");
  if ([cItem, cUnits, cRetail, cCost].some((c) => c < 0)) return { date, reference, lines: [], problems: ["The header row needs ITEM, UNITS, RETAIL and COSTING++ columns."] };
  const lines: InvoiceLine[] = [];
  for (let r = headerAt + 1; r < grid.length; r += 1) {
    const row = grid[r];
    const item = text(row[cItem]);
    const costing = num(row[cCost]);
    const retail = num(row[cRetail]);
    const units = num(row[cUnits]);
    if (!item) continue; // totals and blanks
    if (costing === null || retail === null || units === null) { problems.push(`Row ${r + 1} (${item}): missing units or price, left out.`); continue; }
    if (costing <= 0 || retail <= 0 || units <= 0) { problems.push(`Row ${r + 1} (${item}): zero or negative figure, left out.`); continue; }
    lines.push({ rowNumber: r + 1, item: item.replace(/\s+/g, " "), units, retail, costing });
  }
  return { date, reference, lines, problems };
}

export type Pack = { qty: number; unit: "KG" | "EA"; basis: string } | null;

const CARTON_CODE = /^(?:T|M|J)\d{2}[A-Z]$/;

export function familyOf(item: string): { family: string; carton: boolean; pack: Pack } {
  const name = item.toUpperCase().replace(/\s+/g, " ").trim();
  const tokens = name.split(" ");
  const codeAt = tokens.findIndex((t) => CARTON_CODE.test(t));
  if (codeAt > 0) return { family: tokens.slice(0, codeAt).join(" "), carton: true, pack: null };
  const multi = name.match(/^(.*?)\s*(\d+)\s*\*\s*(\d+(?:\.\d+)?)\s*KG$/);
  if (multi) return { family: multi[1].trim(), carton: false, pack: { qty: Number(multi[2]) * Number(multi[3]), unit: "KG", basis: `${multi[2]} x ${multi[3]}KG per carton` } };
  const kg = name.match(/^(.*?)\s*(\d+(?:\.\d+)?)\s*KG$/);
  if (kg) return { family: kg[1].trim(), carton: false, pack: { qty: Number(kg[2]), unit: "KG", basis: `${kg[2]}KG per carton` } };
  const each = name.match(/^(.*?)\s*\*\s*(\d+)$/);
  if (each) return { family: each[1].trim(), carton: false, pack: { qty: Number(each[2]), unit: "EA", basis: `${each[2]} per carton (counted as each)` } };
  return { family: name, carton: false, pack: null };
}

export type CostBasis = "costing" | "retail";

export type FamilyCost = {
  family: string;
  examples: string[];
  invoiceDate: string | null;
  invoiceRef: string | null;
  cartonCost: string;
  basis: CostBasis;
  cartons: number;
  pack: Pack;
  carton: boolean;
  /** Per-unit cost when the pack size is stated; null when it is not. */
  unitCost: string | null;
  unit: "KG" | "EA" | null;
  /** Older invoices' carton cost for the same family, newest first, for reference only. */
  earlier: string[];
};

const round4 = (n: number) => (Math.round(n * 10000) / 10000).toFixed(4);

/**
 * One cost per family from the NEWEST invoice that carries it (weighted by
 * cartons across that invoice's sizes and producers). Older invoices are kept
 * only as a reference column.
 */
export function familyCosts(invoices: readonly Invoice[], basis: CostBasis): FamilyCost[] {
  const perFamily = new Map<string, { date: string; ref: string | null; cost: number; cartons: number; examples: Set<string>; pack: Pack; carton: boolean }[]>();
  for (const inv of invoices) {
    const byFamily = new Map<string, { sum: number; cartons: number; examples: Set<string>; pack: Pack; carton: boolean }>();
    for (const line of inv.lines) {
      const f = familyOf(line.item);
      const price = basis === "costing" ? line.costing : line.retail;
      const cur = byFamily.get(f.family) ?? { sum: 0, cartons: 0, examples: new Set<string>(), pack: f.pack, carton: f.carton };
      cur.sum += price * line.units;
      cur.cartons += line.units;
      cur.examples.add(line.item);
      byFamily.set(f.family, cur);
    }
    for (const [family, v] of byFamily) {
      const list = perFamily.get(family) ?? [];
      list.push({ date: inv.date ?? "", ref: inv.reference, cost: v.sum / v.cartons, cartons: v.cartons, examples: v.examples, pack: v.pack, carton: v.carton });
      perFamily.set(family, list);
    }
  }
  const out: FamilyCost[] = [];
  for (const [family, list] of perFamily) {
    list.sort((a, b) => b.date.localeCompare(a.date));
    const [latest, ...older] = list;
    out.push({
      family,
      examples: [...latest.examples].slice(0, 3),
      invoiceDate: latest.date || null,
      invoiceRef: latest.ref,
      cartonCost: round4(latest.cost),
      basis,
      cartons: latest.cartons,
      pack: latest.pack,
      carton: latest.carton,
      unitCost: latest.pack ? round4(latest.cost / latest.pack.qty) : null,
      unit: latest.pack ? latest.pack.unit : null,
      earlier: older.map((o) => round4(o.cost)),
    });
  }
  return out.sort((a, b) => a.family.localeCompare(b.family));
}

/** The words the product matcher should see for a family (apple varieties are written in short form on the invoice). */
export function matchQuery(family: string): string {
  const f = family.toUpperCase();
  if (/^(FUJI|C\/PINK|C\/RED|T\/RED|G\/DEL|G\/SMITH|R\/GALA)\b/.test(f)) return `APPLE ${family}`;
  return family.replace(/\s\d$/, "");
}
