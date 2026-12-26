import "server-only";
import type { TripExpenseCategoryValue } from "@/lib/trips/constants";
import { standardVariance, type VarianceRow } from "@/lib/trips/rates-core";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getSettingValues } from "@/lib/admin/settings-store";
import { allocateTripCost, type AllocationOrder, type AllocationResult } from "@/lib/trips/allocation";
import { computeCashPosition, deriveAdvanceState, type CashPositionRow } from "@/lib/trips/cash";
import { computeTripCost, tripCostCompleteness, type TripCostRow } from "@/lib/trips/cost-summary";
import { isSettlementOverdue, odometerDistance, unsettledAgeHours } from "@/lib/trips/rules";
import { TRIP_PAGE_SIZE, type AdvanceState, type CostAllocationMethodValue, type TripStatusValue } from "@/lib/trips/constants";

/**
 * Milestone 17A -- trip read models. Every money figure is per currency and
 * carries its basis; demo data is excluded unless asked for.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

async function approvalStatuses(requestIds: string[]): Promise<Map<string, string>> {
  if (requestIds.length === 0) return new Map();
  const rows = await prisma.approvalRequest.findMany({ where: { id: { in: requestIds } }, select: { id: true, status: true } });
  return new Map(rows.map((r) => [r.id, r.status as string]));
}

function uniqueIds(values: (string | null)[]): string[] {
  return [...new Set(values.filter((v): v is string => v !== null))];
}

// ---------------------------------------------------------------------------
// Dispatch form: open trips
// ---------------------------------------------------------------------------

export type OpenTripOption = {
  id: string;
  reference: string;
  vehicleId: string;
  vehicleRegistration: string;
  driverId: string;
  driverName: string;
  assistantId: string;
  assistantName: string;
  /** Milestone 20: the optional second assistant. */
  secondAssistantId: string | null;
  secondAssistantName: string | null;
  plannedDepartureAt: string | null;
  stops: number;
  orders: number;
};

/** Every PLANNED trip -- the dispatch form suggests the one matching the chosen vehicle and driver. */
export async function listOpenTrips(includeDemo = false): Promise<OpenTripOption[]> {
  const trips = await prisma.trip.findMany({
    where: { status: "PLANNED", ...(includeDemo ? {} : { isDemo: false }) },
    orderBy: [{ plannedDepartureAt: "asc" }, { createdAt: "asc" }],
    take: 200,
    select: {
      id: true,
      reference: true,
      vehicleId: true,
      driverId: true,
      assistantId: true,
      secondAssistantId: true,
      plannedDepartureAt: true,
      vehicle: { select: { registrationNumber: true } },
      driver: { select: { name: true } },
      assistant: { select: { name: true } },
      secondAssistant: { select: { name: true } },
      _count: { select: { stops: true } },
      dispatchRecords: { where: { status: { not: "CANCELLED" } }, select: { orderId: true } },
    },
  });
  return trips.map((t) => ({
    id: t.id,
    reference: t.reference,
    vehicleId: t.vehicleId,
    vehicleRegistration: t.vehicle.registrationNumber,
    driverId: t.driverId,
    driverName: t.driver.name,
    assistantId: t.assistantId,
    assistantName: t.assistant.name,
    secondAssistantId: t.secondAssistantId,
    secondAssistantName: t.secondAssistant?.name ?? null,
    plannedDepartureAt: t.plannedDepartureAt?.toISOString() ?? null,
    stops: t._count.stops,
    orders: new Set(t.dispatchRecords.map((d) => d.orderId)).size,
  }));
}

// ---------------------------------------------------------------------------
// Trips list
// ---------------------------------------------------------------------------

export type TripListFilter = TripStatusValue | "OPEN" | "UNSETTLED" | undefined;

export type TripListRow = {
  id: string;
  reference: string;
  status: TripStatusValue;
  vehicleRegistration: string;
  driverName: string;
  assistantName: string;
  plannedDepartureAt: string | null;
  departedAt: string | null;
  returnedAt: string | null;
  orders: number;
  drops: number;
  distanceKm: string | null;
  advanceIssued: { currency: string; amount: string }[];
  pendingApproval: boolean;
  unsettledHours: number | null;
  settlementOverdue: boolean;
  /** Another trip on the same vehicle is also on the road (a return not recorded). */
  vehicleOnAnotherTrip: string | null;
};

