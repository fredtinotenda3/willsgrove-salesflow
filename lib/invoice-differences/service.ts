import "server-only";
import { Prisma } from "@prisma/client";
import { inOrderUnits } from "./order-units";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { mayVerifyInvoices } from "@/lib/invoice-documents/access";
import { recomputeInvoiceHeaderStatus } from "@/lib/invoice-reconciliation/match-invoice";
import { checkReasonInput, compareLine, NEEDS_ATTENTION, type DifferenceReason, type LineComparison, type LineInput } from "./core";

/**
 * Milestone 51 -- ordered vs picked vs invoiced for an order, the reasons people record for invoicing differences,
 * and recording that SAP cancelled an invoice. The rules live in ./core.ts.
 *
 * Which invoices belong to an order: any invoice with a line matched to one of the order's lines, or one a verifier
 * assigned to the order (M50/M51). Cancelled invoices are listed but never counted. Credit notes are money-only in
 * SalesFlow (no lines, no quantities), so they reduce the credited amount shown, never the invoiced quantity.
 */
type Actor = { id: string; role: string };
type Fail = { ok: false; status: number; message: string };

export type PickingShortage = { unavailable: string; status: string; cancelled: string; substituted: string; confirmedLost: string; outstanding: string };
export type OrderLineComparison = LineComparison & { shortage: PickingShortage | null; historyCount: number };
export type ExtraInvoiceLine = { invoiceId: string; invoiceLineId: string; sapDocNum: string; lineNumber: number; sapItemCode: string | null; description: string | null; quantity: string; unit: string | null; why: "not matched" | "matched to another order" };
export type OrderInvoiceSummary = {
  id: string;
  sapDocNum: string;
  source: string;
  invoiceDate: string | null;
  currencyCode: string | null;
  cancelled: boolean;
  net: string | null;
  vat: string | null;
  gross: string | null;
  credited: string;
  canCancel: boolean;
  cancelBlockedBy: string | null;
};
export type OrderComparison = {
  orderId: string;
  reference: string;
  currency: string;
  /** M57: sent to invoicing / compared (invoice-first order). */
  sentToInvoicingAt: string | null;
  comparedAt: string | null;
  hasInvoice: boolean;
  lines: OrderLineComparison[];
  extras: ExtraInvoiceLine[];
  /** M84: invoiced but not ordered, settled as such (a substitute or an added product). */
  notOrdered: (Omit<ExtraInvoiceLine, "why"> & { note: string | null })[];
  invoices: OrderInvoiceSummary[];
  needsAttention: number;
};

const dec = (v: Prisma.Decimal | null | undefined) => (v === null || v === undefined ? null : v.toString());

