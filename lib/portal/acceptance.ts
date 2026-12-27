import "server-only";
import { prisma } from "@/lib/prisma";
import { linesToConfirm, type PriceCheckLine } from "./price-check";
import { recordProductAlias } from "@/lib/matching/aliases";

/**
 * Milestone 54 -- staff accept or reject a portal order. Any active member of staff may: it is the same judgement
 * as taking an order by phone. The order row is locked so two people cannot decide it at once; history and audit
 * record who decided and why.
 */
type Actor = { id: string; role: string };
type Result = { ok: true } | { ok: false; status: number; message: string };

async function decide(orderId: string, actor: Actor, accept: boolean, reason: string | null, salespersonIdIn: string | null = null, returnedLines: number[] = []): Promise<Result> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${orderId} FOR UPDATE`;
    const order = await tx.customerOrder.findUnique({
      where: { id: orderId },
      select: {
        status: true, reference: true, portalAccountId: true, customerId: true, salespersonId: true, isDemo: true,
        lines: { select: { lineNumber: true, originalProductDescription: true, productId: true, customerUnitPrice: true, approvedUnitPrice: true, priceCheck: true, product: { select: { itemName: true } } } },
      },
    });
    if (!order) return { ok: false as const, status: 404, message: "Order not found." };
    if (order.status !== "AWAITING_ACCEPTANCE") return { ok: false as const, status: 409, message: "This order is not waiting for acceptance (someone may have decided it already). Reload the page." };
    if (returnedLines.some((n) => !order.lines.some((l) => l.lineNumber === n))) return { ok: false as const, status: 400, message: "One of the ticked lines is not on this order. Reload the page." };
    let salespersonId: string | null = null;
    if (accept) {
      // M56: the same rules as creating a staff order -- every line priced, and a salesperson.
      const unpriced = order.lines.filter((l) => l.customerUnitPrice === null && l.approvedUnitPrice === null).length;
      if (unpriced) return { ok: false as const, status: 409, message: `${unpriced} line(s) have no unit price. Set the prices (edit the order) before accepting.` };
      // M66: a price the customer wrote is never accepted by silence.
      const unconfirmed = order.lines.filter((l) => l.priceCheck === "TO_CONFIRM").length;
      if (unconfirmed) return { ok: false as const, status: 409, message: `The customer wrote ${unconfirmed} price(s) that nobody has confirmed. Confirm them before accepting.` };
      if (!order.salespersonId) {
        if (!salespersonIdIn) return { ok: false as const, status: 400, message: "This customer has no account manager. Choose the salesperson for this order." };
        const sp = await tx.user.findFirst({ where: { id: salespersonIdIn, status: "ACTIVE" }, select: { id: true } });
        if (!sp) return { ok: false as const, status: 400, message: "Choose an active salesperson." };
        salespersonId = sp.id;
      }
    }
    const now = new Date();
    await tx.customerOrder.update({
      where: { id: orderId },
      data: accept ? { status: "RECEIVED", acceptedById: actor.id, acceptedAt: now, ...(salespersonId ? { salespersonId } : {}) } : { status: "REJECTED", returnedLineNumbers: [...new Set(returnedLines)].sort((a, b) => a - b) },
    });
    if (accept) {
      // M56 learning: once staff have checked and accepted the order, the customer's own wording for each line is
      // remembered for THIS customer ("APPLES G/D P/KG" -> the SAP item chosen), so their next PO -- portal, upload
      // or New order -- fills that line by itself. Lines whose wording is just the SAP name teach nothing new.
      for (const l of order.lines) {
        if (!l.productId || !l.product) continue;
        const wording = l.originalProductDescription.trim();
        if (!wording || wording.toLowerCase() === l.product.itemName.trim().toLowerCase()) continue;
        await recordProductAlias(tx, { rawText: wording, productId: l.productId, customerId: order.customerId, createdById: actor.id, isDemo: order.isDemo });
      }
    }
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
      data: { actorId: actor.id, action: accept ? "PORTAL_ORDER_ACCEPTED" : "PORTAL_ORDER_REJECTED", entityType: "CustomerOrder", entityId: orderId, beforeData: { status: "AWAITING_ACCEPTANCE" }, afterData: { status: accept ? "RECEIVED" : "REJECTED", reason, returnedLines, reference: order.reference, portalAccountId: order.portalAccountId, ...(salespersonId ? { salespersonId, salespersonChosenAtAcceptance: true } : {}) } },
    });
    return { ok: true as const };
  });
}

export function acceptPortalOrder(orderId: string, actor: Actor, opts: { salespersonId?: string | null } = {}): Promise<Result> {
  return decide(orderId, actor, true, null, opts.salespersonId ?? null);
}

/** The reason is shown to the customer in the portal, so it must be written for them. */
export async function rejectPortalOrder(orderId: string, reasonRaw: string, actor: Actor, returnedLines: number[] = []): Promise<Result> {
  const reason = (reasonRaw ?? "").trim();
  if (reason.length < 10 || reason.length > 500) return { ok: false, status: 400, message: "Write a reason for the customer (10 to 500 characters)." };
  return decide(orderId, actor, false, reason, null, returnedLines);
}

/** What the staff order page shows while a portal order waits: who sent it and when delivery is wanted. */
export type PortalAcceptanceInfo = {
  accountName: string;
  email: string;
  submittedAt: string;
  requestedDeliveryDate: string | null;
  /** M56: no account manager on the customer, so staff choose a salesperson when accepting. */
  needsSalesperson: boolean;
  salespeople: { id: string; name: string }[];
  /** M56: lines with no unit price; staff price them before accepting. */
  unpricedLines: number;
  /** M66: prices the customer wrote, waiting to be confirmed. */
  toConfirm: PriceCheckLine[];
  /** M67: the order's lines, to tick the ones the customer must correct. */
  lines: { lineNumber: number; product: string }[];
};

export async function portalOrderForAcceptance(orderId: string): Promise<PortalAcceptanceInfo | null> {
  const o = await prisma.customerOrder.findUnique({
    where: { id: orderId },
    select: { status: true, createdAt: true, requestedDeliveryDate: true, salespersonId: true, portalAccount: { select: { name: true, email: true } }, lines: { orderBy: { lineNumber: "asc" }, select: { lineNumber: true, originalProductDescription: true, customerUnitPrice: true, approvedUnitPrice: true, product: { select: { itemName: true } } } } },
  });
  if (!o || o.status !== "AWAITING_ACCEPTANCE" || !o.portalAccount) return null;
  return {
    accountName: o.portalAccount.name,
    email: o.portalAccount.email,
    submittedAt: o.createdAt.toISOString(),
    requestedDeliveryDate: o.requestedDeliveryDate ? o.requestedDeliveryDate.toISOString().slice(0, 10) : null,
    needsSalesperson: o.salespersonId === null,
    salespeople: o.salespersonId === null
      ? await prisma.user.findMany({ where: { status: "ACTIVE", role: { in: ["SALESPERSON", "SALES_MANAGER", "ADMINISTRATOR"] }, email: { not: { endsWith: "@system.salesflow.invalid" } } }, orderBy: { name: "asc" }, select: { id: true, name: true } })
      : [],
    unpricedLines: o.lines.filter((l) => l.customerUnitPrice === null && l.approvedUnitPrice === null).length,
    toConfirm: await linesToConfirm(orderId),
    lines: o.lines.map((l) => ({ lineNumber: l.lineNumber, product: l.product?.itemName ?? l.originalProductDescription })),
  };
}
