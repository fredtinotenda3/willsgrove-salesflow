import { Prisma } from "@prisma/client";
import { orderUnitsPerInvoiced, inOrderUnits } from "@/lib/invoice-differences/order-units";
import { fitsProduct, type OrderIndex } from "@/lib/matching/order-match";

/**
 * Milestone 77 -- the second look at an invoice whose order is known: lines whose SAP code is not on the order, but
 * which are the item an order line asked for. SAP keeps one item under several codes ("Fine Beans Lse-Kg" and "Fine
 * Beans Per Kg") and invoices per-kg fruit by the box. Pure.
 *
 * Only within the one order the invoice names or a person chose, only onto a line that still has quantity open, and
 * only when exactly one line fits. First by the product on the order line, then by the customer's own words.
 */
export type OpenOrderLine = { orderLineId: string; productName: string | null; wording: string; unit: string | null; open: Prisma.Decimal };
export type LooseInvoiceLine = { id: string; description: string | null; unit: string | null; quantity: Prisma.Decimal };
export type Pair = { invoiceLineId: string; orderLineId: string; quantity: Prisma.Decimal; note: string };

export function pairByMeaning(index: OrderIndex, invoiceLines: readonly LooseInvoiceLine[], orderLines: readonly OpenOrderLine[]): Pair[] {
  const open = new Map(orderLines.map((l) => [l.orderLineId, l.open]));
  const pairs: Pair[] = [];
  const done = new Set<string>();
  for (const by of ["productName", "wording"] as const) {
    for (const i of invoiceLines) {
      if (done.has(i.id) || !i.description) continue;
      const fits = orderLines.filter((o) => {
        const text = o[by];
        if (!text || !open.get(o.orderLineId)!.greaterThan(0)) return false;
        // In a unit that cannot be counted against the order's, a link would only hide the question.
        const counted = inOrderUnits({ quantity: i.quantity, unit: i.unit, description: i.description }, o.unit).unit;
        if (counted && o.unit && counted.trim().toUpperCase() !== o.unit.trim().toUpperCase()) return false;
        return fitsProduct(index, text, o.unit, { name: i.description!, unit: i.unit }, !orderUnitsPerInvoiced(i, o.unit).equals(1));
      });
      if (fits.length !== 1) continue;
      const line = fits[0]!;
      const { quantity } = inOrderUnits({ quantity: i.quantity, unit: i.unit, description: i.description }, line.unit);
      const box = orderUnitsPerInvoiced(i, line.unit);
      open.set(line.orderLineId, open.get(line.orderLineId)!.minus(quantity));
      done.add(i.id);
      pairs.push({ invoiceLineId: i.id, orderLineId: line.orderLineId, quantity, note: `Same item under another SAP code${box.equals(1) ? "" : `; ${i.quantity} box of ${box} kg = ${quantity} KG`}.` });
    }
  }
  return pairs;
}
