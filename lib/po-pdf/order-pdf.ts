import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getStorageDriver } from "@/lib/storage";
import { buildStandardPoPdf, standardPoFileName, type StandardPoInput } from "./standard-po";
import { harareToday, sellUnit } from "@/lib/portal/ordering";
import type { PortalPrincipal } from "@/lib/portal/session";
import { PORTAL_SYSTEM_EMAIL } from "@/lib/portal/system-user";

/**
 * M56 -- the standard purchase-order PDF for an order or a portal draft (see standard-po.ts for the layout).
 *
 * Price rule: staff see every price on the order. A customer sees only the prices they wrote themselves, unless their
 * prices are switched on -- a portal order's lines can carry price-list prices filled in at submission, which a
 * customer with hidden prices must not see.
 */
export const SUPPLIER_NAME = "WILLSGROVE FARM ENTERPRISES";
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v).toString();
const dateOnly = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

type Built = { bytes: Uint8Array; fileName: string };

const ORDER_SELECT = {
  id: true, reference: true, customerPoReference: true, orderDate: true, createdAt: true, requestedDeliveryDate: true, deliveryAddress: true, currency: true, source: true, customerId: true,
  customer: { select: { name: true } },
  portalAccount: { select: { name: true } },
  portalDraft: { select: { accountId: true, lines: { select: { productId: true, customerUnitPrice: true } } } },
  lines: { orderBy: { lineNumber: "asc" as const }, select: { sapItemCodeSnapshot: true, productId: true, originalProductDescription: true, requestedQuantity: true, requestedUnitCode: true, customerUnitPrice: true, approvedUnitPrice: true, product: { select: { sapItemCode: true } } } },
} satisfies Prisma.CustomerOrderSelect;

type OrderRow = Prisma.CustomerOrderGetPayload<{ select: typeof ORDER_SELECT }>;

function footerFor(o: OrderRow): string {
  if (o.source === "CUSTOMER_PORTAL") return `Submitted in the Willsgrove customer portal${o.portalAccount ? ` by ${o.portalAccount.name}` : ""}; lines checked by the customer. Prices excl. VAT; the SAP invoice is final.`;
  return "Order recorded in Willsgrove SalesFlow. Prices excl. VAT; the SAP invoice is final.";
}

async function build(o: OrderRow, priceFor: (line: OrderRow["lines"][number]) => string | null): Promise<Built> {
  const input: StandardPoInput = {
    customerName: o.customer.name,
    supplierName: SUPPLIER_NAME,
    poNumber: o.customerPoReference ?? o.reference,
    orderDate: dateOnly(o.orderDate) ?? o.createdAt.toISOString().slice(0, 10),
    deliveryDate: dateOnly(o.requestedDeliveryDate),
    deliveryAddress: o.deliveryAddress ?? "-",
    currency: o.currency,
    orderReference: o.reference,
    footer: footerFor(o),
    lines: o.lines.map((l) => ({
      code: l.product?.sapItemCode ?? l.sapItemCodeSnapshot ?? null,
      description: l.originalProductDescription,
      quantity: D(l.requestedQuantity),
      unit: l.requestedUnitCode,
      unitPrice: priceFor(l),
    })),
  };
  return { bytes: await buildStandardPoPdf(input), fileName: standardPoFileName(input.poNumber, input.customerName) };
}

/** Staff copy: every price on the order (approved price first, else the order's unit price). */
export async function standardPoForOrder(orderId: string): Promise<Built | null> {
  const o = await prisma.customerOrder.findUnique({ where: { id: orderId }, select: ORDER_SELECT });
  if (!o) return null;
  return build(o, (l) => (l.approvedUnitPrice ?? l.customerUnitPrice) === null ? null : D((l.approvedUnitPrice ?? l.customerUnitPrice)!));
}

