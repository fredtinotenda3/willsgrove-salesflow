import type { Sheet } from "@/lib/reporting/workbook";
import { REASONS, REASON_NAMES, type Group, type OrderReport } from "./report-core";

/** Milestone 94 -- Order against invoice as sheets: the figures of the page, with a column for every reason. */
export function orderReportSheets(r: OrderReport, f: { from: string; to: string; currency: string }): Sheet[] {
  const HEAD = ["Ordered", ...REASONS.map((k) => REASON_NAMES[k]), "Invoiced"];
  const cells = (x: Group) => [x.ordered, ...REASONS.map((k) => x.parts[k] ?? 0), x.invoiced];
  const money = (first: number) => HEAD.map((_, i) => first + i);
  const t = r.totals;
  return [
    { title: "Summary", head: ["Figure", "Value"], money: [1], rows: [["Orders from", f.from], ["to", f.to], ["Currency", f.currency], ["Orders", String(t.orders)], ["Compared with their invoice", String(t.compared)], ["Ordered", t.ordered], ...REASONS.map((k) => [REASON_NAMES[k], t.parts[k] ?? 0]), ["Invoiced", t.invoiced], ["Invoiced, but not on the order (not in the figures above)", r.unlinkedValue], ["Note", "Before VAT, by order date. Not supplied is an estimate at order prices."]] },
    { title: "Products", head: ["Product", "Unit", "Quantity ordered", "Quantity invoiced", ...HEAD, "Supplied %"], money: money(4), rows: r.products.map((x) => [x.label, x.unit, x.orderedQuantity, x.invoicedQuantity ?? "Other unit", ...cells(x), x.supplied]) },
    { title: "Customers", head: ["Customer", "Orders", ...HEAD, "Supplied %"], money: money(2), rows: r.customers.map((x) => [x.label, x.orders, ...cells(x), x.supplied]) },
    { title: "Orders", head: ["Order", "PO", "Customer", "Date", "Invoices", "Compared", ...HEAD, "Supplied %"], money: money(6), rows: r.orders.map((o) => [o.label, o.po, o.customer, o.day, o.invoices.join(", "), o.compared ? "Yes" : "No", ...cells(o), o.supplied]) },
    { title: "Lines that differ", head: ["Order", "Customer", "Date", "Invoices", "Product", "Unit", "Ordered", "Invoiced", "Order price", "Invoice price", "Order value", "Invoice value", "Difference", "Why", "Note"], money: [8, 9, 10, 11, 12], rows: r.lines.map((l) => [l.reference, l.customer, l.day, l.invoices.join(", "), l.product, l.unit, l.ordered, l.invoiced, l.orderPrice, l.invoicePrice, l.orderValue, l.invoiceValue, l.difference, l.reasons.map((k) => REASON_NAMES[k]).join(", "), l.note]) },
    { title: "Not on the order", head: ["Invoice", "Order", "Customer", "Product on the invoice", "Quantity", "Unit", "Invoiced"], money: [6], rows: r.unlinked.map((u) => [u.invoice, u.reference, u.customer, u.product, Number(u.quantity), u.unit, Number(u.value)]) },
  ];
}
