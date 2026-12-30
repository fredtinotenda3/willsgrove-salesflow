import "server-only";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { mayVerifyInvoices } from "@/lib/invoice-documents/access";
import { COMPARABLE_STATUSES } from "@/lib/invoice-first/core";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { recomputeInvoiceHeaderStatus, runAutoMatchForInvoice } from "@/lib/invoice-reconciliation/match-invoice";

/**
 * Milestone 5 (SAP Invoice Reconciliation). Manual reconciliation actions
 * (spec section 7's reconciliation workspace) -- resolving an ambiguous
 * line by hand, marking a line as having nothing to do with SalesFlow, or
 * reopening a wrong decision to try again. None of these functions check
 * the caller's role: that gate lives at the API route layer only
 * (app/api/invoice-reconciliation/lines/[id]/*), the same two-tier
 * pattern every prior milestone's write actions follow. Every action is
 * recorded via the existing generic AuditEvent model with a full
 * before/after snapshot -- "do not delete or overwrite original imported
 * SAP data when a reconciliation decision is changed; preserve the
 * original value, revised decision, user, timestamp and explanation"
 * (section 7) is satisfied because these functions only ever touch the
 * match* columns, never SapInvoiceLine's imported fields
 * (rawSourceData, quantityInvoiced, etc.), and every change is captured
 * in AuditEvent before it is applied.
 */

const TRANSACTION_TIMEOUT_MS = 20_000;
const TRANSACTION_MAX_WAIT_MS = 10_000;

export type ManualActionResult =
  | { ok: true }
  | { ok: false; status: number; message: string };

interface LineMatchSnapshot {
  matchStatus: string;
  matchMethod: string | null;
  matchedOrderId: string | null;
  matchedOrderLineId: string | null;
  matchNote: string | null;
}

async function snapshotLine(tx: PrismaTransactionClient, lineId: string): Promise<LineMatchSnapshot | null> {
  const line = await tx.sapInvoiceLine.findUnique({
    where: { id: lineId },
    select: { matchStatus: true, matchMethod: true, matchedOrderId: true, matchedOrderLineId: true, matchNote: true },
  });
  return line ?? null;
}

/**
 * Links one invoice line to a specific order line by hand -- the
 * resolution path for a line the automatic matcher left UNMATCHED
 * because more than one order line qualified, or because the matcher
 * simply found none. `orderLineId` must belong to `orderId` and to a
 * customer (not independently re-validated against the invoice's own
 * matchedCustomerId here -- the UI only ever offers order lines of the
 * invoice's own resolved customer, and a mismatch is still harmless: it
 * just produces an odd-looking but fully traceable manual match).
 */
export async function manuallyMatchInvoiceLine(
  lineId: string,
  orderId: string,
  orderLineId: string,
  actorId: string,
  note: string
): Promise<ManualActionResult> {
  return prisma.$transaction(async (tx) => {
    const before = await snapshotLine(tx, lineId);
    if (!before) return { ok: false, status: 404, message: "Invoice line not found." };

    const orderLine = await tx.orderLine.findUnique({ where: { id: orderLineId }, select: { id: true, orderId: true } });
    if (!orderLine || orderLine.orderId !== orderId) {
      return { ok: false, status: 400, message: "That order line does not belong to the selected order." };
    }

    const line = await tx.sapInvoiceLine.findUniqueOrThrow({ where: { id: lineId }, select: { sapInvoiceId: true } });

    await tx.sapInvoiceLine.update({
      where: { id: lineId },
      data: {
        matchStatus: "MANUALLY_MATCHED",
        matchMethod: "MANUAL",
        matchedOrderId: orderId,
        matchedOrderLineId: orderLineId,
        matchNote: note,
        matchedById: actorId,
        matchedAt: new Date(),
      },
    });

    await recomputeInvoiceHeaderStatus(tx, line.sapInvoiceId);

    await tx.auditEvent.create({
      data: {
        actorId,
        action: "SAP_INVOICE_LINE_MANUAL_MATCH",
        entityType: "SapInvoiceLine",
        entityId: lineId,
        beforeData: { ...before },
        afterData: { matchStatus: "MANUALLY_MATCHED", matchMethod: "MANUAL", matchedOrderId: orderId, matchedOrderLineId: orderLineId, matchNote: note },
      },
    });

    return { ok: true };
  }, { timeout: TRANSACTION_TIMEOUT_MS, maxWait: TRANSACTION_MAX_WAIT_MS });
}

