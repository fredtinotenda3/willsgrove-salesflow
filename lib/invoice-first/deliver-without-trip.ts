import "server-only";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { decimalStringSchema, parseScaledDecimal } from "@/lib/picking/validation";
import { getOrderFulfilmentStatus } from "@/lib/fulfilment/queries";
import { assertDispatchableTx, DispatchNotInvoicedError } from "@/lib/fulfilment/dispatch";
import { createClaimFromDelivery } from "@/lib/invoice-claims/create-delivery-claim";
import { mapRejectionReasonToCategory } from "@/lib/invoice-claims/delivery-claim-core";
import { DELIVERY_METHOD_LABELS, deliveredOnInstant, type DeliveryMethod } from "./core";

/**
 * Milestone 57 -- "Delivered without a trip": the customer collected, or our own transport took it with no trip
 * recorded. No vehicle, crew, cash advance or trip cost -- so nothing for trip settlement (TSP) to settle.
 *
 * It writes exactly the records a trip delivery ends with, in ONE transaction, so every later step (Mark as Done,
 * claims for rejected products, delivered-orders, lost sales and reports) treats it the same way:
 *   DispatchRecord  status DELIVERED, no trip, departedAt = the delivery day (12:00 Harare), the method in
 *                   vehicleOrCourierReference
 *   DeliveryRecord  who received it, accepted/rejected per line; a claim is opened for rejected lines through
 *                   the same createClaimFromDelivery as a trip delivery.
 * Quantities are checked against what may leave (invoiced, compared) under the order lock, like any dispatch.
 */
export const deliverWithoutTripSchema = z.object({
  method: z.enum(["CUSTOMER_COLLECTED", "OWN_TRANSPORT"]),
  deliveredOn: z.string(),
  recipientName: z.string().trim().min(2, "Say who received or collected it.").max(200),
  notes: z.string().trim().max(2000).optional(),
  lines: z
    .array(
      z.object({
        orderLineId: z.string().min(1),
        quantity: decimalStringSchema,
        rejectedQuantity: decimalStringSchema.optional(),
        rejectionReason: z.string().max(2000).optional(),
      })
    )
    .min(1, "At least one line is required.")
    .max(500),
});
export type DeliverWithoutTripInput = z.infer<typeof deliverWithoutTripSchema>;

type Fail = { ok: false; status: number; message: string };
export type DeliverWithoutTripResult =
  | { ok: true; dispatchRecordId: string; deliveryRecordId: string; outcome: string; claim: { id: string; claimReference: string; lineCount: number } | null }
  | Fail;

const ZERO = BigInt(0);

