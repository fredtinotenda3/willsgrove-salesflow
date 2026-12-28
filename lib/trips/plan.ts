import "server-only";
import { Prisma } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { dispatchableQuantity, type PlanTripInput } from "@/lib/trips/plan-core";
import { stopKeyForOrder } from "@/lib/trips/rules";
import { rememberOwnershipTx } from "@/lib/trips/ownership";
import { dispatchBasis } from "@/lib/invoice-first/core";
import { resolveEffectiveCost } from "@/lib/costs/product-cost";
import { businessDate, pickUnitCost } from "@/lib/contribution/line-unit-cost";
import { assertCanRecordAdvances, attachDispatchToTripTx, generateTripReference, lockTrip, lockVehicle, recordAdvancesTx, TripRuleError, validateCrew, type TripResult } from "@/lib/trips/service";

/**
 * Milestone 19A -- trip-first dispatch.
 *
 * Today a trip is built one order at a time from each order's dispatch panel.
 * Here the trip comes first: crew, vehicle and cash are set ONCE, several
 * invoiced orders are ticked, and one confirm creates the trip with a
 * dispatch for each order. Nothing about the order-by-order flow changes: the
 * same checks and the same records are used, and the cash advance is created
 * once for the trip rather than once per order.
 *
 * Each ticked order goes on the trip with everything that is invoiced and not
 * yet dispatched (min(picked, invoiced) - dispatched, per line), re-checked
 * under the order's row lock so a concurrent invoice reset or a second
 * dispatch of the same goods cannot slip through. All or nothing: one order
 * that cannot be dispatched cancels the whole confirm and says which.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const MAX_CANDIDATES = 300;

/** Dispatchable quantity per order line, inside or outside a transaction. */
export async function dispatchableLines(db: PrismaTransactionClient, orderLineIds: string[]): Promise<Map<string, Prisma.Decimal>> {
  if (orderLineIds.length === 0) return new Map();
  const [picked, invoiced, dispatched, owners] = await Promise.all([
    db.pickingLine.groupBy({ by: ["orderLineId"], where: { orderLineId: { in: orderLineIds }, foundQuantity: { not: null }, pickingSession: { status: "AUTHORIZED" } }, _sum: { foundQuantity: true } }),
    db.sapInvoiceLine.groupBy({ by: ["matchedOrderLineId"], where: { matchedOrderLineId: { in: orderLineIds }, sapInvoice: { isCancelledOrReversed: false } }, _sum: { quantityInvoiced: true } }),
    db.dispatchLine.groupBy({ by: ["orderLineId"], where: { orderLineId: { in: orderLineIds }, dispatchRecord: { status: { not: "CANCELLED" } } }, _sum: { dispatchedQuantity: true } }),
    db.orderLine.findMany({ where: { id: { in: orderLineIds } }, select: { id: true, order: { select: { sentToInvoicingAt: true, comparedAt: true } } } }),
  ]);
  // M57: the basis is per order -- picked AND invoiced for orders picked before M57, the invoiced quantity once an
  // invoice-first order is compared, nothing before that.
  const basisBy = new Map(owners.map((l) => [l.id, dispatchBasis(l.order)]));
  const pickedBy = new Map(picked.map((r) => [r.orderLineId, r._sum.foundQuantity ?? D(0)]));
  const invoicedBy = new Map(invoiced.filter((r) => r.matchedOrderLineId !== null).map((r) => [r.matchedOrderLineId as string, r._sum.quantityInvoiced ?? D(0)]));
  const dispatchedBy = new Map(dispatched.map((r) => [r.orderLineId, r._sum.dispatchedQuantity ?? D(0)]));
  const out = new Map<string, Prisma.Decimal>();
  for (const id of orderLineIds) {
    const basis = basisBy.get(id) ?? "AWAITING_COMPARISON";
    if (basis === "AWAITING_COMPARISON") continue;
    const invoicedQty = invoicedBy.get(id) ?? D(0);
    // Compared: the invoice is the supply, so "picked" is taken as the invoiced quantity.
    const q = dispatchableQuantity(basis === "COMPARED_INVOICE" ? invoicedQty : (pickedBy.get(id) ?? D(0)), invoicedQty, dispatchedBy.get(id) ?? D(0));
    if (q.greaterThan(0)) out.set(id, q);
  }
  return out;
}

