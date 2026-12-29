import "server-only";
import { invoicedInOrderUnits } from "@/lib/invoice-differences/invoiced-quantities";
import { Prisma } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { parseScaledDecimal } from "@/lib/picking/validation";
import { getOrderFulfilmentStatus } from "@/lib/fulfilment/queries";
import type { ChangeDispatchAssignmentInput, CreateDispatchInput } from "@/lib/fulfilment/validation";
import { dispatchBasis } from "@/lib/invoice-first/core";
import { assertCanRecordAdvances, attachDispatchToTripTx, departTrip, recordAdvancesTx, TripRuleError } from "@/lib/trips/service";

/**
 * Milestone 10 (Communication Channels & Fulfilment). Dispatch (spec
 * point 4: "dispatch and delivery," "support partial fulfilment").
 *
 * Any authenticated user may create/depart/cancel a dispatch -- no
 * dedicated warehouse role exists in this system, the same "picking
 * itself has no dedicated role" precedent lib/picking/start-picking.ts's
 * own comment establishes (only its own *authorization* step is role-
 * restricted). Role enforcement, where it applies, lives at the API
 * route layer, same split as every other lib/-vs-route boundary here.
 */

export type CreateDispatchResult =
  | { ok: true; dispatchRecordId: string; trip: { id: string; reference: string; created: boolean }; approvalRequests: { currency: string; requestId: string }[] }
  | { ok: false; status: number; message: string };

const ORDER_STATUS_ELIGIBLE_FOR_DISPATCH = "READY_TO_INVOICE";

/**
 * Re-check, under the caller's order lock, that every requested quantity is still covered and not yet dispatched.
 * The basis comes from the order itself (M57): picked AND invoiced for orders picked before M57, the invoiced
 * quantity once an invoice-first order was compared, nothing while it awaits comparison. Throws
 * DispatchNotInvoicedError so the whole transaction rolls back.
 */
export async function assertDispatchableTx(
  tx: PrismaTransactionClient,
  orderId: string,
  lines: readonly { orderLineId: string; quantity: string }[]
): Promise<void> {
  const order = await tx.customerOrder.findUnique({ where: { id: orderId }, select: { sentToInvoicingAt: true, comparedAt: true } });
  const basis = order ? dispatchBasis(order) : "AWAITING_COMPARISON";
  for (const requestedLine of lines) {
    const [picked, invoiced, dispatched] = await Promise.all([
      tx.pickingLine.aggregate({ where: { orderLineId: requestedLine.orderLineId, foundQuantity: { not: null }, pickingSession: { status: "AUTHORIZED" } }, _sum: { foundQuantity: true } }),
      invoicedInOrderUnits(tx, { matchedOrderLineId: requestedLine.orderLineId }),
      tx.dispatchLine.aggregate({ where: { orderLineId: requestedLine.orderLineId, dispatchRecord: { status: { not: "CANCELLED" } } }, _sum: { dispatchedQuantity: true } }),
    ]);
    const pickedQty = picked._sum.foundQuantity ?? new Prisma.Decimal(0);
    const invoicedQty = invoiced.get(requestedLine.orderLineId) ?? new Prisma.Decimal(0);
    const covered =
      basis === "AWAITING_COMPARISON" ? new Prisma.Decimal(0) : basis === "COMPARED_INVOICE" ? invoicedQty : invoicedQty.lessThan(pickedQty) ? invoicedQty : pickedQty;
    const available = covered.minus(dispatched._sum.dispatchedQuantity ?? new Prisma.Decimal(0));
    if (new Prisma.Decimal(requestedLine.quantity).greaterThan(available)) {
      throw new DispatchNotInvoicedError();
    }
  }
}