function listWhere(filter: TripListFilter, includeDemo: boolean): Prisma.TripWhereInput {
  const demo: Prisma.TripWhereInput = includeDemo ? {} : { isDemo: false };
  if (filter === "OPEN") return { ...demo, status: { in: ["PLANNED", "DEPARTED", "COMPLETED"] } };
  if (filter === "UNSETTLED") return { ...demo, status: { in: ["PLANNED", "DEPARTED", "COMPLETED"] }, cashAdvances: { some: { voidedAt: null } } };
  if (filter) return { ...demo, status: filter };
  return demo;
}

export async function listTrips(filter: TripListFilter, page: number, includeDemo = false) {
  const where = listWhere(filter, includeDemo);
  const [total, trips, settings] = await Promise.all([
    prisma.trip.count({ where }),
    prisma.trip.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * TRIP_PAGE_SIZE,
      take: TRIP_PAGE_SIZE,
      select: {
        id: true,
        reference: true,
        status: true,
        vehicleId: true,
        plannedDepartureAt: true,
        departedAt: true,
        returnedAt: true,
        odometerStartKm: true,
        odometerEndKm: true,
        vehicle: { select: { registrationNumber: true } },
        driver: { select: { name: true } },
        assistant: { select: { name: true } },
        secondAssistant: { select: { name: true } },
        dispatchRecords: { where: { status: { not: "CANCELLED" } }, select: { orderId: true, tripStopId: true } },
        cashAdvances: { select: { currency: true, amount: true, voidedAt: true, approvalRequestId: true, issuedAt: true } },
      },
    }),
    getSettingValues(),
  ]);
  const statuses = await approvalStatuses(uniqueIds(trips.flatMap((t) => t.cashAdvances.map((a) => a.approvalRequestId))));
  const vehicles = uniqueIds(trips.map((t) => t.vehicleId));
  const onRoad = await prisma.trip.findMany({ where: { vehicleId: { in: vehicles }, status: "DEPARTED" }, select: { id: true, vehicleId: true, reference: true } });
  const now = new Date();

  const rows: TripListRow[] = trips.map((t) => {
    const states = t.cashAdvances.map((a) => ({ ...a, state: deriveAdvanceState(a, a.approvalRequestId ? (statuses.get(a.approvalRequestId) ?? null) : null) }));
    const issued = new Map<string, Prisma.Decimal>();
    for (const a of states.filter((s) => s.state === "ISSUED")) issued.set(a.currency, (issued.get(a.currency) ?? D(0)).plus(a.amount));
    const distance = odometerDistance(t.odometerStartKm, t.odometerEndKm);
    const firstIssuedAt = states.filter((s) => s.state === "ISSUED").map((s) => s.issuedAt).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
    const status = t.status as TripStatusValue;
    const other = t.status === "DEPARTED" ? onRoad.find((o) => o.vehicleId === t.vehicleId && o.id !== t.id) : undefined;
    return {
      id: t.id,
      reference: t.reference,
      status,
      vehicleRegistration: t.vehicle.registrationNumber,
      driverName: t.driver.name,
      // One or two assistants, shown together ("Sewell & Trevor").
      assistantName: [t.assistant.name, t.secondAssistant?.name].filter(Boolean).join(" & "),
      plannedDepartureAt: t.plannedDepartureAt?.toISOString() ?? null,
      departedAt: t.departedAt?.toISOString() ?? null,
      returnedAt: t.returnedAt?.toISOString() ?? null,
      orders: new Set(t.dispatchRecords.map((d) => d.orderId)).size,
      drops: new Set(t.dispatchRecords.map((d) => d.tripStopId)).size,
      distanceKm: distance.ok ? distance.km : null,
      advanceIssued: [...issued.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => ({ currency, amount: amount.toFixed(2) })),
      pendingApproval: states.some((s) => s.state === "PENDING_APPROVAL"),
      unsettledHours: issued.size > 0 ? unsettledAgeHours({ status, returnedAt: t.returnedAt, departedAt: t.departedAt, firstIssuedAt }, now) : null,
      settlementOverdue: isSettlementOverdue({ status, returnedAt: t.returnedAt, departedAt: t.departedAt }, settings["trips.settlementDueHours"], now),
      vehicleOnAnotherTrip: other?.reference ?? null,
    };
  });
  return { rows, pagination: { page, pageSize: TRIP_PAGE_SIZE, totalItems: total, totalPages: Math.max(1, Math.ceil(total / TRIP_PAGE_SIZE)) } };
}

