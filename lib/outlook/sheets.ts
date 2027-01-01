import type { Sheet } from "@/lib/reporting/workbook";
import { PRIORITY_LABELS, RESPONSIBLE_FUNCTION_LABELS } from "@/lib/management-intelligence/types";
import { STANDING_LABELS, addDays, mondayOf } from "./analysis";
import type { BusinessOutlook } from "./queries";
import { CONFIDENCE_LABELS, METHOD_LABELS, NEXT_WEEK } from "./stats";

/** Milestone 97 -- Forecast and advice as sheets. What is expected is always named so, next to its range. */
export function outlookSheets(d: BusinessOutlook): Sheet[] {
  const f = d.sales.forecast;
  const thisWeek = mondayOf(d.today);
  const notes = [d.staleInvoices, d.staleOrders, f.ok ? `Forecast: ${METHOD_LABELS[f.method]}; it missed by ${f.missPercent}% on average in ${f.tests} past weeks.` : `No forecast: ${f.reason}`, "Forecasts are estimates, not promises."].filter((x) => x !== null);
  return [
    { title: "Sales by week", head: ["Week of", `Invoiced ${d.currency}`, `Expected ${d.currency}`, "Low", "High"], money: [1, 2, 3, 4], rows: [...d.sales.weeks.map((w) => [w.week, w.amount, null, null, null]), ...(f.ok ? f.points.map((p, i) => [addDays(thisWeek, 7 * i), null, p.expected, p.low, p.high]) : []), ...notes.map((n) => [n, null, null, null, null])] },
    { title: "What to buy", head: ["Product", "Unit", "Ordered last week", `Expected in the week of ${addDays(thisWeek, 7)}`, "Low", "High", "Usually missing %", "Expected shortage", `Its value ${d.currency}`, "Confidence"], money: [8], rows: d.products.map((p) => { const n = p.forecast.ok ? p.forecast.points[NEXT_WEEK]! : null; return [p.name, p.unit, p.lastWeek, n?.expected ?? null, n?.low ?? null, n?.high ?? null, p.missingRate === null ? null : Math.round(p.missingRate * 100), p.expectedMissing, p.missingValue, p.forecast.ok ? CONFIDENCE_LABELS[p.forecast.confidence] : p.forecast.reason]; }) },
    { title: "Customers", head: ["Customer", "Standing", "Why", "Last order", "Days since", "Usual days between orders", "Not supplied %", "Claims, 26 weeks", "Invoiced, last 8 weeks", "Invoiced, 8 weeks before"], money: [8, 9], rows: d.customers.map((c) => [c.name, STANDING_LABELS[c.standing], c.reasons.join(". "), c.lastOrder, c.daysSince, c.usualGap, c.missingPercent, c.claims, c.recent, c.earlier]) },
    ...(d.change ? [{ title: "Why sales changed", head: ["Customer or product", "", "4 weeks before", "Last 4 weeks", "Change"], money: [2, 3, 4], rows: [...d.change.customers.map((r) => [r.name, "Customer", r.before, r.now, r.change]), ...d.change.products.map((r) => [r.name, "Product", r.before, r.now, r.change])] }] : []),
    { title: "Prices to check", head: ["Invoice", "Date", "Customer", "Product", "Unit", "Price", "Usual price", "Difference %", "On this line"], money: [5, 6, 8], rows: d.oddPrices.map((o) => [o.invoice, o.date, o.customer, o.product, o.unit, o.price, o.usual, o.percent, o.effect]) },
    { title: "Advice", head: ["Priority", "What", "Finding", "What to do", "Who", "By when"], rows: d.intelligence.findings.map((x) => [PRIORITY_LABELS[x.priority], x.title, x.finding, x.recommendedAction, RESPONSIBLE_FUNCTION_LABELS[x.responsibleFunction], x.timeframe]) },
  ];
}
