import "server-only";
import { Prisma } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { matchesPo } from "@/lib/invoice-documents/reference";
import { loadOrderComparison } from "@/lib/invoice-differences/service";
import { scaled, type DifferenceReason } from "@/lib/invoice-differences/core";
import { recomputeInvoiceHeaderStatus, runAutoMatchForInvoice } from "@/lib/invoice-reconciliation/match-invoice";
import { wrongProducts } from "@/lib/invoice-reconciliation/pair-by-meaning";
import { orderCatalogue } from "@/lib/matching/order-matcher";
import { recordProductAlias } from "@/lib/matching/aliases";
import { soldUnit } from "@/lib/sap-catalogue/core";
import { costForLine, resolveProductCosts } from "@/lib/order-cost-resolution";
import { costUnitMatches } from "@/lib/costs/line-cost-math";
import { reopenComparisons } from "./reopen";
import { confirmComparisonIn } from "./compare";
import { BLOCKING_LINE_STATUSES, COMPARABLE_STATUSES } from "./core";

/**
 * Milestone 84 -- the PO number is the key: when the PO on an order is the Reference / Vendor Inv# of its SAP invoice,
 * the two are compared at once, without waiting for a person.
 *
 *   - an order line pointing at the wrong SAP product is corrected from the invoice (wrongProducts);
 *   - what the invoice does not hold is "not available when invoicing", so it becomes a lost sale;
 *   - what was invoiced but never ordered is settled as that and listed on the comparison;
 *   - more invoiced than ordered is recorded with a note.
 * It is left to a person only where a figure would be false: a unit that cannot be counted, an invoice with nothing of
 * the order on it, or a line somebody said is still to be invoiced. "Compare again" (reopen.ts) undoes it.
 */
type Actor = { id: string; role: string };
export type PoCompareResult =
  | { state: "COMPARED"; reference: string; lostSaleLines: number; corrected: number; notOrdered: number }
  | { state: "OPEN"; reference: string; why: string }
  /** Nothing to do: no invoice with the order's PO, or already compared. */
  | { state: "SKIPPED"; reference: string };

const SHORT_NOTE = "Not on the SAP invoice with the same PO number.";
const EXTRA_NOTE = "Not ordered: a substitute or an added product on the invoice with the same PO number.";
const OVER_NOTE = "SAP invoiced more than was ordered.";

