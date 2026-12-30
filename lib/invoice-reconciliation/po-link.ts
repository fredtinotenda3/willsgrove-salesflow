import "server-only";
import { replaceCopiesOf } from "@/lib/invoice-first/order-from-invoice";
import { compareByPo, ordersToCompareByPo } from "@/lib/invoice-first/compare-by-po";
import { prisma } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { findOrderByPo, poNotice } from "@/lib/invoice-documents/po-search";
import { matchesPo, poDigits, poKey } from "@/lib/invoice-documents/reference";
import { moveInvoiceToOrder } from "@/lib/invoice-reconciliation/manual-actions";

/** Milestone 82 -- links verified invoices to orders by PO number, whichever of the two arrived first. */
export type PoLinkResult = { linked: { invoice: string; order: string; po: string; lines: number }[]; left: { id: string; invoice: string; customer: string; why: string }[] };

const WAITING = { isDemo: false, isCancelledOrReversed: false, source: { not: "SALESFLOW_RECORD" as const }, assignedOrderId: null, matchedCustomerId: { not: null }, lines: { some: {}, every: { matchStatus: "UNMATCHED" as const } } };

/** Links verified invoices that are on no order to the order with their PO. Each invoice is its own transaction. */
export async function linkWaitingInvoices(actorId: string, orderId?: string): Promise<PoLinkResult> {
  const out: PoLinkResult = { linked: [], left: [] };
  const only = orderId ? await prisma.customerOrder.findUnique({ where: { id: orderId }, select: { customerId: true, customerPoReference: true, isDemo: true } }) : null;
  const key = poKey(only?.customerPoReference);
  if (orderId && (!only || only.isDemo || key === null)) return out;
  const invoices = await prisma.sapInvoice.findMany({
    where: { ...WAITING, ...(only ? { matchedCustomerId: only.customerId, sapOrderReference: { contains: poDigits(key!) } } : {}) },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: { id: true, sapDocNum: true, sapOrderReference: true, matchedCustomerId: true, customerName: true },
  });
  for (const inv of invoices) {
    if (only && !matchesPo(inv.sapOrderReference, only.customerPoReference)) continue;
    const found = await findOrderByPo(prisma, inv.matchedCustomerId!, inv.sapOrderReference);
    const leave = (why: string) => void out.left.push({ id: inv.id, invoice: inv.sapDocNum, customer: inv.customerName ?? "", why });
    if (found.kind !== "one") { leave(poNotice(found)!); continue; }
    if (orderId && found.order.id !== orderId) continue;
    // Somebody took this invoice off this very order: that decision stands.
    const removed = await prisma.auditEvent.findFirst({ where: { entityType: "SapInvoice", entityId: inv.id, action: "SAP_INVOICE_ORDER_CHANGED", beforeData: { path: ["assignedOrderId"], equals: found.order.id } }, select: { id: true } });
    if (removed) { leave(`It was taken off ${found.order.reference} by hand. Put it back on the invoice's page if that was wrong.`); continue; }
    const r = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "SapInvoice" WHERE "id" = ${inv.id} FOR UPDATE`;
      if ((await tx.sapInvoice.count({ where: { id: inv.id, ...WAITING } })) === 0) return { ok: false as const, status: 409, message: "Somebody else has just linked it." };
      return moveInvoiceToOrder(tx, inv.id, found.order.id, `Same PO number: ${found.po}`, actorId);
    }, TRANSACTION_OPTIONS);
    if (r.ok) out.linked.push({ invoice: inv.sapDocNum, order: found.order.reference, po: found.po, lines: r.matchedLines });
    else leave(r.message);
  }
  return out;
}

export type PoRun = PoLinkResult & { compared: { order: string; lostSaleLines: number; corrected: number; notOrdered: number }[]; open: { orderId: string; order: string; why: string }[]; more: boolean };

/** "Link and compare by PO number": every waiting invoice, then every order that holds an invoice with its own PO. */
export async function linkAndCompare(actorId: string, budgetMs = 40_000): Promise<PoRun> {
  const start = Date.now();
  const run: PoRun = { ...(await linkWaitingInvoices(actorId)), compared: [], open: [], more: false };
  for (const orderId of await ordersToCompareByPo()) {
    if (Date.now() - start > budgetMs) { run.more = true; break; }
    try {
      const r = await compareByPo(orderId, { id: actorId });
      if (r.state === "COMPARED") run.compared.push({ order: r.reference, lostSaleLines: r.lostSaleLines, corrected: r.corrected, notOrdered: r.notOrdered });
      else if (r.state === "OPEN") run.open.push({ orderId, order: r.reference, why: r.why });
    } catch (error) {
      console.error("[po-compare] failed", error instanceof Error ? error.message : "unknown error");
      const o = await prisma.customerOrder.findUnique({ where: { id: orderId }, select: { reference: true } });
      run.open.push({ orderId, order: o?.reference ?? orderId, why: "it could not be saved; nothing on it changed. Try again." });
    }
  }
  return run;
}

/** After an order is entered, accepted, or its PO or customer corrected. The order is already saved: a failure here is only logged. */
export async function linkInvoicesOfOrder(orderId: string, actorId: string): Promise<void> {
  try {
    // M85: a copy made from the invoice gives way first, which frees the invoice for this order.
    await replaceCopiesOf(orderId, actorId);
    await linkWaitingInvoices(actorId, orderId);
    // M84: once both are here, they are compared.
    await compareByPo(orderId, { id: actorId });
  } catch (error) {
    console.error("[po-link] linking waiting invoices failed", error instanceof Error ? error.message : "unknown error");
  }
}
