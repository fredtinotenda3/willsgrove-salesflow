import "server-only";
import { inOrderUnits } from "@/lib/invoice-differences/order-units";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { computeCashPosition, deriveAdvanceState } from "@/lib/trips/cash";
import { computeTripCost } from "@/lib/trips/cost-summary";
import { TRIP_EXPENSE_LABELS, type AdvanceState, type CostAllocationMethodValue, type TripExpenseCategoryValue } from "@/lib/trips/constants";
import { resolveEffectiveCost } from "@/lib/costs/product-cost";
import { computeContribution, CONTRIBUTION_CURRENCY, type ContribOrderInput, type ContribTripInput, type CostBreakdownLine, type LineContribution, type OrderContribution, type TripContribution } from "@/lib/contribution/core";
import { businessDate, pickUnitCost } from "@/lib/contribution/line-unit-cost";
import { buildInvoiceRows, type InvoiceContributionRow, type InvoiceInput } from "@/lib/contribution/invoices";

/**
 * Milestone 19 -- loads trips and builds the pure contribution input.
 *
 * Goods cost is the latest dated cost on or before the trip date (the
 * departure date, else today) for the product, in USD, so a cost entered for
 * a later date never rewrites an earlier trip. The date of the cost used is
 * carried through to the screen so an old cost is visible, not hidden.
 * Planned and cancelled trips are included when asked for by id; cancelled
 * trips never are.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const MAX_TRIPS = 2000;

export type InvoiceBundle = { rows: InvoiceContributionRow[]; notOnOneOrder: number; differing: number; ordersWithoutInvoice: OrderContribution[] };

export type ContributionData = {
  trips: TripContribution[];
  orders: OrderContribution[];
  lines: LineContribution[];
  invoices: Map<string, InvoiceBundle>;
  /** Per order: rejected lines awaiting a disposition (reference and product), for the "not recorded" flag. */
  truncated: boolean;
};