export async function loadOrderComparison(orderId: string, db: PrismaTransactionClient | typeof prisma = prisma): Promise<OrderComparison | null> {
  const order = await db.customerOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      reference: true,
      currency: true,
      sentToInvoicingAt: true,
      comparedAt: true,
      lines: {
        orderBy: { lineNumber: "asc" },
        select: {
          id: true,
          lineNumber: true,
          originalProductDescription: true,
          requestedQuantity: true,
          requestedUnitCode: true,
          product: { select: { sapItemCode: true, itemName: true } },
          unfulfilledDemands: {
            // The picking shortage only: a shortfall recorded at comparison (M57) is this comparison's own outcome.
            where: { supersededByDemandId: null, source: "PICKING" },
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { unavailableQuantity: true, status: true, cancelledQuantity: true, substitutedQuantity: true, confirmedLostQuantity: true, outstandingQuantity: true },
          },
        },
      },
    },
  });
  if (!order) return null;
  const lineIds = order.lines.map((l) => l.id);

  const [picked, invoices, reasons] = await Promise.all([
    db.pickingLine.findMany({
      where: { orderLineId: { in: lineIds }, pickingSession: { status: "AUTHORIZED" } },
      orderBy: { pickingSession: { createdAt: "desc" } },
      select: { orderLineId: true, foundQuantity: true },
    }),
    db.sapInvoice.findMany({
      where: { OR: [{ assignedOrderId: orderId }, { lines: { some: { matchedOrderLineId: { in: lineIds } } } }] },
      orderBy: [{ invoiceDate: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        sapDocNum: true,
        source: true,
        invoiceDate: true,
        currencyCode: true,
        isCancelledOrReversed: true,
        assignedOrderId: true,
        subtotal: true,
        taxTotal: true,
        total: true,
        deliveryRecord: { select: { id: true } },
        creditNotes: { select: { amount: true } },
        _count: { select: { claims: true } },
        lines: { orderBy: { lineNumber: "asc" }, select: { id: true, lineNumber: true, sapItemCode: true, sapItemDescription: true, quantityInvoiced: true, unitOfMeasure: true, matchedOrderLineId: true, matchedOrderId: true, matchStatus: true, matchNote: true, netAmount: true, lineTotal: true } },
      },
    }),
    db.orderLineInvoiceDifference.findMany({
      where: { orderLineId: { in: lineIds } },
      orderBy: { createdAt: "desc" },
      select: { orderLineId: true, reason: true, note: true, createdAt: true, pickedQuantity: true, invoicedQuantity: true, createdBy: { select: { name: true } } },
    }),
  ]);

  // One authorised picking per order in practice; if there were several, the newest wins (ordered above).
  const pickedBy = new Map<string, string | null>();
  for (const p of picked) if (!pickedBy.has(p.orderLineId)) pickedBy.set(p.orderLineId, dec(p.foundQuantity) ?? "0");

  const invoicedBy = new Map<string, { qty: Prisma.Decimal; units: Set<string> }>();
  const extras: ExtraInvoiceLine[] = [];
  const notOrdered: OrderComparison["notOrdered"] = [];
  const lineIdSet = new Set(lineIds);
  const unitByLine = new Map(order.lines.map((l) => [l.id, l.requestedUnitCode]));
  for (const inv of invoices) {
    if (inv.isCancelledOrReversed) continue;
    for (const l of inv.lines) {
      if (l.matchedOrderLineId && lineIdSet.has(l.matchedOrderLineId)) {
        const e = invoicedBy.get(l.matchedOrderLineId) ?? { qty: new Prisma.Decimal(0), units: new Set<string>() };
        const own = inOrderUnits({ quantity: l.quantityInvoiced, unit: l.unitOfMeasure, description: l.sapItemDescription }, unitByLine.get(l.matchedOrderLineId) ?? null);
        e.qty = e.qty.plus(own.quantity);
        if (own.unit) e.units.add(own.unit);
        invoicedBy.set(l.matchedOrderLineId, e);
      } else if (l.matchStatus !== "CANNOT_LINK") {
        // A line a verifier confirmed belongs to no order line (a substitute or added product) is settled, not "extra".
        extras.push({
          invoiceId: inv.id,
          invoiceLineId: l.id,
          sapDocNum: inv.sapDocNum,
          lineNumber: l.lineNumber,
          sapItemCode: l.sapItemCode,
          description: l.sapItemDescription,
          quantity: l.quantityInvoiced.toString(),
          unit: l.unitOfMeasure,
          why: l.matchedOrderId ? "matched to another order" : "not matched",
        });
      } else if (inv.assignedOrderId === orderId) {
        notOrdered.push({ invoiceId: inv.id, invoiceLineId: l.id, sapDocNum: inv.sapDocNum, lineNumber: l.lineNumber, sapItemCode: l.sapItemCode, description: l.sapItemDescription, quantity: l.quantityInvoiced.toString(), unit: l.unitOfMeasure, note: l.matchNote });
      }
    }
  }
  // Lines matched to another order are only "extra" on an invoice assigned to THIS order.
  const assignedIds = new Set(invoices.filter((i) => !i.isCancelledOrReversed && i.assignedOrderId === orderId).map((i) => i.id));
  const extrasHere = extras.filter((e) => e.why === "not matched" || assignedIds.has(e.invoiceId));

  const latestBy = new Map<string, (typeof reasons)[number]>();
  const countBy = new Map<string, number>();
  for (const r of reasons) {
    if (!latestBy.has(r.orderLineId)) latestBy.set(r.orderLineId, r);
    countBy.set(r.orderLineId, (countBy.get(r.orderLineId) ?? 0) + 1);
  }

  const hasInvoice = invoices.some((i) => !i.isCancelledOrReversed);
  const lines = order.lines.map((l) => {
    const r = latestBy.get(l.id);
    const input: LineInput = {
      orderLineId: l.id,
      lineNumber: l.lineNumber,
      // M65: the SAP description, so both sides of the comparison read alike; the customer's wording only without a product.
      description: l.product?.itemName ?? l.originalProductDescription,
      sapItemCode: l.product?.sapItemCode ?? null,
      unit: l.requestedUnitCode,
      ordered: l.requestedQuantity.toString(),
      picked: pickedBy.get(l.id) ?? null,
      invoiced: invoicedBy.get(l.id)?.qty.toString() ?? "0",
      invoiceUnits: [...(invoicedBy.get(l.id)?.units ?? [])],
      latest: r
        ? { reason: r.reason as DifferenceReason, note: r.note, byName: r.createdBy.name, at: r.createdAt.toISOString(), pickedQuantity: dec(r.pickedQuantity), invoicedQuantity: r.invoicedQuantity.toString() }
        : null,
      // M58: once an invoice is on file every order is compared with what was ORDERED (or picked, where it was).
      invoiceFirst: order.sentToInvoicingAt !== null || hasInvoice,
    };
    const d = l.unfulfilledDemands[0];
    return {
      ...compareLine(input, hasInvoice),
      shortage: d
        ? { unavailable: d.unavailableQuantity.toString(), status: d.status, cancelled: d.cancelledQuantity.toString(), substituted: d.substitutedQuantity.toString(), confirmedLost: d.confirmedLostQuantity.toString(), outstanding: d.outstandingQuantity.toString() }
        : null,
      historyCount: countBy.get(l.id) ?? 0,
    };
  });

  const summaries: OrderInvoiceSummary[] = invoices.map((inv) => {
    const lineNet = inv.lines.reduce<Prisma.Decimal | null>((s, l) => {
      const v = l.netAmount ?? l.lineTotal;
      return s === null || v === null ? null : s.plus(v);
    }, new Prisma.Decimal(0));
    const blockedBy = inv.deliveryRecord ? "its delivery outcome is recorded" : inv._count.claims > 0 ? "claims are filed against it" : inv.creditNotes.length > 0 ? "credit notes are recorded against it" : null;
    return {
      id: inv.id,
      sapDocNum: inv.sapDocNum,
      source: inv.source,
      invoiceDate: inv.invoiceDate ? inv.invoiceDate.toISOString().slice(0, 10) : null,
      currencyCode: inv.currencyCode,
      cancelled: inv.isCancelledOrReversed,
      net: dec(inv.subtotal) ?? (lineNet ? lineNet.toString() : null),
      vat: dec(inv.taxTotal),
      gross: dec(inv.total),
      credited: inv.creditNotes.reduce((s, c) => s.plus(c.amount), new Prisma.Decimal(0)).toString(),
      canCancel: !inv.isCancelledOrReversed && blockedBy === null && inv.source !== "SALESFLOW_RECORD",
      cancelBlockedBy: inv.isCancelledOrReversed ? null : blockedBy,
    };
  });

  return {
    orderId: order.id,
    reference: order.reference,
    currency: order.currency,
    sentToInvoicingAt: order.sentToInvoicingAt?.toISOString() ?? null,
    comparedAt: order.comparedAt?.toISOString() ?? null,
    hasInvoice,
    lines,
    extras: extrasHere,
    notOrdered,
    invoices: summaries,
    needsAttention: lines.filter((l) => NEEDS_ATTENTION.has(l.status)).length + extrasHere.length,
  };
}

