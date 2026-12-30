import "server-only";
import { samePo } from "@/lib/invoice-documents/reference";
import { invoicedInOrderUnits } from "@/lib/invoice-differences/invoiced-quantities";
import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "@/lib/prisma";
import { matchInvoiceLineToOrder, type MatchCandidateOrder, type MatchCandidateOrderLine } from "@/lib/invoice-reconciliation/matching";
import {
  computeOrderLineReconciliation,
  deriveInvoiceReconciliationStatus,
  type InvoiceLineStateForStatus,
} from "@/lib/invoice-reconciliation/reconcile";
import { inOrderUnits } from "@/lib/invoice-differences/order-units";
import { orderCatalogue } from "@/lib/matching/order-matcher";
import { pairByMeaning } from "@/lib/invoice-reconciliation/pair-by-meaning";
import { parseScaledDecimal } from "@/lib/picking/validation";
import { invoiceCeilingByLine } from "@/lib/invoice-first/ceiling";
import { COMPARABLE_STATUSES } from "@/lib/invoice-first/core";

/**
 * Milestone 5 (SAP Invoice Reconciliation). The database-touching half of
 * matching -- gathers real candidate order lines for one customer and
 * drives lib/invoice-reconciliation/matching.ts's pure decision function
 * over one invoice's lines, writing the result. Used both at
 * import-confirm time (lib/invoice-reconciliation/execute-import.ts) and
 * by the "re-run automatic matching" manual action
 * (lib/invoice-reconciliation/manual-actions.ts) -- same function either
 * way, so the two can never behave differently.
 */

type CandidateLine = MatchCandidateOrderLine & { unit: string | null; wording: string; productName: string | null };

async function gatherCandidateOrders(
  tx: PrismaTransactionClient,
  customerId: string,
  orderReference: string | null
): Promise<(Omit<MatchCandidateOrder, "lines"> & { lines: CandidateLine[] })[]> {
  const orders = await tx.customerOrder.findMany({
    // M58: every order still waiting for comparison can be invoiced. One not yet sent (or left in picking) is only a
    // candidate when the invoice names it (below), so an invoice without a reference can never drift onto it.
    where: { customerId, status: { in: [...COMPARABLE_STATUSES] } },
    select: {
      id: true,
      reference: true,
      customerPoReference: true,
      status: true,
      // M57: every line; which ones are candidates, and up to what quantity, comes from invoiceCeilingByLine
      // (ordered quantity for an invoice-first order, the authorised picking for an order picked before M57).
      lines: { select: { id: true, sapItemCodeSnapshot: true, requestedUnitCode: true, originalProductDescription: true, product: { select: { sapItemCode: true, itemName: true } } } },
    },
  });

  const ceilings = await invoiceCeilingByLine(tx, orders.flatMap((order) => order.lines.map((line) => line.id)));
  const allOrderLineIds = [...ceilings.keys()];

  // One aggregate query for every candidate order line's already-matched,
  // non-cancelled invoiced quantity -- never per-line, to keep this from
  // becoming N+1 as a customer's order history grows.
  const invoicedByOrderLineId =
    allOrderLineIds.length === 0
      ? new Map<string, Prisma.Decimal>()
      : await invoicedInOrderUnits(tx, { matchedOrderLineId: { in: allOrderLineIds }, matchStatus: { in: ["AUTO_MATCHED", "MANUALLY_MATCHED"] } });

  const named = (order: (typeof orders)[number]) => orderReference !== null && (order.reference === orderReference || order.customerPoReference === orderReference || samePo(order.customerPoReference, orderReference));

  return orders.filter((order) => order.status === "READY_TO_INVOICE" || named(order)).map((order) => {
    const referenceMatches = named(order);

    const lines = order.lines
      .filter((line) => {
        const ceiling = ceilings.get(line.id);
        return ceiling !== undefined && new Prisma.Decimal(ceiling).greaterThan(0);
      })
      .map((line) => ({
        orderLineId: line.id,
        orderId: order.id,
        sapItemCode: line.product?.sapItemCode ?? line.sapItemCodeSnapshot ?? null,
        authorizedQuantity: ceilings.get(line.id)!,
        unit: line.requestedUnitCode,
        wording: line.originalProductDescription,
        productName: line.product?.itemName ?? null,
        alreadyInvoicedQuantity: invoicedByOrderLineId.get(line.id)?.toFixed(4) ?? "0.0000",
      }));

    return { orderId: order.id, referenceMatches, lines };
  });
}

export interface AutoMatchInvoiceSummary {
  matchedCount: number;
  overInvoicingFlagged: number;
}