// ---------------------------------------------------------------------------
// Unsettled advances (the "money out with no accounting" alert)
// ---------------------------------------------------------------------------

export type UnsettledAdvanceRow = {
  tripId: string;
  reference: string;
  status: TripStatusValue;
  driverName: string;
  vehicleRegistration: string;
  issued: { currency: string; amount: string }[];
  ageHours: number | null;
  overdue: boolean;
};

export async function listUnsettledAdvances(includeDemo = false) {
  const [trips, settings] = await Promise.all([
    prisma.trip.findMany({
      where: { status: { in: ["PLANNED", "DEPARTED", "COMPLETED"] }, cashAdvances: { some: { voidedAt: null } }, ...(includeDemo ? {} : { isDemo: false }) },
      orderBy: [{ returnedAt: "asc" }, { departedAt: "asc" }, { createdAt: "asc" }],
      take: 500,
      select: {
        id: true,
        reference: true,
        status: true,
        returnedAt: true,
        departedAt: true,
        driver: { select: { name: true } },
        vehicle: { select: { registrationNumber: true } },
        cashAdvances: { where: { voidedAt: null }, select: { currency: true, amount: true, voidedAt: true, approvalRequestId: true, issuedAt: true } },
      },
    }),
    getSettingValues(),
  ]);
  const statuses = await approvalStatuses(uniqueIds(trips.flatMap((t) => t.cashAdvances.map((a) => a.approvalRequestId))));
  const now = new Date();
  const rows: UnsettledAdvanceRow[] = [];
  const totals = new Map<string, Prisma.Decimal>();
  for (const t of trips) {
    const issuedLines = t.cashAdvances.filter((a) => deriveAdvanceState(a, a.approvalRequestId ? (statuses.get(a.approvalRequestId) ?? null) : null) === "ISSUED");
    if (issuedLines.length === 0) continue;
    const issued = new Map<string, Prisma.Decimal>();
    for (const a of issuedLines) {
      issued.set(a.currency, (issued.get(a.currency) ?? D(0)).plus(a.amount));
      totals.set(a.currency, (totals.get(a.currency) ?? D(0)).plus(a.amount));
    }
    const status = t.status as TripStatusValue;
    const firstIssuedAt = issuedLines.map((a) => a.issuedAt).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
    rows.push({
      tripId: t.id,
      reference: t.reference,
      status,
      driverName: t.driver.name,
      vehicleRegistration: t.vehicle.registrationNumber,
      issued: [...issued.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => ({ currency, amount: amount.toFixed(2) })),
      ageHours: unsettledAgeHours({ status, returnedAt: t.returnedAt, departedAt: t.departedAt, firstIssuedAt }, now),
      overdue: isSettlementOverdue({ status, returnedAt: t.returnedAt, departedAt: t.departedAt }, settings["trips.settlementDueHours"], now),
    });
  }
  return {
    rows,
    totals: [...totals.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => ({ currency, amount: amount.toFixed(2) })),
    dueHours: settings["trips.settlementDueHours"],
  };
}

/** Badge data for the trips page: how much of the trip cost on screen is settled (ACTUAL) vs provisional vs missing. */
export async function getTripCostCompleteness(includeDemo = false) {
  const trips = await prisma.trip.findMany({
    where: { status: { not: "CANCELLED" }, ...(includeDemo ? {} : { isDemo: false }) },
    select: { status: true, cashAdvances: { where: { voidedAt: null }, select: { id: true } }, costLines: { where: { voidedAt: null }, select: { id: true } } },
  });
  return tripCostCompleteness(trips.map((t) => ({ status: t.status, hasIssuedAdvance: t.cashAdvances.length > 0, hasCostLines: t.costLines.length > 0 })));
}

// ---------------------------------------------------------------------------
// Trip detail
// ---------------------------------------------------------------------------

export type TripOrderValue = {
  orderId: string;
  orderReference: string;
  customerName: string;
  stopKey: string;
  currency: string;
  /** null = at least one line has no approved price. */
  salesValue: string | null;
  /** "actual" once every dispatch line has a delivery outcome (accepted qty), else "provisional" (dispatched qty). */
  valueBasis: "actual" | "provisional";
  quantity: string | null;
  unit: string | null;
};