export async function recordDifferenceReason(orderLineId: string, reason: string, note: string | null, actor: Actor): Promise<{ ok: true } | Fail> {
  if (!(await mayVerifyInvoices(actor))) return { ok: false, status: 403, message: "Only managers, administrators or users allowed to verify invoices can record why quantities differ." };
  const line = await prisma.orderLine.findUnique({ where: { id: orderLineId }, select: { orderId: true } });
  if (!line) return { ok: false, status: 404, message: "Order line not found." };

  return prisma.$transaction(async (tx) => {
    // Same lock the invoice and dispatch paths take, so the quantities recorded are the ones in force.
    await tx.$queryRaw`SELECT id FROM "CustomerOrder" WHERE id = ${line.orderId} FOR UPDATE`;
    const comparison = await loadOrderComparison(line.orderId, tx);
    const current = comparison?.lines.find((l) => l.orderLineId === orderLineId);
    if (!comparison || !current) return { ok: false as const, status: 404, message: "Order line not found." };
    // M57: a confirmed comparison is settled (its lost sales were recorded from these reasons); it is not reopened here.
    if (comparison.comparedAt) return { ok: false as const, status: 409, message: "This order was already compared with its invoice; its reasons can no longer change." };
    const check = checkReasonInput(reason, note, current.status);
    if (!check.ok) return { ok: false as const, status: 400, message: check.message };
    const row = await tx.orderLineInvoiceDifference.create({
      data: {
        orderId: line.orderId,
        orderLineId,
        reason: reason as DifferenceReason,
        note: check.note,
        pickedQuantity: current.picked === null ? null : new Prisma.Decimal(current.picked),
        invoicedQuantity: new Prisma.Decimal(current.invoiced),
        createdById: actor.id,
      },
      select: { id: true },
    });
    await tx.auditEvent.create({
      data: {
        actorId: actor.id,
        action: "ORDER_LINE_INVOICE_DIFFERENCE_EXPLAINED",
        entityType: "OrderLine",
        entityId: orderLineId,
        beforeData: { status: current.status, previousReason: current.latest?.reason ?? null },
        afterData: { differenceId: row.id, reason, note: check.note, ordered: current.ordered, picked: current.picked, invoiced: current.invoiced },
      },
    });
    return { ok: true as const };
  }, TRANSACTION_OPTIONS);
}

