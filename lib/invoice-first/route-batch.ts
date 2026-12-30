import "server-only";
import { matchesPo } from "@/lib/invoice-documents/reference";
import { compareByPo } from "./compare-by-po";
import { prisma } from "@/lib/prisma";
import { buildBatchRows } from "@/lib/invoice-documents/batch";
import type { InvoiceReading } from "@/lib/invoice-documents/reading";
import { printedReference, verifyInvoiceDocument } from "@/lib/invoice-documents/service";
import { explainShortLines, loadOrderComparison } from "@/lib/invoice-differences/service";
import { scaled } from "@/lib/invoice-differences/core";
import { BLOCKING_LINE_STATUSES } from "./core";
import { confirmComparison } from "./compare";
import { rerunAutoMatchForInvoice, setInvoiceOrder } from "@/lib/invoice-reconciliation/manual-actions";
import { orderCatalogue } from "@/lib/matching/order-matcher";
import { misfits, openByItem, previewOrder, takeOff, type OrderPreview, type PreviewInvoiceLine, type RouteFile } from "./route-batch-core";

/**
 * Milestone 75 -- verifies a route's uploaded invoices, links each to its order and finishes the comparison, through
 * the same functions the screens use. Quantities the invoices do not hold are recorded as "not available when
 * invoicing" because the person running it said so; an over-invoiced, other-unit or extra line keeps its order open.
 */
type Actor = { id: string; role: string };
const digits = (n: string) => n.replace(/\D/g, "");

export type InvoicePlan = {
  invoice: string;
  customer: string;
  total: string | null;
  order: { id: string; reference: string } | null;
  /**
   * LINK: will be verified against the order. MOVE: already verified; will be put on the order (or taken off one it does
   * not belong to). DONE: already verified, nothing to change. LEFT: nothing is done, see why.
   */
  action: "LINK" | "MOVE" | "DONE" | "LEFT";
  why: string;
  documentId?: string;
  sapInvoiceId?: string;
  reading?: InvoiceReading;
};
export type OrderPlan = { id: string; reference: string; customer: string; invoices: string[]; sapInvoiceIds: string[]; lines: number; preview: OrderPreview; /** M84: an invoice on it prints the order's own PO number. */ samePo: boolean; keepOpen: string | null };

const LINE = { id: true, sapItemCode: true, sapItemDescription: true, unitOfMeasure: true, quantityInvoiced: true, unitPrice: true, matchedOrderLineId: true, matchStatus: true } as const;