export async function deliverWithoutTrip(orderId: string, actorId: string, input: DeliverWithoutTripInput, now: Date = new Date()): Promise<DeliverWithoutTripResult> {
  const when = deliveredOnInstant(input.deliveredOn, now);
  if (!when.ok) return { ok: false, status: 400, message: when.message };

  const order = await prisma.customerOrder.findUnique({ where: { id: orderId }, select: { id: true, status: true, isDemo: true, sentToInvoicingAt: true, comparedAt: true } });
  if (!order) return { ok: false, status: 404, message: "Order not found." };
  if (order.status !== "READY_TO_INVOICE") return { ok: false, status: 409, message: "This order is not ready to dispatch." };
  if (order.sentToInvoicingAt && !order.comparedAt) return { ok: false, status: 409, message: "Compare this order with its SAP invoice first." };

  const fulfilment = await getOrderFulfilmentStatus(orderId);
  if (!fulfilment) return { ok: false, status: 404, message: "Order not found." };
  const byLine = new Map(fulfilment.lines.map((l) => [l.orderLineId, l]));

  const seen = new Set<string>();
  let anyAccepted = false;
  let anyRejected = false;
  for (const line of input.lines) {
    if (seen.has(line.orderLineId)) return { ok: false, status: 400, message: "Each order line can appear only once." };
    seen.add(line.orderLineId);
    const status = byLine.get(line.orderLineId);
    if (!status) return { ok: false, status: 400, message: "A line does not belong to this order." };
    const qty = parseScaledDecimal(line.quantity);
    const rejected = parseScaledDecimal(line.rejectedQuantity ?? "0");
    const dispatchable = parseScaledDecimal(status.dispatchableQuantity);
    if (qty === null || qty <= ZERO) return { ok: false, status: 400, message: `Line #${status.lineNumber}: the quantity must be a positive number.` };
    if (dispatchable === null || qty > dispatchable) {
      return { ok: false, status: 409, message: `Line #${status.lineNumber}: only ${status.dispatchableQuantity} is invoiced and not yet dispatched.` };
    }
    if (rejected === null || rejected > qty) return { ok: false, status: 400, message: `Line #${status.lineNumber}: the rejected quantity must be between 0 and ${line.quantity}.` };
    const reason = line.rejectionReason?.trim() ?? "";
    if (rejected > ZERO && mapRejectionReasonToCategory(reason) === null) {
      return { ok: false, status: 400, message: `Line #${status.lineNumber}: choose one of the standardised claim reasons for the rejected quantity.` };
    }
    if (rejected === ZERO && reason !== "") {
      return { ok: false, status: 400, message: `Line #${status.lineNumber} has a claim reason but nothing rejected. Enter the rejected quantity, or clear the reason.` };
    }
    if (qty - rejected > ZERO) anyAccepted = true;
    if (rejected > ZERO) anyRejected = true;
  }
  const outcome: "ACCEPTED_IN_FULL" | "PARTIALLY_REJECTED" | "FULLY_REJECTED" = !anyRejected ? "ACCEPTED_IN_FULL" : anyAccepted ? "PARTIALLY_REJECTED" : "FULLY_REJECTED";
  const methodLabel = DELIVERY_METHOD_LABELS[input.method as DeliveryMethod];

  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${orderId} FOR UPDATE`;
      await assertDispatchableTx(tx, orderId, input.lines);

      const dispatch = await tx.dispatchRecord.create({
        data: {
          orderId,
          createdById: actorId,
          status: "DELIVERED",
          vehicleOrCourierReference: methodLabel,
          departedById: actorId,
          departedAt: when.at,
          notes: input.notes ?? null,
          isDemo: order.isDemo,
          lines: { create: input.lines.map((l) => ({ orderLineId: l.orderLineId, dispatchedQuantity: l.quantity })) },
        },
        select: { id: true, lines: { select: { id: true, orderLineId: true } } },
      });
      const dispatchLineFor = new Map(dispatch.lines.map((l) => [l.orderLineId, l.id]));

      const delivery = await tx.deliveryRecord.create({
        data: {
          dispatchRecordId: dispatch.id,
          outcome,
          recordedById: actorId,
          recordedAt: when.at,
          recipientName: input.recipientName,
          notes: input.notes ?? null,
          isDemo: order.isDemo,
          lines: {
            create: input.lines.map((l) => {
              const rejected = new Prisma.Decimal(l.rejectedQuantity ?? "0");
              return {
                dispatchLineId: dispatchLineFor.get(l.orderLineId)!,
                acceptedQuantity: new Prisma.Decimal(l.quantity).minus(rejected),
                rejectedQuantity: rejected,
                rejectionReason: rejected.isZero() ? null : (l.rejectionReason?.trim() ?? null),
              };
            }),
          },
        },
        select: { id: true },
      });

      const claim = await createClaimFromDelivery(tx, { deliveryRecordId: delivery.id, actorId });

      await tx.auditEvent.create({
        data: {
          actorId,
          action: "DELIVERED_WITHOUT_TRIP",
          entityType: "DispatchRecord",
          entityId: dispatch.id,
          afterData: { orderId, method: input.method, deliveredOn: input.deliveredOn, recipientName: input.recipientName, outcome, lines: input.lines },
        },
      });
      await tx.auditEvent.create({
        data: { actorId, action: "DELIVERY_RECORDED", entityType: "DeliveryRecord", entityId: delivery.id, afterData: { dispatchRecordId: dispatch.id, outcome, withoutTrip: true } },
      });

      return {
        ok: true as const,
        dispatchRecordId: dispatch.id,
        deliveryRecordId: delivery.id,
        outcome,
        claim: claim.created ? { id: claim.claimId, claimReference: claim.claimReference, lineCount: claim.lineCount } : null,
      };
    }, TRANSACTION_OPTIONS);
  } catch (error) {
    if (error instanceof DispatchNotInvoicedError) {
      return { ok: false, status: 409, message: "Something changed while you were entering this: part of it is no longer invoiced and waiting. Reload and try again." };
    }
    throw error;
  }
}