/**
 * M75: one reason for every line of an order that is short on its invoice and has none yet. Same rules, history and
 * audit as recordDifferenceReason, in one transaction. Over-invoiced and other-unit lines are never touched.
 */
export async function explainShortLines(orderId: string, reason: DifferenceReason, note: string | null, actor: Actor): Promise<{ ok: true; lines: number } | Fail> {
  if (!(await mayVerifyInvoices(actor))) return { ok: false, status: 403, message: "Only managers, administrators or users allowed to verify invoices can record why quantities differ." };
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CustomerOrder" WHERE id = ${orderId} FOR UPDATE`;
    const comparison = await loadOrderComparison(orderId, tx);
    if (!comparison) return { ok: false as const, status: 404, message: "Order not found." };
    if (comparison.comparedAt) return { ok: false as const, status: 409, message: "This order was already compared with its invoice; its reasons can no longer change." };
    const short = comparison.lines.filter((l) => l.status === "UNEXPLAINED" && !l.invoiceGap.startsWith("-"));
    let text: string | null = null;
    for (const l of short) {
      const check = checkReasonInput(reason, note, l.status);
      if (!check.ok) return { ok: false as const, status: 400, message: check.message };
      text = check.note;
    }
    const rows = short.length === 0 ? [] : await tx.orderLineInvoiceDifference.createManyAndReturn({
      data: short.map((l) => ({ orderId, orderLineId: l.orderLineId, reason, note: text, pickedQuantity: l.picked === null ? null : new Prisma.Decimal(l.picked), invoicedQuantity: new Prisma.Decimal(l.invoiced), createdById: actor.id })),
      select: { id: true, orderLineId: true },
    });
    const idOf = new Map(rows.map((r) => [r.orderLineId, r.id]));
    await tx.auditEvent.createMany({
      data: short.map((l) => ({
        actorId: actor.id,
        action: "ORDER_LINE_INVOICE_DIFFERENCE_EXPLAINED",
        entityType: "OrderLine",
        entityId: l.orderLineId,
        beforeData: { status: l.status, previousReason: null },
        afterData: { differenceId: idOf.get(l.orderLineId), reason, note: text, ordered: l.ordered, picked: l.picked, invoiced: l.invoiced },
      })),
    });
    return { ok: true as const, lines: short.length };
  }, TRANSACTION_OPTIONS);
}

/**
 * Records that SAP cancelled an invoice (the corrected invoice is then uploaded as a new one). The invoice stays in
 * SalesFlow, marked cancelled, and stops counting everywhere. Refused once a delivery outcome, claim or credit note
 * depends on it, and for invoices typed in SalesFlow (those are replaced by verifying the SAP invoice instead).
 */