export async function planRoute(file: RouteFile): Promise<{ invoices: InvoicePlan[]; orders: OrderPlan[] }> {
  const [docs, recorded, named] = await Promise.all([
    prisma.invoiceDocument.findMany({ where: { status: { in: ["UPLOADED", "READ", "READ_FAILED"] }, isDemo: false }, orderBy: { createdAt: "desc" }, select: { id: true, extraction: true } }),
    prisma.sapInvoice.findMany({ where: { isCancelledOrReversed: false, isDemo: false, OR: file.invoices.map((i) => ({ sapDocNum: { endsWith: i.invoice } })) }, select: { id: true, sapDocNum: true, sapOrderReference: true, total: true, matchedCustomerId: true, assignedOrder: { select: { id: true, reference: true, comparedAt: true, customerPoReference: true } }, lines: { select: LINE } } }),
    prisma.customerOrder.findMany({ where: { reference: { in: [...file.invoices.flatMap((i) => (i.order ? [i.order] : [])), ...file.keepOpen.map((k) => k.order)] }, isDemo: false }, select: { id: true, reference: true, customerId: true, customerPoReference: true, status: true, comparedAt: true, customer: { select: { name: true } } } }),
  ]);
  const docOf = new Map<string, (typeof docs)[number]>();
  for (const d of docs) {
    const n = (d.extraction as { reading?: { invoiceNumber?: unknown } } | null)?.reading?.invoiceNumber;
    if (typeof n === "string" && !docOf.has(digits(n))) docOf.set(digits(n), d); // the newest upload of a number
  }

  const open = new Map<string, Map<string, string>>();
  const openOf = async (orderId: string) => {
    if (!open.has(orderId)) {
      const c = await loadOrderComparison(orderId);
      open.set(orderId, openByItem((c?.lines ?? []).map((l) => ({ itemCode: l.sapItemCode, open: scaled(l.invoiceGap) > BigInt(0) ? l.invoiceGap : "0" }))));
    }
    return open.get(orderId)!;
  };

  const invoices: InvoicePlan[] = [];
  const onOrder = new Map<string, { numbers: string[]; ids: string[]; lines: PreviewInvoiceLine[]; pos: (string | null)[] }>();
  const putOn = (orderId: string, number: string, po: string | null, lines: PreviewInvoiceLine[], id?: string) => {
    const e = onOrder.get(orderId) ?? { numbers: [], ids: [], lines: [], pos: [] };
    e.pos.push(po);
    e.numbers.push(number);
    if (id) e.ids.push(id);
    e.lines.push(...lines);
    onOrder.set(orderId, e);
  };
  for (const want of file.invoices) {
    const base = { invoice: want.invoice, customer: want.customer };
    const left = (why: string, total: string | null = null) => invoices.push({ ...base, total, order: null, action: "LEFT", why });
    const done = recorded.find((r) => digits(r.sapDocNum) === want.invoice);
    if (done) {
      const total = done.total?.toFixed(2) ?? null;
      const at = done.assignedOrder;
      if (want.unlink && at && !at.comparedAt) {
        invoices.push({ ...base, total, order: null, action: "MOVE", why: `taken off ${at.reference}: ${want.unlink}`, sapInvoiceId: done.id });
        continue;
      }
      const target = !at && want.order ? named.find((o) => o.reference === want.order) : undefined;
      if (target) {
        const lines = done.lines.map((l) => ({ itemCode: l.sapItemCode, description: l.sapItemDescription, quantity: l.quantityInvoiced.toString() }));
        const wrong = target.customerId !== done.matchedCustomerId ? [describeOrder(target)] : target.comparedAt ? [`${target.reference} was already compared`] : misfits(lines, await openOf(target.id));
        if (wrong.length === 0) {
          open.set(target.id, takeOff(await openOf(target.id), lines));
          putOn(target.id, want.invoice, done.sapOrderReference, done.lines.map((l) => ({ ...toPreview(want.invoice)(l), orderLineId: null })));
          invoices.push({ ...base, total, order: { id: target.id, reference: target.reference }, action: "MOVE", why: "already verified with no order; every line on it was ordered here", sapInvoiceId: done.id });
          continue;
        }
        invoices.push({ ...base, total, order: null, action: "DONE", why: `already verified, with no order; not put on ${want.order}: ${wrong.slice(0, 4).join("; ")}` });
        continue;
      }
      if (at && !at.comparedAt) putOn(at.id, want.invoice, done.sapOrderReference, done.lines.filter((l) => l.matchStatus !== "CANNOT_LINK").map(toPreview(want.invoice)), done.id);
      invoices.push({ ...base, total, order: at, action: "DONE", why: at ? (at.comparedAt ? "already compared" : "already verified") : "already verified, with no order" });
      continue;
    }
    const doc = docOf.get(want.invoice);
    if (!doc) { left("not uploaded: upload its PDF first"); continue; }
    const [row] = await buildBatchRows([doc]);
    if (!row) { left("uploaded but not readable: open it on the Uploads page"); continue; }
    const total = `${row.reading.currency} ${row.reading.total}`;
    if (row.problem) { left(row.problem, total); continue; }

    let orderId = row.proposedOrderId;
    let why = `PO ${row.reading.reference} names it`;
    if (!orderId) {
      if (!want.order) { left(row.reading.reference ? `no order in SalesFlow has PO ${row.reading.reference}` : "no PO on the invoice and no order named for it", total); continue; }
      const target = named.find((o) => o.reference === want.order);
      if (!target || !row.orders.some((o) => o.id === target.id)) { left(target ? describeOrder(target) : `order ${want.order} is not in SalesFlow`, total); continue; }
      const wrong = misfits(row.reading.lines, await openOf(target.id));
      if (wrong.length > 0) { left(`does not fit order ${want.order}: ${wrong.slice(0, 4).join("; ")}${wrong.length > 4 ? `; and ${wrong.length - 4} more` : ""}`, total); continue; }
      orderId = target.id;
      why = "every line and quantity on it was ordered";
    }
    open.set(orderId, takeOff(await openOf(orderId), row.reading.lines));
    putOn(orderId, want.invoice, printedReference(row.reading), row.reading.lines.map((l, n) => ({ id: `${want.invoice}:${n}`, invoice: want.invoice, code: l.itemCode, description: l.description, unit: l.unit, quantity: l.quantity ?? "0", price: l.unitPrice, orderLineId: null })));
    const order = await prisma.customerOrder.findUniqueOrThrow({ where: { id: orderId }, select: { id: true, reference: true } });
    invoices.push({ ...base, total, order, action: "LINK", why, documentId: doc.id, reading: row.reading });
  }

  const orders: OrderPlan[] = [];
  const index = await orderCatalogue();
  for (const o of await prisma.customerOrder.findMany({ where: { id: { in: [...onOrder.keys()] } }, orderBy: { createdAt: "asc" }, select: { id: true, reference: true, customerPoReference: true, customer: { select: { name: true } }, lines: { orderBy: { lineNumber: "asc" }, select: { id: true, lineNumber: true, originalProductDescription: true, requestedQuantity: true, requestedUnitCode: true, approvedUnitPrice: true, customerUnitPrice: true, product: { select: { sapItemCode: true, itemName: true } } } } } })) {
    const e = onOrder.get(o.id)!;
    const lines = o.lines.map((l) => ({ id: l.id, lineNumber: l.lineNumber, code: l.product?.sapItemCode ?? null, productName: l.product?.itemName ?? null, wording: l.originalProductDescription, unit: l.requestedUnitCode, ordered: l.requestedQuantity.toString(), price: (l.approvedUnitPrice ?? l.customerUnitPrice)?.toString() ?? null }));
    orders.push({ id: o.id, reference: o.reference, customer: `${o.customer.name}, PO ${o.customerPoReference ?? "none"}`, invoices: e.numbers, sapInvoiceIds: e.ids, lines: lines.length, preview: previewOrder(index, lines, e.lines, e.pos.some((po) => matchesPo(po, o.customerPoReference))), samePo: e.pos.some((po) => matchesPo(po, o.customerPoReference)), keepOpen: file.keepOpen.find((k) => k.order === o.reference)?.why ?? null });
  }
  return { invoices, orders };
}

