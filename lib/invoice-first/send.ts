import "server-only";
import { prisma } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { generateHandover, type GenerateHandoverResult } from "@/lib/handover/generate-handover";
import { priceAndUnitBlockers, SENDABLE_STATUSES } from "./core";

/**
 * Milestone 57 -- "Send to invoicing". Replaces starting picking.
 *
 * One action: the order moves to READY_TO_INVOICE (the status the SAP handover and invoicing already key on) with
 * who/when recorded, and an SAP Invoice Handover of the ORDERED quantities is generated. The page then opens the
 * Warehouse Assembly Form and the handover for printing together. The warehouse records on paper what it had and
 * hands the form to the invoicing team, who invoice in SAP from both documents.
 *
 * The order stays editable until an invoice is recorded against it (lib/order-editing.ts); after an edit the
 * forms are printed again with "Reprint forms", which only regenerates the handover (append-only, history kept).
 */
type Fail = { ok: false; status: number; message: string };
type Actor = { id: string };

export type SendToInvoicingResult =
  | { ok: true; alreadySent: boolean; handover: Extract<GenerateHandoverResult, { ok: true }>["handover"] | null; handoverError: string | null }
  | Fail;

type SendLine = { lineNumber: number; productId: string | null; sapItemCodeSnapshot: string | null; unit: string | null; quantity: string | null; unitPrice: string | null };

/** What the checks need from an order line, in one place so the send, print and handover paths cannot drift. */
export const SEND_LINE_SELECT = { lineNumber: true, productId: true, sapItemCodeSnapshot: true, requestedUnitCode: true, requestedQuantity: true, customerUnitPrice: true, approvedUnitPrice: true } as const;

export function toSendLine(l: {
  lineNumber: number;
  productId: string | null;
  sapItemCodeSnapshot: string | null;
  requestedUnitCode: string | null;
  requestedQuantity: { toString(): string } | null;
  customerUnitPrice: { toString(): string } | null;
  approvedUnitPrice: { toString(): string } | null;
}): SendLine {
  return {
    lineNumber: l.lineNumber,
    productId: l.productId,
    sapItemCodeSnapshot: l.sapItemCodeSnapshot,
    unit: l.requestedUnitCode,
    quantity: l.requestedQuantity?.toString() ?? null,
    unitPrice: (l.approvedUnitPrice ?? l.customerUnitPrice)?.toString() ?? null,
  };
}

/** Price, unit and quantity problems of a stored order; checked before anything is printed. Null = order not found. */
export async function orderPriceBlockers(orderId: string): Promise<string[] | null> {
  const order = await prisma.customerOrder.findUnique({ where: { id: orderId }, select: { lines: { orderBy: { lineNumber: "asc" }, select: SEND_LINE_SELECT } } });
  return order ? priceAndUnitBlockers(order.lines.map(toSendLine)) : null;
}

/** Problems that stop an order being sent, in words. Pure over the facts given. */
export function sendBlockers(order: {
  status: string;
  customerPoReference: string | null;
  lines: SendLine[];
}): string[] {
  const problems: string[] = [];
  if (order.status === "AWAITING_ACCEPTANCE") problems.push("This order came from the customer portal and has not been accepted yet.");
  else if (order.status !== "READY_TO_INVOICE" && !SENDABLE_STATUSES.has(order.status)) problems.push(`An order in status ${order.status} cannot be sent to invoicing.`);
  if (!order.customerPoReference || order.customerPoReference.trim() === "") {
    problems.push("Enter the customer's PO reference first: the invoicing team puts it on the SAP invoice, and that is how the invoice is found.");
  }
  if (order.lines.length === 0) problems.push("This order has no lines.");
  const unmatched = order.lines.filter((l) => !l.productId && !l.sapItemCodeSnapshot).map((l) => l.lineNumber);
  if (unmatched.length > 0) problems.push(`Choose the SAP product for line${unmatched.length === 1 ? "" : "s"} ${unmatched.map((n) => `#${n}`).join(", ")} first.`);
  problems.push(...priceAndUnitBlockers(order.lines));
  return problems;
}

export async function sendToInvoicing(orderId: string, actor: Actor, opts: { includeCost: boolean }): Promise<SendToInvoicingResult> {
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${orderId} FOR UPDATE`;
    const order = await tx.customerOrder.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        status: true,
        customerPoReference: true,
        sentToInvoicingAt: true,
        comparedAt: true,
        lines: { select: SEND_LINE_SELECT },
      },
    });
    if (!order) return { ok: false as const, status: 404, message: "Order not found." };
    if (order.comparedAt) return { ok: false as const, status: 409, message: "This order was already compared with its invoice; the forms can no longer be reprinted from here." };
    const problems = sendBlockers({ ...order, lines: order.lines.map(toSendLine) });
    // Already sent: this is a reprint. Nothing about the order changes, but a price removed since sending still blocks it.
    if (order.sentToInvoicingAt) return problems.length > 0 ? { ok: false as const, status: 409, message: problems.join(" ") } : { ok: true as const, alreadySent: true };
    if (order.status === "READY_TO_INVOICE") {
      return { ok: false as const, status: 409, message: "This order was picked before comparison replaced picking. Compare it with its SAP invoice from Waiting for comparison." };
    }
    if (problems.length > 0) return { ok: false as const, status: 409, message: problems.join(" ") };

    const now = new Date();
    await tx.customerOrder.update({
      where: { id: orderId },
      data: { status: "READY_TO_INVOICE", sentToInvoicingAt: now, sentToInvoicingById: actor.id },
    });
    await tx.orderStatusHistory.create({
      data: { orderId, changedById: actor.id, fromStatus: order.status, toStatus: "READY_TO_INVOICE", notes: "Sent to invoicing: warehouse form and SAP handover printed." },
    });
    await tx.auditEvent.create({
      data: { actorId: actor.id, action: "ORDER_SENT_TO_INVOICING", entityType: "CustomerOrder", entityId: orderId, beforeData: { status: order.status }, afterData: { status: "READY_TO_INVOICE", sentToInvoicingAt: now.toISOString() } },
    });
    return { ok: true as const, alreadySent: false };
  }, TRANSACTION_OPTIONS);
  if (!result.ok) return result;

  // The handover is a document, not part of the state change: generated after commit (it stores a file). If it
  // fails, the order is still sent and the person is told to reprint -- never a silent gap.
  let handover: GenerateHandoverResult;
  try {
    handover = await generateHandover(orderId, actor.id, "EXCEL", { includeCost: opts.includeCost });
  } catch (error) {
    console.error("Handover generation after send-to-invoicing failed:", error);
    handover = { ok: false, status: 503, message: "The handover file could not be stored. The order is sent; use Reprint forms to try again." };
  }
  return {
    ok: true,
    alreadySent: result.alreadySent,
    handover: handover.ok ? handover.handover : null,
    handoverError: handover.ok ? null : handover.message,
  };
}