/**
 * Records that this invoice line has nothing to do with SalesFlow (e.g.
 * a walk-in/cash sale with no corresponding customer order) -- a
 * resolved, terminal outcome distinct from leaving it UNMATCHED, so it no
 * longer shows up as an open exception once explained. `note` is
 * required: section 7's "record explanations for discrepancies" and
 * "identify invoices that cannot be linked to SalesFlow" both depend on
 * this never being silent.
 */
export async function markInvoiceLineCannotLink(lineId: string, actorId: string, note: string): Promise<ManualActionResult> {
  if (!note.trim()) return { ok: false, status: 400, message: "An explanation is required to mark a line as unlinkable." };

  return prisma.$transaction(async (tx) => {
    const before = await snapshotLine(tx, lineId);
    if (!before) return { ok: false, status: 404, message: "Invoice line not found." };

    const line = await tx.sapInvoiceLine.findUniqueOrThrow({ where: { id: lineId }, select: { sapInvoiceId: true } });

    await tx.sapInvoiceLine.update({
      where: { id: lineId },
      data: {
        matchStatus: "CANNOT_LINK",
        matchMethod: "MANUAL",
        matchedOrderId: null,
        matchedOrderLineId: null,
        matchNote: note,
        matchedById: actorId,
        matchedAt: new Date(),
      },
    });

    await recomputeInvoiceHeaderStatus(tx, line.sapInvoiceId);

    await tx.auditEvent.create({
      data: {
        actorId,
        action: "SAP_INVOICE_LINE_CANNOT_LINK",
        entityType: "SapInvoiceLine",
        entityId: lineId,
        beforeData: { ...before },
        afterData: { matchStatus: "CANNOT_LINK", matchMethod: "MANUAL", matchedOrderId: null, matchedOrderLineId: null, matchNote: note },
      },
    });

    return { ok: true };
  }, { timeout: TRANSACTION_TIMEOUT_MS, maxWait: TRANSACTION_MAX_WAIT_MS });
}

/**
 * Reopens a line back to UNMATCHED -- the undo step for a wrong automatic
 * or manual match, before a corrected decision is recorded. `reason` is
 * required so the audit trail explains why a previously-resolved line
 * was reopened, not just what it changed to.
 */
export async function reopenInvoiceLineMatch(lineId: string, actorId: string, reason: string): Promise<ManualActionResult> {
  if (!reason.trim()) return { ok: false, status: 400, message: "A reason is required to reopen a resolved line." };

  return prisma.$transaction(async (tx) => {
    const before = await snapshotLine(tx, lineId);
    if (!before) return { ok: false, status: 404, message: "Invoice line not found." };
    if (before.matchStatus === "UNMATCHED") return { ok: false, status: 400, message: "This line is already unresolved." };

    const line = await tx.sapInvoiceLine.findUniqueOrThrow({ where: { id: lineId }, select: { sapInvoiceId: true } });

    await tx.sapInvoiceLine.update({
      where: { id: lineId },
      data: {
        matchStatus: "UNMATCHED",
        matchMethod: null,
        matchedOrderId: null,
        matchedOrderLineId: null,
        matchNote: reason,
        matchedById: actorId,
        matchedAt: new Date(),
      },
    });

    await recomputeInvoiceHeaderStatus(tx, line.sapInvoiceId);

    await tx.auditEvent.create({
      data: {
        actorId,
        action: "SAP_INVOICE_LINE_REOPENED",
        entityType: "SapInvoiceLine",
        entityId: lineId,
        beforeData: { ...before },
        afterData: { matchStatus: "UNMATCHED", matchMethod: null, matchedOrderId: null, matchedOrderLineId: null, matchNote: reason },
      },
    });

    return { ok: true };
  }, { timeout: TRANSACTION_TIMEOUT_MS, maxWait: TRANSACTION_MAX_WAIT_MS });
}

