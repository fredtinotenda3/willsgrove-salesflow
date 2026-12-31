import type { ProfitabilityReport } from "@/lib/profitability/report";
import type { Result } from "@/lib/profitability/results";
import type { Sheet } from "@/lib/reporting/workbook";

/** Milestone 93 -- the Profitability page as sheets: the same rows, in the same order. */
export function profitabilitySheets(r: ProfitabilityReport): Sheet[] {
  const HEAD = ["Orders", "Sales", "Purchase cost", "Thrown away", "Trip cost", "Contribution", "% of sales"];
  const cells = (x: Result) => [x.orders, x.sales, x.purchase, x.thrown, x.tripCost, x.contribution, x.percent];
  const money = (first: number) => [1, 2, 3, 4, 5].map((i) => first + i);
  const c = r.contribution;
  return [
    { title: "Summary", head: ["Figure", "This period", "Period before"], money: [1, 2], rows: [
      ["From", r.period.from, r.period.priorFrom], ["To", r.period.to, r.period.priorTo],
      ...([["Sales", "sales"], ["Purchase cost", "purchase"], ["Thrown away", "writeOff"], ["Trip cost", "tripCost"], ["Contribution", "contribution"]] as const).map(([label, k]) => [label, c.completeTrips ? Number(c[k]) : "Not known", r.contributionBefore.completeTrips ? Number(r.contributionBefore[k]) : "Not known"]),
      ["Trips counted", `${c.completeTrips} of ${c.trips}`, `${r.contributionBefore.completeTrips} of ${r.contributionBefore.trips}`],
      ["Note", "USD. Only trips with every cost known. Overheads are not in it.", null],
    ] },
    { title: "Trips", head: ["Trip", "Left", "Route", "Truck", "Driver", ...HEAD], money: money(5), rows: r.results.trips.map((t) => { const d = r.tripDetails.get(t.key); return [t.label, d?.date ?? null, d?.route ?? null, d?.vehicle ?? null, d?.driver ?? null, ...cells(t)]; }) },
    { title: "Routes", head: ["Route", ...HEAD], money: money(1), rows: r.results.routes.map((x) => [x.label, ...cells(x)]) },
    { title: "Customers", head: ["Customer", ...HEAD], money: money(1), rows: r.results.customers.map((x) => [x.label, ...cells(x)]) },
    { title: "Products", head: ["Product", "Unit", "Quantity", "Sells at", "Costs", ...HEAD], money: [3, 4, ...money(5)], rows: r.results.products.map((x) => [x.label, x.unit, x.quantity, x.sellsAt, x.buysAt, ...cells(x)]) },
    { title: "Orders", head: ["Order", "Customer", "Trip", ...HEAD, "Invoice against order"], money: [...money(3), 10], rows: r.results.orders.map((o) => [o.label, o.customer, o.tripReference, ...cells(o), r.invoiceDifferences.byOrder.get(o.orderId) ?? null]) },
    { title: "Missing costs", head: ["Product", "Unit", "What is missing", "Lines", "Trips", "Sales waiting"], money: [5], rows: r.missing.products.map((p) => [p.product, p.unit, p.reason, p.lines, p.trips, p.sales]) },
  ];
}