export async function cancelSapInvoice(sapInvoiceId: string, reasonRaw: string, actor: Actor): Promise<{ ok: true } | Fail> {
  if (!(await mayVerifyInvoices(actor))) return { ok: false, status: 403, message: "Only managers, administrators or users allowed to verify invoices can do this." };
  const reason = reasonRaw.trim();
  if (reason.length < 10) return { ok: false, status: 400, message: "Say why SAP cancelled it (at least 10 characters)." };
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "SapInvoice" WHERE id = ${sapInvoiceId} FOR UPDATE`;
    const inv = await tx.sapInvoice.findUnique({
      where: { id: sapInvoiceId },
      select: { sapDocNum: true, source: true, isCancelledOrReversed: true, deliveryRecord: { select: { id: true } }, _count: { select: { claims: true, creditNotes: true } } },
    });
    if (!inv) return { ok: false as const, status: 404, message: "Invoice not found." };
    if (inv.isCancelledOrReversed) return { ok: false as const, status: 409, message: "This invoice is already cancelled." };
    if (inv.source === "SALESFLOW_RECORD") return { ok: false as const, status: 409, message: "This was typed in SalesFlow; verify the SAP invoice to replace it, or reset it from the order." };
    if (inv.deliveryRecord || inv._count.claims > 0 || inv._count.creditNotes > 0) {
      return { ok: false as const, status: 409, message: "A delivery outcome, claim or credit note is recorded against this invoice, so it cannot be cancelled here." };
    }
    await tx.sapInvoice.update({
      where: { id: sapInvoiceId },
      data: { isCancelledOrReversed: true, documentStatusRaw: `Cancelled in SAP: ${reason}`.slice(0, 200), cancelledById: actor.id, cancelledAt: new Date() },
    });
    await recomputeInvoiceHeaderStatus(tx, sapInvoiceId);
    await tx.auditEvent.create({ data: { actorId: actor.id, action: "SAP_INVOICE_CANCELLED", entityType: "SapInvoice", entityId: sapInvoiceId, afterData: { sapDocNum: inv.sapDocNum, reason } } });
    return { ok: true as const };
  }, TRANSACTION_OPTIONS);
}

export type DifferenceRow = { orderId: string; reference: string; customerName: string; customerPoReference: string | null; line: OrderLineComparison };
export type DifferenceList = { rows: DifferenceRow[]; extras: (ExtraInvoiceLine & { orderId: string; reference: string; customerName: string })[]; ordersChecked: number; truncated: boolean };

const LIST_ORDERS = 80;

/** Order lines that still need a person: unexplained or over-invoiced differences, outdated reasons, other units; plus extra invoice lines. */
export async function listDifferences(includeDemo = false): Promise<DifferenceList> {
  const since = new Date(Date.now() - 120 * 24 * 3600 * 1000);
  const orders = await prisma.customerOrder.findMany({
    where: {
      isDemo: includeDemo ? undefined : false,
      status: { notIn: ["CANCELLED", "REJECTED", "DRAFT"] },
      OR: [
        { assignedSapInvoices: { some: { isCancelledOrReversed: false, createdAt: { gte: since } } } },
        { lines: { some: { matchedSapInvoiceLines: { some: { sapInvoice: { isCancelledOrReversed: false, createdAt: { gte: since } } } } } } },
      ],
    },
    orderBy: { createdAt: "desc" },
    take: LIST_ORDERS + 1,
    select: { id: true, reference: true, customerPoReference: true, customer: { select: { name: true } } },
  });
  const truncated = orders.length > LIST_ORDERS;
  const rows: DifferenceRow[] = [];
  const extras: DifferenceList["extras"] = [];
  const picked = orders.slice(0, LIST_ORDERS);
  const comparisons: (OrderComparison | null)[] = [];
  for (let i = 0; i < picked.length; i += 8) comparisons.push(...(await Promise.all(picked.slice(i, i + 8).map((o) => loadOrderComparison(o.id)))));
  for (const [i, o] of picked.entries()) {
    const c = comparisons[i];
    if (!c) continue;
    for (const l of c.lines) if (NEEDS_ATTENTION.has(l.status)) rows.push({ orderId: o.id, reference: o.reference, customerName: o.customer.name, customerPoReference: o.customerPoReference, line: l });
    for (const e of c.extras) extras.push({ ...e, orderId: o.id, reference: o.reference, customerName: o.customer.name });
  }
  return { rows, extras, ordersChecked: Math.min(orders.length, LIST_ORDERS), truncated };
}