/**
 * Re-runs the conservative automatic matcher (lib/invoice-reconciliation/
 * match-invoice.ts) over this invoice's currently-UNMATCHED lines only --
 * useful after a reopen frees up capacity on an order line, or after a
 * later import resolved an order reference ambiguity. Never touches a
 * line that is already AUTO_MATCHED, MANUALLY_MATCHED or CANNOT_LINK.
 */
export async function rerunAutoMatchForInvoice(sapInvoiceId: string, actorId: string): Promise<ManualActionResult> {
  return prisma.$transaction(async (tx) => {
    const invoice = await tx.sapInvoice.findUnique({ where: { id: sapInvoiceId }, select: { id: true, assignedOrder: { select: { reference: true } } } });
    if (!invoice) return { ok: false, status: 404, message: "Invoice not found." };

    await runAutoMatchForInvoice(tx, sapInvoiceId, actorId, invoice.assignedOrder?.reference);
    await recomputeInvoiceHeaderStatus(tx, sapInvoiceId);

    return { ok: true };
  }, { timeout: TRANSACTION_TIMEOUT_MS, maxWait: TRANSACTION_MAX_WAIT_MS });
}

/**
 * Records (or clears) the invoice-level explanation of its exceptions as
 * a whole (section 7). The field only ever holds the current note; the
 * full history of what it used to say lives in AuditEvent's before/after
 * snapshots, same as every other "record an explanation" action in this
 * codebase.
 */
export async function setInvoiceReconciliationNote(sapInvoiceId: string, actorId: string, note: string | null): Promise<ManualActionResult> {
  return prisma.$transaction(async (tx) => {
    const invoice = await tx.sapInvoice.findUnique({ where: { id: sapInvoiceId }, select: { reconciliationNotes: true } });
    if (!invoice) return { ok: false, status: 404, message: "Invoice not found." };

    await tx.sapInvoice.update({ where: { id: sapInvoiceId }, data: { reconciliationNotes: note } });

    await tx.auditEvent.create({
      data: {
        actorId,
        action: "SAP_INVOICE_NOTE_UPDATED",
        entityType: "SapInvoice",
        entityId: sapInvoiceId,
        beforeData: { reconciliationNotes: invoice.reconciliationNotes },
        afterData: { reconciliationNotes: note },
      },
    });

    return { ok: true };
  }, { timeout: TRANSACTION_TIMEOUT_MS, maxWait: TRANSACTION_MAX_WAIT_MS });
}

/**
 * Milestone 77 -- moves a verified invoice to the order it really belongs to, or to none ("its PO is not in SalesFlow").
 * Every line is matched again from nothing against the new order; the invoice's own figures are not touched. Refused
 * once either order was compared with its invoice, or a delivery outcome, claim or credit note depends on the invoice.
 */
export async function setInvoiceOrder(sapInvoiceId: string, orderId: string | null, reasonRaw: string, actor: { id: string; role: string }): Promise<{ ok: true; matchedLines: number } | { ok: false; status: number; message: string }> {
  const no = (status: number, message: string) => ({ ok: false as const, status, message });
  if (!(await mayVerifyInvoices(actor))) return no(403, "Only managers, administrators or users allowed to verify invoices can change an invoice's order.");
  const reason = reasonRaw.trim();
  if (reason.length < 5) return no(400, "Say why, in a few words.");
  return prisma.$transaction((tx) => moveInvoiceToOrder(tx, sapInvoiceId, orderId, reason, actor.id), TRANSACTION_OPTIONS);
}