const toPreview = (invoice: string) => (l: { id: string; sapItemCode: string | null; sapItemDescription: string | null; unitOfMeasure: string | null; quantityInvoiced: { toString(): string }; unitPrice: { toString(): string } | null; matchedOrderLineId: string | null }): PreviewInvoiceLine => ({ id: l.id, invoice, code: l.sapItemCode, description: l.sapItemDescription, unit: l.unitOfMeasure, quantity: l.quantityInvoiced.toString(), price: l.unitPrice?.toString() ?? null, orderLineId: l.matchedOrderLineId });
const describeOrder = (o: { reference: string; customerPoReference: string | null; status: string; customer: { name: string } }) => `${o.reference} is an order of ${o.customer.name.replace(/\s+/g, " ")} (PO ${o.customerPoReference ?? "none"}, ${o.status.toLowerCase().replace(/_/g, " ")}), not an open order of this invoice's customer`;

export type StepResult = { what: string; ok: boolean; message: string };

export async function applyRoute(plan: Awaited<ReturnType<typeof planRoute>>, actor: Actor, note: string, say: (r: StepResult) => void): Promise<StepResult[]> {
  const out: StepResult[] = [];
  const add = (what: string, ok: boolean, message: string) => { const r = { what, ok, message }; out.push(r); say(r); };
  // An order is compared only if every invoice meant for it went in: otherwise its lost sales would be overstated.
  const failed = new Set<string>();
  for (const i of plan.invoices) {
    if (i.action === "MOVE") {
      const r = await setInvoiceOrder(i.sapInvoiceId!, i.order?.id ?? null, i.why, actor).catch((error: unknown) => ({ ok: false as const, status: 500, message: error instanceof Error ? error.message.trim().split("\n").at(-1)! : String(error) }));
      add(`invoice ${i.invoice}`, r.ok, r.ok ? (i.order ? `put on ${i.order.reference}, ${r.matchedLines} line(s) matched` : i.why) : r.message);
      // An invoice still on the wrong order would hide what that order is short of.
      if (!r.ok) for (const o of plan.orders) if (i.order ? o.id === i.order.id : i.why.includes(o.reference)) failed.add(o.id);
      continue;
    }
    if (i.action !== "LINK") continue;
    try {
      const r = await verifyInvoiceDocument(i.documentId!, { reading: i.reading, orderId: i.order!.id, acknowledgeMismatches: false, note: null }, actor);
      add(`invoice ${i.invoice}`, r.ok, r.ok ? `verified, ${r.matchedLines} of ${i.reading!.lines.length} lines matched to ${i.order!.reference}` : r.message);
      if (!r.ok) failed.add(i.order!.id);
    } catch (error) {
      failed.add(i.order!.id);
      add(`invoice ${i.invoice}`, false, error instanceof Error ? error.message.trim().split("\n").at(-1)! : String(error));
    }
  }
  for (const o of plan.orders) {
    const what = `order ${o.reference}`;
    if (failed.has(o.id)) { add(what, false, "not compared: one of its invoices was not verified"); continue; }
    try {
      for (const id of o.sapInvoiceIds) {
        const again = await rerunAutoMatchForInvoice(id, actor.id);
        if (!again.ok) throw new Error(again.message);
      }
      if (o.keepOpen) { add(what, true, `left open on To compare: ${o.keepOpen}`); continue; }
      if (o.samePo) {
        const r = await compareByPo(o.id, actor);
        if (r.state === "COMPARED") { add(what, true, `compared by PO number: ${r.lostSaleLines} short line(s) recorded as lost sales${r.corrected ? `, ${r.corrected} product(s) corrected from the invoice` : ""}${r.notOrdered ? `, ${r.notOrdered} invoiced item(s) were not ordered` : ""}; ready to dispatch`); continue; }
        if (r.state === "OPEN") { add(what, true, `left open: ${r.why}`); continue; }
      }
      const c = await loadOrderComparison(o.id);
      if (!c || c.comparedAt) { add(what, true, "already compared"); continue; }
      const hard = c.lines.filter((l) => BLOCKING_LINE_STATUSES.has(l.status) && !(l.status === "UNEXPLAINED" && scaled(l.invoiceGap) > BigInt(0)));
      if (hard.length > 0 || c.extras.length > 0) {
        add(what, true, `left open for you to check: ${[...hard.map((l) => `line ${l.lineNumber} ${l.description} (${l.status.toLowerCase().replace(/_/g, " ")}: ordered ${l.ordered} ${l.unit ?? ""}, invoiced ${l.invoiced} ${l.invoiceUnits.join("/")})`), ...c.extras.map((e) => `${e.description} on ${e.sapDocNum} matches no order line`)].join("; ")}`);
        continue;
      }
      const explained = await explainShortLines(o.id, "NOT_AVAILABLE_AT_INVOICING", note, actor);
      if (!explained.ok) { add(what, false, explained.message); continue; }
      const done = await confirmComparison(o.id, actor);
      add(what, done.ok, done.ok ? `compared: ${done.lostSaleLines} short line(s) recorded as lost sales, ready to dispatch` : done.message);
    } catch (error) {
      add(what, false, error instanceof Error ? error.message.trim().split("\n").at(-1)! : String(error));
    }
  }
  return out;
}