export async function loadContribution(tripIds: readonly string[], options: { withInvoices?: boolean } = {}): Promise<ContributionData> {
  if (tripIds.length === 0) return { trips: [], orders: [], lines: [], invoices: new Map(), truncated: false };
  const trips = await prisma.trip.findMany({
    where: { id: { in: [...tripIds].slice(0, MAX_TRIPS + 1) }, status: { not: "CANCELLED" } },
    orderBy: [{ departedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      reference: true,
      status: true,
      departedAt: true,
      allocationMethod: true,
      stops: { select: { id: true, stopKey: true } },
      dispatchRecords: {
        where: { status: { not: "CANCELLED" } },
        select: {
          tripStopId: true,
          order: { select: { id: true, reference: true, currency: true, customer: { select: { id: true, name: true } } } },
          lines: {
            select: {
              dispatchedQuantity: true,
              orderLine: { select: { id: true, orderId: true, createdAt: true, approvedUnitPrice: true, customerUnitPrice: true, unitCost: true, unitCostSource: true, requestedUnitCode: true, productId: true, originalProductDescription: true, product: { select: { itemName: true } } } },
              deliveryLine: { select: { acceptedQuantity: true, rejectedQuantity: true, writtenOffQuantity: true, dispositionRecordedAt: true } },
            },
          },
        },
      },
      cashAdvances: { select: { currency: true, amount: true, purpose: true, voidedAt: true, approvalRequestId: true } },
      settlement: { select: { lines: { select: { category: true, paymentMethod: true, currency: true, amount: true } }, cashReturns: { select: { currency: true, amount: true } } } },
      costLines: { where: { voidedAt: null }, select: { currency: true, amount: true, category: true } },
    },
  });
  const truncated = trips.length > MAX_TRIPS;
  const scoped = trips.slice(0, MAX_TRIPS);

  const approvalIds = [...new Set(scoped.flatMap((t) => t.cashAdvances.map((a) => a.approvalRequestId)).filter((v): v is string => v !== null))];
  const approvals = approvalIds.length ? await prisma.approvalRequest.findMany({ where: { id: { in: approvalIds } }, select: { id: true, status: true } }) : [];
  const approvalStatus = new Map(approvals.map((a) => [a.id, a.status as string]));

  const productIds = [...new Set(scoped.flatMap((t) => t.dispatchRecords.flatMap((d) => d.lines.map((l) => l.orderLine.productId))).filter((v): v is string => v !== null))];
  const costs = productIds.length ? await prisma.productCost.findMany({ where: { productId: { in: productIds }, currency: CONTRIBUTION_CURRENCY }, select: { productId: true, currency: true, unitCost: true, unitOfMeasure: true, effectiveFrom: true, enteredAt: true } }) : [];
  const costsByProduct = new Map<string, typeof costs>();
  for (const c of costs) costsByProduct.set(c.productId, [...(costsByProduct.get(c.productId) ?? []), c]);

  const inputs: ContribTripInput[] = scoped.map((t) => {
    // The trip date is the Harare calendar day of departure (else today), so a trip leaving at 01:00 local reads that day's cost, not the previous UTC day's.
    const date = businessDate(t.departedAt ?? new Date());
    const settled = t.status === "SETTLED";
    const advances = t.cashAdvances.map((a) => ({ currency: a.currency, amount: a.amount, purpose: a.purpose, state: deriveAdvanceState(a, a.approvalRequestId ? (approvalStatus.get(a.approvalRequestId) ?? null) : null) as AdvanceState }));
    const cash = computeCashPosition({ advances, spend: (t.settlement?.lines ?? []).map((l) => ({ currency: l.currency, amount: l.amount, paymentMethod: l.paymentMethod })), returns: t.settlement?.cashReturns ?? [] });
    const cost = computeTripCost(settled, cash, []);
    const usd = cost.find((c) => c.currency === CONTRIBUTION_CURRENCY);
    const usdCash = cash.find((c) => c.currency === CONTRIBUTION_CURRENCY);

    // Milestone 40: a hired truck's hire is part of the trip cost (the other cost lines stay outside the contribution).
    const hireUsd = t.costLines.filter((l) => l.category === "VEHICLE_HIRE" && l.currency === CONTRIBUTION_CURRENCY).reduce((s, l) => s.plus(l.amount), D(0));

    let tripCost: ContribTripInput["tripCost"] = null;
    if (usd && usd.tripCash.basis !== "MISSING" && D(usd.tripCash.amount).greaterThan(0)) {
      const breakdown = new Map<string, Prisma.Decimal>();
      const add = (k: string, v: Prisma.Decimal.Value) => breakdown.set(k, (breakdown.get(k) ?? D(0)).plus(D(v)));
      if (usd.tripCash.basis === "ACTUAL") {
        for (const l of t.settlement?.lines ?? []) {
          if (l.currency !== CONTRIBUTION_CURRENCY) continue;
          add(l.category === "FUEL" && l.paymentMethod === "FUEL_CARD" ? "Fuel (company fuel account)" : TRIP_EXPENSE_LABELS[l.category as TripExpenseCategoryValue], l.amount);
        }
      } else if (usd.settledWithoutSpend && usdCash && !D(usdCash.cashReturned).isZero()) {
        // Settled with no spend itemised and some cash returned: the cost is the cash given less the cash returned, which cannot be split by purpose.
        add("Cash given less cash returned (spend not itemised)", usd.tripCash.amount);
      } else {
        for (const a of advances) if (a.state === "ISSUED" && a.currency === CONTRIBUTION_CURRENCY) add(TRIP_EXPENSE_LABELS[a.purpose as TripExpenseCategoryValue], a.amount);
      }
      if (hireUsd.greaterThan(0)) add("Vehicle hire", hireUsd);
      const lines: CostBreakdownLine[] = [...breakdown.entries()].filter(([, v]) => !v.isZero()).map(([label, amount]) => ({ label, amount: amount.toFixed(2) }));
      tripCost = { total: D(usd.tripCash.amount).plus(hireUsd).toFixed(2), basis: usd.tripCash.basis === "ACTUAL" ? "ACTUAL" : "ADVANCE", breakdown: lines, settledWithoutSpend: usd.settledWithoutSpend };
    }
    // Milestone 72: a hired truck with no cash given and no spend entered still cost its hire. Provisional, because fuel or
    // an assistant's allowance may be missing; the page says so.
    if (tripCost === null && hireUsd.greaterThan(0)) {
      tripCost = { total: hireUsd.toFixed(2), basis: "ADVANCE", breakdown: [{ label: "Vehicle hire", amount: hireUsd.toFixed(2) }], hireOnly: true };
    }
    const stopKeyById = new Map(t.stops.map((s) => [s.id, s.stopKey]));
    const orders = new Map<string, ContribOrderInput>();
    for (const d of t.dispatchRecords) {
      const o = orders.get(d.order.id) ?? { orderId: d.order.id, reference: d.order.reference, customerId: d.order.customer.id, customerName: d.order.customer.name, currency: d.order.currency, stopKey: stopKeyById.get(d.tripStopId ?? "") ?? `order:${d.order.id}`, lines: [] };
      for (const l of d.lines) {
        const dl = l.deliveryLine;
        const qty = dl ? dl.acceptedQuantity : l.dispatchedQuantity;
        const pid = l.orderLine.productId;
        const row = pid ? resolveEffectiveCost(costsByProduct.get(pid) ?? [], CONTRIBUTION_CURRENCY, date) : null;
        // One rule for the whole app (lib/contribution/line-unit-cost.ts): the latest dated product cost in the line's unit,
        // else the cost frozen on the order line (dated the day it was entered), else not costed. Never zero, never converted.
        const frozen = l.orderLine.unitCost && d.order.currency === CONTRIBUTION_CURRENCY ? { unitCost: l.orderLine.unitCost, enteredOn: businessDate(l.orderLine.createdAt), source: l.orderLine.unitCostSource } : null;
        const unitCost = pickUnitCost({ row, lineUnit: l.orderLine.requestedUnitCode, frozen });
        const recorded = dl?.dispositionRecordedAt != null;
        o.lines.push({
          orderLineId: l.orderLine.id,
          productId: pid,
          productName: l.orderLine.product?.itemName ?? l.orderLine.originalProductDescription,
          unit: l.orderLine.requestedUnitCode,
          quantity: qty.toFixed(4),
          // Same `approvedUnitPrice ?? customerUnitPrice` convention as the order total and the invoice: the price typed on the order is the price until a different one is approved.
          unitPrice: (l.orderLine.approvedUnitPrice ?? l.orderLine.customerUnitPrice)?.toFixed(4) ?? null,
          delivered: dl !== null,
          rejectedQuantity: (dl?.rejectedQuantity ?? D(0)).toFixed(4),
          disposition: { recorded, writtenOffQuantity: recorded ? (dl?.writtenOffQuantity ?? D(0)).toFixed(4) : "0" },
          unitCost,
        });
      }
      orders.set(d.order.id, o);
    }

    return {
      tripId: t.id,
      reference: t.reference,
      status: t.status,
      date,
      allocationMethod: t.allocationMethod as CostAllocationMethodValue,
      tripCost,
      settlementUnaccountedUsd: settled && usdCash ? usdCash.unaccounted : null,
      excludedCostLinesUsd: (() => {
        const usdLines = t.costLines.filter((l) => l.currency === CONTRIBUTION_CURRENCY && l.category !== "VEHICLE_HIRE");
        return usdLines.length === 0 ? null : usdLines.reduce((s, l) => s.plus(l.amount), D(0)).toFixed(2);
      })(),
      otherCostCurrencies: cost.filter((c) => c.currency !== CONTRIBUTION_CURRENCY && D(c.tripCash.amount).greaterThan(0)).map((c) => c.currency),
      orders: [...orders.values()],
    };
  });

  const result = computeContribution(inputs);

  const invoices = new Map<string, InvoiceBundle>();
  if (options.withInvoices) {
    const allOrderIds = [...new Set(inputs.flatMap((t) => t.orders.map((o) => o.orderId)))];
    const invoiceIds = allOrderIds.length
      ? [...new Set((await prisma.sapInvoiceLine.findMany({ where: { matchedOrderLine: { orderId: { in: allOrderIds } }, sapInvoice: { isCancelledOrReversed: false } }, select: { sapInvoiceId: true } })).map((l) => l.sapInvoiceId))]
      : [];
    const rows = invoiceIds.length
      ? await prisma.sapInvoice.findMany({
          where: { id: { in: invoiceIds } },
          orderBy: [{ invoiceDate: "asc" }, { sapDocNum: "asc" }],
          select: { id: true, sapDocNum: true, currencyCode: true, total: true, taxTotal: true, lines: { select: { quantityInvoiced: true, unitOfMeasure: true, sapItemDescription: true, matchedOrderLine: { select: { orderId: true, requestedUnitCode: true, approvedUnitPrice: true, customerUnitPrice: true } } } } },
        })
      : [];
    const inputsByInvoice: InvoiceInput[] = rows.map((r) => ({
      invoiceId: r.id,
      number: r.sapDocNum,
      currency: r.currencyCode,
      total: r.total?.toFixed(4) ?? null,
      vat: r.taxTotal?.toFixed(4) ?? null,
      lines: r.lines.map((l) => ({ matchedOrderId: l.matchedOrderLine?.orderId ?? null, quantityInvoiced: inOrderUnits({ quantity: l.quantityInvoiced, unit: l.unitOfMeasure, description: l.sapItemDescription }, l.matchedOrderLine?.requestedUnitCode ?? null).quantity.toFixed(4), orderUnitPrice: (l.matchedOrderLine?.approvedUnitPrice ?? l.matchedOrderLine?.customerUnitPrice)?.toFixed(4) ?? null })),
    }));
    for (const trip of inputs) {
      const ids = new Set(trip.orders.map((o) => o.orderId));
      const mine = inputsByInvoice.filter((inv) => inv.lines.some((l) => l.matchedOrderId !== null && ids.has(l.matchedOrderId)));
      invoices.set(trip.tripId, buildInvoiceRows(result.orders.filter((o) => o.tripId === trip.tripId), mine));
    }
  }
  return { ...result, invoices, truncated };
}
