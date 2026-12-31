import "server-only";
import { VERIFIED_LINE_COST_SOURCE } from "@/lib/contribution/line-unit-cost";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { computeCashPosition, deriveAdvanceState } from "@/lib/trips/cash";
import { computeTripCost } from "@/lib/trips/cost-summary";
import { odometerDistance } from "@/lib/trips/rules";
import { TRIP_COST_CATEGORY_LABELS, TRIP_EXPENSE_LABELS, type AdvanceState, type CostAllocationMethodValue, type TripCostCategoryValue, type TripExpenseCategoryValue } from "@/lib/trips/constants";
import { costLine, resolveEffectiveCost } from "@/lib/costs/product-cost";
import { costUnitMatches } from "@/lib/costs/line-cost-math";
import { computeEconomics, PRICING_CURRENCY, type EconTripInput } from "@/lib/profitability/economics";

/**
 * Milestone 17D -- loads trips that DEPARTED in [from, to) (planned and
 * cancelled trips carry no delivery yet) and builds the pure economics
 * input. Management-only callers. Demo data is excluded unless asked.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const MAX_TRIPS = 2000;

export async function loadEconomics(args: { from: Date; to: Date; includeDemo: boolean }) {
  return loadEconomicsWhere({ departedAt: { gte: args.from, lt: args.to }, status: { notIn: ["PLANNED", "CANCELLED"] }, ...(args.includeDemo ? {} : { isDemo: false }) });
}

/** Same economics for an explicit set of trips (e.g. the trips that carried a day's invoices), whatever their departure date. */
export async function loadEconomicsForTrips(tripIds: string[]) {
  if (tripIds.length === 0) return { ...computeEconomics([]), truncated: false, tripCount: 0 };
  return loadEconomicsWhere({ id: { in: tripIds }, status: { not: "CANCELLED" } });
}

