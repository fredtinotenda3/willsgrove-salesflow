/**
 * Buying costs from import invoices ("HARARE INVOICE L117/L119/L122").
 *
 * An invoice prices a CARTON; the system prices a product per KG or per each.
 * The two are only joined by a person who confirms the product and the pack, so
 * this runs in two steps and never guesses:
 *
 *   1. PREPARE (reads the invoices and the item list, no database, writes a CSV):
 *        npx tsx --conditions=react-server scripts/invoice-costs.ts prepare "C:\path\L117.xlsx" "C:\path\L119.xlsx" "C:\path\L122.xlsx"
 *      Options: --basis costing|retail   (default costing = the COSTING++ column, landed cost)
 *               --out business-data/prices/invoice-costs-review.csv
 *      Open the CSV, and on each row you are sure of: check PRODUCT_CODE, UNIT_COST and UNIT, then put Y in LOAD.
 *
 *   2. LOAD (database):
 *        npx tsx --conditions=react-server scripts/invoice-costs.ts load business-data/prices/invoice-costs-review.csv
 *      Dry run by default; add --confirm to save. Only rows marked Y are read.
 *      Options: --from 2026-12-14   date the costs apply from (default today, Harare)
 *               --replace-existing  also add a newer cost for products that already have one (default: only products with no cost)
 *
 * A cost is never overwritten: a new cost is a newer dated entry. A row is refused when its product is unknown, its
 * unit differs from the product's own unit, or the same product appears twice.
 */
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { parseCsvRecords, stripBom } from "@/lib/csv-parser";
import { familyCosts, matchQuery, parseInvoiceGrid, type CostBasis, type Invoice } from "@/lib/pricing/invoice-cost-core";
import { buildProductIndex, matchSheetName } from "@/lib/pricing/sheet-match-core";

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const q = (cells: (string | number | null)[]) => cells.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",");
const HEADER = ["LOAD", "FAMILY", "INVOICE_LINES", "INVOICE_DATE", "COST_PER_CARTON", "CARTONS", "PACK", "PRODUCT_CODE", "PRODUCT_NAME", "MATCH", "UNIT_COST", "UNIT", "SUGGESTION_1", "CODE_1", "SUGGESTION_2", "CODE_2", "SUGGESTION_3", "CODE_3", "EARLIER_CARTON_COSTS"];

async function readInvoice(file: string): Promise<Invoice> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(file) as unknown as ArrayBuffer);
  const ws = wb.worksheets[0];
  const grid: unknown[][] = [];
  ws.eachRow({ includeEmpty: true }, (row) => {
    const cells: unknown[] = [];
    row.eachCell({ includeEmpty: true }, (cell, i) => {
      const v = cell.value;
      cells[i - 1] = v && typeof v === "object" && "result" in (v as object) ? (v as { result: unknown }).result : v;
    });
    grid[row.number - 1] = cells;
  });
  for (let i = 0; i < grid.length; i += 1) grid[i] ??= [];
  const inv = parseInvoiceGrid(grid);
  console.log(`${file}: ${inv.reference ?? "?"} dated ${inv.date ?? "?"}, ${inv.lines.length} lines${inv.problems.length ? `, ${inv.problems.length} problem(s): ${inv.problems.join("; ")}` : ""}`);
  return inv;
}

async function prepare(files: string[]) {
  if (files.length === 0) throw new Error("Give at least one invoice .xlsx file.");
  const basis = (arg("basis") ?? "costing") as CostBasis;
  if (basis !== "costing" && basis !== "retail") throw new Error("--basis must be costing or retail.");
  const invoices = [];
  for (const f of files) invoices.push(await readInvoice(f));
  const families = familyCosts(invoices, basis);
  const recs = parseCsvRecords(stripBom(readFileSync("business-data/items-import.csv", "utf8")));
  const products = recs.slice(1).filter((r) => r[1]).map((r) => ({ id: r[0], code: r[0], name: r[1], unit: null }));
  const index = buildProductIndex(products);
  const rows = families.map((f) => {
    const m = matchSheetName(index, new Map(), matchQuery(f.family));
    const top = m.candidates[0];
    const sure = m.status !== "CHOOSE" && top;
    return q(["", f.family, f.examples.join(" | "), f.invoiceDate, f.cartonCost, f.cartons, f.pack?.basis ?? (f.carton ? "carton weight not on the invoice" : "pack size not on the invoice"), sure ? top.code : "", sure ? top.name : "", m.status, f.unitCost ?? "", f.unit ?? "", ...[0, 1, 2].flatMap((i) => [m.candidates[i]?.name ?? "", m.candidates[i]?.code ?? ""]), f.earlier.join(" ; ")]);
  });
  const out = arg("out") ?? "business-data/prices/invoice-costs-review.csv";
  writeFileSync(out, [HEADER.join(","), ...rows].join("\r\n") + "\r\n");
  console.log(`\n${families.length} product families (${basis === "costing" ? "COSTING++" : "RETAIL"} column) written to ${out}.`);
  console.log(`UNIT_COST is filled only where the invoice name states the pack (e.g. 10*1KG, *6). Fill the rest yourself, then mark each row you have checked with Y in LOAD.`);
}