/**
 * Runs automatic matching over every currently-UNMATCHED line of one
 * invoice, writing a result for each line the pure matcher resolves
 * confidently. Lines it can't resolve are left UNMATCHED -- exactly the
 * manual-reconciliation-queue behavior spec section 4 requires -- not
 * retried with a looser rule.
 *
 * `actorId` is recorded as the matcher even for an automatic match (no
 * action in this codebase goes unattributed -- spec section 11), with
 * matchMethod: "AUTOMATIC" distinguishing it from a human's own choice.
 */
export async function runAutoMatchForInvoice(
  tx: PrismaTransactionClient,
  sapInvoiceId: string,
  actorId: string,
  /** Milestone 50: the order a person chose when verifying an uploaded invoice (its own SalesFlow reference). When
   * given, it is the only order considered -- the printed reference is kept on the invoice unchanged for audit. */
  orderReferenceOverride?: string
): Promise<AutoMatchInvoiceSummary> {
  const invoice = await tx.sapInvoice.findUniqueOrThrow({
    where: { id: sapInvoiceId },
    select: {
      matchedCustomerId: true,
      sapOrderReference: true,
      lines: { where: { matchStatus: "UNMATCHED" }, select: { id: true, sapItemCode: true, sapItemDescription: true, unitOfMeasure: true, quantityInvoiced: true } },
    },
  });

  if (!invoice.matchedCustomerId || invoice.lines.length === 0) {
    return { matchedCount: 0, overInvoicingFlagged: 0 };
  }

  const candidateOrders = await gatherCandidateOrders(tx, invoice.matchedCustomerId, orderReferenceOverride ?? invoice.sapOrderReference);

  // Running tally of quantity this invoice itself has already committed
  // to each order line, so a second line in the SAME invoice sharing a
  // SAP item code with the first sees the first's consumption rather
  // than stale pre-invoice data.
  const runningDelta = new Map<string, bigint>();

  const byLineId = new Map(candidateOrders.flatMap((o) => o.lines.map((l) => [l.orderLineId, l] as const)));
  const left: typeof invoice.lines = [];
  let matchedCount = 0;
  let overInvoicingFlagged = 0;
  const now = new Date();

  for (const line of invoice.lines) {
    const adjustedCandidates = candidateOrders.map((order) => ({
      ...order,
      lines: order.lines.map((candidateLine) => {
        const delta = runningDelta.get(candidateLine.orderLineId) ?? BigInt(0);
        if (delta === BigInt(0)) return candidateLine;
        const baseline = parseScaledDecimal(candidateLine.alreadyInvoicedQuantity) ?? BigInt(0);
        return { ...candidateLine, alreadyInvoicedQuantity: formatNonNegativeScaled(baseline + delta) };
      }),
    }));

    const result = matchInvoiceLineToOrder(line.sapItemCode, line.quantityInvoiced.toString(), adjustedCandidates);
    if (!result) {
      left.push(line);
      continue;
    }

    await tx.sapInvoiceLine.update({
      where: { id: line.id },
      data: {
        matchStatus: "AUTO_MATCHED",
        matchMethod: "AUTOMATIC",
        matchedOrderId: result.orderId,
        matchedOrderLineId: result.orderLineId,
        matchNote: result.note,
        matchedById: actorId,
        matchedAt: now,
      },
    });

    const own = inOrderUnits({ quantity: line.quantityInvoiced, unit: line.unitOfMeasure, description: line.sapItemDescription }, byLineId.get(result.orderLineId)?.unit ?? null);
    const lineQty = parseScaledDecimal(own.quantity.toFixed(4)) ?? BigInt(0);
    runningDelta.set(result.orderLineId, (runningDelta.get(result.orderLineId) ?? BigInt(0)) + lineQty);

    matchedCount += 1;
    if (result.causesOverInvoicing) overInvoicingFlagged += 1;
  }

  // M77: what is left is looked at by meaning, but only inside the one order the invoice names or a person chose.
  const named = candidateOrders.filter((o) => o.referenceMatches);
  if (left.length > 0 && named.length === 1) {
    const order = named[0]!;
    const pairs = pairByMeaning(
      await orderCatalogue(),
      left.map((l) => ({ id: l.id, description: l.sapItemDescription, unit: l.unitOfMeasure, quantity: l.quantityInvoiced })),
      order.lines.map((l) => ({
        orderLineId: l.orderLineId,
        productName: l.productName,
        wording: l.wording,
        unit: l.unit,
        open: new Prisma.Decimal(l.authorizedQuantity).minus(l.alreadyInvoicedQuantity).minus(new Prisma.Decimal((runningDelta.get(l.orderLineId) ?? BigInt(0)).toString()).dividedBy(10_000)),
      })),
    );
    for (const p of pairs) {
      await tx.sapInvoiceLine.update({
        where: { id: p.invoiceLineId },
        data: { matchStatus: "AUTO_MATCHED", matchMethod: "AUTOMATIC", matchedOrderId: order.orderId, matchedOrderLineId: p.orderLineId, matchNote: p.note, matchedById: actorId, matchedAt: now },
      });
      matchedCount += 1;
    }
  }

  return { matchedCount, overInvoicingFlagged };
}