export type TripAllocationBlock = {
  currency: string;
  amount: string;
  bases: string[];
  provisional: boolean;
  result: AllocationResult;
  /** Per order: sales value minus allocated cost -- only when the order is priced in the cost's currency. */
  rows: { orderId: string; orderReference: string; customerName: string; allocated: string | null; salesValue: string | null; valueBasis: string; deliveryAdjusted: string | null; note: string | null }[];
};

export async function getTripDetail(tripId: string) {
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    include: {
      vehicle: { select: { id: true, registrationNumber: true, description: true } },
      driver: { select: { id: true, name: true } },
      assistant: { select: { id: true, name: true } },
      secondAssistant: { select: { id: true, name: true } },
      createdBy: { select: { name: true } },
      departedBy: { select: { name: true } },
      returnedBy: { select: { name: true } },
      cancelledBy: { select: { name: true } },
      stops: { orderBy: { sequence: "asc" } },
      dispatchRecords: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          status: true,
          tripStopId: true,
          order: { select: { id: true, reference: true, currency: true, customer: { select: { name: true } } } },
          lines: {
            select: {
              dispatchedQuantity: true,
              orderLine: { select: { approvedUnitPrice: true, customerUnitPrice: true, requestedUnitCode: true } },
              deliveryLine: { select: { acceptedQuantity: true } },
            },
          },
        },
      },
      cashAdvances: {
        orderBy: { issuedAt: "asc" },
        include: { issuedBy: { select: { name: true } }, receivedBy: { select: { name: true } }, voidedBy: { select: { name: true } } },
      },
      settlement: {
        include: {
          settledBy: { select: { name: true } },
          lines: { orderBy: { enteredAt: "asc" }, include: { enteredBy: { select: { name: true } }, attachments: { select: { id: true, originalFileName: true } } } },
          cashReturns: { orderBy: { createdAt: "asc" } },
        },
      },
      costLines: { orderBy: { enteredAt: "asc" }, include: { enteredBy: { select: { name: true } }, voidedBy: { select: { name: true } } } },
      attachments: { orderBy: { uploadedAt: "asc" }, select: { id: true, originalFileName: true, settlementLineId: true, uploadedAt: true, uploadedBy: { select: { name: true } } } },
    },
  });
  if (!trip) return null;

  const statuses = await approvalStatuses(uniqueIds(trip.cashAdvances.map((a) => a.approvalRequestId)));
  const advances = trip.cashAdvances.map((a) => ({
    id: a.id,
    currency: a.currency,
    amount: a.amount.toFixed(2),
    purpose: a.purpose,
    issuedBy: a.issuedBy.name,
    issuedById: a.issuedById,
    receivedBy: a.receivedBy.name,
    issuedAt: a.issuedAt.toISOString(),
    notes: a.notes,
    approvalRequestId: a.approvalRequestId,
    state: deriveAdvanceState(a, a.approvalRequestId ? (statuses.get(a.approvalRequestId) ?? null) : null) as AdvanceState,
    voidedAt: a.voidedAt?.toISOString() ?? null,
    voidedBy: a.voidedBy?.name ?? null,
    voidReason: a.voidReason,
    standardAmount: a.standardAmount?.toFixed(2) ?? null,
    varianceReason: a.varianceReason,
  }));

  const settled = trip.status === "SETTLED";
  // Milestone 32: standard vs given vs spent, for purposes filled from approved standard rates.
  const standards: VarianceRow[] = standardVariance(
    advances.map((a) => ({ purpose: a.purpose as TripExpenseCategoryValue, currency: a.currency, amount: a.amount, state: a.state, standardAmount: a.standardAmount, varianceReason: a.varianceReason })),
    settled ? (trip.settlement?.lines ?? []).map((l) => ({ category: l.category as TripExpenseCategoryValue, currency: l.currency, amount: l.amount })) : null
  );
  const cash: CashPositionRow[] = computeCashPosition({
    advances: advances.map((a) => ({ currency: a.currency, amount: a.amount, state: a.state })),
    spend: (trip.settlement?.lines ?? []).map((l) => ({ currency: l.currency, amount: l.amount, paymentMethod: l.paymentMethod })),
    returns: (trip.settlement?.cashReturns ?? []).map((r) => ({ currency: r.currency, amount: r.amount })),
  });
  const cost: TripCostRow[] = computeTripCost(
    settled,
    cash,
    trip.costLines.map((l) => ({ currency: l.currency, amount: l.amount, basis: l.basis, category: l.category, voided: l.voidedAt !== null }))
  );

  // Sales value per order on this trip (cancelled dispatches excluded).
  const stopKeyById = new Map(trip.stops.map((s) => [s.id, s.stopKey]));
  const byOrder = new Map<string, { ref: string; customer: string; currency: string; stopKey: string; value: Prisma.Decimal | null; delivered: boolean; qty: Prisma.Decimal; units: Set<string> }>();
  for (const d of trip.dispatchRecords) {
    if (d.status === "CANCELLED") continue;
    const entry = byOrder.get(d.order.id) ?? { ref: d.order.reference, customer: d.order.customer.name, currency: d.order.currency, stopKey: stopKeyById.get(d.tripStopId ?? "") ?? `order:${d.order.id}`, value: D(0), delivered: true, qty: D(0), units: new Set<string>() };
    for (const line of d.lines) {
      const qty = line.deliveryLine ? line.deliveryLine.acceptedQuantity : line.dispatchedQuantity;
      if (!line.deliveryLine) entry.delivered = false;
      entry.qty = entry.qty.plus(qty);
      entry.units.add(line.orderLine.requestedUnitCode);
      const price = line.orderLine.approvedUnitPrice ?? line.orderLine.customerUnitPrice;
      if (entry.value !== null) entry.value = price === null ? null : entry.value.plus(qty.times(price));
    }
    byOrder.set(d.order.id, entry);
  }
  const orderValues: TripOrderValue[] = [...byOrder.entries()].map(([orderId, e]) => ({
    orderId,
    orderReference: e.ref,
    customerName: e.customer,
    stopKey: e.stopKey,
    currency: e.currency,
    salesValue: e.value === null ? null : e.value.toFixed(2),
    valueBasis: e.delivered ? "actual" : "provisional",
    quantity: e.qty.toFixed(4),
    unit: e.units.size === 1 ? [...e.units][0] : null,
  }));

  const allocationOrders: AllocationOrder[] = orderValues.map((o) => ({ orderId: o.orderId, stopKey: o.stopKey, salesValue: o.salesValue, salesCurrency: o.currency, quantity: o.quantity, unit: o.unit }));
  const allocation: TripAllocationBlock[] = cost
    .filter((c) => D(c.total).greaterThan(0))
    .map((c) => {
      const result = allocateTripCost(c.total, trip.allocationMethod as CostAllocationMethodValue, allocationOrders);
      const shares = result.ok ? new Map(result.shares.map((s) => [s.orderId, s.amount])) : new Map<string, string>();
      return {
        currency: c.currency,
        amount: c.total,
        bases: c.bases,
        provisional: c.provisional,
        result,
        rows: orderValues.map((o) => {
          const allocated = shares.get(o.orderId) ?? null;
          const sameCurrency = o.currency === c.currency;
          const deliveryAdjusted = allocated !== null && o.salesValue !== null && sameCurrency ? D(o.salesValue).minus(D(allocated)).toFixed(2) : null;
          const note = !sameCurrency ? `Order priced in ${o.currency}: mixed currency, not computed` : o.salesValue === null ? "Sales value missing (a line has no approved price)" : null;
          return { orderId: o.orderId, orderReference: o.orderReference, customerName: o.customerName, allocated: allocated === null ? null : D(allocated).toFixed(2), salesValue: o.salesValue, valueBasis: o.valueBasis, deliveryAdjusted, note };
        }),
      };
    });

  const distance = odometerDistance(trip.odometerStartKm, trip.odometerEndKm);
  const otherOnRoad =
    trip.status === "DEPARTED" ? await prisma.trip.findFirst({ where: { vehicleId: trip.vehicleId, status: "DEPARTED", id: { not: trip.id } }, select: { reference: true } }) : null;
  const liveStops = new Set(trip.dispatchRecords.filter((d) => d.status !== "CANCELLED").map((d) => d.tripStopId));

  return {
    id: trip.id,
    reference: trip.reference,
    status: trip.status as TripStatusValue,
    vehicle: trip.vehicle,
    driver: trip.driver,
    assistant: trip.assistant,
    secondAssistant: trip.secondAssistant,
    plannedDepartureAt: trip.plannedDepartureAt?.toISOString() ?? null,
    createdBy: trip.createdBy.name,
    createdAt: trip.createdAt.toISOString(),
    departedAt: trip.departedAt?.toISOString() ?? null,
    departedBy: trip.departedBy?.name ?? null,
    odometerStartKm: trip.odometerStartKm?.toFixed(1) ?? null,
    returnedAt: trip.returnedAt?.toISOString() ?? null,
    returnedBy: trip.returnedBy?.name ?? null,
    odometerEndKm: trip.odometerEndKm?.toFixed(1) ?? null,
    distanceKm: distance.ok ? distance.km : null,
    cancelledAt: trip.cancelledAt?.toISOString() ?? null,
    cancelledBy: trip.cancelledBy?.name ?? null,
    cancellationReason: trip.cancellationReason,
    allocationMethod: trip.allocationMethod as CostAllocationMethodValue,
    notes: trip.notes,
    vehicleOnAnotherTrip: otherOnRoad?.reference ?? null,
    stops: trip.stops.map((s) => ({
      id: s.id,
      sequence: s.sequence,
      label: s.label,
      active: liveStops.has(s.id),
      dispatches: trip.dispatchRecords
        .filter((d) => d.tripStopId === s.id)
        .map((d) => ({ id: d.id, status: d.status, orderId: d.order.id, orderReference: d.order.reference, customerName: d.order.customer.name })),
    })),
    orderValues,
    advances,
    standards,
    nightsAway: trip.nightsAway,
    plannedDieselLitres: trip.plannedDieselLitres?.toFixed(1) ?? null,
    cash,
    cost,
    allocation,
    settlement: trip.settlement
      ? {
          id: trip.settlement.id,
          settledBy: trip.settlement.settledBy.name,
          settledAt: trip.settlement.settledAt.toISOString(),
          overrideReason: trip.settlement.sameUserOverrideReason,
          notes: trip.settlement.notes,
          lines: trip.settlement.lines.map((l) => ({
            id: l.id,
            category: l.category,
            paymentMethod: l.paymentMethod,
            currency: l.currency,
            amount: l.amount.toFixed(2),
            litres: l.litres?.toFixed(3) ?? null,
            pricePerLitre: l.pricePerLitre?.toFixed(4) ?? null,
            receiptReference: l.receiptReference,
            receipts: l.attachments,
            noReceipt: !l.receiptReference && l.attachments.length === 0 && D(l.amount).greaterThan(0),
            correctionReason: l.correctionReason,
            description: l.description,
            enteredBy: l.enteredBy.name,
            enteredAt: l.enteredAt.toISOString(),
          })),
          cashReturns: trip.settlement.cashReturns.map((r) => ({ id: r.id, currency: r.currency, amount: r.amount.toFixed(2), correctionReason: r.correctionReason })),
        }
      : null,
    costLines: trip.costLines.map((l) => ({
      id: l.id,
      category: l.category,
      basis: l.basis,
      currency: l.currency,
      amount: l.amount.toFixed(2),
      quantity: l.quantity?.toFixed(4) ?? null,
      unit: l.unit,
      rate: l.rate?.toFixed(4) ?? null,
      description: l.description,
      enteredBy: l.enteredBy.name,
      enteredAt: l.enteredAt.toISOString(),
      voidedAt: l.voidedAt?.toISOString() ?? null,
      voidedBy: l.voidedBy?.name ?? null,
      voidReason: l.voidReason,
    })),
    attachments: trip.attachments.map((a) => ({ id: a.id, originalFileName: a.originalFileName, settlementLineId: a.settlementLineId, uploadedAt: a.uploadedAt.toISOString(), uploadedBy: a.uploadedBy.name })),
  };
}

export type TripDetail = NonNullable<Awaited<ReturnType<typeof getTripDetail>>>;

/** For the dispatch panel: which trip (if any) each of an order's dispatches rides on. */
export async function getTripsForOrder(orderId: string) {
  const rows = await prisma.dispatchRecord.findMany({ where: { orderId, tripId: { not: null } }, select: { id: true, trip: { select: { id: true, reference: true, status: true } } } });
  return Object.fromEntries(rows.filter((r) => r.trip).map((r) => [r.id, { id: r.trip!.id, reference: r.trip!.reference, status: r.trip!.status as TripStatusValue }]));
}
