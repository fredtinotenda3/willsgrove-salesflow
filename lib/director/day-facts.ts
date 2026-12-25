import "server-only";
import { cache } from "react";
import { OrderStatus, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { computeExposureByCurrency } from "@/lib/invoice-claims/financial";
import { classifyInvoice, type InvoiceSource, type RevenueBasis } from "@/lib/invoiced-revenue/core";
import { splitLostSales } from "@/lib/profitability/leakage-core";
import { loadEconomicsForTrips, loadEconomics } from "@/lib/profitability/queries";
import { localDate, type Window } from "@/lib/director/period";
import { loadContribution } from "@/lib/contribution/queries";
import { summariseContribution, type TripContribution } from "@/lib/contribution/core";

/**
 * Milestone 18 -- everything that HAPPENED inside one window (a business
 * day, or a whole week for the weekly summary). Nothing here is a running
 * position: a Tuesday window never shows a Monday event. Definitions mirror
 * the home dashboard's KPIs (lib/reporting/sales-pipeline.ts,
 * fulfilment-intelligence.ts) but anchored on the window's own events:
 *
 *   Orders received        CustomerOrder.receivedAt in the window
 *   Order approval rate    of THOSE orders, the share now APPROVED or further
 *   Awaiting fulfilment    of THOSE orders, the number still APPROVED/PICKING
 *   Picking availability   found / requested, picking sessions started in the window
 *   Delivery acceptance    accepted / dispatched quantity, deliveries recorded in the window
 *   Invoiced               SAP invoices dated in the window (USD, net = total - VAT where SAP's figures prove it; M53)
 *   Lost to unavailability unavailable lines raised in the window, valued at order prices
 *   Claims                 invoice claims reported in the window and the exposure they raise
 *
 * Money is USD (the pricing currency); anything else is counted, not added.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const ZERO = new Prisma.Decimal(0);
const PROGRESSED: OrderStatus[] = [OrderStatus.APPROVED, OrderStatus.PICKING, OrderStatus.READY_TO_INVOICE];
const AWAITING_FULFILMENT: OrderStatus[] = [OrderStatus.APPROVED, OrderStatus.PICKING];

export const PIPELINE_STAGES = [
  { key: "AWAITING_REVIEW", label: "Awaiting review", statuses: ["AWAITING_ACCEPTANCE", "RECEIVED", "PENDING_VERIFICATION"] },
  { key: "AWAITING_APPROVAL", label: "Awaiting approval", statuses: ["READY_FOR_APPROVAL"] },
  { key: "APPROVED", label: "Approved, not picked", statuses: ["APPROVED"] },
  { key: "PICKING", label: "Picking", statuses: ["PICKING"] },
  { key: "READY_TO_INVOICE", label: "Picked, awaiting invoice / dispatch", statuses: ["READY_TO_INVOICE"] },
  { key: "DISPATCHED", label: "Dispatched", statuses: [] },
  { key: "DELIVERED", label: "Delivered", statuses: [] },
  { key: "REJECTED", label: "Rejected", statuses: ["REJECTED"] },
  { key: "CANCELLED", label: "Cancelled", statuses: ["CANCELLED"] },
  { key: "DRAFT", label: "Draft", statuses: ["DRAFT"] },
] as const;

export function ratio(num: Prisma.Decimal.Value, den: Prisma.Decimal.Value): number | null {
  const d = D(den);
  return d.isZero() ? null : Number(D(num).dividedBy(d).times(100).toFixed(1));
}

export type InvoiceTripRow = {
  invoiceId: string;
  orderId: string | null;
  tripId: string | null;
  invoiceNumber: string;
  orderReference: string | null;
  customer: string;
  currency: string;
  invoiceTotal: string | null;
  /** Milestone 53: ACTUAL rows carry a net invoiceTotal; RECORDED / UNCONFIRMED rows carry none and are never added. */
  basis: RevenueBasis;
  tripReference: string | null;
  tripStatus: string | null;
  tripCostShare: string | null;
  costBasis: string;
  afterDeliveryCost: string | null;
};

/**
 * Milestone 44 -- the same facts, memoised for one server render: the brief and the streamed evidence sections both
 * read the period's facts, and this makes that one set of queries, not two. Outside a React server render (route
 * handlers, scripts, tests) `cache` simply calls through.
 */
