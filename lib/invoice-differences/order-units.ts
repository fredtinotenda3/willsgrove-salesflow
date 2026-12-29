import { Prisma } from "@prisma/client";
import { describe, unitKind } from "@/lib/pricing/price-book-core";
import { unitForComparison } from "@/lib/sap-catalogue/core";

/**
 * Milestone 77 -- an invoice line's quantity in the unit its order line uses. Pure.
 *
 * TM orders apples per kg and SAP invoices them by the box: "1 BOX Apples Fuji Mk4 18Kg Box" at 36.00 is the 18 KG at
 * 2.00 that was ordered. Read as 1, it leaves 17 kg "not supplied" that were. The invoice itself is never changed:
 * every sum that compares it with an order goes through here.
 */
export type InvoicedQuantity = { quantity: Prisma.Decimal.Value; unit: string | null; description: string | null };

const up = (u: string | null | undefined) => (u ?? "").trim().toUpperCase();

/** Kilograms in one box or crate, from SAP's name ("Mk4 18Kg Box"); null for a case of packs or when no weight is given. */
export function kgPerBox(description: string | null): Prisma.Decimal | null {
  const a = describe(description ?? "");
  if ((a.form !== "BOX" && a.form !== "CRATE") || a.multipack !== null || !a.size?.endsWith("G")) return null;
  const grams = new Prisma.Decimal(a.size.slice(0, -1));
  return grams.greaterThan(0) ? grams.dividedBy(1000) : null;
}

/** How many of the order's units one invoiced unit is: 18 for an 18 kg box ordered per kg, otherwise 1. */
export function orderUnitsPerInvoiced(line: Pick<InvoicedQuantity, "unit" | "description">, orderUnit: string | null): Prisma.Decimal {
  const box = up(orderUnit) === "KG" && ["BOX", "CRATE", "EA"].includes(up(line.unit)) ? kgPerBox(line.description) : null;
  return box ?? new Prisma.Decimal(1);
}

export function inOrderUnits(line: InvoicedQuantity, orderUnit: string | null): { quantity: Prisma.Decimal; unit: string | null } {
  const quantity = new Prisma.Decimal(line.quantity);
  if (line.unit === null || up(line.unit) === "" || up(orderUnit) === "" || up(line.unit) === up(orderUnit)) return { quantity, unit: line.unit };
  const per = orderUnitsPerInvoiced(line, orderUnit);
  if (!per.equals(1)) return { quantity: quantity.times(per), unit: orderUnit };
  // One pack of the same product, whatever SAP and the customer call the pack (NET, PKT, PNT, EA).
  if (unitKind(line.unit) === "PACK" && unitKind(orderUnit) === "PACK") return { quantity, unit: orderUnit };
  return { quantity, unit: unitForComparison(line.description, line.unit, orderUnit) };
}
