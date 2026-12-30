import { z } from "zod";
import { Prisma } from "@prisma/client";
import { scaled, unscaled } from "@/lib/invoice-differences/core";
import { inOrderUnits } from "@/lib/invoice-differences/order-units";
import { pairByMeaning, wrongProducts } from "@/lib/invoice-reconciliation/pair-by-meaning";
import { coreWords, fitsProduct, type OrderIndex } from "@/lib/matching/order-match";

/**
 * Milestone 75 -- finishing a route's print run of SAP invoices in one go: which invoice belongs to which order. Pure.
 * An order is chosen only when the printed PO names it, or when the file links it AND everything on the invoice was
 * ordered on it. Anything else is left for a person.
 */
export const routeFileSchema = z
  .object({
    invoices: z
      .array(
        z
          .object({
            invoice: z.string().regex(/^\d{4,9}$/, "Invoice numbers are digits only."),
            customer: z.string().trim().min(1),
            /** The order, where the PO printed on the invoice does not name it. Checked line by line before use. */
            order: z.string().trim().min(1).optional(),
            /** M77: it was linked to an order it does not belong to; why. It is taken off that order. */
            unlink: z.string().trim().min(10).optional(),
          })
          .strict()
          .refine((i) => !(i.order && i.unlink), "Give an order or a reason to unlink, not both."),
      )
      .min(1),
    /** Orders whose comparison must stay open, and why (for example another invoice still to come). */
    keepOpen: z.array(z.object({ order: z.string().trim().min(1), why: z.string().trim().min(3) }).strict()).default([]),
  })
  .strict()
  .superRefine((v, ctx) => {
    const n = v.invoices.map((i) => i.invoice);
    for (const d of new Set(n.filter((x, i) => n.indexOf(x) !== i))) ctx.addIssue({ code: "custom", message: `Invoice ${d} is listed twice.` });
  });
export type RouteFile = z.infer<typeof routeFileSchema>;

export type InvoiceQty = { itemCode: string | null; description: string | null; quantity: string | null };
const key = (code: string | null) => (code ?? "").trim().toUpperCase();

/** What stops an invoice from being taken as this order's: an item it never ordered, or more than is still open. */
export function misfits(lines: readonly InvoiceQty[], openByItem: ReadonlyMap<string, string>): string[] {
  const wanted = new Map<string, { qty: bigint; name: string }>();
  for (const l of lines) {
    const k = key(l.itemCode);
    wanted.set(k, { qty: (wanted.get(k)?.qty ?? BigInt(0)) + scaled(l.quantity), name: l.description ?? l.itemCode ?? "a line" });
  }
  const out: string[] = [];
  for (const [k, w] of wanted) {
    const open = openByItem.get(k);
    if (k === "" || open === undefined) out.push(`${w.name} was not ordered`);
    else if (w.qty > scaled(open)) out.push(`${w.name}: invoiced ${unscaled(w.qty)}, still open ${open}`);
  }
  return out;
}

/** The open quantities after an invoice is taken off them (never below zero). */
export function takeOff(openByItem: ReadonlyMap<string, string>, lines: readonly InvoiceQty[]): Map<string, string> {
  const out = new Map(openByItem);
  for (const l of lines) {
    const k = key(l.itemCode);
    const open = out.get(k);
    if (open === undefined) continue;
    const left = scaled(open) - scaled(l.quantity);
    out.set(k, unscaled(left > BigInt(0) ? left : BigInt(0)));
  }
  return out;
}

export function openByItem(lines: readonly { itemCode: string | null; open: string }[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const l of lines) if (key(l.itemCode)) out.set(key(l.itemCode), unscaled(scaled(out.get(key(l.itemCode)) ?? "0") + scaled(l.open)));
  return out;
}

export type PreviewOrderLine = { id: string; /** Its number on the order, to say which line is meant. */ lineNumber?: number; code: string | null; productName: string | null; wording: string; unit: string | null; ordered: string; price: string | null };
export type PreviewInvoiceLine = { id: string; invoice: string; code: string | null; description: string | null; unit: string | null; quantity: string; price?: string | null; /** Linked already, and staying so. */ orderLineId: string | null };
export type OrderPreview = { ordered: string; short: string; shortLines: number; unpriced: number; paired: string[]; /** M84: order lines that will take the invoice's product. */ corrected: string[]; extras: string[]; over: string[] };