export async function createDispatchRecord(orderId: string, actorId: string, input: CreateDispatchInput): Promise<CreateDispatchResult> {
  const order = await prisma.customerOrder.findUnique({
    where: { id: orderId },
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
    },
  });
  if (!order) {
    return { ok: false, status: 404, message: "Order not found." };
  }
  if (order.status !== ORDER_STATUS_ELIGIBLE_FOR_DISPATCH) {
    return { ok: false, status: 409, message: "An order must be ready to invoice (picking completed and authorized) before it can be dispatched." };
  }

  if (input.pickingSessionId) {
    const session = await prisma.pickingSession.findUnique({
      where: { id: input.pickingSessionId },
      select: { id: true, orderId: true, status: true },
    });
    if (!session || session.orderId !== orderId) {
      return { ok: false, status: 404, message: "Picking session not found for this order." };
    }
    if (session.status !== "AUTHORIZED") {
      return { ok: false, status: 409, message: "The referenced picking session has not been authorized." };
    }
  }

  // Final Operational Enhancements (spec Part 3.3): "every confirmed
  // dispatch must record Driver, Driver's Assistant, and Truck
  // Registration, selected from registered Settings records (not
  // free-typed)." Re-validated here server-side (never trusting the
  // client's dropdown selection alone) -- each id must reference an
  // ACTIVE record of the correct kind/role. A record that was deactivated
  // after being selected in the UI is rejected here, same as any other
  // stale-selection race.
  const secondAssistantId = input.secondAssistantId ?? null;
  if (secondAssistantId && secondAssistantId === input.assistantId) {
    return { ok: false, status: 400, message: "The second assistant must be a different person from the first assistant." };
  }
  const [driver, assistant, secondAssistant, vehicle] = await Promise.all([
    prisma.personnel.findUnique({ where: { id: input.driverId }, select: { id: true, name: true, role: true, status: true } }),
    prisma.personnel.findUnique({ where: { id: input.assistantId }, select: { id: true, name: true, role: true, status: true } }),
    secondAssistantId ? prisma.personnel.findUnique({ where: { id: secondAssistantId }, select: { id: true, name: true, role: true, status: true } }) : Promise.resolve(null),
    prisma.vehicle.findUnique({ where: { id: input.vehicleId }, select: { id: true, registrationNumber: true, status: true } }),
  ]);
  if (!driver || driver.status !== "ACTIVE" || driver.role !== "DRIVER") {
    return { ok: false, status: 400, message: "The selected driver is not a registered, active driver." };
  }
  if (!assistant || assistant.status !== "ACTIVE" || assistant.role !== "DRIVER_ASSISTANT") {
    return { ok: false, status: 400, message: "The selected driver's assistant is not a registered, active driver's assistant." };
  }
  if (secondAssistantId && (!secondAssistant || secondAssistant.status !== "ACTIVE" || secondAssistant.role !== "DRIVER_ASSISTANT")) {
    return { ok: false, status: 400, message: "The second assistant is not a registered, active driver's assistant." };
  }
  if (!vehicle || vehicle.status !== "ACTIVE") {
    return { ok: false, status: 400, message: "The selected vehicle is not a registered, active vehicle." };
  }

  // Milestone 17A: recording cash needs trip-cash permission -- checked before
  // anything is written, so a refused advance never leaves a half-made dispatch.
  if (input.advances && input.advances.length > 0) {
    const allowed = await assertCanRecordAdvances(actorId);
    if (!allowed.ok) return allowed;
  }

  const driverName = driver.name;
  const assistantName = assistant.name;
  const secondAssistantName = secondAssistant?.name ?? null;
  const vehicleRegistration = vehicle.registrationNumber;

  const fulfilment = await getOrderFulfilmentStatus(orderId);
  if (!fulfilment) {
    return { ok: false, status: 404, message: "Order not found." };
  }
  if (fulfilment.basis === "AWAITING_COMPARISON") {
    return { ok: false, status: 409, message: "Compare this order with its SAP invoice first. Only a compared order can be dispatched." };
  }
  const statusByLine = new Map(fulfilment.lines.map((line) => [line.orderLineId, line]));

  const seenLineIds = new Set<string>();
  for (const requestedLine of input.lines) {
    if (seenLineIds.has(requestedLine.orderLineId)) {
      return { ok: false, status: 400, message: "Each order line can appear only once in a single dispatch." };
    }
    seenLineIds.add(requestedLine.orderLineId);

    const status = statusByLine.get(requestedLine.orderLineId);
    if (!status) {
      return { ok: false, status: 400, message: `Order line ${requestedLine.orderLineId} does not belong to this order.` };
    }

    const requestedScaled = parseScaledDecimal(requestedLine.quantity);
    const outstandingScaled = parseScaledDecimal(status.outstandingQuantity);
    const dispatchableScaled = parseScaledDecimal(status.dispatchableQuantity);
    if (requestedScaled === null || requestedScaled <= BigInt(0)) {
      return { ok: false, status: 400, message: `Line ${status.lineNumber}: dispatch quantity must be a positive number.` };
    }
    if (outstandingScaled === null || requestedScaled > outstandingScaled) {
      return {
        ok: false,
        status: 400,
        message:
          fulfilment.basis === "COMPARED_INVOICE"
            ? `Line ${status.lineNumber}: cannot dispatch ${requestedLine.quantity} -- only ${status.outstandingQuantity} is invoiced and not yet dispatched.`
            : `Line ${status.lineNumber}: cannot dispatch ${requestedLine.quantity} -- only ${status.outstandingQuantity} is outstanding (authorized as found and not yet dispatched).`,
      };
    }
    // Invoice-before-dispatch: goods may only leave once they have been invoiced. The step is never skipped.
    if (dispatchableScaled === null || requestedScaled > dispatchableScaled) {
      return {
        ok: false,
        status: 409,
        message: `Line ${status.lineNumber}: cannot dispatch ${requestedLine.quantity} -- only ${status.dispatchableQuantity} is invoiced and not yet dispatched. Upload and verify the SAP invoice before dispatching it.`,
      };
    }
  }

  let created: { id: string; trip: { id: string; reference: string; created: boolean }; approvalRequests: { currency: string; requestId: string }[] };
  try {
  created = await prisma.$transaction(async (tx) => {
    // Re-check "invoiced and not yet dispatched" under the same order lock invoice recording/reset take, so a
    // concurrent invoice reset (or a second dispatch for the same goods) can never slip between the check above
    // and this insert.
    await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${orderId} FOR UPDATE`;
    await assertDispatchableTx(tx, orderId, input.lines);
    const record = await tx.dispatchRecord.create({
      data: {
        orderId,
        createdById: actorId,
        pickingSessionId: input.pickingSessionId ?? null,
        driverId: input.driverId,
        assistantId: input.assistantId,
        secondAssistantId,
        vehicleId: input.vehicleId,
        vehicleOrCourierReference: input.vehicleOrCourierReference ?? null,
        plannedDepartureAt: input.plannedDepartureAt ? new Date(input.plannedDepartureAt) : null,
        notes: input.notes ?? null,
        lines: {
          create: input.lines.map((line) => ({ orderLineId: line.orderLineId, dispatchedQuantity: line.quantity })),
        },
      },
      select: { id: true },
    });

    await tx.auditEvent.create({
      data: {
        actorId,
        action: "DISPATCH_RECORD_CREATED",
        entityType: "DispatchRecord",
        entityId: record.id,
        afterData: {
          orderId,
          lines: input.lines,
          driverId: input.driverId,
          assistantId: input.assistantId,
          secondAssistantId,
          vehicleId: input.vehicleId,
          // Names are snapshotted into the history event so the initial
          // assignment still reads correctly if a person/vehicle record is
          // later renamed or deactivated.
          driverName: driverName,
          assistantName: assistantName,
          secondAssistantName,
          vehicleRegistration: vehicleRegistration,
        },
      },
    });

    // Milestone 17A: put the dispatch on a trip (new or open) and record any
    // cash advance -- same transaction, so either all of it lands or none.
    const location = order.customerLocation;
    const trip = await attachDispatchToTripTx(tx, {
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
      vehicleId: input.vehicleId,
      driverId: input.driverId,
      assistantId: input.assistantId,
      secondAssistantId,
      plannedDepartureAt: input.plannedDepartureAt ? new Date(input.plannedDepartureAt) : null,
      choice: input.trip,
      actorId,
    });
    let approvalRequests: { currency: string; requestId: string }[] = [];
    if (input.advances && input.advances.length > 0) {
      await tx.$queryRaw`SELECT "id" FROM "Trip" WHERE "id" = ${trip.tripId} FOR UPDATE`;
      const lockedTrip = await tx.trip.findUniqueOrThrow({ where: { id: trip.tripId }, select: { id: true, reference: true, driverId: true, assistantId: true, secondAssistantId: true, isDemo: true } });
      const advance = await recordAdvancesTx(tx, lockedTrip, { lines: input.advances, reason: input.advanceReason }, actorId);
      approvalRequests = advance.approvalRequests;
    }
    return { id: record.id, trip: { id: trip.tripId, reference: trip.reference, created: trip.created }, approvalRequests };
  }, TRANSACTION_OPTIONS);
  } catch (error) {
    if (error instanceof TripRuleError) {
      return { ok: false, status: error.status, message: error.message };
    }
    if (error instanceof DispatchNotInvoicedError) {
      return { ok: false, status: 409, message: "Goods must be invoiced before they are dispatched. Mark the order (or the lines) as Invoiced first -- the invoiced quantity changed while this dispatch was being created." };
    }
    throw error;
  }

  return { ok: true, dispatchRecordId: created.id, trip: created.trip, approvalRequests: created.approvalRequests };
}

export class DispatchNotInvoicedError extends Error {
  constructor() {
    super("Goods must be invoiced before they are dispatched.");
  }
}

export type DepartDispatchResult = { ok: true } | { ok: false; status: number; message: string };

/**
 * Milestone 17A: a dispatch that rides on a trip departs WITH its trip (every
 * planned dispatch on that truck leaves together), through lib/trips/service
 * departTrip -- so the odometer setting and the cash-approval check apply.
 * Dispatches created before 17A (no trip) depart on their own, as before.
 */
export async function departDispatchRecord(
  dispatchRecordId: string,
  actorId: string,
  vehicleOrCourierReference?: string,
  tripOptions: { odometerStartKm?: string; odometerOptional?: boolean } = {}
): Promise<DepartDispatchResult> {
  const record = await prisma.dispatchRecord.findUnique({ where: { id: dispatchRecordId }, select: { id: true, status: true, tripId: true } });
  if (!record) {
    return { ok: false, status: 404, message: "Dispatch record not found." };
  }
  if (record.status !== "PLANNED") {
    return { ok: false, status: 409, message: `Only a PLANNED dispatch can depart (current status: ${record.status}).` };
  }
  if (record.tripId) {
    const departed = await departTrip(record.tripId, tripOptions.odometerStartKm, actorId, { odometerOptional: tripOptions.odometerOptional });
    if (!departed.ok) return departed;
    if (vehicleOrCourierReference) {
      await prisma.dispatchRecord.update({ where: { id: dispatchRecordId }, data: { vehicleOrCourierReference } });
    }
    return { ok: true };
  }

  await prisma.$transaction(async (tx) => {
    await tx.dispatchRecord.update({
      where: { id: dispatchRecordId },
      data: {
        status: "DEPARTED",
        departedById: actorId,
        departedAt: new Date(),
        ...(vehicleOrCourierReference ? { vehicleOrCourierReference } : {}),
      },
    });
    await tx.auditEvent.create({
      data: { actorId, action: "DISPATCH_RECORD_DEPARTED", entityType: "DispatchRecord", entityId: dispatchRecordId },
    });
  }, TRANSACTION_OPTIONS);

  return { ok: true };
}

export type CancelDispatchResult = { ok: true } | { ok: false; status: number; message: string };

export async function cancelDispatchRecord(dispatchRecordId: string, actorId: string, reason: string): Promise<CancelDispatchResult> {
  const record = await prisma.dispatchRecord.findUnique({ where: { id: dispatchRecordId }, select: { id: true, status: true } });
  if (!record) {
    return { ok: false, status: 404, message: "Dispatch record not found." };
  }
  if (record.status !== "PLANNED") {
    return {
      ok: false,
      status: 409,
      message: "Only a PLANNED dispatch (not yet departed) can be cancelled -- a dispatch that has already departed must be resolved by recording its delivery outcome instead.",
    };
  }

  await prisma.$transaction(async (tx) => {
    await tx.dispatchRecord.update({
      where: { id: dispatchRecordId },
      data: { status: "CANCELLED", cancelledById: actorId, cancelledAt: new Date(), cancellationReason: reason },
    });
    await tx.auditEvent.create({
      data: { actorId, action: "DISPATCH_RECORD_CANCELLED", entityType: "DispatchRecord", entityId: dispatchRecordId, afterData: { reason } },
    });
  }, TRANSACTION_OPTIONS);

  return { ok: true };
}

export type ChangeDispatchAssignmentResult = { ok: true } | { ok: false; status: number; message: string };

/**
 * Changes the driver, assistant and/or vehicle on a dispatch that has not
 * finished yet, and records the change -- who, when, why, and the before and
 * after values -- as an AuditEvent that the order's Fulfilment History
 * (lib/fulfilment/assignment-history.ts) reads back. Nothing is invented: the
 * history only ever contains events that were actually written here or at
 * dispatch creation.
 *
 * Allowed while the dispatch is PLANNED or DEPARTED (a truck can break down
 * mid-route); once DELIVERED or CANCELLED the assignment is a closed historical
 * fact and cannot be rewritten. The same registered-and-active rules as
 * createDispatchRecord apply, re-checked server-side. A request that would
 * leave every field unchanged is rejected rather than writing an empty event.
 * `orderId` is checked against the record so a dispatch cannot be changed
 * through another order's URL.
 */
export async function changeDispatchAssignment(
  orderId: string,
  dispatchRecordId: string,
  actorId: string,
  input: ChangeDispatchAssignmentInput
): Promise<ChangeDispatchAssignmentResult> {
  const record = await prisma.dispatchRecord.findUnique({
    where: { id: dispatchRecordId },
    select: {
      id: true,
      orderId: true,
      status: true,
      driverId: true,
      assistantId: true,
      vehicleId: true,
      driver: { select: { name: true } },
      assistant: { select: { name: true } },
      vehicle: { select: { registrationNumber: true } },
      trip: { select: { id: true, reference: true } },
    },
  });
  if (!record || record.orderId !== orderId) {
    return { ok: false, status: 404, message: "Dispatch record not found." };
  }
  // Milestone 17A: the crew and vehicle belong to the trip; changing one
  // dispatch alone would split it from the truck it is actually on.
  if (record.trip) {
    return { ok: false, status: 409, message: `This dispatch is on trip ${record.trip.reference}. Change the crew or vehicle on the trip, which updates every dispatch on it.` };
  }
  if (record.status !== "PLANNED" && record.status !== "DEPARTED") {
    return {
      ok: false,
      status: 409,
      message: `The assignment of a ${record.status === "DELIVERED" ? "delivered" : "cancelled"} dispatch is part of the historical record and cannot be changed.`,
    };
  }

  const nextDriverId = input.driverId ?? record.driverId;
  const nextAssistantId = input.assistantId ?? record.assistantId;
  const nextVehicleId = input.vehicleId ?? record.vehicleId;
  if (nextDriverId === record.driverId && nextAssistantId === record.assistantId && nextVehicleId === record.vehicleId) {
    return { ok: false, status: 400, message: "Nothing would change: the selected driver, assistant and vehicle are already assigned." };
  }

  const [driver, assistant, vehicle] = await Promise.all([
    nextDriverId ? prisma.personnel.findUnique({ where: { id: nextDriverId }, select: { id: true, name: true, role: true, status: true } }) : null,
    nextAssistantId ? prisma.personnel.findUnique({ where: { id: nextAssistantId }, select: { id: true, name: true, role: true, status: true } }) : null,
    nextVehicleId ? prisma.vehicle.findUnique({ where: { id: nextVehicleId }, select: { id: true, registrationNumber: true, status: true } }) : null,
  ]);
  // Only the fields actually being changed need to be registered AND active;
  // an unchanged field is left alone even if that person was deactivated since.
  if (input.driverId && input.driverId !== record.driverId && (!driver || driver.status !== "ACTIVE" || driver.role !== "DRIVER")) {
    return { ok: false, status: 400, message: "The selected driver is not a registered, active driver." };
  }
  if (input.assistantId && input.assistantId !== record.assistantId && (!assistant || assistant.status !== "ACTIVE" || assistant.role !== "DRIVER_ASSISTANT")) {
    return { ok: false, status: 400, message: "The selected driver's assistant is not a registered, active driver's assistant." };
  }
  if (input.vehicleId && input.vehicleId !== record.vehicleId && (!vehicle || vehicle.status !== "ACTIVE")) {
    return { ok: false, status: 400, message: "The selected vehicle is not a registered, active vehicle." };
  }

  await prisma.$transaction(async (tx) => {
    await tx.dispatchRecord.update({
      where: { id: dispatchRecordId },
      data: { driverId: nextDriverId, assistantId: nextAssistantId, vehicleId: nextVehicleId },
    });
    await tx.auditEvent.create({
      data: {
        actorId,
        action: "DISPATCH_ASSIGNMENT_CHANGED",
        entityType: "DispatchRecord",
        entityId: dispatchRecordId,
        beforeData: {
          driverId: record.driverId,
          assistantId: record.assistantId,
          vehicleId: record.vehicleId,
          driverName: record.driver?.name ?? null,
          assistantName: record.assistant?.name ?? null,
          vehicleRegistration: record.vehicle?.registrationNumber ?? null,
        },
        afterData: {
          driverId: nextDriverId,
          assistantId: nextAssistantId,
          vehicleId: nextVehicleId,
          driverName: driver?.name ?? null,
          assistantName: assistant?.name ?? null,
          vehicleRegistration: vehicle?.registrationNumber ?? null,
          reason: input.reason,
          dispatchStatusAtChange: record.status,
        },
      },
    });
  }, TRANSACTION_OPTIONS);

  return { ok: true };
}