export type PlannableOrder = {
  orderId: string;
  reference: string;
  customerId: string;
  customerName: string;
  customerLocationId: string | null;
  deliveryAddress: string | null;
  locationLabel: string | null;
  stopKey: string;
  currency: string;
  /** Value of what would go on the trip, at the order's prices; null when a line has no price. */
  value: string | null;
  /** Purchase cost of the same goods (USD orders only); null when any line has no usable cost. */
  goodsCost: string | null;
  costMissingLines: number;
  invoiceNumbers: string[];
  lines: number;
  receivedAt: string | null;
  /** M57: the delivery date the customer asked for (YYYY-MM-DD), the order of the dispatch list. */
  requestedDeliveryDate: string | null;
};

/** Invoiced orders that still have goods waiting to be dispatched, oldest first. */
export async function listPlannableOrders(includeDemo = false, withCosts = false): Promise<{ orders: PlannableOrder[]; truncated: boolean }> {
  const orders = await prisma.customerOrder.findMany({
    where: { status: "READY_TO_INVOICE", ...(includeDemo ? {} : { isDemo: false }), lines: { some: { matchedSapInvoiceLines: { some: { sapInvoice: { isCancelledOrReversed: false } } } } } },
    // M57: by the delivery date asked for (earliest first; no date last), then oldest received.
    orderBy: [{ requestedDeliveryDate: { sort: "asc", nulls: "last" } }, { receivedAt: "asc" }, { id: "asc" }],
    take: MAX_CANDIDATES + 1,
    select: {
      id: true,
      reference: true,
      requestedDeliveryDate: true,
      customerId: true,
      customerLocationId: true,
      deliveryAddress: true,
      currency: true,
      receivedAt: true,
      customer: { select: { name: true } },
      customerLocation: { select: { label: true, addressLine1: true, city: true } },
      lines: { select: { id: true, createdAt: true, productId: true, requestedUnitCode: true, unitCost: true, unitCostSource: true, approvedUnitPrice: true, customerUnitPrice: true, matchedSapInvoiceLines: { where: { sapInvoice: { isCancelledOrReversed: false } }, select: { sapInvoice: { select: { sapDocNum: true } } } } } },
    },
  });
  const truncated = orders.length > MAX_CANDIDATES;
  const scoped = orders.slice(0, MAX_CANDIDATES);
  const quantities = await dispatchableLines(prisma, scoped.flatMap((o) => o.lines.map((l) => l.id)));
  // Goods cost uses the same rule as the trip result (lib/contribution/line-unit-cost.ts), read as of today.
  // Buying costs are management data: they are read only when the caller has the prices permission, and are otherwise never sent to the browser.
  const productIds = !withCosts ? [] : [...new Set(scoped.flatMap((o) => o.lines.filter((l) => quantities.has(l.id)).map((l) => l.productId)).filter((v): v is string => v !== null))];
  const costRows = productIds.length ? await prisma.productCost.findMany({ where: { productId: { in: productIds }, currency: "USD" }, select: { productId: true, currency: true, unitCost: true, unitOfMeasure: true, effectiveFrom: true, enteredAt: true } }) : [];
  const costsByProduct = new Map<string, typeof costRows>();
  for (const c of costRows) costsByProduct.set(c.productId, [...(costsByProduct.get(c.productId) ?? []), c]);
  const today = businessDate(new Date());
  const out: PlannableOrder[] = [];
  for (const o of scoped) {
    const waiting = o.lines.filter((l) => quantities.has(l.id));
    if (waiting.length === 0) continue;
    let value: Prisma.Decimal | null = D(0);
    for (const l of waiting) {
      const price = l.approvedUnitPrice ?? l.customerUnitPrice;
      value = value === null || price === null ? null : value.plus(price.times(quantities.get(l.id)!));
    }
    let goodsCost: Prisma.Decimal | null = withCosts && o.currency === "USD" ? D(0) : null;
    let costMissingLines = withCosts && o.currency === "USD" ? 0 : waiting.length;
    if (withCosts && o.currency === "USD") {
      for (const l of waiting) {
        const row = l.productId ? resolveEffectiveCost(costsByProduct.get(l.productId) ?? [], "USD", today) : null;
        const unitCost = pickUnitCost({ row, lineUnit: l.requestedUnitCode, frozen: l.unitCost ? { unitCost: l.unitCost, enteredOn: businessDate(l.createdAt), source: l.unitCostSource } : null });
        if (unitCost.status !== "COSTED") {
          costMissingLines += 1;
          goodsCost = null;
        } else if (goodsCost !== null) goodsCost = goodsCost.plus(D(unitCost.unitCost).times(quantities.get(l.id)!));
      }
    }
    const location = o.customerLocation;
    out.push({
      orderId: o.id,
      reference: o.reference,
      customerId: o.customerId,
      customerName: o.customer.name,
      customerLocationId: o.customerLocationId,
      deliveryAddress: o.deliveryAddress,
      locationLabel: location ? [location.label, location.addressLine1, location.city].filter(Boolean).join(", ") : (o.deliveryAddress ?? null),
      stopKey: stopKeyForOrder({ customerId: o.customerId, customerLocationId: o.customerLocationId, deliveryAddress: o.deliveryAddress }),
      currency: o.currency,
      value: value === null ? null : value.toFixed(2),
      goodsCost: goodsCost === null ? null : goodsCost.toFixed(2),
      costMissingLines,
      invoiceNumbers: [...new Set(o.lines.flatMap((l) => l.matchedSapInvoiceLines.map((i) => i.sapInvoice.sapDocNum)))].sort(),
      lines: waiting.length,
      receivedAt: o.receivedAt ? o.receivedAt.toISOString() : null,
      requestedDeliveryDate: o.requestedDeliveryDate ? o.requestedDeliveryDate.toISOString().slice(0, 10) : null,
    });
  }
  return { orders: out, truncated };
}

