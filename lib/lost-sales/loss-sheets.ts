import { CLAIM_STATUS_LABELS } from "@/lib/invoice-claims/display";
import type { Sheet } from "@/lib/reporting/workbook";
import { OUTCOMES } from "./loss-core";
import type { LossReport } from "./loss-report";

/** Milestone 95 -- the Lost sales, claims and returns report as sheets. A part that could not be read is named, not left out. */
export function lossSheets(r: LossReport, f: { from: string; to: string; currency: string }): Sheet[] {
  const { shortage: s, claims: c, returns: b, credits } = r;
  const withCost = b !== null && b.loss !== null;
  const summary: (string | number | null)[][] = [["From", f.from], ["To", f.to], ["Currency", f.currency]];
  if (s) summary.push(["Lost sales, estimate at order prices", s.totals.lost], ["Asked for on compared orders", s.totals.asked], ["Orders not compared yet, not counted", String(s.waiting)]);
  if (c) summary.push(["Claimed by customers", c.raised.claimed], ["  rejected", c.raised.rejected], ["  settled without a credit note", c.raised.settledWithout], ["  still open", c.raised.open], ["  credited by SAP on these claims", c.raised.credited], ["Open claims now, any date", c.now.claimed], ["Approved but not credited in SAP, any date", c.now.owed]);
  if (credits) summary.push(["SAP credit notes of these dates", credits.amount], ["  linked to no claim", credits.unlinkedAmount]);
  if (b) summary.push(["Came back at delivery, at order price", b.back], ["  resold or back in stock", b.stock], ["  thrown away", b.thrown], ["  not recorded", b.unknown]);
  if (withCost) summary.push(["Loss on goods thrown away, at purchase cost", b.loss]);
  if (r.failed.length > 0) summary.push(["Could not be loaded", r.failed.join(", ")]);
  summary.push(["Note", "Estimates, disputes and real losses. Rejected goods can also be in a claim. Never add them together."]);
  return [
    { title: "Summary", head: ["Figure", "Value"], money: [1], rows: summary },
    ...(s ? [
      { title: "Lost by product", head: ["Product", "Unit", "Ordered", "Not supplied", "Orders", "Orders short", "Lost", "Share of the loss %"], money: [6], rows: s.products.map((p) => [p.product, p.unit, p.ordered, p.short, p.orders, p.ordersShort, p.lost === 0 ? "No price" : p.lost, p.share]) },
      { title: "Lost by customer", head: ["Customer", "Orders", "Orders short", "Asked for", "Lost", "Not supplied %"], money: [3, 4], rows: s.customers.map((x) => [x.customer, x.orders, x.ordersShort, x.asked, x.lost, x.lostPercent]) },
      { title: "Short lines", head: ["Order", "Order date", "Customer", "SAP item code", "Product", "Unit", "Ordered", "Not supplied", "Lost"], money: [8], rows: s.lines.map((l) => [l.reference, l.day, l.customer, l.sapItemCode, l.product, l.unit, l.ordered, l.short, l.lost ?? "No price"]) },
    ] : []),
    ...(c ? [{ title: "Claims", head: ["Claim", "Customer", "Raised", "Against", "Reason", "Products", "Status", "Open now", "Days", "Claimed", "Approved", "Credited", "Raised in these dates"], money: [9, 10, 11], rows: c.rows.map((x) => [x.reference, x.customer, x.day, x.document, x.reasons.join(", "), x.products.join(", "), CLAIM_STATUS_LABELS[x.status] ?? x.status, x.open ? "Yes" : "No", x.open ? x.age : x.days, x.claimed, x.approved, x.credited, c.raisedIds.includes(x.id) ? "Yes" : "No"]) }] : []),
    ...(b ? [{ title: "Returned goods", head: ["Order", "Delivered", "Customer", "Product", "Unit", "Came back", "Order value", "Reason", "What happened", "Thrown away", ...(withCost ? ["Loss at purchase cost"] : []), "Claim"], money: [6, ...(withCost ? [10] : [])], rows: b.rows.map((x) => [x.reference, x.day, x.customer, x.product, x.unit, x.quantity, x.value ?? "No price", x.reason, OUTCOMES[x.outcome], x.thrownQuantity, ...(withCost ? [x.outcome === "stock" ? 0 : (x.loss ?? "Not known")] : []), x.claim?.reference ?? null]) }] : []),
  ];
}