async function loadEconomicsWhere(where: Prisma.TripWhereInput) {
  const trips = await prisma.trip.findMany({
    where,
    orderBy: [{ departedAt: "asc" }, { id: "asc" }],
    take: MAX_TRIPS + 1,
    select: {
      id: true,
      reference: true,
      status: true,
      departedAt: true,
      odometerStartKm: true,
      odometerEndKm: true,
      routedDistanceKm: true,
      routedBasis: true,
      allocationMethod: true,
      vehicle: { select: { id: true, registrationNumber: true } },
      driver: { select: { id: true, name: true } },
      corridor: { select: { id: true, name: true } },
      stops: { select: { id: true, stopKey: true } },
      dispatchRecords: {
        where: { status: { not: "CANCELLED" } },
        select: {
          tripStopId: true,
          order: { select: { id: true, reference: true, currency: true, customer: { select: { id: true, name: true } } } },
          lines: {
            select: {
              dispatchedQuantity: true,
              orderLine: { select: { approvedUnitPrice: true, customerUnitPrice: true, unitCost: true, unitCostSource: true, requestedUnitCode: true, productId: true, originalProductDescription: true, product: { select: { itemName: true, sapItemCode: true } } } },
              deliveryLine: { select: { acceptedQuantity: true, rejectedQuantity: true } },
            },
          },
        },
      },
      cashAdvances: { select: { currency: true, amount: true, voidedAt: true, approvalRequestId: true } },
      settlement: { select: { lines: { select: { category: true, paymentMethod: true, currency: true, amount: true, litres: true } }, cashReturns: { select: { currency: true, amount: true } } } },
      costLines: { where: { voidedAt: null }, select: { category: true, basis: true, currency: true, amount: true } },
    },
  });
  const truncated = trips.length > MAX_TRIPS;
  const scoped = trips.slice(0, MAX_TRIPS);

  const approvalIds = [...new Set(scoped.flatMap((t) => t.cashAdvances.map((a) => a.approvalRequestId)).filter((v): v is string => v !== null))];
  const approvals = approvalIds.length ? await prisma.approvalRequest.findMany({ where: { id: { in: approvalIds } }, select: { id: true, status: true } }) : [];
  const approvalStatus = new Map(approvals.map((a) => [a.id, a.status as string]));

  const productIds = [...new Set(scoped.flatMap((t) => t.dispatchRecords.flatMap((d) => d.lines.map((l) => l.orderLine.productId))).filter((v): v is string => v !== null))];
  const costs = productIds.length ? await prisma.productCost.findMany({ where: { productId: { in: productIds }, currency: PRICING_CURRENCY }, select: { productId: true, currency: true, unitCost: true, unitOfMeasure: true, effectiveFrom: true, enteredAt: true } }) : [];
  const costsByProduct = new Map<string, typeof costs>();
  for (const c of costs) costsByProduct.set(c.productId, [...(costsByProduct.get(c.productId) ?? []), c]);

  const vehicleIds = [...new Set(scoped.map((t) => t.vehicle.id))];
  const rates = vehicleIds.length ? await prisma.vehicleCostRate.findMany({ where: { vehicleId: { in: vehicleIds }, fuelLitresPer100Km: { not: null } }, orderBy: [{ effectiveFrom: "desc" }, { enteredAt: "desc" }], select: { vehicleId: true, effectiveFrom: true, fuelLitresPer100Km: true } }) : [];

  const inputs: EconTripInput[] = scoped.map((t) => {
    const date = (t.departedAt ?? new Date()).toISOString().slice(0, 10);
    const settled = t.status === "SETTLED";
    const advances = t.cashAdvances.map((a) => ({ currency: a.currency, amount: a.amount, state: deriveAdvanceState(a, a.approvalRequestId ? (approvalStatus.get(a.approvalRequestId) ?? null) : null) as AdvanceState }));
    const cash = computeCashPosition({ advances, spend: (t.settlement?.lines ?? []).map((l) => ({ currency: l.currency, amount: l.amount, paymentMethod: l.paymentMethod })), returns: t.settlement?.cashReturns ?? [] });
    // M91: the trip cost of the contribution: the trip's cash and the hire of the truck. Other cost lines (such as a standard
    // running cost per km) are not money spent on the trip; they made this page disagree with Contribution.
    const tripCostLines = t.costLines.filter((l) => l.category === "VEHICLE_HIRE");
    const cost = computeTripCost(settled, cash, tripCostLines.map((l) => ({ currency: l.currency, amount: l.amount, basis: l.basis, category: l.category, voided: false })));
    const usd = cost.find((c) => c.currency === PRICING_CURRENCY);
    const usdCash = cash.find((c) => c.currency === PRICING_CURRENCY);

    const breakdown = new Map<string, Prisma.Decimal>();
    const add = (k: string, v: Prisma.Decimal.Value) => breakdown.set(k, (breakdown.get(k) ?? D(0)).plus(D(v)));
    if (usd) {
      if (usd.tripCash.basis === "ACTUAL") {
        for (const l of t.settlement?.lines ?? []) {
          if (l.currency !== PRICING_CURRENCY) continue;
          const label = l.category === "FUEL" ? (l.paymentMethod === "FUEL_CARD" ? "Fuel (company account)" : "Fuel (cash)") : TRIP_EXPENSE_LABELS[l.category as TripExpenseCategoryValue];
          add(label, l.amount);
        }
      } else if (usd.tripCash.basis === "ADVANCE") add(usd.settledWithoutSpend ? "Cash given (settled, spend not itemised)" : "Advance (not yet settled)", usd.tripCash.amount);
      for (const l of tripCostLines) if (l.currency === PRICING_CURRENCY) add(`${TRIP_COST_CATEGORY_LABELS[l.category as TripCostCategoryValue]}${l.basis === "STANDARD" ? " (standard)" : ""}`, l.amount);
    }

    const fuelLines = (t.settlement?.lines ?? []).filter((l) => l.category === "FUEL");
    const fuelLitres = settled && fuelLines.length > 0 && fuelLines.every((l) => l.litres !== null) ? fuelLines.reduce((s, l) => s + Number(l.litres), 0) : null;
    const rate = rates.find((r) => r.vehicleId === t.vehicle.id && r.effectiveFrom.toISOString().slice(0, 10) <= date);
    const odo = odometerDistance(t.odometerStartKm, t.odometerEndKm);
    const stopKeyById = new Map(t.stops.map((s) => [s.id, s.stopKey]));

    const orders = new Map<string, EconTripInput["orders"][number]>();
    for (const d of t.dispatchRecords) {
      const o = orders.get(d.order.id) ?? { orderId: d.order.id, reference: d.order.reference, customerId: d.order.customer.id, customerName: d.order.customer.name, currency: d.order.currency, stopKey: stopKeyById.get(d.tripStopId ?? "") ?? `order:${d.order.id}`, lines: [] };
      for (const l of d.lines) {
        const qty = l.deliveryLine ? l.deliveryLine.acceptedQuantity : l.dispatchedQuantity;
        const pid = l.orderLine.productId;
        const row = pid ? resolveEffectiveCost(costsByProduct.get(pid) ?? [], PRICING_CURRENCY, date) : null;
        o.lines.push({
          productId: pid,
          productName: l.orderLine.product?.itemName ?? l.orderLine.originalProductDescription,
          sapItemCode: l.orderLine.product?.sapItemCode ?? null,
          unit: l.orderLine.requestedUnitCode,
          quantity: qty.toFixed(4),
          unitPrice: (l.orderLine.approvedUnitPrice ?? l.orderLine.customerUnitPrice)?.toFixed(4) ?? null,
          delivered: l.deliveryLine !== null,
          rejectedQuantity: (l.deliveryLine?.rejectedQuantity ?? D(0)).toFixed(4),
          // No Buying cost on file: use the cost frozen on the order line when it was created or typed (USD orders only, in the line's own unit).
          cost: costLine(
            // The product's dated cost when it fits this line's unit; else the cost frozen on the order line (always in the line's unit).
            // Milestone 33: a line cost corrected from the Buying Costs book comes first (same rule as pickUnitCost).
            l.orderLine.unitCost && l.orderLine.unitCostSource === VERIFIED_LINE_COST_SOURCE && d.order.currency === PRICING_CURRENCY
              ? { currency: PRICING_CURRENCY, unitCost: l.orderLine.unitCost, unitOfMeasure: l.orderLine.requestedUnitCode, effectiveFrom: date, enteredAt: date }
              : row && costUnitMatches(row.unitOfMeasure, l.orderLine.requestedUnitCode)
              ? row
              : l.orderLine.unitCost && d.order.currency === PRICING_CURRENCY
                ? { currency: PRICING_CURRENCY, unitCost: l.orderLine.unitCost, unitOfMeasure: l.orderLine.requestedUnitCode, effectiveFrom: date, enteredAt: date }
                : row,
            qty,
            l.orderLine.requestedUnitCode
          ),
        });
      }
      orders.set(d.order.id, o);
    }

    return {
      tripId: t.id,
      reference: t.reference,
      status: t.status,
      date,
      vehicleId: t.vehicle.id,
      vehicleLabel: t.vehicle.registrationNumber,
      driverId: t.driver.id,
      driverName: t.driver.name,
      corridorId: t.corridor?.id ?? null,
      corridorName: t.corridor?.name ?? null,
      actualKm: odo.ok && odo.km !== null ? Number(odo.km) : null,
      routedKm: t.routedDistanceKm === null ? null : Number(t.routedDistanceKm),
      routedBasis: t.routedBasis,
      costUsd: usd && D(usd.total).greaterThan(0) ? { total: usd.total, bases: usd.bases, provisional: usd.provisional } : null,
      otherCostCurrencies: cost.filter((c) => c.currency !== PRICING_CURRENCY && D(c.total).greaterThan(0)).map((c) => c.currency),
      costBreakdown: [...breakdown.entries()].filter(([, v]) => !v.isZero()).map(([category, amount]) => ({ category, amount: amount.toFixed(2) })),
      allocationMethod: t.allocationMethod as CostAllocationMethodValue,
      advanceIssuedUsd: usdCash && D(usdCash.advanceIssued).greaterThan(0) ? usdCash.advanceIssued : null,
      actualCashUsd: settled && usdCash ? D(usdCash.cashSpent).plus(D(usdCash.fuelCardSpent)).toFixed(2) : null,
      fuelLitres,
      fuelStandardL100: rate?.fuelLitresPer100Km ? Number(rate.fuelLitresPer100Km) : null,
      orders: [...orders.values()],
    };
  });

  return { ...computeEconomics(inputs), truncated, tripCount: scoped.length };
}

export type Economics = Awaited<ReturnType<typeof loadEconomics>>;
