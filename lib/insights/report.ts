import "server-only";
import { Prisma } from "@prisma/client";
import { isValidDateOnlyString } from "@/lib/dates";
import { addDays, localDate } from "@/lib/director/period";
import { isValidId } from "@/lib/http";
import { REASON_LABELS, type DifferenceReason } from "@/lib/invoice-differences/core";
import { inOrderUnits } from "@/lib/invoice-differences/order-units";
import { ACCEPTED_ORDER, orderDay, orderDayWhere } from "@/lib/metrics/order-day";
import { prisma } from "@/lib/prisma";
import { buildOrderReport, type OrderReport, type ReportLine, type UnlinkedLine } from "./report-core";

/** Milestone 94 -- reads the accepted orders of a period and the invoices against them. Selling figures only: no cost is read here. */
export type ReportFilters = { from: string; to: string; currency: "USD" | "ZWG"; customerId: string | null; productId: string | null };
export type OrderReportData = OrderReport & { truncated: boolean };

const MAX_ORDERS = 3000;
const MAX_DAYS = 366;

/** The last 30 days in USD unless asked otherwise; never past today's date, at most a year. */
export function parseReportFilters(read: (key: string) => string | null | undefined, now: Date): ReportFilters {
  // Links made before these reports used other names for the same filters.
  const old: Record<string, string> = { from: "dateFrom", to: "dateTo", customer: "customerId", product: "productId" };
  const get = (key: string) => read(key) || (old[key] ? read(old[key]) : undefined);
  const day = (key: string, otherwise: string) => { const v = get(key) ?? ""; return isValidDateOnlyString(v) ? v : otherwise; };
  const id = (key: string) => { const v = get(key) ?? ""; return isValidId(v) ? v : null; };
  const a = day("to", localDate(now));
  const b = day("from", addDays(a, -29));
  const [first, to] = b <= a ? [b, a] : [a, b];
  const from = first < addDays(to, -(MAX_DAYS - 1)) ? addDays(to, -(MAX_DAYS - 1)) : first;
  return { from, to, currency: get("currency") === "ZWG" ? "ZWG" : "USD", customerId: id("customer"), productId: id("product") };
}

const sum = (rows: readonly Prisma.Decimal.Value[]) => rows.reduce<Prisma.Decimal>((s, v) => s.plus(v), new Prisma.Decimal(0));

export async function getOrderReport(f: ReportFilters): Promise<OrderReportData> {
  // USD and ZWG are never added: an invoice in the other currency is not counted against the order.
  const sameCurrency = { isDemo: false, isCancelledOrReversed: false, OR: [{ currencyCode: f.currency }, { currencyCode: null }] };
  const line = f.productId ? { productId: f.productId } : {};
  const found = await prisma.customerOrder.findMany({
    where: { isDemo: false, ...ACCEPTED_ORDER, ...orderDayWhere(f.from, f.to), currency: f.currency, ...(f.customerId ? { customerId: f.customerId } : {}), lines: { some: line } },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: MAX_ORDERS + 1,
    select: {
      id: true, reference: true, customerPoReference: true, orderDate: true, createdAt: true, comparedAt: true, salesperson: { select: { id: true, name: true } }, customer: { select: { id: true, name: true } },
      assignedSapInvoices: { where: sameCurrency, select: { sapDocNum: true, lines: { where: { matchedOrderLineId: null }, select: { sapItemDescription: true, unitOfMeasure: true, quantityInvoiced: true, netAmount: true, lineTotal: true } } } },
      lines: {
        where: line, orderBy: { lineNumber: "asc" },
        select: {
          productId: true, requestedQuantity: true, requestedUnitCode: true, approvedUnitPrice: true, customerUnitPrice: true, originalProductDescription: true, product: { select: { itemName: true } },
          matchedSapInvoiceLines: { where: { sapInvoice: sameCurrency }, select: { sapItemDescription: true, unitOfMeasure: true, quantityInvoiced: true, netAmount: true, lineTotal: true, sapInvoice: { select: { sapDocNum: true } } } },
          invoiceDifferences: { orderBy: { createdAt: "desc" }, take: 1, select: { reason: true, note: true } },
          unfulfilledDemands: { where: { isDemo: false, status: { not: "SUPERSEDED" } }, select: { confirmedLostQuantity: true, estimatedUnitPrice: true } },
        },
      },
    },
  });

  const lines: ReportLine[] = [];
  const unlinked: UnlinkedLine[] = [];
  for (const o of found.slice(0, MAX_ORDERS)) {
    const invoices = [...new Set([...o.assignedSapInvoices.map((i) => i.sapDocNum), ...o.lines.flatMap((l) => l.matchedSapInvoiceLines.map((m) => m.sapInvoice.sapDocNum))])].sort();
    for (const l of o.lines) {
      const price = l.approvedUnitPrice ?? l.customerUnitPrice;
      const own = l.matchedSapInvoiceLines.map((m) => inOrderUnits({ quantity: m.quantityInvoiced, unit: m.unitOfMeasure, description: m.sapItemDescription }, l.requestedUnitCode));
      const unit = (l.requestedUnitCode ?? "").trim().toUpperCase();
      const reason = l.invoiceDifferences[0];
      lines.push({
        orderId: o.id, reference: o.reference, po: o.customerPoReference, day: orderDay(o), customerId: o.customer.id, customer: o.customer.name, compared: o.comparedAt !== null, invoices, salesperson: o.salesperson,
        productId: l.productId, product: l.product?.itemName ?? l.originalProductDescription, unit,
        ordered: l.requestedQuantity.toString(), price: price?.toString() ?? null,
        invoiced: sum(own.map((m) => m.quantity)).toString(),
        invoicedValue: sum(l.matchedSapInvoiceLines.map((m) => m.netAmount ?? m.lineTotal ?? 0)).toString(),
        sameUnit: own.every((m) => !m.unit?.trim() || m.unit.trim().toUpperCase() === unit),
        lost: sum(l.unfulfilledDemands.filter((d) => d.confirmedLostQuantity.greaterThan(0)).map((d) => d.confirmedLostQuantity.times(d.estimatedUnitPrice ?? price ?? 0))).toString(),
        note: reason ? [REASON_LABELS[reason.reason as DifferenceReason], reason.note].filter(Boolean).join(": ") : null,
      });
    }
    // With one product chosen, a line for another product says nothing about it.
    if (!f.productId) for (const i of o.assignedSapInvoices) for (const m of i.lines) unlinked.push({ orderId: o.id, reference: o.reference, customerId: o.customer.id, customer: o.customer.name, invoice: i.sapDocNum, product: m.sapItemDescription ?? "Item without a description", unit: m.unitOfMeasure ?? "", quantity: m.quantityInvoiced.toString(), value: (m.netAmount ?? m.lineTotal ?? new Prisma.Decimal(0)).toString() });
  }
  return { ...buildOrderReport(lines, unlinked, f), truncated: found.length > MAX_ORDERS };
}

/** The names for the filters: customers and products that have orders. */
export async function reportChoices() {
  const [customers, products] = await Promise.all([
    prisma.customer.findMany({ where: { isDemo: false, orders: { some: { isDemo: false } } }, orderBy: { name: "asc" }, take: 500, select: { id: true, name: true } }),
    prisma.product.findMany({ where: { isDemo: false, orderLines: { some: {} } }, orderBy: { itemName: "asc" }, take: 1500, select: { id: true, itemName: true } }),
  ]);
  return { customers, products };
}
