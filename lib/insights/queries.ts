import "server-only";
import { inOrderUnits } from "@/lib/invoice-differences/order-units";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { REASON_LABELS, type DifferenceReason } from "@/lib/invoice-differences/core";
import { buildInsight, type Insight, type InsightOrderInput, type TripStage } from "./core";

/** Milestone 59 -- the invoiced orders of one trip, product by product (the report over many orders is report.ts, M94). Selling figures only. */
export type TripInsight = Insight & { truncated: boolean };

const LIMIT = 400;
const money = (v: Prisma.Decimal | null) => v ?? new Prisma.Decimal(0);

export async function getTripInsight(tripId: string, currency: string): Promise<TripInsight> {
  // USD and ZWG are never added: an invoice in the other currency is not counted against this order.
  const sameCurrency = { isCancelledOrReversed: false, OR: [{ currencyCode: currency }, { currencyCode: null }] };
  const invoiceSelect = { id: true, sapDocNum: true, invoiceDate: true } as const;
  const lineSelect = { id: true, sapItemDescription: true, unitOfMeasure: true, quantityInvoiced: true, netAmount: true, lineTotal: true } as const;
  const found = await prisma.customerOrder.findMany({
    where: {
      isDemo: false,
      currency,
      status: { notIn: ["DRAFT", "CANCELLED", "REJECTED"] },
      // Everything the trip carried, also orders made from an invoice.
      dispatchRecords: { some: { tripId, status: { not: "CANCELLED" as const } } },
      OR: [{ assignedSapInvoices: { some: sameCurrency } }, { lines: { some: { matchedSapInvoiceLines: { some: { sapInvoice: sameCurrency } } } } }],
    },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: LIMIT + 1,
    select: {
      id: true,
      reference: true,
      customerPoReference: true,
      currency: true,
      comparedAt: true,
      customer: { select: { id: true, name: true } },
      assignedSapInvoices: { where: sameCurrency, select: { ...invoiceSelect, lines: { where: { matchedOrderLineId: null }, select: lineSelect } } },
      lines: {
        orderBy: { lineNumber: "asc" },
        select: {
          requestedQuantity: true,
          requestedUnitCode: true,
          approvedUnitPrice: true,
          customerUnitPrice: true,
          originalProductDescription: true,
          product: { select: { itemName: true } },
          matchedSapInvoiceLines: { where: { sapInvoice: sameCurrency }, select: { ...lineSelect, sapInvoice: { select: invoiceSelect } } },
          invoiceDifferences: { orderBy: { createdAt: "desc" }, take: 1, select: { reason: true, note: true } },
        },
      },
      dispatchRecords: { where: { status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, select: { status: true, deliveryRecord: { select: { id: true } }, trip: { select: { id: true, reference: true, status: true } } } },
    },
  });
  const truncated = found.length > LIMIT;

  const inputs: InsightOrderInput[] = found.slice(0, LIMIT).map((o) => {
    const invoices = new Map<string, { sapDocNum: string; date: string }>();
    const note = (i: { id: string; sapDocNum: string; invoiceDate: Date | null }) => invoices.set(i.id, { sapDocNum: i.sapDocNum, date: i.invoiceDate?.toISOString().slice(0, 10) ?? "" });
    o.assignedSapInvoices.forEach(note);
    o.lines.forEach((l) => l.matchedSapInvoiceLines.forEach((m) => note(m.sapInvoice)));
    const trips = o.dispatchRecords.flatMap((d) => (d.trip && d.trip.status !== "CANCELLED" ? [d.trip] : []));
    // An order split over trips is settled only when every one of them is.
    const trip = trips.find((t) => t.status !== "SETTLED") ?? trips[0] ?? null;
    const delivered = o.dispatchRecords.some((d) => d.deliveryRecord);
    const stage: TripStage = trip ? (trip.status === "SETTLED" ? "TRIP_SETTLED" : "ON_TRIP") : delivered ? "NO_TRIP_DELIVERED" : "NO_TRIP";
    return {
      orderId: o.id,
      reference: o.reference,
      customerName: o.customer.name,
      customerPoReference: o.customerPoReference,
      currency: o.currency,
      invoiceDate: [...invoices.values()].map((i) => i.date).sort().at(-1) ?? "",
      invoiceNumbers: [...new Set([...invoices.values()].map((i) => i.sapDocNum))].sort(),
      compared: o.comparedAt !== null,
      stage,
      trip: trip ? { id: trip.id, reference: trip.reference } : null,
      lines: o.lines.map((l) => {
        const reason = l.invoiceDifferences[0];
        const own = l.matchedSapInvoiceLines.map((m) => inOrderUnits({ quantity: m.quantityInvoiced, unit: m.unitOfMeasure, description: m.sapItemDescription }, l.requestedUnitCode));
        const price = l.approvedUnitPrice ?? l.customerUnitPrice;
        return {
          product: l.product?.itemName ?? l.originalProductDescription,
          unit: l.requestedUnitCode ?? "",
          ordered: l.requestedQuantity.toString(),
          orderPrice: price?.toString() ?? null,
          invoiced: own.reduce((s, m) => s.plus(m.quantity), new Prisma.Decimal(0)).toString(),
          invoicedValue: l.matchedSapInvoiceLines.reduce((s, m) => s.plus(money(m.netAmount ?? m.lineTotal)), new Prisma.Decimal(0)).toString(),
          invoiceUnits: own.map((m) => m.unit ?? ""),
          reason: reason ? [REASON_LABELS[reason.reason as DifferenceReason], reason.note].filter(Boolean).join(": ") : null,
        };
      }),
      extras: o.assignedSapInvoices.flatMap((i) =>
        i.lines.map((m) => ({ product: m.sapItemDescription ?? "Item without description", unit: m.unitOfMeasure ?? "", quantity: m.quantityInvoiced.toString(), value: money(m.netAmount ?? m.lineTotal).toString() }))
      ),
    };
  });

  return { ...buildInsight(inputs), truncated };
}
