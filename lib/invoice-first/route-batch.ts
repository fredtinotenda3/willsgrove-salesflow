import "server-only";
import { prisma } from "@/lib/prisma";
import { buildBatchRows } from "@/lib/invoice-documents/batch";
import type { InvoiceReading } from "@/lib/invoice-documents/reading";
import { verifyInvoiceDocument } from "@/lib/invoice-documents/service";
import { explainShortLines, loadOrderComparison } from "@/lib/invoice-differences/service";
import { scaled } from "@/lib/invoice-differences/core";
import { BLOCKING_LINE_STATUSES } from "./core";
import { confirmComparison } from "./compare";
import { misfits, openByItem, takeOff, type RouteFile } from "./route-batch-core";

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
  /** LINK: will be verified against the order. DONE: already verified. LEFT: nothing is done, see why. */
  action: "LINK" | "DONE" | "LEFT";
  why: string;
  documentId?: string;
  reading?: InvoiceReading;
};
export type OrderPlan = { id: string; reference: string; customer: string; ordered: string; unpriced: number; invoices: string[]; shortLines: number; lines: number; shortValue: string; keepOpen: string | null };

export async function planRoute(file: RouteFile): Promise<{ invoices: InvoicePlan[]; orders: OrderPlan[] }> {
  const [docs, recorded, named] = await Promise.all([
    prisma.invoiceDocument.findMany({ where: { status: { in: ["UPLOADED", "READ", "READ_FAILED"] }, isDemo: false }, orderBy: { createdAt: "desc" }, select: { id: true, extraction: true } }),
    prisma.sapInvoice.findMany({ where: { isCancelledOrReversed: false, isDemo: false, OR: file.invoices.map((i) => ({ sapDocNum: { endsWith: i.invoice } })) }, select: { sapDocNum: true, total: true, assignedOrder: { select: { id: true, reference: true, comparedAt: true } } } }),
    prisma.customerOrder.findMany({ where: { reference: { in: [...file.invoices.flatMap((i) => (i.order ? [i.order] : [])), ...file.keepOpen.map((k) => k.order)] }, isDemo: false }, select: { id: true, reference: true } }),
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
  const invoicesOf = new Map<string, string[]>();
  for (const want of file.invoices) {
    const base = { invoice: want.invoice, customer: want.customer };
    const left = (why: string, total: string | null = null) => invoices.push({ ...base, total, order: null, action: "LEFT", why });
    const done = recorded.find((r) => digits(r.sapDocNum) === want.invoice);
    if (done) {
      if (done.assignedOrder && !done.assignedOrder.comparedAt) invoicesOf.set(done.assignedOrder.id, [...(invoicesOf.get(done.assignedOrder.id) ?? []), want.invoice]);
      invoices.push({ ...base, total: done.total?.toFixed(2) ?? null, order: done.assignedOrder, action: "DONE", why: done.assignedOrder ? "already verified" : "already verified, with no order" });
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
      if (!target || !row.orders.some((o) => o.id === target.id)) { left(`order ${want.order} is not an open order of this customer`, total); continue; }
      const wrong = misfits(row.reading.lines, await openOf(target.id));
      if (wrong.length > 0) { left(`does not fit order ${want.order}: ${wrong.slice(0, 4).join("; ")}${wrong.length > 4 ? `; and ${wrong.length - 4} more` : ""}`, total); continue; }
      orderId = target.id;
      why = "every line and quantity on it was ordered";
    }
    open.set(orderId, takeOff(await openOf(orderId), row.reading.lines));
    invoicesOf.set(orderId, [...(invoicesOf.get(orderId) ?? []), want.invoice]);
    const order = await prisma.customerOrder.findUniqueOrThrow({ where: { id: orderId }, select: { id: true, reference: true } });
    invoices.push({ ...base, total, order, action: "LINK", why, documentId: doc.id, reading: row.reading });
  }

  const orders: OrderPlan[] = [];
  for (const o of await prisma.customerOrder.findMany({ where: { id: { in: [...invoicesOf.keys()] } }, orderBy: { createdAt: "asc" }, select: { id: true, reference: true, customer: { select: { name: true } }, lines: { select: { requestedQuantity: true, approvedUnitPrice: true, customerUnitPrice: true, product: { select: { sapItemCode: true } } } } } })) {
    // Preview only: what is still open per item after these invoices, spread over the lines that ordered it.
    const rest = new Map(await openOf(o.id));
    let ordered = 0, short = 0, shortLines = 0, unpriced = 0;
    for (const l of o.lines) {
      const price = l.approvedUnitPrice ?? l.customerUnitPrice;
      const code = (l.product?.sapItemCode ?? "").toUpperCase();
      const missing = Math.min(Number(rest.get(code) ?? (code ? 0 : l.requestedQuantity)), Number(l.requestedQuantity));
      if (code) rest.set(code, String(Number(rest.get(code) ?? 0) - missing));
      if (missing > 0) shortLines += 1;
      if (price === null) unpriced += 1;
      else { ordered += Number(price) * Number(l.requestedQuantity); short += Number(price) * missing; }
    }
    orders.push({ id: o.id, reference: o.reference, customer: o.customer.name, ordered: ordered.toFixed(2), unpriced, invoices: invoicesOf.get(o.id)!, shortLines, lines: o.lines.length, shortValue: short.toFixed(2), keepOpen: file.keepOpen.find((k) => k.order === o.reference)?.why ?? null });
  }
  return { invoices, orders };
}

export type StepResult = { what: string; ok: boolean; message: string };

export async function applyRoute(plan: Awaited<ReturnType<typeof planRoute>>, actor: Actor, note: string, say: (r: StepResult) => void): Promise<StepResult[]> {
  const out: StepResult[] = [];
  const add = (what: string, ok: boolean, message: string) => { const r = { what, ok, message }; out.push(r); say(r); };
  // An order is compared only if every invoice meant for it went in: otherwise its lost sales would be overstated.
  const failed = new Set<string>();
  for (const i of plan.invoices) {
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
    if (o.keepOpen) { add(what, true, `left open on To compare: ${o.keepOpen}`); continue; }
    try {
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