const cachedFacts = cache((fromIso: string, toIso: string, label: string, includeDemo: boolean) => windowFacts({ from: new Date(fromIso), to: new Date(toIso), label }, includeDemo));
export function factsFor(w: Window, includeDemo: boolean) {
  return cachedFacts(w.from.toISOString(), w.to.toISOString(), w.label, includeDemo);
}

export async function windowFacts(w: Window, includeDemo: boolean) {
  const demo = includeDemo ? {} : { isDemo: false };
  const range = { gte: w.from, lt: w.to };
  const fromDate = new Date(`${localDate(w.from)}T00:00:00Z`);
  const toDate = new Date(`${localDate(new Date(w.to.getTime() - 1))}T00:00:00Z`);

  const [cohort, approvedCount, pickedSessions, pickingLines, invoices, dispatched, deliveries, demands, claims, econ] = await Promise.all([
    prisma.customerOrder.findMany({
      where: { receivedAt: range, ...demo },
      select: { id: true, status: true, dispatchRecords: { select: { status: true } } },
    }),
    prisma.customerOrder.count({ where: { approvedAt: range, ...demo } }),
    prisma.pickingSession.findMany({ where: { authorizedAt: range, ...demo }, select: { orderId: true }, distinct: ["orderId"] }),
    prisma.pickingLine.findMany({
      where: { pickingSession: { startedAt: range, ...demo } },
      select: { requestedQuantity: true, foundQuantity: true, unavailableQuantity: true, orderLine: { select: { approvedUnitPrice: true, customerUnitPrice: true, requestedUnitCode: true, productId: true, originalProductDescription: true, product: { select: { itemName: true } }, order: { select: { currency: true } } } } },
    }),
    prisma.sapInvoice.findMany({
      where: { invoiceDate: { gte: fromDate, lte: toDate }, isCancelledOrReversed: false, ...demo },
      orderBy: [{ invoiceDate: "asc" }, { sapDocNum: "asc" }],
      select: {
        id: true,
        sapDocNum: true,
        source: true,
        currencyCode: true,
        subtotal: true,
        taxTotal: true,
        total: true,
        customerName: true,
        matchedCustomer: { select: { name: true } },
        lines: { select: { lineTotal: true, netAmount: true } },
        // Milestone 51: the order a verified upload was attached to; the header match is the fallback for imports.
        assignedOrder: { select: { id: true, reference: true, dispatchRecords: { where: { status: { not: "CANCELLED" } }, select: { tripId: true } } } },
        matchedOrder: { select: { id: true, reference: true, dispatchRecords: { where: { status: { not: "CANCELLED" } }, select: { tripId: true } } } },
      },
    }),
    prisma.dispatchRecord.findMany({ where: { departedAt: range, status: { not: "CANCELLED" }, ...demo }, select: { orderId: true }, distinct: ["orderId"] }),
    prisma.deliveryRecord.findMany({
      where: { recordedAt: range, ...demo },
      select: { outcome: true, dispatchRecord: { select: { order: { select: { currency: true } } } }, lines: { select: { acceptedQuantity: true, rejectedQuantity: true, dispatchLine: { select: { dispatchedQuantity: true, orderLine: { select: { approvedUnitPrice: true, customerUnitPrice: true } } } } } } },
    }),
    prisma.unfulfilledDemand.findMany({ where: { createdAt: range, ...demo }, select: { status: true, confirmedLostQuantity: true, outstandingQuantity: true, estimatedUnitPrice: true, orderLine: { select: { approvedUnitPrice: true, customerUnitPrice: true } } } }),
    prisma.invoiceClaim.findMany({ where: { claimDate: { gte: fromDate, lte: toDate }, ...demo }, select: { id: true, status: true } }),
    loadEconomics({ from: w.from, to: w.to, includeDemo }),
  ]);

  // --- Milestone 19: contribution per trip for the trips that left in the window
  const contribData = await loadContribution(econ.trips.map((t) => t.tripId), { withInvoices: true });
  const contribSummary = summariseContribution(contribData.trips);
  const invoiceDiffers = [...contribData.invoices.values()].reduce((sum, b) => sum + b.differing, 0);
  const invoiceNotOnOne = [...contribData.invoices.values()].reduce((sum, b) => sum + b.notOnOneOrder, 0);

  // --- orders cohort and pipeline
  const stageOf = (o: (typeof cohort)[number]): string => {
    if (o.dispatchRecords.some((d) => d.status === "DELIVERED")) return "DELIVERED";
    if (o.dispatchRecords.some((d) => d.status === "DEPARTED")) return "DISPATCHED";
    return PIPELINE_STAGES.find((s) => (s.statuses as readonly string[]).includes(o.status))?.key ?? "AWAITING_REVIEW";
  };
  const pipeline = PIPELINE_STAGES.map((s) => ({ key: s.key, label: s.label, count: cohort.filter((o) => stageOf(o) === s.key).length }));
  const progressed = cohort.filter((o) => PROGRESSED.includes(o.status) || o.dispatchRecords.some((d) => d.status === "DEPARTED" || d.status === "DELIVERED")).length;
  const awaitingFulfilment = cohort.filter((o) => AWAITING_FULFILMENT.includes(o.status) && !o.dispatchRecords.some((d) => d.status === "DEPARTED" || d.status === "DELIVERED")).length;

  // --- picking: quantities (availability rate) and values (requested vs unavailable money)
  let requested = ZERO;
  let found = ZERO;
  let unavailable = ZERO;
  let requestedValue = ZERO;
  let unavailableValue = ZERO;
  let unpricedLines = 0;
  const byProduct = new Map<string, { key: string; name: string; requestedValue: Prisma.Decimal; unavailableValue: Prisma.Decimal; unit: Set<string> }>();
  // Milestone 44: quantities per product for every line (priced or not), so Supply can show units as well as value.
  // Quantities in different units are never added: such a product shows no total quantity.
  const qtyByProduct = new Map<string, { requested: Prisma.Decimal; unavailable: Prisma.Decimal; units: Set<string> }>();
  for (const l of pickingLines) {
    requested = requested.plus(l.requestedQuantity);
    if (l.foundQuantity) found = found.plus(l.foundQuantity);
    if (l.unavailableQuantity) unavailable = unavailable.plus(l.unavailableQuantity);
    const qKey = l.orderLine.productId ?? l.orderLine.originalProductDescription;
    const q = qtyByProduct.get(qKey) ?? { requested: ZERO, unavailable: ZERO, units: new Set<string>() };
    q.requested = q.requested.plus(l.requestedQuantity);
    q.unavailable = q.unavailable.plus(l.unavailableQuantity ?? ZERO);
    q.units.add(l.orderLine.requestedUnitCode);
    qtyByProduct.set(qKey, q);
    const price = l.orderLine.approvedUnitPrice ?? l.orderLine.customerUnitPrice;
    if (price === null || l.orderLine.order.currency !== "USD") {
      unpricedLines += 1;
      continue;
    }
    const rv = l.requestedQuantity.times(price);
    const uv = (l.unavailableQuantity ?? ZERO).times(price);
    requestedValue = requestedValue.plus(rv);
    unavailableValue = unavailableValue.plus(uv);
    const key = l.orderLine.productId ?? l.orderLine.originalProductDescription;
    const p = byProduct.get(key) ?? { key, name: l.orderLine.product?.itemName ?? l.orderLine.originalProductDescription, requestedValue: ZERO, unavailableValue: ZERO, unit: new Set<string>() };
    p.requestedValue = p.requestedValue.plus(rv);
    p.unavailableValue = p.unavailableValue.plus(uv);
    p.unit.add(l.orderLine.requestedUnitCode);
    byProduct.set(key, p);
  }

  // --- deliveries
  let dispatchedQty = ZERO;
  let acceptedQty = ZERO;
  let deliveredSales = ZERO;
  let rejectedValue = ZERO;
  let deliveryUnpriced = 0;
  const outcomes: Record<string, number> = { ACCEPTED_IN_FULL: 0, PARTIALLY_REJECTED: 0, FULLY_REJECTED: 0 };
  for (const d of deliveries) {
    outcomes[d.outcome] = (outcomes[d.outcome] ?? 0) + 1;
    for (const l of d.lines) {
      dispatchedQty = dispatchedQty.plus(l.dispatchLine.dispatchedQuantity);
      acceptedQty = acceptedQty.plus(l.acceptedQuantity);
      // Milestone 43: approved price, else the price on the order (no approval workflow sets the approved price).
      const price = l.dispatchLine.orderLine.approvedUnitPrice ?? l.dispatchLine.orderLine.customerUnitPrice;
      if (price === null || d.dispatchRecord.order.currency !== "USD") {
        deliveryUnpriced += 1;
        continue;
      }
      deliveredSales = deliveredSales.plus(l.acceptedQuantity.times(price));
      rejectedValue = rejectedValue.plus(l.rejectedQuantity.times(price));
    }
  }

  // --- invoices and the trips that carried them. Milestone 53: revenue is the net SAP's own figures prove
  // (lib/invoiced-revenue/core.ts). Invoices typed into SalesFlow, and SAP imports whose VAT treatment is not
  // confirmed, are listed but never added.
  const classified = invoices.map((inv) => ({ inv, basis: classifyInvoice({ source: inv.source as InvoiceSource, subtotal: inv.subtotal, taxTotal: inv.taxTotal, total: inv.total, lines: inv.lines }) }));
  const isUsd = (c: string | null) => (c ?? "").toUpperCase() === "USD";
  const usdActual = classified.filter((c) => isUsd(c.inv.currencyCode) && c.basis.basis === "ACTUAL");
  const usdNotAdded = classified.filter((c) => isUsd(c.inv.currencyCode) && c.basis.basis !== "ACTUAL");
  const orderOf = (inv: (typeof invoices)[number]) => inv.assignedOrder ?? inv.matchedOrder;
  const tripIds = [...new Set(invoices.flatMap((i) => orderOf(i)?.dispatchRecords.map((d) => d.tripId).filter((t): t is string => t !== null) ?? []))];
  const invoiceEcon = await loadEconomicsForTrips(tripIds);
  const orderEcon = new Map(invoiceEcon.orders.map((o) => [o.orderId, o]));
  const tripOf = new Map(invoiceEcon.trips.map((t) => [t.tripId, t]));
  const invoiceRows: InvoiceTripRow[] = classified.map(({ inv, basis }) => {
    const order = orderOf(inv);
    const oe = order ? orderEcon.get(order.id) : undefined;
    const trip = oe ? tripOf.get(oe.tripId) : undefined;
    const usd = (inv.currencyCode ?? "").toUpperCase() === "USD";
    const share = oe?.allocatedCost ?? null;
    return {
      invoiceId: inv.id,
      orderId: order?.id ?? null,
      tripId: trip?.tripId ?? null,
      invoiceNumber: inv.sapDocNum,
      orderReference: order?.reference ?? null,
      customer: inv.matchedCustomer?.name ?? inv.customerName ?? "—",
      currency: inv.currencyCode ?? "not recorded",
      // Milestone 53: net (total - VAT) where SAP's figures prove it; null otherwise, with the basis saying why.
      invoiceTotal: basis.net,
      basis: basis.basis,
      tripReference: trip?.reference ?? null,
      tripStatus: trip?.status ?? null,
      tripCostShare: share,
      costBasis: trip ? `${trip.costBases.join("+").toLowerCase()}${trip.provisional ? ", provisional" : ""}` : order?.dispatchRecords.length ? "trip cost not recorded" : "not on a trip yet",
      afterDeliveryCost: usd && basis.net !== null && share !== null ? D(basis.net).minus(share).toFixed(2) : null,
    };
  });
  const withShare = invoiceRows.filter((r) => r.afterDeliveryCost !== null);

  const lost = splitLostSales(demands.map((d) => ({ status: d.status, confirmedLostQuantity: d.confirmedLostQuantity, outstandingQuantity: d.outstandingQuantity, estimatedUnitPrice: d.estimatedUnitPrice, lineApprovedUnitPrice: d.orderLine.approvedUnitPrice, lineCustomerUnitPrice: d.orderLine.customerUnitPrice })));
  const exposure = claims.length ? await computeExposureByCurrency(claims.map((c) => c.id)) : [];
  const usdExposure = exposure.find((e) => e.currencyCode === "USD");

  const tripCost = econ.trips.reduce((s, t) => s.plus(t.cost ?? 0), ZERO);
  const tripSales = econ.trips.reduce((s, t) => (t.cost !== null && t.deliveryAdjusted !== null ? s.plus(t.sales) : s), ZERO);
  const tripCostCovered = econ.trips.reduce((s, t) => (t.cost !== null && t.deliveryAdjusted !== null ? s.plus(t.cost) : s), ZERO);

  return {
    orders: {
      received: cohort.length,
      approvalRate: ratio(progressed, cohort.length),
      progressed,
      awaitingFulfilment,
      approvedInWindow: approvedCount,
      pickedInWindow: pickedSessions.length,
      dispatchedInWindow: dispatched.length,
      pipeline,
    },
    picking: {
      lines: pickingLines.length,
      requested: requested.toFixed(2),
      found: found.toFixed(2),
      unavailable: unavailable.toFixed(2),
      availabilityRate: ratio(found, requested),
      requestedValue: requestedValue.toFixed(2),
      unavailableValue: unavailableValue.toFixed(2),
      unpricedLines,
      byProduct: [...byProduct.values()].map((p) => {
        const q = qtyByProduct.get(p.key);
        const oneUnit = q !== undefined && q.units.size === 1;
        return { name: p.name, requestedValue: Number(p.requestedValue.toFixed(2)), unavailableValue: Number(p.unavailableValue.toFixed(2)), units: [...p.unit].join(", "), requestedQty: oneUnit ? Number(q.requested.toFixed(4)) : null, unavailableQty: oneUnit ? Number(q.unavailable.toFixed(4)) : null };
      }).sort((a, b) => b.unavailableValue - a.unavailableValue || b.requestedValue - a.requestedValue),
    },
    deliveries: {
      count: deliveries.length,
      outcomes,
      exceptions: (outcomes.PARTIALLY_REJECTED ?? 0) + (outcomes.FULLY_REJECTED ?? 0),
      acceptanceRate: ratio(acceptedQty, dispatchedQty),
      salesUsd: deliveredSales.toFixed(2),
      rejectedUsd: rejectedValue.toFixed(2),
      unpricedLines: deliveryUnpriced,
    },
    invoiced: {
      count: invoices.length,
      usdCount: usdActual.length,
      usdTotal: usdActual.reduce((s, c) => s.plus(c.basis.net!), ZERO).toFixed(2),
      /** USD invoices dated in the window that are not added: typed in SalesFlow, or VAT treatment not confirmed. */
      usdNotAdded: usdNotAdded.length,
      withoutTotal: usdNotAdded.length,
      otherCurrency: invoices.filter((i) => !isUsd(i.currencyCode)).length,
      rows: invoiceRows,
      combined: {
        invoices: withShare.length,
        invoiced: withShare.reduce((s, r) => s.plus(r.invoiceTotal!), ZERO).toFixed(2),
        tripCost: withShare.reduce((s, r) => s.plus(r.tripCostShare!), ZERO).toFixed(2),
        afterDeliveryCost: withShare.reduce((s, r) => s.plus(r.afterDeliveryCost!), ZERO).toFixed(2),
      },
    },
    lost,
    contribution: { summary: contribSummary, trips: contribData.trips as TripContribution[], invoiceDiffers, invoiceNotOnOne, truncated: contribData.truncated },
    claims: {
      opened: claims.length,
      stillOpen: claims.filter((c) => ["OPEN", "UNDER_INVESTIGATION", "AWAITING_CUSTOMER", "AWAITING_INTERNAL_ACTION"].includes(c.status)).length,
      exposureUsd: usdExposure?.potentialCreditExposure ?? "0.00",
      exposureOther: exposure.filter((e) => e.currencyCode !== "USD" && Number(e.potentialCreditExposure) > 0).map((e) => ({ currency: e.currencyCode, amount: e.potentialCreditExposure })),
    },
    trips: {
      departed: econ.trips.length,
      costUsd: tripCost.toFixed(2),
      salesUsd: tripSales.toFixed(2),
      deliveryAdjustedUsd: tripSales.minus(tripCostCovered).toFixed(2),
      settled: econ.trips.filter((t) => t.costBases.includes("ACTUAL") && !t.provisional).length,
      noCost: econ.trips.filter((t) => t.cost === null).length,
      rows: econ.trips,
    },
  };
}

export type WindowFacts = Awaited<ReturnType<typeof windowFacts>>;

/** Live positions, shown only on today's tab and clearly labelled "now". */
export async function livePositions(includeDemo: boolean) {
  const demo = includeDemo ? {} : { isDemo: false };
  const [awaiting, openClaims] = await Promise.all([
    prisma.customerOrder.count({ where: { status: { in: AWAITING_FULFILMENT }, dispatchRecords: { none: { status: { in: ["DEPARTED", "DELIVERED"] } } }, ...demo } }),
    prisma.invoiceClaim.findMany({ where: { status: { in: ["OPEN", "UNDER_INVESTIGATION", "AWAITING_CUSTOMER", "AWAITING_INTERNAL_ACTION"] }, ...demo }, select: { id: true } }),
  ]);
  const exposure = openClaims.length ? await computeExposureByCurrency(openClaims.map((c) => c.id)) : [];
  return { awaitingFulfilment: awaiting, openClaims: openClaims.length, exposureUsd: exposure.find((e) => e.currencyCode === "USD")?.potentialCreditExposure ?? "0.00" };
}
