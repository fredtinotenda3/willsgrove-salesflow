import "server-only";
import { prisma } from "@/lib/prisma";
import { claimStatusForCustomer } from "@/lib/portal/receiving-core";
import { portalDate, portalMoney, portalQuantity } from "@/lib/portal/format";
import { getOrder, searchCatalogue, type OrderDetail } from "@/lib/portal/ordering";
import type { PortalPrincipal } from "@/lib/portal/session";
import { prepareQuotation } from "./quote";
import { productStems, type Understanding } from "./understand-core";

/**
 * Milestone 70 -- the answer, written from this customer's own records.
 *
 * It reads through the portal's own functions with the customer's principal, so another customer's order cannot be
 * found and a price is shown only when prices are switched on. What the records do not hold (stock, a delivery hour,
 * a price that is not set) is said to be unknown and passed to a person: it is never estimated.
 */
export type Answer = { text: string; /** Why a person must look; null = answered in full. */ needsPerson: string | null; orderId: string | null; quotationId: string | null };

const HANDOVER = "I have passed this to the Willsgrove team. They will answer you here.";
const HANDOVER_REPLY = "Our team is checking this and will come back to you.";
const MAX_ORDERS = 3;

export async function answer(scope: PortalPrincipal, asked: Understanding, opts: { actorId: string; portal: boolean; customerContactId?: string | null }): Promise<Answer> {
  const handover = opts.portal ? HANDOVER : HANDOVER_REPLY;
  const pass = (why: string, before = ""): Answer => ({ text: before ? `${before}\n\n${handover}` : handover, needsPerson: why, orderId: null, quotationId: null });
  const done = (text: string, orderId: string | null = null): Answer => ({ text, needsPerson: null, orderId, quotationId: null });

  switch (asked.intent) {
    case "THANKS":
      return done(opts.portal ? "You are welcome. You can ask me where an order is, about an invoice or a claim, for a price, or for a quotation." : "You are welcome.");
    case "HOW_TO_ORDER":
      return done("On your home page press \"Start a new order\" and add the products, or upload your purchase order as a PDF, photo, Excel or CSV file. You check every line before you submit it.");
    case "PERSON":
      return pass("The customer asked for a person.");
    case "AVAILABILITY":
      return pass("The customer asks whether products are in stock; SalesFlow does not hold stock.", "I cannot see today's stock, so I will not guess.");
    case "ORDER_STATUS":
    case "INVOICE": {
      const orders = await findOrders(scope, asked.references);
      if (asked.references.length > 0 && orders.length === 0) return pass(`No order or invoice of this customer matches ${asked.references.join(", ")}.`, `I cannot find ${asked.references.join(", ")} on your account.`);
      if (orders.length === 0) return done(asked.intent === "INVOICE" ? "There is no invoice on an open order of yours at the moment." : "You have no open order at the moment.");
      const intro = asked.references.length === 0 ? `Your ${orders.length === 1 ? "open order" : `latest ${orders.length} open orders`}:\n` : "";
      return done(intro + orders.map((o) => (asked.intent === "INVOICE" ? invoiceText(scope, o) : orderText(o))).join("\n\n"), orders.length === 1 ? orders[0]!.id : null);
    }
    case "CLAIM": {
      const claims = await prisma.invoiceClaim.findMany({ where: { customerId: scope.customerId, isDemo: false, order: { isDemo: false } }, orderBy: { createdAt: "desc" }, take: 5, select: { claimReference: true, status: true, claimDate: true, orderId: true, order: { select: { reference: true, customerPoReference: true } } } });
      const list = claims.map((c) => `${c.claimReference} (${nameOf(c.order?.reference ?? "", c.order?.customerPoReference ?? null)}, ${portalDate(c.claimDate.toISOString().slice(0, 10))}): ${claimStatusForCustomer(c.status).label.toLowerCase()}`);
      const how = opts.portal ? "To make a new claim, open the order and press \"Claim on this invoice\": it goes straight onto the invoice line, with your photos." : "";
      // A complaint may be about something no claim says yet, so a person always sees it.
      return pass("The customer writes about a claim or a problem with goods or a price.", [list.length > 0 ? `Your latest claims:\n${list.join("\n")}` : "I see no claim on your account.", how].filter(Boolean).join("\n\n"));
    }
    case "PRICE": {
      if (asked.items.length === 0) return done("Which product do you want the price of? Write its name, for example \"price of butternut\".");
      if (!scope.pricesVisible) return pass(`Asks the price of ${asked.items.map((i) => i.description).join(", ")}; prices are not switched on for this customer.`, "Prices are not shown online for your account.");
      const blocks: string[] = [];
      const unknown: string[] = [];
      for (const i of asked.items.slice(0, 8)) {
        // Every word asked for must be in the product's name: the catalogue search also offers near matches, and the
        // price of another product is a wrong answer.
        const stems = productStems(i.description);
        const { items, currency } = stems.length > 0 ? await searchCatalogue(scope, stems.join(" ")) : { items: [], currency: null };
        const exact = items.filter((x) => stems.every((s) => x.name.toLowerCase().includes(s)));
        const priced = exact.filter((x) => x.price !== null).slice(0, 6);
        if (priced.length === 0) unknown.push(i.description);
        else blocks.push(priced.map((x) => `${x.name}: ${portalMoney(x.price, currency, 4)}${x.unit ? ` per ${x.unit}` : ""}`).join("\n"));
      }
      const text = blocks.length > 0 ? `Your prices today, before VAT:\n${blocks.join("\n")}` : "";
      return unknown.length > 0 ? pass(`No approved price found for: ${unknown.join(", ")}.`, [text, `I have no price for ${unknown.join(", ")}.`].filter(Boolean).join("\n\n")) : done(text);
    }
    case "QUOTE": {
      if (asked.items.length === 0) return done("Tell me the products and quantities, one per line. For example:\n20 kg tomatoes\n10 kg butternut");
      const q = await prepareQuotation({ customerId: scope.customerId, customerContactId: opts.customerContactId, pricesVisible: scope.pricesVisible, items: asked.items, actorId: opts.actorId, portal: opts.portal });
      const quoted = q.quoted.map((l) => `${portalQuantity(l.quantity)} ${l.unit} ${l.name}`.replace(/\s+/g, " ")).join("\n");
      const open = q.toCheck.map((t) => `"${t.text}": ${t.why}`).join("\n");
      if (!q.quotationId) return pass(`A quotation is asked for, but no line could be priced: ${open}`.slice(0, 480), `These lines need checking first:\n${open}`);
      if (q.issued) return { text: `Your quotation ${q.number} is ready:\n${quoted}\n\nOpen it to see the prices, and accept or decline it there.`, needsPerson: null, orderId: null, quotationId: q.quotationId };
      return { text: [`Quotation ${q.number} is prepared for:\n${quoted}`, open ? `Still to be checked:\n${open}` : "", opts.portal ? "Willsgrove checks it before you receive it. You will see it here and under Quotations." : "We will check it and send it to you."].filter(Boolean).join("\n\n"), needsPerson: `Check and issue quotation ${q.number}.${q.toCheck.length > 0 ? ` ${q.toCheck.length} line(s) are not on it yet.` : ""}`, orderId: null, quotationId: q.quotationId };
    }
    default:
      return pass("The assistant did not understand the message.");
  }
}