type CrewSnapshot = { driverName: string; assistantName: string; secondAssistantName: string | null; vehicleRegistration: string };

/** Puts ONE order on an existing PLANNED trip with everything invoiced and not yet dispatched. Runs inside the caller's transaction. */
async function dispatchOrderToTripTx(
  tx: PrismaTransactionClient,
  args: { tripId: string; tripIsDemo: boolean; vehicleId: string; driverId: string; assistantId: string; secondAssistantId: string | null; plannedDepartureAt: Date | null; orderId: string; actorId: string; crew: CrewSnapshot; stopKeyOverride?: string; lateEntry?: boolean }
): Promise<{ dispatchRecordId: string; reference: string }> {
  await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${args.orderId} FOR UPDATE`;
  const order = await tx.customerOrder.findUnique({
    where: { id: args.orderId },
    select: {
      id: true,
      status: true,
      reference: true,
      customerId: true,
      customerLocationId: true,
      deliveryAddress: true,
      isDemo: true,
      customer: { select: { name: true } },
      customerLocation: { select: { label: true, addressLine1: true, city: true } },
      lines: { select: { id: true } },
    },
  });
  if (!order) throw new TripRuleError(404, "An order you ticked no longer exists.");
  if (order.status !== "READY_TO_INVOICE") throw new TripRuleError(409, `Order ${order.reference} is not ready to dispatch (it must be invoiced, and compared with its invoice).`);
  if (order.isDemo !== args.tripIsDemo) throw new TripRuleError(409, `Order ${order.reference} and this trip are not both demo or both real data.`);

  const quantities = await dispatchableLines(tx, order.lines.map((l) => l.id));
  if (quantities.size === 0) throw new TripRuleError(409, `Order ${order.reference} has nothing that is invoiced and still waiting to be dispatched.`);

  const record = await tx.dispatchRecord.create({
    data: {
      orderId: order.id,
      createdById: args.actorId,
      driverId: args.driverId,
      assistantId: args.assistantId,
      secondAssistantId: args.secondAssistantId,
      vehicleId: args.vehicleId,
      plannedDepartureAt: args.plannedDepartureAt,
      isDemo: order.isDemo,
      lines: { create: [...quantities.entries()].map(([orderLineId, q]) => ({ orderLineId, dispatchedQuantity: q })) },
    },
    select: { id: true },
  });
  await tx.auditEvent.create({
    data: {
      actorId: args.actorId,
      action: "DISPATCH_RECORD_CREATED",
      entityType: "DispatchRecord",
      entityId: record.id,
      afterData: {
        orderId: order.id,
        lines: [...quantities.entries()].map(([orderLineId, q]) => ({ orderLineId, quantity: q.toFixed(4) })),
        driverId: args.driverId,
        assistantId: args.assistantId,
        secondAssistantId: args.secondAssistantId,
        vehicleId: args.vehicleId,
        driverName: args.crew.driverName,
        assistantName: args.crew.assistantName,
        secondAssistantName: args.crew.secondAssistantName,
        vehicleRegistration: args.crew.vehicleRegistration,
        createdFrom: "TRIP_FIRST",
      },
    },
  });
  const location = order.customerLocation;
  await attachDispatchToTripTx(tx, {
    dispatchRecordId: record.id,
    order: {
      id: order.id,
      reference: order.reference,
      customerId: order.customerId,
      customerName: order.customer.name,
      customerLocationId: order.customerLocationId,
      locationLabel: location ? [location.label, location.addressLine1, location.city].filter(Boolean).join(", ") : null,
      deliveryAddress: order.deliveryAddress,
      isDemo: order.isDemo,
    },
    vehicleId: args.vehicleId,
    driverId: args.driverId,
    assistantId: args.assistantId,
    secondAssistantId: args.secondAssistantId,
    plannedDepartureAt: args.plannedDepartureAt,
    choice: { mode: "existing", tripId: args.tripId },
    actorId: args.actorId,
    stopKeyOverride: args.stopKeyOverride,
    lateEntry: args.lateEntry,
  });
  return { dispatchRecordId: record.id, reference: order.reference };
}

export type PlanTripResult = TripResult<{ tripId: string; reference: string; dispatches: number; approvalRequests: { currency: string; requestId: string }[] }>;

/**
 * One confirm: creates the trip, puts every ticked order on it and records the
 * crew's cash once. Refused while another trip is still open (PLANNED) for the
 * same vehicle and driver -- the same one-open-trip rule as order-by-order
 * dispatch -- and the refusal points at "Add invoice" on that trip.
 */
export async function planTrip(input: PlanTripInput, actorId: string): Promise<PlanTripResult> {
  try {
    // Trip cash and a vehicle hire cost are both money for the trip: the same people may record them.
    if ((input.advances && input.advances.length > 0) || input.vehicleHire) {
      const allowed = await assertCanRecordAdvances(actorId);
      if (!allowed.ok) return allowed;
    }
    const crew = await validateCrew({ vehicleId: input.vehicleId, driverId: input.driverId, assistantId: input.assistantId, secondAssistantId: input.secondAssistantId });
    const secondAssistantId = input.secondAssistantId ?? null;
    const snapshot: CrewSnapshot = { driverName: crew.driver.name, assistantName: crew.assistant.name, secondAssistantName: crew.secondAssistant?.name ?? null, vehicleRegistration: crew.vehicle.registrationNumber };
    const plannedDepartureAt = input.plannedDepartureAt ? new Date(input.plannedDepartureAt) : null;

    const demoFlags = await prisma.customerOrder.findMany({ where: { id: { in: input.orderIds } }, select: { id: true, isDemo: true } });
    if (demoFlags.length !== input.orderIds.length) throw new TripRuleError(404, "An order you ticked no longer exists.");
    if (new Set(demoFlags.map((o) => o.isDemo)).size > 1) throw new TripRuleError(409, "Demo and real orders cannot share a trip.");
    const tripIsDemo = demoFlags[0].isDemo;

    const result = await prisma.$transaction(async (tx) => {
      await lockVehicle(tx, input.vehicleId);
      const open = await tx.trip.findFirst({ where: { vehicleId: input.vehicleId, driverId: input.driverId, status: "PLANNED" }, select: { reference: true } });
      if (open) throw new TripRuleError(409, `Trip ${open.reference} is still open for this vehicle and driver. Add these invoices to it with "Add invoice" on that trip, or depart or cancel it before planning another.`);

      const trip = await tx.trip.create({
        data: { reference: generateTripReference(), vehicleId: input.vehicleId, driverId: input.driverId, assistantId: input.assistantId, secondAssistantId, plannedDepartureAt, nightsAway: input.nightsAway ?? null, notes: input.notes ?? null, loaderChecker: input.loaderChecker || null, plannedDieselLitres: input.plannedDieselLitres || null, createdById: actorId, isDemo: tripIsDemo },
        select: { id: true, reference: true, driverId: true, assistantId: true, secondAssistantId: true, isDemo: true },
      });
      await tx.auditEvent.create({ data: { actorId, action: "TRIP_CREATED", entityType: "Trip", entityId: trip.id, afterData: { reference: trip.reference, vehicleId: input.vehicleId, driverId: input.driverId, assistantId: input.assistantId, secondAssistantId, loaderChecker: input.loaderChecker || null, plannedDieselLitres: input.plannedDieselLitres || null, createdFrom: "PLAN_TRIP" } } });

      const dispatched: string[] = [];
      for (const orderId of input.orderIds) {
        const d = await dispatchOrderToTripTx(tx, { tripId: trip.id, tripIsDemo, vehicleId: input.vehicleId, driverId: input.driverId, assistantId: input.assistantId, secondAssistantId, plannedDepartureAt, orderId, actorId, crew: snapshot, stopKeyOverride: input.drops?.[orderId] !== undefined ? `manual:${input.drops[orderId]}` : undefined });
        dispatched.push(d.reference);
      }

      if (input.vehicleHire) {
        // Milestone 40: the hire is one ACTUAL cost line on the trip (USD), so it can be voided and re-entered on the
        // trip page like any other cost, and it is in the trip cost the contribution takes off.
        const hire = input.vehicleHire;
        const description = `Hired from ${hire.hiredFrom}${hire.note ? ` -- ${hire.note}` : ""}`.slice(0, 500);
        const line = await tx.tripCostLine.create({
          data: { tripId: trip.id, category: "VEHICLE_HIRE", basis: "ACTUAL", currency: "USD", amount: new Prisma.Decimal(hire.amount), description, enteredById: actorId, isDemo: trip.isDemo },
          select: { id: true },
        });
        await tx.auditEvent.create({ data: { actorId, action: "TRIP_COST_LINE_ADDED", entityType: "Trip", entityId: trip.id, afterData: { costLineId: line.id, category: "VEHICLE_HIRE", basis: "ACTUAL", currency: "USD", amount: new Prisma.Decimal(hire.amount).toFixed(4), description } } });
      }
      if (input.truckIsHired !== undefined) await rememberOwnershipTx(tx, input.vehicleId, input.truckIsHired, input.vehicleHire?.hiredFrom ?? null, actorId);
      let approvalRequests: { currency: string; requestId: string }[] = [];
      if (input.advances && input.advances.length > 0) {
        // Standards are checked against the trip date: the planned departure, else today.
        const advance = await recordAdvancesTx(tx, trip, { lines: input.advances, reason: input.advanceReason }, actorId, { standardsOn: plannedDepartureAt ?? new Date() });
        approvalRequests = advance.approvalRequests;
      }
      await tx.auditEvent.create({ data: { actorId, action: "TRIP_PLANNED", entityType: "Trip", entityId: trip.id, afterData: { orders: dispatched, cashLines: input.advances?.length ?? 0, vehicleHire: input.vehicleHire ? { amount: input.vehicleHire.amount, hiredFrom: input.vehicleHire.hiredFrom } : null } } });
      return { tripId: trip.id, reference: trip.reference, dispatches: dispatched.length, approvalRequests };
    }, { ...TRANSACTION_OPTIONS, maxWait: 20000, timeout: 60000 });
    return { ok: true, ...result };
  } catch (error) {
    if (error instanceof TripRuleError) return { ok: false, status: error.status, message: error.message };
    throw error;
  }
}

/** "Add invoice": puts more invoiced orders on a trip that has not departed yet (same vehicle, driver and assistants). */
export async function addOrdersToTrip(tripId: string, orderIds: string[], actorId: string): Promise<TripResult<{ added: number }>> {
  try {
    const trip = await prisma.trip.findUnique({
      where: { id: tripId },
      select: { id: true, isDemo: true, vehicleId: true, driverId: true, assistantId: true, secondAssistantId: true, plannedDepartureAt: true, driver: { select: { name: true } }, assistant: { select: { name: true } }, secondAssistant: { select: { name: true } }, vehicle: { select: { registrationNumber: true } } },
    });
    if (!trip) throw new TripRuleError(404, "Trip not found.");
    const snapshot: CrewSnapshot = { driverName: trip.driver.name, assistantName: trip.assistant.name, secondAssistantName: trip.secondAssistant?.name ?? null, vehicleRegistration: trip.vehicle.registrationNumber };
    const added = await prisma.$transaction(async (tx) => {
      await lockVehicle(tx, trip.vehicleId);
      await lockTrip(tx, tripId, "ADD_DISPATCH");
      const refs: string[] = [];
      for (const orderId of orderIds) {
        const d = await dispatchOrderToTripTx(tx, { tripId, tripIsDemo: trip.isDemo, vehicleId: trip.vehicleId, driverId: trip.driverId, assistantId: trip.assistantId, secondAssistantId: trip.secondAssistantId, plannedDepartureAt: trip.plannedDepartureAt, orderId, actorId, crew: snapshot });
        refs.push(d.reference);
      }
      await tx.auditEvent.create({ data: { actorId, action: "TRIP_ORDERS_ADDED", entityType: "Trip", entityId: tripId, afterData: { orders: refs } } });
      return refs.length;
    }, { ...TRANSACTION_OPTIONS, maxWait: 20000, timeout: 60000 });
    return { ok: true, added };
  } catch (error) {
    if (error instanceof TripRuleError) return { ok: false, status: error.status, message: error.message };
    throw error;
  }
}

/**
 * Milestone 62: an invoice from a paper despatch sheet, uploaded after that sheet's trip was already recorded as
 * departed or returned. It joins the same trip (no second trip, so no second hire or cash) and departs at the trip's own time.
 */
export async function addLateOrdersToTrip(tripId: string, orderIds: string[], actorId: string): Promise<TripResult<{ added: number }>> {
  try {
    const trip = await prisma.trip.findUnique({
      where: { id: tripId },
      select: { id: true, status: true, isDemo: true, vehicleId: true, driverId: true, assistantId: true, secondAssistantId: true, departedAt: true, plannedDepartureAt: true, driver: { select: { name: true } }, assistant: { select: { name: true } }, secondAssistant: { select: { name: true } }, vehicle: { select: { registrationNumber: true } } },
    });
    if (!trip) throw new TripRuleError(404, "Trip not found.");
    const departedAt = trip.departedAt;
    if ((trip.status !== "DEPARTED" && trip.status !== "COMPLETED") || !departedAt) throw new TripRuleError(409, "Only a trip that has departed and is not yet settled can take a late invoice this way.");
    const snapshot: CrewSnapshot = { driverName: trip.driver.name, assistantName: trip.assistant.name, secondAssistantName: trip.secondAssistant?.name ?? null, vehicleRegistration: trip.vehicle.registrationNumber };
    const added = await prisma.$transaction(async (tx) => {
      await lockVehicle(tx, trip.vehicleId);
      const refs: string[] = [];
      for (const orderId of orderIds) {
        const d = await dispatchOrderToTripTx(tx, { tripId, tripIsDemo: trip.isDemo, vehicleId: trip.vehicleId, driverId: trip.driverId, assistantId: trip.assistantId, secondAssistantId: trip.secondAssistantId, plannedDepartureAt: trip.plannedDepartureAt, orderId, actorId, crew: snapshot, lateEntry: true });
        await tx.dispatchRecord.update({ where: { id: d.dispatchRecordId }, data: { status: "DEPARTED", departedAt, departedById: actorId } });
        await tx.auditEvent.create({ data: { actorId, action: "DISPATCH_RECORD_DEPARTED", entityType: "DispatchRecord", entityId: d.dispatchRecordId, afterData: { tripId, departedAt: departedAt.toISOString(), enteredAfterTheFact: true } } });
        refs.push(d.reference);
      }
      await tx.auditEvent.create({ data: { actorId, action: "TRIP_ORDERS_ADDED", entityType: "Trip", entityId: tripId, afterData: { orders: refs, enteredAfterTheFact: true } } });
      return refs.length;
    }, { ...TRANSACTION_OPTIONS, maxWait: 20000, timeout: 60000 });
    return { ok: true, added };
  } catch (error) {
    if (error instanceof TripRuleError) return { ok: false, status: error.status, message: error.message };
    throw error;
  }
}
