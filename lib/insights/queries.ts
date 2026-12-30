import "server-only";
import { REAL_DEMAND } from "@/lib/order-demand";
import { inOrderUnits } from "@/lib/invoice-differences/order-units";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { loadContribution } from "@/lib/contribution/queries";
import { REASON_LABELS, type DifferenceReason } from "@/lib/invoice-differences/core";
import { buildInsight, SETTLED_STAGES, type Insight, type InsightOrderInput, type TripStage } from "./core";

/** Milestone 59 -- orders that have a SAP invoice, with their trip stage and (for permitted users) before/after trip. */
export type InsightFilters = { from: string; to: string; currency: string; customerId: string | null; stage: "all" | "settled" | TripStage; /** The orders carried by one trip (the trip page). */ tripId?: string };

export type TripMoney = {
  /** Goods margin before delivery: sales - goods cost. */
  before: string | null;
  sales: string | null;
  goodsCost: string | null;
  writeOff: string | null;
  deliveryShare: string | null;
  /** After delivery costs; "Contribution", before overheads. */
  contribution: string | null;
  note: string | null;
};

export type InsightData = Insight & { money: Map<string, TripMoney>; customers: { id: string; name: string }[]; truncated: boolean };

const LIMIT = 400;
const money = (v: Prisma.Decimal | null) => v ?? new Prisma.Decimal(0);

export async function getInsight(filters: InsightFilters, options: { includeCosts: boolean }): Promise<InsightData> {
  // USD and ZWG are never added: an invoice in the other currency is not counted against this order.
  const sameCurrency = { isCancelledOrReversed: false, OR: [{ currencyCode: filters.currency }, { currencyCode: null }] };
  const inPeriod = { ...sameCurrency, invoiceDate: { gte: new Date(`${filters.from}T00:00:00Z`), lte: new Date(`${filters.to}T00:00:00Z`) } };
  const invoiceSelect = { id: true, sapDocNum: true, invoiceDate: true } as const;
  const lineSelect = { id: true, sapItemDescription: true, unitOfMeasure: true, quantityInvoiced: true, netAmount: true, lineTotal: true } as const;
  const found = await prisma.customerOrder.findMany({
    where: {
      isDemo: false,
      // One trip shows everything it carried; every other view is about what customers really ordered.
      ...(filters.tripId ? {} : REAL_DEMAND),
      currency: filters.currency,
      status: { notIn: ["DRAFT", "CANCELLED", "REJECTED"] },
      ...(filters.customerId ? { customerId: filters.customerId } : {}),
      ...(filters.tripId ? { dispatchRecords: { some: { tripId: filters.tripId, status: { not: "CANCELLED" as const } } } } : {}),
      OR: [{ assignedSapInvoices: { some: inPeriod } }, { lines: { some: { matchedSapInvoiceLines: { some: { sapInvoice: inPeriod } } } } }],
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

  const wanted = inputs.filter((o) => filters.stage === "all" || (filters.stage === "settled" ? SETTLED_STAGES.has(o.stage) : o.stage === filters.stage));
  const tripIds = [...new Set(found.flatMap((o) => (wanted.some((w) => w.orderId === o.id) ? o.dispatchRecords.flatMap((d) => (d.trip ? [d.trip.id] : [])) : [])))];
  const [contribution, customers] = await Promise.all([
    options.includeCosts && filters.currency === "USD" ? loadContribution(tripIds) : Promise.resolve(null),
    prisma.customer.findMany({ where: { isDemo: false, orders: { some: { lines: { some: { matchedSapInvoiceLines: { some: {} } } } } } }, orderBy: { name: "asc" }, take: 300, select: { id: true, name: true } }),
  ]);
  const moneyByOrder = new Map<string, TripMoney>();
  // An order on two trips has two rows: add them, and keep "not known" whenever either part is not known.
  const add = (a: string | null, b: string | null) => (a === null || b === null ? null : new Prisma.Decimal(a).plus(b).toFixed(2));
  for (const c of contribution?.orders ?? []) {
    const margin = c.tsp !== null && c.tpp !== null ? new Prisma.Decimal(c.tsp).minus(c.tpp).toFixed(2) : null;
    const next: TripMoney = { before: margin, sales: c.tsp, goodsCost: c.tpp, writeOff: c.writeOff, deliveryShare: c.tripShare, contribution: c.contribution, note: c.note };
    const prev = moneyByOrder.get(c.orderId);
    moneyByOrder.set(
      c.orderId,
      prev
        ? { before: add(prev.before, next.before), sales: add(prev.sales, next.sales), goodsCost: add(prev.goodsCost, next.goodsCost), writeOff: add(prev.writeOff, next.writeOff), deliveryShare: add(prev.deliveryShare, next.deliveryShare), contribution: add(prev.contribution, next.contribution), note: prev.note ?? next.note }
        : next
    );
  }

  return { ...buildInsight(wanted), money: moneyByOrder, customers, truncated };
}