export async function compareByPo(orderId: string, actor: Pick<Actor, "id">): Promise<PoCompareResult> {
  return prisma.$transaction(async (tx): Promise<PoCompareResult> => {
    await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${orderId} FOR UPDATE`;
    const order = await tx.customerOrder.findUnique({ where: { id: orderId }, select: { reference: true, status: true, comparedAt: true, customerId: true, customerPoReference: true, currency: true, isDemo: true } });
    if (!order) return { state: "SKIPPED", reference: orderId };
    const { reference } = order;
    if (order.comparedAt || !(COMPARABLE_STATUSES as readonly string[]).includes(order.status)) return { state: "SKIPPED", reference };
    const invoices = await tx.sapInvoice.findMany({ where: { assignedOrderId: orderId, isCancelledOrReversed: false, source: { not: "SALESFLOW_RECORD" } }, orderBy: { createdAt: "asc" }, select: { id: true, sapOrderReference: true } });
    if (!invoices.some((i) => matchesPo(i.sapOrderReference, order.customerPoReference))) return { state: "SKIPPED", reference };
    const open = (why: string): PoCompareResult => ({ state: "OPEN", reference, why });

    const match = async () => { for (const i of invoices) await runAutoMatchForInvoice(tx, i.id, actor.id, reference); };
    await match();
    const corrected = await correctWrongProducts(tx, orderId, order, invoices.map((i) => i.id), actor.id);
    if (corrected > 0) await match();
    const finish = async () => { for (const i of invoices) await recomputeInvoiceHeaderStatus(tx, i.id); };

    const c = await loadOrderComparison(orderId, tx);
    if (!c) return { state: "SKIPPED", reference };
    // Everything below is decided before it is written; matches and corrections above stay even when it is left open.
    const waiting = c.lines.filter((l) => l.latest?.reason === "AWAITING_FURTHER_INVOICE" && scaled(l.invoiceGap) > BigInt(0));
    const units = c.lines.filter((l) => l.status === "UNIT_DIFFERS");
    const elsewhere = c.extras.filter((e) => e.why !== "not matched");
    const why =
      c.lines.every((l) => scaled(l.invoiced) === BigInt(0)) ? "nothing on the invoice is on this order: check the PO number on both"
      : units.length > 0 ? `line ${units.map((l) => `${l.lineNumber} ${l.description}`).join(", ")} was ordered in ${units[0]!.unit ?? "no unit"} and invoiced in ${units[0]!.invoiceUnits.join("/")}: correct the unit on the order`
      : waiting.length > 0 ? `line ${waiting.map((l) => l.lineNumber).join(", ")} is marked as still to be invoiced on another invoice`
      : elsewhere.length > 0 ? `${elsewhere[0]!.sapDocNum} has a line matched to another order`
      : null;
    if (why) { await finish(); return open(why); }

    if (c.extras.length > 0) {
      const now = new Date();
      await tx.sapInvoiceLine.updateMany({ where: { id: { in: c.extras.map((e) => e.invoiceLineId) } }, data: { matchStatus: "CANNOT_LINK", matchMethod: "AUTOMATIC", matchedOrderId: null, matchedOrderLineId: null, matchNote: EXTRA_NOTE, matchedById: actor.id, matchedAt: now } });
      await tx.auditEvent.createMany({ data: c.extras.map((e) => ({ actorId: actor.id, action: "SAP_INVOICE_LINE_CANNOT_LINK", entityType: "SapInvoiceLine", entityId: e.invoiceLineId, afterData: { matchStatus: "CANNOT_LINK", matchMethod: "AUTOMATIC", matchNote: EXTRA_NOTE, orderId } })) });
    }
    const explain = c.lines.filter((l) => BLOCKING_LINE_STATUSES.has(l.status)).map((l) => {
      // A reason a person gave before the quantities changed is still their reason.
      if (l.status === "REASON_OUTDATED" && l.latest) return { l, reason: l.latest.reason, note: l.latest.note };
      return scaled(l.invoiceGap) > BigInt(0) ? { l, reason: "NOT_AVAILABLE_AT_INVOICING" as DifferenceReason, note: SHORT_NOTE } : { l, reason: "OTHER" as DifferenceReason, note: OVER_NOTE };
    });
    if (explain.length > 0) {
      const rows = await tx.orderLineInvoiceDifference.createManyAndReturn({
        data: explain.map(({ l, reason, note }) => ({ orderId, orderLineId: l.orderLineId, reason, note, pickedQuantity: l.picked === null ? null : new Prisma.Decimal(l.picked), invoicedQuantity: new Prisma.Decimal(l.invoiced), createdById: actor.id })),
        select: { id: true, orderLineId: true },
      });
      const idOf = new Map(rows.map((r) => [r.orderLineId, r.id]));
      await tx.auditEvent.createMany({
        data: explain.map(({ l, reason, note }) => ({ actorId: actor.id, action: "ORDER_LINE_INVOICE_DIFFERENCE_EXPLAINED", entityType: "OrderLine", entityId: l.orderLineId, beforeData: { status: l.status, previousReason: l.latest?.reason ?? null }, afterData: { differenceId: idOf.get(l.orderLineId), reason, note, ordered: l.ordered, picked: l.picked, invoiced: l.invoiced, by: "SAME_PO_NUMBER" } })),
      });
    }
    await finish();
    const done = await confirmComparisonIn(tx, orderId, actor);
    // Rolls everything back: a comparison is never left half made.
    if (!done.ok) throw new Error(`${reference}: ${done.message}`);
    return { state: "COMPARED", reference, lostSaleLines: done.lostSaleLines, corrected, notOrdered: c.extras.length };
  }, TRANSACTION_OPTIONS);
}

async function correctWrongProducts(tx: PrismaTransactionClient, orderId: string, order: { reference: string; customerId: string; currency: string; isDemo: boolean }, invoiceIds: string[], actorId: string): Promise<number> {
  const loose = await tx.sapInvoiceLine.findMany({ where: { sapInvoiceId: { in: invoiceIds }, matchStatus: "UNMATCHED", sapItemCode: { not: null } }, select: { id: true, sapItemCode: true, sapItemDescription: true, unitOfMeasure: true, quantityInvoiced: true, unitPrice: true, sapInvoice: { select: { sapDocNum: true } } } });
  if (loose.length === 0) return 0;
  const lines = await tx.orderLine.findMany({ where: { orderId }, select: { id: true, lineNumber: true, originalProductDescription: true, requestedQuantity: true, requestedUnitCode: true, customerUnitPrice: true, approvedUnitPrice: true, productId: true, sapItemCodeSnapshot: true, unitCost: true, unitCostSource: true, matchedSapInvoiceLines: { where: { sapInvoice: { isCancelledOrReversed: false } }, select: { id: true } } } });
  const pairs = wrongProducts(
    await orderCatalogue(),
    loose.map((l) => ({ id: l.id, description: l.sapItemDescription, unit: l.unitOfMeasure, quantity: l.quantityInvoiced, price: l.unitPrice })),
    lines.filter((l) => l.matchedSapInvoiceLines.length === 0).map((l) => ({ orderLineId: l.id, wording: l.originalProductDescription, ordered: l.requestedQuantity, open: l.requestedQuantity, price: l.approvedUnitPrice ?? l.customerUnitPrice })),
  );
  let done = 0;
  for (const p of pairs) {
    const i = loose.find((l) => l.id === p.invoiceLineId)!;
    const l = lines.find((x) => x.id === p.orderLineId)!;
    const product = await tx.product.findFirst({ where: { sapItemCode: i.sapItemCode!, isDemo: order.isDemo }, select: { id: true, sapItemCode: true, unitOfMeasure: true } });
    if (!product) continue;
    const unit = soldUnit(i.sapItemDescription ?? "", i.unitOfMeasure) ?? product.unitOfMeasure?.trim().toUpperCase() ?? l.requestedUnitCode;
    // A buying cost belongs to one product in one kind of unit: it is looked up again. The price does not change.
    const cost = costForLine(await resolveProductCosts(tx, [product.id], order.currency, new Date()), product.id, unit);
    const keepCost = l.productId === product.id && costUnitMatches(l.requestedUnitCode, unit);
    await tx.orderLine.update({ where: { id: l.id }, data: { productId: product.id, sapItemCodeSnapshot: product.sapItemCode, requestedUnitCode: unit, ...(keepCost ? {} : { unitCost: cost === null ? null : new Prisma.Decimal(cost), unitCostSource: cost === null ? null : "BUYING_COST" }) } });
    await recordProductAlias(tx, { rawText: l.originalProductDescription, productId: product.id, customerId: order.customerId, createdById: actorId, isDemo: order.isDemo });
    await tx.auditEvent.create({ data: { actorId, action: "ORDER_LINE_CORRECTED_FROM_SAP_INVOICE", entityType: "OrderLine", entityId: l.id, beforeData: { productId: l.productId, sapItemCodeSnapshot: l.sapItemCodeSnapshot, requestedUnitCode: l.requestedUnitCode, unitCost: l.unitCost?.toString() ?? null, unitCostSource: l.unitCostSource }, afterData: { orderId, orderReference: order.reference, lineNumber: l.lineNumber, sapItemCode: product.sapItemCode, unit, proof: `invoice ${i.sapInvoice.sapDocNum}, same PO number` } } });
    done += 1;
  }
  return done;
}

/** After an invoice was verified against an order that may already be compared with an earlier invoice of the same PO. */
export async function compareAfterInvoice(orderId: string, sapInvoiceId: string, actor: Actor): Promise<PoCompareResult> {
  const order = await prisma.customerOrder.findUniqueOrThrow({ where: { id: orderId }, select: { reference: true, comparedAt: true, customerPoReference: true } });
  if (order.comparedAt) {
    const invoice = await prisma.sapInvoice.findUniqueOrThrow({ where: { id: sapInvoiceId }, select: { sapDocNum: true, sapOrderReference: true } });
    if (!matchesPo(invoice.sapOrderReference, order.customerPoReference)) return { state: "SKIPPED", reference: order.reference };
    const r = await reopenComparisons([orderId], `Invoice ${invoice.sapDocNum} arrived with the same PO number.`, actor);
    if (!r.ok) return { state: "OPEN", reference: order.reference, why: r.message };
    if (r.refused.length > 0) return { state: "OPEN", reference: order.reference, why: `it was compared before invoice ${invoice.sapDocNum} arrived and cannot be compared again: ${r.refused[0]!.reason}` };
  }
  return compareByPo(orderId, actor);
}

/** Orders waiting for a comparison that hold an invoice with their own PO. */
export async function ordersToCompareByPo(take = 100): Promise<string[]> {
  const rows = await prisma.customerOrder.findMany({
    where: { isDemo: false, comparedAt: null, status: { in: [...COMPARABLE_STATUSES] }, customerPoReference: { not: null }, assignedSapInvoices: { some: { isCancelledOrReversed: false, source: { not: "SALESFLOW_RECORD" } } } },
    orderBy: { createdAt: "asc" },
    take,
    select: { id: true, customerPoReference: true, assignedSapInvoices: { where: { isCancelledOrReversed: false }, select: { sapOrderReference: true } } },
  });
  return rows.filter((o) => o.assignedSapInvoices.some((i) => matchesPo(i.sapOrderReference, o.customerPoReference))).map((o) => o.id);
}