/** The customer's copy of one of their own orders (another customer's order is null). */
export async function standardPoForPortalOrder(p: PortalPrincipal, orderId: string): Promise<Built | null> {
  const o = await prisma.customerOrder.findFirst({ where: { id: orderId, customerId: p.customerId, isDemo: false, status: { not: "DRAFT" } }, select: ORDER_SELECT });
  if (!o) return null;
  const own = new Map((o.portalDraft?.accountId === p.accountId ? o.portalDraft.lines : []).filter((l) => l.customerUnitPrice !== null).map((l) => [l.productId, D(l.customerUnitPrice!)]));
  return build(o, (l) => {
    if (p.pricesVisible) return (l.approvedUnitPrice ?? l.customerUnitPrice) === null ? null : D((l.approvedUnitPrice ?? l.customerUnitPrice)!);
    return l.productId ? (own.get(l.productId) ?? null) : null;
  });
}

/** A preview of a draft before it is submitted: what the order will look like. The customer's own prices only. */
export async function standardPoForDraft(p: PortalPrincipal, draftId: string): Promise<Built | null> {
  const d = await prisma.portalDraft.findFirst({
    where: { id: draftId, accountId: p.accountId, submittedAt: null },
    select: { customerPoReference: true, requestedDeliveryDate: true, deliveryAddress: true, lines: { orderBy: { position: "asc" }, select: { quantity: true, unitCode: true, customerDescription: true, customerUnitPrice: true, product: { select: { sapItemCode: true, itemName: true, unitOfMeasure: true, category: true } } } } },
  });
  if (!d) return null;
  const input: StandardPoInput = {
    customerName: p.customerName,
    supplierName: SUPPLIER_NAME,
    poNumber: d.customerPoReference ?? "(PO number not entered)",
    orderDate: harareToday(),
    deliveryDate: dateOnly(d.requestedDeliveryDate),
    deliveryAddress: d.deliveryAddress ?? "(delivery address not entered)",
    currency: "USD",
    orderReference: null,
    footer: "Preview from the Willsgrove customer portal -- not yet submitted. Prices excl. VAT; the SAP invoice is final.",
    lines: d.lines.map((l) => ({ code: l.product.sapItemCode, description: l.customerDescription ?? l.product.itemName, quantity: D(l.quantity), unit: l.unitCode ?? sellUnit(l.product), unitPrice: l.customerUnitPrice === null ? null : D(l.customerUnitPrice) })),
  };
  return { bytes: await buildStandardPoPdf(input), fileName: standardPoFileName(input.poNumber, input.customerName).replace("(standard)", "(preview)") };
}

/**
 * Keeps the staff copy of a newly submitted portal order with the order, as a document beside the customer's own file.
 * Best effort AFTER the order exists: a storage failure never loses the order (staff can still download the PDF from
 * the order page, which builds it on demand).
 */
export async function attachStandardPo(orderId: string): Promise<void> {
  // Once per order: a repeated submission (double click, retry) returns the same order and must not attach twice.
  const already = await prisma.orderDocument.count({ where: { orderId, sourceChannel: "CUSTOMER_PORTAL", originalFileName: { endsWith: "(standard).pdf" } } });
  if (already) return;
  const built = await standardPoForOrder(orderId);
  if (!built) return;
  const uploader = await prisma.user.findUnique({ where: { email: PORTAL_SYSTEM_EMAIL }, select: { id: true } });
  if (!uploader) return;
  const storage = getStorageDriver();
  const stored = await storage.put(Buffer.from(built.bytes));
  try {
    await prisma.orderDocument.create({
      data: { orderId, uploadedById: uploader.id, documentType: "CUSTOMER_PO", originalFileName: built.fileName, storageKey: stored.storageKey, mimeType: "application/pdf", fileSize: BigInt(stored.fileSize), checksum: stored.checksum, sourceChannel: "CUSTOMER_PORTAL", status: "CONFIRMED" },
    });
  } catch (error) {
    await storage.delete(stored.storageKey).catch(() => {});
    throw error;
  }
}

/** Response helper: a PDF download, private and never sniffed. */
export function pdfResponse(built: Built): Response {
  const ascii = built.fileName.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
  return new Response(Buffer.from(built.bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(built.fileName)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