const nameOf = (reference: string, po: string | null) => (po ? `your PO ${po}` : `order ${reference}`);

/** By our number, the customer's PO, or an invoice number; with none given, the latest orders not delivered yet. */
async function findOrders(scope: PortalPrincipal, references: string[]): Promise<OrderDetail[]> {
  const mine = { customerId: scope.customerId, isDemo: false, status: { not: "DRAFT" as const } };
  const rows = await prisma.customerOrder.findMany({
    where: references.length > 0
      ? { ...mine, OR: references.flatMap((r) => [{ reference: { equals: r, mode: "insensitive" as const } }, // "PO4500123" is kept on some orders with the letters and on others without.
          ...[r, `PO${r}`, `PO ${r}`, `PO-${r}`].map((v) => ({ customerPoReference: { equals: v, mode: "insensitive" as const } })), { lines: { some: { matchedSapInvoiceLines: { some: { sapInvoice: { sapDocNum: { equals: r, mode: "insensitive" as const }, isCancelledOrReversed: false } } } } } }]) }
      : { ...mine, status: { notIn: ["DRAFT", "CANCELLED", "REJECTED"] }, dispatchRecords: { none: { status: "DELIVERED" } } },
    orderBy: { createdAt: "desc" },
    take: MAX_ORDERS,
    select: { id: true },
  });
  return (await Promise.all(rows.map((r) => getOrder(scope, r.id)))).filter((o): o is OrderDetail => o !== null);
}

function orderText(o: OrderDetail): string {
  const last = o.tracking.steps.filter((s) => s.done).at(-1);
  const at = last?.at ? ` (${portalDate(last.at)})` : "";
  const head = `${o.customerPoReference ? `Your PO ${o.customerPoReference}, order` : "Order"} ${o.reference}: ${o.tracking.current.toLowerCase()}${o.tracking.stopped ? "" : at}.`;
  const delivered = o.tracking.steps.some((s) => s.key === "DELIVERED" && s.done);
  const wanted = !delivered && !o.tracking.stopped && o.requestedDeliveryDate ? ` You asked for delivery on ${portalDate(o.requestedDeliveryDate)}.` : "";
  const why = o.rejectionReason ? ` Reason: ${o.rejectionReason}` : "";
  return `${head}${why}${wanted}`;
}

function invoiceText(scope: PortalPrincipal, o: OrderDetail): string {
  const name = o.customerPoReference ? `Your PO ${o.customerPoReference}` : `Order ${o.reference}`;
  if (o.invoices.length === 0) return `${name}: not invoiced yet.`;
  return `${name}: ${o.invoices.map((i) => `invoice ${i.number}${i.date ? ` of ${portalDate(i.date)}` : ""}${scope.pricesVisible && i.net !== null ? `, ${portalMoney(i.net, i.currency)} before VAT` : ""}`).join("; ")}.`;
}