function formatNonNegativeScaled(scaled: bigint): string {
  const digits = scaled.toString().padStart(5, "0");
  return `${digits.slice(0, -4)}.${digits.slice(-4)}`;
}

/** The order line's authorized quantity, read live from its order's most
 * recently AUTHORIZED PickingSession -- never a stored/cached number. */
async function getAuthorizedQuantity(tx: PrismaTransactionClient, orderLineId: string): Promise<string | null> {
  // M57: ordered quantity for an invoice-first order, else the authorised picking (see invoiceCeilingByLine).
  return (await invoiceCeilingByLine(tx, [orderLineId])).get(orderLineId) ?? null;
}

/** The order line's current invoiced quantity, read live as a SUM across
 * every matched, non-cancelled SapInvoiceLine -- never a stored/cached
 * number (same "derive, don't store a second truth" choice throughout
 * this milestone). */
async function getInvoicedQuantity(tx: PrismaTransactionClient, orderLineId: string): Promise<string> {
  const sum = await invoicedInOrderUnits(tx, { matchedOrderLineId: orderLineId, matchStatus: { in: ["AUTO_MATCHED", "MANUALLY_MATCHED"] } });
  return (sum.get(orderLineId) ?? new Prisma.Decimal(0)).toFixed(4);
}

/**
 * Recomputes and persists one invoice's header-level reconciliationStatus
 * and matchedOrderId convenience field from the current state of its own
 * lines plus each matched order line's live authorized-vs-invoiced
 * position. Must be called after ANY action that changes a line's match
 * state -- automatic matching at import time (runAutoMatchForInvoice,
 * above), a manual match, a manual "cannot link," or a cancellation flag
 * change (lib/invoice-reconciliation/manual-actions.ts) -- so the stored
 * status never goes stale relative to the lines it summarizes.
 */
export async function recomputeInvoiceHeaderStatus(tx: PrismaTransactionClient, sapInvoiceId: string): Promise<void> {
  const invoice = await tx.sapInvoice.findUniqueOrThrow({
    where: { id: sapInvoiceId },
    select: {
      isCancelledOrReversed: true,
      lines: { select: { matchStatus: true, matchedOrderId: true, matchedOrderLineId: true } },
    },
  });

  const distinctOrderLineIds = Array.from(
    new Set(invoice.lines.map((line) => line.matchedOrderLineId).filter((id): id is string => id !== null))
  );

  const overInvoicedOrderLineIds = new Set<string>();
  for (const orderLineId of distinctOrderLineIds) {
    const authorized = await getAuthorizedQuantity(tx, orderLineId);
    if (authorized === null) continue; // no AUTHORIZED session found -- leave unflagged rather than guess
    const invoiced = await getInvoicedQuantity(tx, orderLineId);
    const result = computeOrderLineReconciliation(authorized, invoiced);
    if (result?.status === "OVER_INVOICED") overInvoicedOrderLineIds.add(orderLineId);
  }

  const lineStates: InvoiceLineStateForStatus[] = invoice.lines.map((line) => ({
    matchStatus: line.matchStatus,
    causesOverInvoicing: line.matchedOrderLineId ? overInvoicedOrderLineIds.has(line.matchedOrderLineId) : false,
  }));

  const reconciliationStatus = deriveInvoiceReconciliationStatus(lineStates, invoice.isCancelledOrReversed);

  // Header-level matchedOrderId convenience: only set when EVERY line
  // (including any CANNOT_LINK line, which has no matchedOrderId) agreed
  // on the exact same single order -- a partial or mixed result always
  // leaves this null, so a list view never implies more agreement than
  // actually exists. The line-level matches remain authoritative either way.
  const distinctOrderIds = Array.from(new Set(invoice.lines.map((line) => line.matchedOrderId).filter((id): id is string => id !== null)));
  const everyLineMatchedToAnOrder = invoice.lines.every((line) => line.matchedOrderId !== null);
  const matchedOrderId = everyLineMatchedToAnOrder && distinctOrderIds.length === 1 ? distinctOrderIds[0] : null;

  await tx.sapInvoice.update({ where: { id: sapInvoiceId }, data: { reconciliationStatus, matchedOrderId } });
}
