import { z } from "zod";
import { scaled, unscaled } from "@/lib/invoice-differences/core";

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
          })
          .strict(),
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