/** M78: the order lines an unmatched invoice line may really be, so nobody settles as "not ordered" what was ordered. */
function closest(index: OrderIndex, i: PreviewInvoiceLine, lines: readonly PreviewOrderLine[], open: ReadonlyMap<string, Prisma.Decimal>): string {
  if (!i.description) return "";
  const words = new Set(coreWords(index, i.description));
  const near = lines
    .map((l) => {
      const mine = [l.wording, l.productName ?? ""].map((t) => coreWords(index, t));
      const shared = Math.max(...mine.map((m) => (m.length === 0 ? 0 : m.filter((w) => words.has(w)).length / Math.max(m.length, words.size))));
      const same = [l.wording, l.productName].some((t) => t !== null && fitsProduct(index, t, null, { name: i.description!, unit: i.unit }));
      return { l, score: same ? 2 : shared };
    })
    .filter((x) => x.score > 0.5)
    .sort((a, b) => b.score - a.score || (a.l.lineNumber ?? 0) - (b.l.lineNumber ?? 0))
    .slice(0, 3);
  if (near.length === 0) return "; nothing like it on the order";
  return `; closest on the order: ${near.map(({ l }) => `line ${l.lineNumber ?? "?"} "${l.wording}", ${Number(l.ordered)} ${l.unit ?? ""}${l.code ? ` of ${l.code} ${l.productName}` : ""}${open.get(l.id)!.greaterThan(0) ? "" : ", already invoiced"}`).join(" | ")}`;
}

/** M77: what the comparison will say once these invoices are on the order, worked out the way the matcher does it. */
export function previewOrder(index: OrderIndex, lines: readonly PreviewOrderLine[], invoiceLines: readonly PreviewInvoiceLine[], samePoNumber = false): OrderPreview {
  const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
  const open = new Map(lines.map((l) => [l.id, D(l.ordered)]));
  const unitOf = new Map(lines.map((l) => [l.id, l.unit]));
  const take = (orderLineId: string, i: PreviewInvoiceLine) => open.set(orderLineId, open.get(orderLineId)!.minus(inOrderUnits(i, unitOf.get(orderLineId) ?? null).quantity));
  for (const i of invoiceLines) if (i.orderLineId && open.has(i.orderLineId)) take(i.orderLineId, i);
  const left: PreviewInvoiceLine[] = [];
  for (const i of invoiceLines) {
    if (i.orderLineId && open.has(i.orderLineId)) continue;
    const same = lines.filter((l) => key(i.code) !== "" && key(l.code) === key(i.code) && open.get(l.id)!.greaterThan(0));
    if (same.length === 1) take(same[0]!.id, i);
    else left.push(i);
  }
  const pairs = pairByMeaning(index, left.map((i) => ({ id: i.id, description: i.description, unit: i.unit, quantity: D(i.quantity) })), lines.map((l) => ({ orderLineId: l.id, productName: l.productName, wording: l.wording, unit: l.unit, open: open.get(l.id)! })));
  const byId = new Map(left.map((i) => [i.id, i]));
  const wordingOf = new Map(lines.map((l) => [l.id, l.wording]));
  const paired = pairs.map((p) => {
    const i = byId.get(p.invoiceLineId)!;
    byId.delete(p.invoiceLineId);
    open.set(p.orderLineId, open.get(p.orderLineId)!.minus(p.quantity));
    return `${i.invoice}: ${Number(i.quantity)} ${i.unit ?? ""} ${i.description} = ${p.quantity} ${unitOf.get(p.orderLineId) ?? ""} of "${wordingOf.get(p.orderLineId)}"`;
  });
  const corrected: string[] = [];
  if (samePoNumber) {
    for (const p of wrongProducts(index, [...byId.values()].map((i) => ({ id: i.id, description: i.description, unit: i.unit, quantity: D(i.quantity), price: i.price ? D(i.price) : null })), lines.map((l) => ({ orderLineId: l.id, wording: l.wording, ordered: D(l.ordered), open: open.get(l.id)!, price: l.price === null ? null : D(l.price) })))) {
      const i = byId.get(p.invoiceLineId)!;
      byId.delete(p.invoiceLineId);
      open.set(p.orderLineId, D(0));
      corrected.push(`"${wordingOf.get(p.orderLineId)}" becomes ${i.code} ${i.description}, ${Number(i.quantity)} ${i.unit ?? ""} (${i.invoice})`);
    }
  }
  let ordered = D(0), short = D(0), shortLines = 0, unpriced = 0;
  const over: string[] = [];
  for (const l of lines) {
    const rest = open.get(l.id)!;
    if (rest.greaterThan(0)) shortLines += 1;
    if (rest.lessThan(0)) over.push(`${l.wording}: ${rest.negated()} ${l.unit ?? ""} more than ordered`);
    if (l.price === null) { unpriced += 1; continue; }
    ordered = ordered.plus(D(l.price).times(l.ordered));
    if (rest.greaterThan(0)) short = short.plus(D(l.price).times(rest));
  }
  return { ordered: ordered.toFixed(2), short: short.toFixed(2), shortLines, unpriced, paired, corrected, extras: [...byId.values()].map((i) => `${i.description ?? i.code ?? "a line"} (${Number(i.quantity)} ${i.unit ?? ""}, ${i.invoice})${closest(index, i, lines, open)}`), over };
}
