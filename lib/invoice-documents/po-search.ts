import "server-only";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { COMPARABLE_STATUSES } from "@/lib/invoice-first/core";
import { matchesPo, poDigits, poKey, samePo } from "@/lib/invoice-documents/reference";

/**
 * Milestone 82 -- the PO number ties an order to its SAP invoice. One rule for "the same PO" (lib/invoice-documents/
 * reference.ts) and one search, used when an invoice is uploaded, when an order arrives or is corrected after its
 * invoice, and by "Link by PO number" (lib/invoice-reconciliation/po-link.ts). A link is made only when exactly one open order of that customer has the PO.
 */
type Db = PrismaTransactionClient | typeof prisma;
type Found = { id: string; reference: string };

export type PoSearch =
  | { kind: "no-number"; printed: string | null }
  | { kind: "one"; po: string; order: Found }
  | { kind: "many"; po: string; orders: Found[] }
  /** This customer's order has the PO, but an invoice can no longer (or not yet) be linked to it. */
  | { kind: "closed"; po: string; order: Found; why: string }
  | { kind: "elsewhere"; po: string; order: Found; customer: string }
  | { kind: "none"; po: string };

export async function findOrderByPo(db: Db, customerId: string, printed: string | null): Promise<PoSearch> {
  const po = poKey(printed);
  if (po === null) return { kind: "no-number", printed: printed?.trim() || null };
  const digits = poDigits(po);
  const select = { id: true, reference: true, customerPoReference: true, status: true, comparedAt: true, source: true, customer: { select: { name: true, sapCustomerCode: true } } } as const;
  const live = { isDemo: false, status: { notIn: ["DRAFT", "CANCELLED", "REJECTED"] as ("DRAFT" | "CANCELLED" | "REJECTED")[] }, customerPoReference: { contains: digits } };
  const all = (await db.customerOrder.findMany({ where: { ...live, customerId }, orderBy: { createdAt: "desc" }, select })).filter((o) => matchesPo(o.customerPoReference, printed));
  // M85: an order copied from an invoice only stands in until the customer's own order is here.
  const real = all.filter((o) => o.source !== "SAP_INVOICE");
  const near = real.length > 0 ? real : all;
  // The very same PO first; "115819 ADDITION" answers for 115819 only when no order has 115819 itself.
  const exact = near.filter((o) => samePo(o.customerPoReference, po));
  const mine = exact.length > 0 ? exact : near;
  const isOpen = (o: (typeof all)[number]) => o.comparedAt === null && (COMPARABLE_STATUSES as readonly string[]).includes(o.status);
  // M85: the PO itself is compared and an addition to it is waiting: the next invoice is the addition's.
  const open = mine.some(isOpen) ? mine.filter(isOpen) : near.filter(isOpen);
  if (open.length === 1) return { kind: "one", po, order: open[0]! };
  if (open.length > 1) return { kind: "many", po, orders: open };
  if (mine.length > 0) return { kind: "closed", po, order: mine[0]!, why: mine[0]!.status === "AWAITING_ACCEPTANCE" ? "it is waiting to be accepted" : "it was already compared with its invoice" };
  // Short numbers repeat between shops, so only a longer one says the order may be under the wrong customer.
  if (digits.length >= 4) {
    const other = (await db.customerOrder.findMany({ where: { ...live, customerId: { not: customerId }, comparedAt: null, source: { not: "SAP_INVOICE" } }, orderBy: { createdAt: "desc" }, take: 20, select })).find((o) => samePo(o.customerPoReference, po));
    if (other) return { kind: "elsewhere", po, order: other, customer: `${other.customer.name} (${other.customer.sapCustomerCode ?? "no SAP code"})` };
  }
  return { kind: "none", po };
}

/** One sentence for the person looking at the invoice; null when the order was found. */
export function poNotice(r: PoSearch): string | null {
  switch (r.kind) {
    case "one":
      return null;
    case "no-number":
      return r.printed ? `The invoice says "${r.printed}", which is not a PO number.` : "No PO number is printed on this invoice.";
    case "many":
      return `PO ${r.po} is on ${r.orders.length} orders of this customer: ${r.orders.map((o) => o.reference).join(", ")}.`;
    case "closed":
      return `PO ${r.po} is on ${r.order.reference}, but ${r.why}.`;
    case "elsewhere":
      return `PO ${r.po} is on ${r.order.reference} of another customer, ${r.customer}. If it is the same shop, use Change customer on that order.`;
    case "none":
      return `No order has PO ${r.po}. Enter the order, or correct its PO number.`;
  }
}

/** Why a PO cannot be used for this customer, or null. Holds a lock so two people cannot save the same PO at once. */
export async function poTaken(tx: PrismaTransactionClient, customerId: string, printed: string | null | undefined, exceptOrderId?: string): Promise<{ po: string; reference: string; copied: boolean } | null> {
  const po = poKey(printed);
  if (po === null) return null;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`po:${customerId}:${po}`}))`;
  const rows = await tx.customerOrder.findMany({
    where: { customerId, isDemo: false, status: { notIn: ["CANCELLED", "REJECTED"] }, customerPoReference: { contains: poDigits(po) }, ...(exceptOrderId ? { id: { not: exceptOrderId } } : {}) },
    select: { reference: true, customerPoReference: true, source: true, _count: { select: { dispatchRecords: { where: { status: { not: "CANCELLED" } } } } } },
  });
  // M85: a copy made from the invoice gives way to the customer's order, until its goods are on a trip.
  const hit = rows.find((o) => samePo(o.customerPoReference, po) && !(o.source === "SAP_INVOICE" && o._count.dispatchRecords === 0));
  return hit ? { po, reference: hit.reference, copied: hit.source === "SAP_INVOICE" } : null;
}

export const poTakenMessage = (t: { po: string; reference: string; copied?: boolean }) =>
  t.copied ? `PO ${t.po} is on ${t.reference}, which was created from its SAP invoice, and its goods are already on a trip or delivered. It can no longer be replaced.` :
  `PO ${t.po} is already on ${t.reference} for this customer. Open that order to correct it or add items, or check the PO number.`;
