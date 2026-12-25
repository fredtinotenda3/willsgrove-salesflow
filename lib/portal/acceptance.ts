import "server-only";
import { prisma } from "@/lib/prisma";

/**
 * Milestone 54 -- staff accept or reject a portal order. Any active member of staff may: it is the same judgement
 * as taking an order by phone. The order row is locked so two people cannot decide it at once; history and audit
 * record who decided and why.
 */
type Actor = { id: string; role: string };
type Result = { ok: true } | { ok: false; status: number; message: string };

async function decide(orderId: string, actor: Actor, accept: boolean, reason: string | null): Promise<Result> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${orderId} FOR UPDATE`;
    const order = await tx.customerOrder.findUnique({ where: { id: orderId }, select: { status: true, reference: true, portalAccountId: true } });
    if (!order) return { ok: false as const, status: 404, message: "Order not found." };
    if (order.status !== "AWAITING_ACCEPTANCE") return { ok: false as const, status: 409, message: "This order is not waiting for acceptance (someone may have decided it already). Reload the page." };
    const now = new Date();
    await tx.customerOrder.update({
      where: { id: orderId },
      data: accept ? { status: "RECEIVED", acceptedById: actor.id, acceptedAt: now } : { status: "REJECTED" },
    });
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        changedById: actor.id,
        fromStatus: "AWAITING_ACCEPTANCE",
        toStatus: accept ? "RECEIVED" : "REJECTED",
        notes: accept ? "Portal order accepted." : `Not accepted: ${reason}`,
      },
    });
    await tx.auditEvent.create({
      data: { actorId: actor.id, action: accept ? "PORTAL_ORDER_ACCEPTED" : "PORTAL_ORDER_REJECTED", entityType: "CustomerOrder", entityId: orderId, beforeData: { status: "AWAITING_ACCEPTANCE" }, afterData: { status: accept ? "RECEIVED" : "REJECTED", reason, reference: order.reference, portalAccountId: order.portalAccountId } },
    });
    return { ok: true as const };
  });
}

export function acceptPortalOrder(orderId: string, actor: Actor): Promise<Result> {
  return decide(orderId, actor, true, null);
}

/** The reason is shown to the customer in the portal, so it must be written for them. */
export async function rejectPortalOrder(orderId: string, reasonRaw: string, actor: Actor): Promise<Result> {
  const reason = (reasonRaw ?? "").trim();
  if (reason.length < 10 || reason.length > 500) return { ok: false, status: 400, message: "Write a reason for the customer (10 to 500 characters)." };
  return decide(orderId, actor, false, reason);
}

/** What the staff order page shows while a portal order waits: who sent it and when delivery is wanted. */
export async function portalOrderForAcceptance(orderId: string): Promise<{ accountName: string; email: string; submittedAt: string; requestedDeliveryDate: string | null } | null> {
  const o = await prisma.customerOrder.findUnique({
    where: { id: orderId },
    select: { status: true, createdAt: true, requestedDeliveryDate: true, portalAccount: { select: { name: true, email: true } } },
  });
  if (!o || o.status !== "AWAITING_ACCEPTANCE" || !o.portalAccount) return null;
  return {
    accountName: o.portalAccount.name,
    email: o.portalAccount.email,
    submittedAt: o.createdAt.toISOString(),
    requestedDeliveryDate: o.requestedDeliveryDate ? o.requestedDeliveryDate.toISOString().slice(0, 10) : null,
  };
}