async function load(file: string) {
  const confirm = process.argv.includes("--confirm");
  const replace = process.argv.includes("--replace-existing");
  const { prisma } = await import("@/lib/prisma");
  const { addBuyingCost, businessToday, COST_CURRENCY, isRealDate } = await import("@/lib/pricing/price-admin");
  const from = arg("from") ?? businessToday();
  if (!isRealDate(from)) throw new Error("--from must be a date like 2026-12-14.");
  const recs = parseCsvRecords(stripBom(readFileSync(file, "utf8")));
  const head = recs[0].map((h) => h.trim().toUpperCase());
  const col = (n: string) => head.indexOf(n);
  const need = ["LOAD", "FAMILY", "PRODUCT_CODE", "UNIT_COST", "UNIT"].map((n) => [n, col(n)] as const);
  const bad = need.find(([, i]) => i < 0);
  if (bad) throw new Error(`The file has no ${bad[0]} column.`);
  const actor = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR", status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true, email: true } });
  if (!actor) throw new Error("No active administrator found to record as the author.");
  console.log(`${confirm ? "SAVING" : "DRY RUN (nothing is saved; add --confirm to save)"} - costs apply from ${from} - recorded as ${actor.email}`);
  const seen = new Set<string>();
  let marked = 0, added = 0, skippedHasCost = 0;
  const refused: string[] = [];
  for (const r of recs.slice(1)) {
    if (r[col("LOAD")]?.trim().toUpperCase() !== "Y") continue;
    marked += 1;
    const family = r[col("FAMILY")] ?? "?";
    const code = r[col("PRODUCT_CODE")]?.trim();
    const cost = r[col("UNIT_COST")]?.trim();
    const unit = r[col("UNIT")]?.trim().toUpperCase();
    if (!code || !cost || !unit) { refused.push(`${family}: PRODUCT_CODE, UNIT_COST and UNIT must all be filled.`); continue; }
    if (seen.has(code)) { refused.push(`${family}: product ${code} appears on more than one marked row.`); continue; }
    seen.add(code);
    const product = await prisma.product.findFirst({ where: { sapItemCode: code, status: "ACTIVE", isDemo: false }, select: { id: true, itemName: true, unitOfMeasure: true } });
    if (!product) { refused.push(`${family}: no active product with code ${code}.`); continue; }
    const own = product.unitOfMeasure?.trim().toUpperCase();
    if (own && own !== unit) { refused.push(`${family}: ${product.itemName} is sold per ${own} but the row says ${unit}.`); continue; }
    const existing = await prisma.productCost.count({ where: { productId: product.id, currency: COST_CURRENCY } });
    if (existing > 0 && !replace) { skippedHasCost += 1; console.log(`  keep   ${product.itemName} (${code}) already has a cost; not changed`); continue; }
    if (!confirm) { added += 1; console.log(`  would add  ${product.itemName} (${code}) ${cost} per ${unit}`); continue; }
    const res = await addBuyingCost({ productId: product.id, unitCost: cost, effectiveFrom: from, unit, note: "From import invoice (reviewed)." }, actor.id);
    if (res.ok) { added += 1; console.log(`  added  ${product.itemName} (${code}) ${cost} per ${unit}`); } else refused.push(`${family}: ${res.message}`);
  }
  console.log(`\nMarked Y: ${marked} | ${confirm ? "added" : "would add"}: ${added} | already had a cost, left alone: ${skippedHasCost} | refused: ${refused.length}`);
  for (const m of refused) console.log(`  refused - ${m}`);
  if (!confirm) console.log("Dry run finished. Run again with --confirm to save.");
  await prisma.$disconnect();
}

const [mode, ...rest] = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !(i > 0 && all[i - 1].startsWith("--") && ["basis", "out", "from"].includes(all[i - 1].slice(2))));
(mode === "prepare" ? prepare(rest) : mode === "load" && rest[0] ? load(rest[0]) : Promise.reject(new Error('Use: prepare "<invoice.xlsx>" ... | load "<reviewed.csv>"')))
  .catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });
