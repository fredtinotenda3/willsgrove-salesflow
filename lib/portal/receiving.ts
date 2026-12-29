import "server-only";
import { inOrderUnits, orderUnitsPerInvoiced } from "@/lib/invoice-differences/order-units";
import { Prisma } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { recordDelivery } from "@/lib/fulfilment/delivery";
import { createInvoiceClaimCore } from "@/lib/invoice-claims/create-claim";
import { MAX_CLAIM_ATTACHMENT_BYTES, uploadClaimAttachment } from "@/lib/invoice-claims/attachments";
import { mapRejectionReasonToCategory, deriveClaimHeaderCategory } from "@/lib/invoice-claims/delivery-claim-core";
import { sniffContentType } from "@/lib/storage/content-sniff";
import { buildInsight, type InsightRow, type Summary } from "@/lib/insights/core";
import { closeTripAfterCustomerConfirmation, type TripCloseResult } from "@/lib/trips/auto-close";
import { harareToday, portalSystemUserId } from "./ordering";
import { portalRateLimit } from "./rate-limit";
import { claimStatusForCustomer, DECIDED_CLAIM_STATUSES, lineProblem, type ConfirmDeliveryInput, type RaiseClaimInput } from "./receiving-core";
import type { PortalPrincipal } from "./session";

/**
 * Milestone 68 -- the customer confirms a delivery and claims on the invoice, in the portal.
 *
 * Nothing here is a second delivery or claims system. Confirming goes through recordDelivery(), the same function the
 * staff dispatch page uses, so rejected quantities become the same claim, returned goods and lost-sale figures. Price
 * claims, and anything found after the delivery, go through createInvoiceClaimCore() against the exact invoice line.
 *
 * Rules:
 *   - every read and write is limited to the login's own customer; anything else is "not found";
 *   - a confirmation says what arrived. It is not a payment and does not approve a claim: a claim stays OPEN until
 *     staff decide it, and no credit note exists until one is recorded;
 *   - a price claim never changes a quantity;
 *   - a repeated submission returns the first result.
 */

type Fail = { ok: false; status: number; message: string };
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const ZERO = D(0);
const notFound: Fail = { ok: false, status: 404, message: "Order not found." };
const MAX_PHOTOS = 20;
const CLAIM_LIMIT = { perAccount: 60, windowMs: 60 * 60 * 1000 };

/** Carries a refusal out of a transaction, so that everything in it is undone. */
class Refused extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

const ownOrder = (p: PortalPrincipal, orderId: string): Prisma.CustomerOrderWhereInput => ({ id: orderId, customerId: p.customerId, isDemo: false, status: { notIn: ["DRAFT", "AWAITING_ACCEPTANCE", "REJECTED"] } });
const LIVE_INVOICE = { isCancelledOrReversed: false, source: { not: "SALESFLOW_RECORD" as const } } satisfies Prisma.SapInvoiceWhereInput;

const INVOICE_LINE = {
  id: true, sapInvoiceId: true, quantityInvoiced: true, unitOfMeasure: true, unitPrice: true, netAmount: true, lineTotal: true, sapItemDescription: true, matchedOrderLineId: true, matchedOrderLine: { select: { requestedUnitCode: true } },
  sapInvoice: { select: { sapDocNum: true, invoiceDate: true, currencyCode: true } },
} satisfies Prisma.SapInvoiceLineSelect;
type InvoiceLineRow = Prisma.SapInvoiceLineGetPayload<{ select: typeof INVOICE_LINE }>;

/** The price actually charged per unit, before VAT: the line's net value over its quantity, else the printed unit price. */
function chargedPrice(l: Pick<InvoiceLineRow, "quantityInvoiced" | "unitPrice" | "netAmount" | "lineTotal">): Prisma.Decimal | null {
  const net = l.netAmount ?? l.lineTotal;
  if (net !== null && !l.quantityInvoiced.isZero()) return net.dividedBy(l.quantityInvoiced).toDecimalPlaces(4);
  return l.unitPrice;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export type ReceiptLine = {
  /** Dispatch line id while confirming, invoice line id when claiming afterwards. */
  key: string;
  name: string;
  unit: string;
  quantity: string;
  /** The most that can still be claimed. */
  max: string;
  invoiceNumber: string | null;
  /** Null when prices are switched off for this customer, or the invoice line has none. */
  price: string | null;
  /** A price claim needs an invoice line to point at. */
  canClaimPrice: boolean;
};
export type OwnClaim = {
  id: string;
  reference: string;
  date: string;
  status: { label: string; tone: "open" | "good" | "bad" };
  photos: number;
  canAddPhotos: boolean;
  lines: { name: string; quantity: string | null; reason: string; note: string | null }[];
};
export type Receiving = {
  orderId: string;
  reference: string;
  customerPoReference: string | null;
  currency: string;
  /** Null until Willsgrove has compared the order with its invoice. */
  comparison: { invoiceNumbers: string[]; rows: InsightRow[]; summary: Pick<Summary, "orderValue" | "invoiceValue" | "variance" | "fulfilmentPercent"> | null } | null;
  /** On the road and not confirmed: the oldest first. */
  toConfirm: { id: string; departedAt: string | null; lines: ReceiptLine[] }[];
  delivered: { at: string; confirmedAt: string | null }[];
  /** Invoice lines of delivered goods that can still be claimed on. */
  claimable: ReceiptLine[];
  claims: OwnClaim[];
};

export async function loadReceiving(p: PortalPrincipal, orderId: string): Promise<Receiving | null> {
  const o = await prisma.customerOrder.findFirst({
    where: ownOrder(p, orderId),
    select: {
      id: true, reference: true, customerPoReference: true, currency: true, comparedAt: true, sentToInvoicingAt: true,
      lines: { orderBy: { lineNumber: "asc" }, select: { id: true, originalProductDescription: true, requestedQuantity: true, requestedUnitCode: true, approvedUnitPrice: true, customerUnitPrice: true, product: { select: { itemName: true } } } },
      dispatchRecords: {
        where: { status: { in: ["DEPARTED", "DELIVERED"] } },
        orderBy: { departedAt: "asc" },
        select: { id: true, status: true, departedAt: true, deliveryRecord: { select: { recordedAt: true, confirmedByCustomerAt: true } }, lines: { select: { id: true, orderLineId: true, dispatchedQuantity: true, deliveryLine: { select: { rejectedQuantity: true } } } } },
      },
      invoiceClaims: {
        orderBy: { createdAt: "desc" },
        select: { id: true, claimReference: true, claimDate: true, status: true, reportedByPortalAccountId: true, _count: { select: { attachments: true } }, lines: { select: { sapItemDescriptionSnapshot: true, rejectedQuantity: true, disputedUnitPrice: true, reason: true, reasonCategory: true, evidenceNotes: true, sapInvoiceLineId: true, orderLine: { select: { originalProductDescription: true, product: { select: { itemName: true } } } } } } },
      },
    },
  });
  if (!o) return null;
  const lineIds = o.lines.map((l) => l.id);
  // Only lines of this order, or unmatched lines of an invoice assigned to it. An invoice shared with another order never shows that order's lines.
  const invoiceLines = await prisma.sapInvoiceLine.findMany({
    where: { sapInvoice: LIVE_INVOICE, OR: [{ matchedOrderLineId: { in: lineIds } }, { matchedOrderLineId: null, sapInvoice: { ...LIVE_INVOICE, assignedOrderId: o.id } }] },
    orderBy: [{ sapInvoice: { invoiceDate: "asc" } }, { lineNumber: "asc" }],
    select: INVOICE_LINE,
  });
  const byOrderLine = new Map<string, InvoiceLineRow[]>();
  for (const l of invoiceLines) if (l.matchedOrderLineId) byOrderLine.set(l.matchedOrderLineId, [...(byOrderLine.get(l.matchedOrderLineId) ?? []), l]);
  const names = new Map(o.lines.map((l) => [l.id, { name: l.product?.itemName ?? l.originalProductDescription, unit: l.requestedUnitCode ?? "" }]));
  const shown = (v: Prisma.Decimal | null) => (p.pricesVisible && v !== null ? v.toDecimalPlaces(4).toString() : null);

  const compared = invoiceLines.length > 0 && (o.comparedAt !== null || o.sentToInvoicingAt === null);
  let comparison: Receiving["comparison"] = null;
  if (compared) {
    const insight = buildInsight([{
      orderId: o.id, reference: o.reference, customerName: p.customerName, customerPoReference: o.customerPoReference, currency: o.currency, invoiceDate: "", invoiceNumbers: [], compared: true, stage: "NO_TRIP", trip: null,
      lines: o.lines.map((l) => {
        const own = byOrderLine.get(l.id) ?? [];
        const units = own.map((m) => inOrderUnits({ quantity: m.quantityInvoiced, unit: m.unitOfMeasure, description: m.sapItemDescription }, l.requestedUnitCode));
        return {
          ...{ product: names.get(l.id)!.name, unit: names.get(l.id)!.unit },
          ordered: l.requestedQuantity.toString(),
          orderPrice: (l.approvedUnitPrice ?? l.customerUnitPrice)?.toString() ?? null,
          invoiced: units.reduce((s, m) => s.plus(m.quantity), ZERO).toString(),
          invoicedValue: own.reduce((s, m) => s.plus(m.netAmount ?? m.lineTotal ?? 0), ZERO).toString(),
          invoiceUnits: units.map((m) => m.unit ?? ""),
          reason: null, // the reason staff recorded is internal
        };
      }),
      extras: invoiceLines.filter((l) => l.matchedOrderLineId === null).map((l) => ({ product: l.sapItemDescription ?? "Item", unit: l.unitOfMeasure ?? "", quantity: l.quantityInvoiced.toString(), value: (l.netAmount ?? l.lineTotal ?? ZERO).toString() })),
    }]);
    const rows = insight.orders[0]!.rows;
    comparison = {
      invoiceNumbers: [...new Set(invoiceLines.map((l) => l.sapInvoice.sapDocNum))],
      rows: p.pricesVisible ? rows : rows.map(withoutPrices),
      summary: p.pricesVisible ? { orderValue: insight.summary.orderValue, invoiceValue: insight.summary.invoiceValue, variance: insight.summary.variance, fulfilmentPercent: insight.summary.fulfilmentPercent } : null,
    };
  }

  const claimedLater = await laterClaims(prisma, invoiceLines.map((l) => l.id));
  const rejected = new Map<string, Prisma.Decimal>();
  for (const d of o.dispatchRecords) for (const l of d.lines) if (l.deliveryLine) rejected.set(l.orderLineId, (rejected.get(l.orderLineId) ?? ZERO).plus(l.deliveryLine.rejectedQuantity));
  const deliveredLines = new Set(o.dispatchRecords.filter((d) => d.deliveryRecord).flatMap((d) => d.lines.map((l) => l.orderLineId)));

  return {
    orderId: o.id,
    reference: o.reference,
    customerPoReference: o.customerPoReference,
    currency: o.currency,
    comparison,
    toConfirm: o.dispatchRecords.filter((d) => d.status === "DEPARTED" && !d.deliveryRecord).map((d) => ({
      id: d.id,
      departedAt: d.departedAt?.toISOString() ?? null,
      lines: d.lines.map((l) => {
        const inv = byOrderLine.get(l.orderLineId)?.[0] ?? null;
        // Invoiced by the box, delivered per kg: the price is shown per kg, and disputed from the invoice line afterwards.
        const per = inv ? orderUnitsPerInvoiced({ unit: inv.unitOfMeasure, description: inv.sapItemDescription }, names.get(l.orderLineId)?.unit ?? null) : ZERO;
        const price = inv ? (chargedPrice(inv)?.dividedBy(per).toDecimalPlaces(4) ?? null) : null;
        return { key: l.id, name: names.get(l.orderLineId)?.name ?? "", unit: names.get(l.orderLineId)?.unit ?? "", quantity: l.dispatchedQuantity.toString(), max: l.dispatchedQuantity.toString(), invoiceNumber: inv?.sapInvoice.sapDocNum ?? null, price: shown(price), canClaimPrice: price !== null && per.equals(1) };
      }),
    })),
    delivered: o.dispatchRecords.flatMap((d) => (d.deliveryRecord ? [{ at: d.deliveryRecord.recordedAt.toISOString(), confirmedAt: d.deliveryRecord.confirmedByCustomerAt?.toISOString() ?? null }] : [])),
    claimable: invoiceLines.flatMap((l) => {
      if (!l.matchedOrderLineId || !deliveredLines.has(l.matchedOrderLineId)) return [];
      const left = Prisma.Decimal.max(l.quantityInvoiced.minus((rejected.get(l.matchedOrderLineId) ?? ZERO).dividedBy(orderUnitsPerInvoiced({ unit: l.unitOfMeasure, description: l.sapItemDescription }, names.get(l.matchedOrderLineId)?.unit ?? null))).minus(claimedLater.quantity.get(l.id) ?? ZERO), ZERO);
      const price = chargedPrice(l);
      const canClaimPrice = price !== null && !claimedLater.price.has(l.id) && left.greaterThan(0);
      if (left.isZero()) return [];
      return [{ key: l.id, name: names.get(l.matchedOrderLineId)?.name ?? l.sapItemDescription ?? "", unit: l.unitOfMeasure ?? names.get(l.matchedOrderLineId)?.unit ?? "", quantity: l.quantityInvoiced.toString(), max: left.toString(), invoiceNumber: l.sapInvoice.sapDocNum, price: shown(price), canClaimPrice }];
    }),
    claims: o.invoiceClaims.map((c) => ({
      id: c.id,
      reference: c.claimReference,
      date: c.claimDate.toISOString().slice(0, 10),
      status: claimStatusForCustomer(c.status),
      photos: c._count.attachments,
      canAddPhotos: c.reportedByPortalAccountId !== null && !isDecided(c.status),
      lines: c.lines.map((l) => ({
        name: l.orderLine?.product?.itemName ?? l.orderLine?.originalProductDescription ?? l.sapItemDescriptionSnapshot ?? "",
        quantity: l.rejectedQuantity?.toString() ?? null,
        reason: l.reasonCategory === "PRICING_DISPUTE" ? `Price claim${l.disputedUnitPrice && p.pricesVisible ? `: expected ${o.currency} ${l.disputedUnitPrice.toDecimalPlaces(4)}` : ""}` : l.reason,
        // Staff type their own notes on claims they raise: only the customer's own words are shown back.
        note: c.reportedByPortalAccountId ? customerNote(l.evidenceNotes) : null,
      })),
    })),
  };
}

const NOTE_PREFIX = "Customer: ";
const customerNote = (v: string | null) => (v?.startsWith(NOTE_PREFIX) ? v.slice(NOTE_PREFIX.length) : null);
const isDecided = (status: string) => (DECIDED_CLAIM_STATUSES as readonly string[]).includes(status);

/** With prices switched off, neither an amount nor "the price changed" is shown. */
function withoutPrices(r: InsightRow): InsightRow {
  return { ...r, orderPrice: null, invoicePrice: null, orderValue: null, invoiceValue: "", status: r.status === "PRICE" || r.status === "NO_PRICE" ? "MATCHED" : r.status };
}

/** What was already claimed directly on these invoice lines (not at the delivery), leaving out claims that were not approved. */
async function laterClaims(db: PrismaTransactionClient | typeof prisma, invoiceLineIds: string[]) {
  const rows = await db.invoiceClaimLine.findMany({ where: { sapInvoiceLineId: { in: invoiceLineIds }, claim: { status: { not: "REJECTED" } } }, select: { sapInvoiceLineId: true, rejectedQuantity: true, disputeType: true } });
  const quantity = new Map<string, Prisma.Decimal>();
  const price = new Set<string>();
  for (const r of rows) {
    if (r.disputeType === "AMOUNT_ONLY") price.add(r.sapInvoiceLineId!);
    else quantity.set(r.sapInvoiceLineId!, (quantity.get(r.sapInvoiceLineId!) ?? ZERO).plus(r.rejectedQuantity ?? 0));
  }
  return { quantity, price };
}

export type DeliveryToConfirm = { dispatchId: string; orderId: string; reference: string; customerPoReference: string | null; departedAt: string | null; lines: number };

/** Every delivery on the road to this customer that nobody has confirmed: the banner on every portal page. */
export async function deliveriesToConfirm(p: PortalPrincipal): Promise<DeliveryToConfirm[]> {
  const rows = await prisma.dispatchRecord.findMany({
    where: { status: "DEPARTED", deliveryRecord: null, order: { customerId: p.customerId, isDemo: false } },
    orderBy: { departedAt: "asc" },
    take: 20,
    select: { id: true, departedAt: true, _count: { select: { lines: true } }, order: { select: { id: true, reference: true, customerPoReference: true } } },
  });
  return rows.map((r) => ({ dispatchId: r.id, orderId: r.order.id, reference: r.order.reference, customerPoReference: r.order.customerPoReference, departedAt: r.departedAt?.toISOString() ?? null, lines: r._count.lines }));
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/** Where a photo goes: the claim line made from one submitted line. */
export type ClaimTarget = { key: string; claimId: string; claimLineId: string };
export type ReceiptResult = { ok: true; repeated: boolean; claims: string[]; targets: ClaimTarget[]; trip: TripCloseResult | null } | Fail;

export async function confirmDelivery(p: PortalPrincipal, orderId: string, dispatchId: string, input: ConfirmDeliveryInput): Promise<ReceiptResult> {
  const dispatch = await prisma.dispatchRecord.findFirst({
    where: { id: dispatchId, orderId, order: ownOrder(p, orderId) },
    select: { tripId: true, status: true, order: { select: { id: true, reference: true, customer: { select: { name: true, accountManagerId: true } } } }, deliveryRecord: { select: { confirmedByPortalAccountId: true } }, lines: { select: { id: true, orderLineId: true, dispatchedQuantity: true } } },
  });
  if (!dispatch) return notFound;
  if (dispatch.deliveryRecord) {
    // A double click or a retry after a lost answer: the first confirmation stands.
    if (dispatch.deliveryRecord.confirmedByPortalAccountId === p.accountId) return { ok: true, repeated: true, ...(await targetsOf(dispatchId)), trip: null };
    return { ok: false, status: 409, message: "Willsgrove has already recorded this delivery. Open the order to check it or to claim on the invoice." };
  }
  if (dispatch.status !== "DEPARTED") return { ok: false, status: 409, message: "This delivery has not left Willsgrove yet." };
  const rate = await portalRateLimit(`receipt:${p.accountId}`, CLAIM_LIMIT.perAccount, CLAIM_LIMIT.windowMs);
  if (!rate.allowed) return { ok: false, status: 429, message: "Too many submissions in the last hour. Please wait a little." };

  const own = new Map(dispatch.lines.map((l) => [l.id, l]));
  if (new Set(input.lines.map((l) => l.dispatchLineId)).size !== own.size || input.lines.length !== own.size || input.lines.some((l) => !own.has(l.dispatchLineId))) {
    return { ok: false, status: 409, message: "This delivery has changed. Reload the page and check it again." };
  }
  for (const l of input.lines) {
    const wrong = lineProblem(l, own.get(l.dispatchLineId)!.dispatchedQuantity.toString());
    if (wrong) return { ok: false, status: 400, message: `A line cannot be sent: ${wrong}.` };
  }

  const systemUserId = await portalSystemUserId();
  try {
    const r = await recordDelivery(
      dispatchId,
      systemUserId,
      {
        recipientName: input.receivedBy?.trim() || p.accountName,
        lines: input.lines.map((l) => ({ dispatchLineId: l.dispatchLineId, acceptedQuantity: own.get(l.dispatchLineId)!.dispatchedQuantity.minus(l.problemQuantity).toString(), rejectedQuantity: D(l.problemQuantity).toString(), rejectionReason: D(l.problemQuantity).greaterThan(0) ? (l.reason ?? undefined) : undefined })),
      },
      {},
      {
        portalAccountId: p.accountId,
        within: async (tx, delivery) => {
          if (delivery.claimId) {
            for (const l of input.lines) {
              if (l.note && D(l.problemQuantity).greaterThan(0)) await tx.invoiceClaimLine.updateMany({ where: { claimId: delivery.claimId, deliveryLine: { dispatchLineId: l.dispatchLineId } }, data: { evidenceNotes: NOTE_PREFIX + l.note } });
            }
          }
          const priced = input.lines.filter((l) => l.expectedPrice);
          if (priced.length > 0) {
            const first = await tx.sapInvoiceLine.findMany({ where: { matchedOrderLineId: { in: priced.map((l) => own.get(l.dispatchLineId)!.orderLineId) }, sapInvoice: LIVE_INVOICE }, orderBy: [{ sapInvoice: { invoiceDate: "asc" } }, { lineNumber: "asc" }], select: { id: true, matchedOrderLineId: true, unitOfMeasure: true, sapItemDescription: true, matchedOrderLine: { select: { requestedUnitCode: true } } } });
            const items = priced.map((l) => {
              const inv = first.find((f) => f.matchedOrderLineId === own.get(l.dispatchLineId)!.orderLineId);
              if (!inv) throw new Refused(409, "A price can only be claimed on a line that is on an invoice.");
              if (!orderUnitsPerInvoiced({ unit: inv.unitOfMeasure, description: inv.sapItemDescription }, inv.matchedOrderLine?.requestedUnitCode ?? null).equals(1)) throw new Refused(409, `${inv.sapItemDescription ?? "This line"} is invoiced by the box: confirm the delivery first, then claim its price from the invoice line.`);
              return { invoiceLineId: inv.id, expectedPrice: l.expectedPrice!, note: l.note ?? null };
            });
            await claimPricesTx(tx, p, dispatch.order, systemUserId, `delivery:${dispatchId}`, items);
          }
          const claims = await tx.invoiceClaim.findMany({ where: { OR: [{ deliveryRecordId: delivery.id }, { submissionKey: { startsWith: `delivery:${dispatchId}:` } }] }, select: { id: true, claimReference: true, _count: { select: { lines: true } } } });
          await notifyStaffTx(tx, dispatch.order, claims, "delivery");
        },
      },
    );
    if (!r.ok) return r;
  } catch (error) {
    if (error instanceof Refused) return { ok: false, status: error.status, message: error.message };
    throw error;
  }
  return { ok: true, repeated: false, ...(await targetsOf(dispatchId)), trip: await closeTrip(dispatch.tripId, systemUserId) };
}

/** Claims on the invoice after the goods were delivered; with no lines, it only confirms a delivery that staff recorded. */
export async function claimOnInvoice(p: PortalPrincipal, orderId: string, input: RaiseClaimInput): Promise<ReceiptResult> {
  const order = await prisma.customerOrder.findFirst({ where: ownOrder(p, orderId), select: { id: true, reference: true, customer: { select: { name: true, accountManagerId: true } }, dispatchRecords: { where: { status: "DELIVERED" }, select: { tripId: true } } } });
  if (!order) return notFound;
  if (order.dispatchRecords.length === 0) return { ok: false, status: 409, message: "Confirm the delivery first." };
  const rate = await portalRateLimit(`receipt:${p.accountId}`, CLAIM_LIMIT.perAccount, CLAIM_LIMIT.windowMs);
  if (!rate.allowed) return { ok: false, status: 429, message: "Too many submissions in the last hour. Please wait a little." };
  const keyBase = `${p.accountId}:${input.key}`;
  const systemUserId = await portalSystemUserId();
  let repeated = false;
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${orderId} FOR UPDATE`;
      if ((await tx.invoiceClaim.count({ where: { submissionKey: { startsWith: `${keyBase}:` } } })) > 0) {
        repeated = true;
        return;
      }
      const ids = input.lines.map((l) => l.invoiceLineId);
      if (new Set(ids).size !== ids.length) throw new Refused(400, "Each invoice line can appear only once.");
      const rows = await loadInvoiceLinesTx(tx, orderId, ids);
      const quantities = input.lines.filter((l) => D(l.problemQuantity).greaterThan(0));
      for (const l of input.lines) {
        const wrong = lineProblem(l, rows.get(l.invoiceLineId)!.left.toString());
        if (wrong) throw new Refused(400, `${rows.get(l.invoiceLineId)!.row.sapItemDescription ?? "A line"}: ${wrong}.`);
      }
      for (const [invoiceId, lines] of groupBy(quantities, (l) => rows.get(l.invoiceLineId)!.row.sapInvoiceId)) {
        const categories = lines.map((l) => mapRejectionReasonToCategory(l.reason));
        await createClaimTx(tx, p, order, systemUserId, `${keyBase}:${invoiceId}:quantity`, invoiceId, // The database enum holds every standard reason, as for a claim made at the delivery; the staff form lists fewer headers.
          deriveClaimHeaderCategory(categories) as CoreInput["category"], lines.map((l, i) => ({
          sapInvoiceLineId: l.invoiceLineId, disputeType: "QUANTITY" as const, acceptedQuantity: "0", rejectedQuantity: D(l.problemQuantity).toString(), reason: l.reason!, reasonCategory: categories[i] ?? undefined, evidenceNotes: l.note ? NOTE_PREFIX + l.note : undefined,
        })));
      }
      const priced = input.lines.filter((l) => l.expectedPrice);
      if (priced.length > 0) await claimPricesTx(tx, p, order, systemUserId, keyBase, priced.map((l) => ({ invoiceLineId: l.invoiceLineId, expectedPrice: l.expectedPrice!, note: l.note ?? null })));
      const confirmed = await tx.deliveryRecord.updateMany({ where: { confirmedByCustomerAt: null, dispatchRecord: { orderId } }, data: { confirmedByCustomerAt: new Date(), confirmedByPortalAccountId: p.accountId } });
      const claims = await tx.invoiceClaim.findMany({ where: { submissionKey: { startsWith: `${keyBase}:` } }, select: { id: true, claimReference: true, _count: { select: { lines: true } } } });
      if (claims.length === 0 && confirmed.count === 0) throw new Refused(400, "Nothing to send: enter a quantity or a price on at least one line.");
      if (confirmed.count > 0) await tx.auditEvent.create({ data: { actorId: systemUserId, action: "DELIVERY_CONFIRMED_BY_CUSTOMER", entityType: "CustomerOrder", entityId: orderId, afterData: { portalAccountId: p.accountId, deliveries: confirmed.count } } });
      await notifyStaffTx(tx, order, claims, claims.length > 0 ? "claim" : "delivery");
    }, TRANSACTION_OPTIONS);
  } catch (error) {
    if (error instanceof Refused) return { ok: false, status: error.status, message: error.message };
    throw error;
  }
  const made = await prisma.invoiceClaim.findMany({ where: { submissionKey: { startsWith: `${keyBase}:` } }, select: { id: true, claimReference: true, lines: { select: { id: true, sapInvoiceLineId: true } } } });
  let trip: TripCloseResult | null = null;
  if (!repeated) for (const id of new Set(order.dispatchRecords.map((d) => d.tripId))) trip = (await closeTrip(id, systemUserId)) ?? trip;
  return { ok: true, repeated, claims: made.map((c) => c.claimReference), targets: made.flatMap((c) => c.lines.map((l) => ({ key: l.sapInvoiceLineId!, claimId: c.id, claimLineId: l.id }))), trip };
}

/** The delivery stands whatever happens to the trip, so a failure here is logged and left for staff. */
async function closeTrip(tripId: string | null, actorId: string): Promise<TripCloseResult | null> {
  if (!tripId) return null;
  return closeTripAfterCustomerConfirmation(tripId, actorId).catch((error) => {
    console.error(`Closing trip ${tripId} after a customer confirmation failed:`, error);
    return null;
  });
}

type OrderRef = { id: string; reference: string; customer: { name: string; accountManagerId: string | null } };

function groupBy<T>(items: readonly T[], key: (t: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const i of items) out.set(key(i), [...(out.get(key(i)) ?? []), i]);
  return out;
}

/** This order's invoice lines, with what is left to claim on each: invoiced - refused at the delivery - claimed later. */
async function loadInvoiceLinesTx(tx: PrismaTransactionClient, orderId: string, ids: string[]) {
  const rows = await tx.sapInvoiceLine.findMany({ where: { id: { in: ids }, matchedOrderLine: { orderId }, sapInvoice: LIVE_INVOICE }, select: INVOICE_LINE });
  if (rows.length !== new Set(ids).size) throw new Refused(409, "The invoice has changed. Reload the page and check it again.");
  const refused = await tx.deliveryLine.findMany({ where: { dispatchLine: { orderLineId: { in: rows.map((r) => r.matchedOrderLineId!) } } }, select: { rejectedQuantity: true, dispatchLine: { select: { orderLineId: true } } } });
  const later = await laterClaims(tx, ids);
  return new Map(rows.map((row) => {
    const atDelivery = refused.filter((d) => d.dispatchLine.orderLineId === row.matchedOrderLineId).reduce((s, d) => s.plus(d.rejectedQuantity), ZERO);
    return [row.id, { row, left: Prisma.Decimal.max(row.quantityInvoiced.minus(atDelivery.dividedBy(orderUnitsPerInvoiced({ unit: row.unitOfMeasure, description: row.sapItemDescription }, row.matchedOrderLine?.requestedUnitCode ?? null))).minus(later.quantity.get(row.id) ?? ZERO), ZERO), priceClaimed: later.price.has(row.id) }];
  }));
}

type CoreInput = Parameters<typeof createInvoiceClaimCore>[1];

async function createClaimTx(tx: PrismaTransactionClient, p: PortalPrincipal, order: OrderRef, actorId: string, submissionKey: string, sapInvoiceId: string, category: CoreInput["category"], lines: CoreInput["lines"]) {
  const r = await createInvoiceClaimCore(tx, { sapInvoiceId, orderId: order.id, customerId: p.customerId, category, description: `Raised by the customer (${p.accountName}) in the portal for order ${order.reference}.`, claimDate: harareToday(), priority: "MEDIUM", lines } as CoreInput, actorId);
  if (!r.ok) {
    console.error(`Portal claim refused for order ${order.id}: ${r.message}`);
    throw new Refused(409, "This claim could not be recorded on the invoice. Please contact Willsgrove.");
  }
  await tx.invoiceClaim.update({ where: { id: r.id }, data: { reportedByPortalAccountId: p.accountId, submissionKey } });
}

async function claimPricesTx(tx: PrismaTransactionClient, p: PortalPrincipal, order: OrderRef, actorId: string, keyBase: string, items: { invoiceLineId: string; expectedPrice: string; note: string | null }[]) {
  const rows = await loadInvoiceLinesTx(tx, order.id, items.map((i) => i.invoiceLineId));
  for (const [invoiceId, lines] of groupBy(items, (i) => rows.get(i.invoiceLineId)!.row.sapInvoiceId)) {
    await createClaimTx(tx, p, order, actorId, `${keyBase}:${invoiceId}:price`, invoiceId, "PRICING_DISPUTE", lines.map((i) => {
      const { row, left, priceClaimed } = rows.get(i.invoiceLineId)!;
      const name = row.sapItemDescription ?? "This line";
      const charged = chargedPrice(row);
      if (priceClaimed) throw new Refused(409, `${name}: the price was already claimed.`);
      if (charged === null) throw new Refused(409, `${name}: the invoice shows no price to claim against.`);
      if (D(i.expectedPrice).greaterThanOrEqualTo(charged)) throw new Refused(400, `${name}: the price you expected must be below the invoiced price.`);
      // Only what the customer keeps: refused goods are already claimed in full.
      const amount = charged.minus(i.expectedPrice).times(left).toDecimalPlaces(4);
      if (amount.lessThanOrEqualTo(0)) throw new Refused(400, `${name}: nothing was kept, so there is no price to claim.`);
      return { sapInvoiceLineId: row.id, disputeType: "AMOUNT_ONLY" as const, disputedAmount: amount.toString(), disputedUnitPrice: D(i.expectedPrice).toString(), reason: `Price Claim: charged ${charged}, the customer expected ${D(i.expectedPrice)}, on ${left} ${row.unitOfMeasure ?? ""}`.trim(), reasonCategory: "PRICING_DISPUTE" as const, evidenceNotes: i.note ? NOTE_PREFIX + i.note : undefined };
    }));
  }
}

async function targetsOf(dispatchId: string): Promise<{ claims: string[]; targets: ClaimTarget[] }> {
  const [claims, dispatchLines] = await Promise.all([
    prisma.invoiceClaim.findMany({ where: { OR: [{ deliveryRecord: { dispatchRecordId: dispatchId } }, { submissionKey: { startsWith: `delivery:${dispatchId}:` } }] }, orderBy: { createdAt: "asc" }, select: { id: true, claimReference: true, lines: { select: { id: true, orderLineId: true, sapInvoiceLine: { select: { matchedOrderLineId: true } } } } } }),
    prisma.dispatchLine.findMany({ where: { dispatchRecordId: dispatchId }, select: { id: true, orderLineId: true } }),
  ]);
  const key = new Map(dispatchLines.map((l) => [l.orderLineId, l.id]));
  return { claims: claims.map((c) => c.claimReference), targets: claims.flatMap((c) => c.lines.flatMap((l) => { const k = key.get(l.orderLineId ?? l.sapInvoiceLine?.matchedOrderLineId ?? ""); return k ? [{ key: k, claimId: c.id, claimLineId: l.id }] : []; })) };
}

async function notifyStaffTx(tx: PrismaTransactionClient, order: OrderRef, claims: { id: string; claimReference: string; _count: { lines: number } }[], kind: "delivery" | "claim") {
  const staff = await tx.user.findMany({ where: { status: "ACTIVE", OR: [{ role: { in: ["SALES_MANAGER", "ADMINISTRATOR"] } }, ...(order.customer.accountManagerId ? [{ id: order.customer.accountManagerId }] : [])] }, select: { id: true } });
  if (staff.length === 0) return;
  const lines = claims.reduce((n, c) => n + c._count.lines, 0);
  const what = claims.length === 0 ? "Everything was received in good order." : `${lines} line(s) claimed: ${claims.map((c) => c.claimReference).join(", ")}. Check and decide.`;
  await tx.notification.createMany({
    data: staff.map((s) => ({
      userId: s.id,
      type: claims.length > 0 ? ("PORTAL_CLAIM_RAISED" as const) : ("PORTAL_DELIVERY_CONFIRMED" as const),
      title: `${order.customer.name} ${kind === "claim" ? "claimed on" : "received"} ${order.reference}`,
      message: what,
      link: claims[0] ? `/invoice-claims/${claims[0].id}` : `/orders/${order.id}`,
    })),
  });
}

/** One photo or PDF for a claim this login's customer raised, while it is still undecided. */
export async function addClaimPhoto(p: PortalPrincipal, orderId: string, claimId: string, claimLineId: string | null, file: { bytes: Buffer; fileName: string; mimeType: string }): Promise<{ ok: true } | Fail> {
  const claim = await prisma.invoiceClaim.findFirst({ where: { id: claimId, orderId, customerId: p.customerId, reportedByPortalAccountId: { not: null } }, select: { status: true, _count: { select: { attachments: true } } } });
  if (!claim) return { ok: false, status: 404, message: "Claim not found." };
  if (isDecided(claim.status)) return { ok: false, status: 409, message: "This claim is already decided." };
  if (claim._count.attachments >= MAX_PHOTOS) return { ok: false, status: 409, message: `A claim can hold ${MAX_PHOTOS} photos.` };
  // By its bytes, not by the type or name it claims.
  if (!["jpeg", "png", "pdf"].includes(sniffContentType(file.bytes))) return { ok: false, status: 415, message: "Send a photo (JPEG or PNG) or a PDF." };
  const r = await uploadClaimAttachment(claimId, claimLineId, file.bytes, file.fileName || "photo.jpg", file.mimeType, await portalSystemUserId());
  return r.ok ? { ok: true } : r;
}
export const MAX_CLAIM_PHOTO_BYTES = Math.min(MAX_CLAIM_ATTACHMENT_BYTES, 10 * 1024 * 1024);
