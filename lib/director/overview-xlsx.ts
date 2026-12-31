import type { DirectorOverview } from "@/lib/director/overview";
import { reportWorkbook, type Sheet } from "@/lib/reporting/workbook";

/** Milestone 92 -- the Director page as an Excel file: the same read, one sheet per part, money as numbers so it can be added up. */
export async function overviewWorkbook(r: DirectorOverview): Promise<Buffer> {
  const sheets: Sheet[] = [];
  const add = (title: string, head: string[], rows: Sheet["rows"], money: number[] = []) => sheets.push({ title, head, rows, money });
  const figures = [...r.figures.period.map((f) => [r.period.label, f] as const), ...r.figures.position.map((f) => ["Right now", f] as const)];
  add("Figures", ["When", "Figure", "Value", "Before", "Change", "Detail"], [...figures.map(([when, f]) => [when, f.label, f.value ?? "Not loaded", f.before, f.change?.text ?? null, f.detail]), ["", "Compared with", r.before.label, null, null, "All money is USD"], ...(r.failed.length ? [["", "Could not be loaded", r.failed.join(", "), null, null, null]] : [])]);
  add("Needs you", ["Problem", "USD at stake", "Evidence", "What to do"], r.problems.map((p) => [p.title, p.amount, p.evidence, p.action]), [1]);
  if (r.waiting) add("Waiting now", ["Step", "Orders", ...(r.waiting.rows[0]?.bands.map((b) => b.name) ?? []), "Late", "Oldest, days"], r.waiting.rows.map((w) => [w.name, w.count, ...w.bands.map((b) => b.count), w.late, w.oldestDays]));
  if (r.sales) add("Orders by day", ["Order date", "Orders", "Ordered", "Invoiced", "Not supplied", "Waiting for invoice", "Other difference"], r.sales.points.map((p) => [p.bucket, p.orders, p.ordered, p.invoiced, p.lost, p.waiting, p.other]), [2, 3, 4, 5, 6]);
  if (r.trips) add("Trips", ["Trip", "Route", "Contribution", "Note"], r.trips.known.map((t) => [t.reference, t.route, t.amount, t.note]), [2]);
  if (r.customers) add("Customers", ["Customer", "Orders", "Ordered"], r.customers.map((c) => [c.name, c.orders, c.value]), [2]);
  if (r.products) add("Not supplied", ["Product", "Unit", "Ordered", "Not supplied", "Lost", "Orders short"], r.products.map((p) => [p.product, p.unit, p.ordered, p.short, p.lost, p.ordersShort]), [4]);
  return reportWorkbook(sheets, r.generatedAt);
}