/** The move itself, for a person's choice above and for the same PO number (po-link.ts). The caller checks permission. */
export async function moveInvoiceToOrder(tx: PrismaTransactionClient, sapInvoiceId: string, orderId: string | null, reason: string, actorId: string): Promise<{ ok: true; matchedLines: number } | { ok: false; status: number; message: string }> {
  const no = (status: number, message: string) => ({ ok: false as const, status, message });
  const inv = await tx.sapInvoice.findUnique({
    where: { id: sapInvoiceId },
    select: { sapDocNum: true, source: true, currencyCode: true, isCancelledOrReversed: true, matchedCustomerId: true, assignedOrderId: true, deliveryRecord: { select: { id: true } }, _count: { select: { claims: true, creditNotes: true } }, lines: { select: { id: true, matchedOrderId: true, matchedOrderLineId: true, matchStatus: true, matchNote: true } } },
  });
  if (!inv) return no(404, "Invoice not found.");
  if (inv.isCancelledOrReversed) return no(409, "This invoice is cancelled.");
  if (inv.source === "SALESFLOW_RECORD") return no(409, "This was typed in SalesFlow for its order and cannot be moved.");
  if (inv.deliveryRecord || inv._count.claims > 0 || inv._count.creditNotes > 0) return no(409, "A delivery outcome, claim or credit note is recorded against this invoice, so its order cannot change.");
  const before = [...new Set([inv.assignedOrderId, ...inv.lines.map((l) => l.matchedOrderId)].filter((v): v is string => v !== null))];
  if (inv.assignedOrderId === orderId && before.every((id) => id === orderId)) return no(409, orderId ? "The invoice is already on that order." : "The invoice is not on any order.");
  // Lock both orders in one order of ids, as every other path takes one at a time.
  for (const id of [...new Set([...before, ...(orderId ? [orderId] : [])])].sort()) await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${id} FOR UPDATE`;
  const compared = await tx.customerOrder.findFirst({ where: { id: { in: [...before, ...(orderId ? [orderId] : [])] }, comparedAt: { not: null } }, select: { reference: true } });
  if (compared) return no(409, `${compared.reference} was already compared with its invoice. Reopen that comparison first.`);
  const order = orderId ? await tx.customerOrder.findFirst({ where: { id: orderId, customerId: inv.matchedCustomerId ?? "" }, select: { id: true, reference: true, currency: true, status: true } }) : null;
  if (orderId && !order) return no(400, "That order does not belong to this invoice's customer.");
  if (order && !(COMPARABLE_STATUSES as readonly string[]).includes(order.status)) return no(400, "That order is a draft, not accepted yet, or cancelled.");
  if (order && inv.currencyCode && order.currency !== inv.currencyCode) return no(400, `That order is in ${order.currency}; the invoice is in ${inv.currencyCode}.`);

  await tx.sapInvoiceLine.updateMany({ where: { sapInvoiceId }, data: { matchStatus: "UNMATCHED", matchMethod: null, matchedOrderId: null, matchedOrderLineId: null, matchNote: null, matchedById: actorId, matchedAt: new Date() } });
  await tx.sapInvoice.update({ where: { id: sapInvoiceId }, data: { assignedOrderId: order?.id ?? null } });
  const matchedLines = order ? (await runAutoMatchForInvoice(tx, sapInvoiceId, actorId, order.reference)).matchedCount : 0;
  await recomputeInvoiceHeaderStatus(tx, sapInvoiceId);
  await tx.auditEvent.create({
    data: { actorId: actorId, action: "SAP_INVOICE_ORDER_CHANGED", entityType: "SapInvoice", entityId: sapInvoiceId, beforeData: { assignedOrderId: inv.assignedOrderId, lines: inv.lines }, afterData: { sapDocNum: inv.sapDocNum, assignedOrderId: order?.id ?? null, reason, matchedLines } },
  });
  return { ok: true as const, matchedLines };
}
