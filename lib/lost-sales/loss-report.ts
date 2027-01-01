import "server-only";
import { Prisma } from "@prisma/client";
import { addDays, localDate, startOfLocalDay } from "@/lib/director/period";
import { parseReportFilters, type ReportFilters } from "@/lib/insights/report";
import { mapRejectionReasonToCategory } from "@/lib/invoice-claims/delivery-claim-core";
import { computeClaimLineDisputedValue } from "@/lib/invoice-claims/financial";
import { CLAIM_LINE_REASON_CATEGORY_LABELS, type AnyStoredClaimLineReasonCategory } from "@/lib/invoice-claims/validation";
import { OPEN_CLAIM_STATUSES } from "@/lib/metrics/definitions";
import { prisma } from "@/lib/prisma";
import { buildClaimsReport, buildReturnsReport, type ClaimFact, type ClaimsReport, type Credits, type DeliveredLine, type ReturnsReport } from "./loss-core";
import { getShortageReport, type ShortageData } from "./shortage-report-queries";
import { costsOf, returnedUnitCost } from "./write-offs";

/**
 * Milestone 95 -- reads everything the Lost sales, claims and returns report shows: lost sales by order date, claims by
 * the day they were raised, credit notes by their date, returned goods by delivery date (Harare dates, inclusive).
 * `withCost` only for people allowed to see purchase costs; without it no cost is read.
 */
export type LossReport = { shortage: ShortageData | null; claims: (ClaimsReport & { otherCurrency: number; truncated: boolean }) | null; returns: (ReturnsReport & { truncated: boolean; olderDamaged: number }) | null; credits: Credits | null; failed: string[] };

const MAX_CLAIMS = 3000;
const MAX_LINES = 40_000;

/** Links made before this report used other names for the same filters. */
export const parseLossFilters = (get: (key: string) => string | null | undefined, now: Date): ReportFilters => {
  const old: Record<string, string> = { from: "dateFrom", to: "dateTo", customer: "customerId", product: "productId" };
  return parseReportFilters((key) => get(key) || (old[key] ? get(old[key]) : undefined), now);
};

const label = (category: string | null) => (category ? CLAIM_LINE_REASON_CATEGORY_LABELS[category as AnyStoredClaimLineReasonCategory] : null);
const dateOnly = (d: Date) => d.toISOString().slice(0, 10);

async function loadClaims(f: ReportFilters, now: Date) {
  const day = { gte: new Date(`${f.from}T00:00:00Z`), lte: new Date(`${f.to}T00:00:00Z`) };
  const currency: Prisma.InvoiceClaimWhereInput = { OR: [{ sapInvoice: { currencyCode: f.currency } }, { sapInvoiceId: null, order: { currency: f.currency } }] };
  const scope: Prisma.InvoiceClaimWhereInput = {
    isDemo: false,
    ...(f.customerId ? { customerId: f.customerId } : {}),
    ...(f.productId ? { lines: { some: { OR: [{ orderLine: { productId: f.productId } }, { sapInvoiceLine: { matchedOrderLine: { productId: f.productId } } }] } } } : {}),
  };
  const wanted: Prisma.InvoiceClaimWhereInput = { OR: [{ claimDate: day }, { status: { in: [...OPEN_CLAIM_STATUSES] } }, { resolutions: { some: { approvedById: { not: null }, approvedCreditAmount: { gt: 0 } } } }] };
  const [found, otherCurrency] = await Promise.all([
    prisma.invoiceClaim.findMany({
      where: { AND: [scope, currency, wanted] },
      orderBy: [{ claimDate: "desc" }, { id: "asc" }],
      take: MAX_CLAIMS + 1,
      select: {
        id: true, claimReference: true, claimDate: true, status: true, category: true, resolvedAt: true, customerId: true, customer: { select: { name: true } },
        sapInvoice: { select: { sapDocNum: true } }, order: { select: { reference: true } },
        lines: {
          select: {
            reasonCategory: true, disputeType: true, rejectedQuantity: true, disputedAmount: true, sapItemCodeSnapshot: true, sapItemDescriptionSnapshot: true,
            sapInvoiceLine: { select: { unitPrice: true } },
            orderLine: { select: { productId: true, approvedUnitPrice: true, customerUnitPrice: true, originalProductDescription: true } },
          },
        },
        // The newest approved decision replaces an earlier one, as when a credit note is matched to its claim.
        resolutions: { where: { approvedById: { not: null }, rejectedById: null }, orderBy: [{ approvedAt: "desc" }, { recordedAt: "desc" }], take: 1, select: { approvedCreditAmount: true } },
        creditNotes: { where: { isDemo: false, OR: [{ currencyCode: f.currency }, { currencyCode: null }] }, select: { amount: true } },
      },
    }),
    // Said, not silently dropped: a claim in the other currency, or on an invoice that names none.
    prisma.invoiceClaim.count({ where: { AND: [scope, { claimDate: day }, { NOT: currency }] } }),
  ]);
  const sum = (rows: (Prisma.Decimal | null)[]) => rows.reduce<Prisma.Decimal>((s, v) => s.plus(v ?? 0), new Prisma.Decimal(0)).toString();
  const facts = found.slice(0, MAX_CLAIMS).map((c): ClaimFact => ({
    id: c.id, reference: c.claimReference, customerId: c.customerId, customer: c.customer.name, day: dateOnly(c.claimDate), status: c.status,
    document: c.sapInvoice ? `Invoice ${c.sapInvoice.sapDocNum}` : (c.order?.reference ?? ""),
    lines: c.lines.map((l) => {
      const product = l.sapItemDescriptionSnapshot ?? l.orderLine?.originalProductDescription ?? "Item without a description";
      return {
        productKey: l.sapItemCodeSnapshot ?? l.orderLine?.productId ?? product.trim().toUpperCase(), product, reason: label(l.reasonCategory ?? c.category) ?? "No reason given",
        claimed: computeClaimLineDisputedValue(l, { unitPrice: l.sapInvoiceLine ? l.sapInvoiceLine.unitPrice : (l.orderLine?.approvedUnitPrice ?? l.orderLine?.customerUnitPrice ?? null) }),
      };
    }),
    approved: sum(c.resolutions.map((r) => r.approvedCreditAmount)), credited: sum(c.creditNotes.map((n) => n.amount)), resolvedDay: c.resolvedAt ? localDate(c.resolvedAt) : null,
  }));
  return { ...buildClaimsReport(facts, { from: f.from, to: f.to, today: localDate(now) }), otherCurrency, truncated: found.length > MAX_CLAIMS };
}

async function loadReturns(f: ReportFilters, withCost: boolean) {
  const at = { gte: startOfLocalDay(f.from), lt: startOfLocalDay(addDays(f.to, 1)) };
  const [found, olderDamaged] = await Promise.all([
    prisma.deliveryLine.findMany({
      where: {
        deliveryRecord: { recordedAt: at, dispatchRecord: { status: "DELIVERED", order: { isDemo: false, currency: f.currency, ...(f.customerId ? { customerId: f.customerId } : {}) } } },
        ...(f.productId ? { dispatchLine: { orderLine: { productId: f.productId } } } : {}),
      },
      orderBy: [{ deliveryRecord: { recordedAt: "desc" } }, { id: "asc" }],
      take: MAX_LINES + 1,
      select: {
        id: true, acceptedQuantity: true, rejectedQuantity: true, rejectionReason: true, writtenOffQuantity: true, dispositionRecordedAt: true,
        claimLine: { select: { claim: { select: { id: true, claimReference: true } } } },
        deliveryRecord: { select: { recordedAt: true } },
        dispatchLine: {
          select: {
            dispatchRecord: { select: { departedAt: true } },
            orderLine: {
              select: {
                productId: true, originalProductDescription: true, requestedUnitCode: true, approvedUnitPrice: true, customerUnitPrice: true, unitCost: true, unitCostSource: true, createdAt: true,
                product: { select: { itemName: true } }, order: { select: { id: true, reference: true, customerId: true, customer: { select: { name: true } } } },
              },
            },
          },
        },
      },
    }),
    // Goods taken back on a claim, not at the door: recorded without a purchase cost, so they can only be counted.
    prisma.claimReturn.count({ where: { isDemo: false, condition: { not: "GOOD_RESALABLE" }, receivedAt: at, claim: { deliveryRecordId: null, ...(f.customerId ? { customerId: f.customerId } : {}) } } }),
  ]);
  const withLoss = withCost && f.currency === "USD";
  const costs = withLoss ? await costsOf([...new Set(found.flatMap((l) => (l.writtenOffQuantity?.greaterThan(0) ? (l.dispatchLine.orderLine.productId ?? []) : [])))]) : [];
  const lines = found.slice(0, MAX_LINES).map((l): DeliveredLine => {
    const o = l.dispatchLine.orderLine;
    const product = o.product?.itemName ?? o.originalProductDescription;
    const unit = (o.requestedUnitCode ?? "").trim().toUpperCase();
    return {
      id: l.id, orderId: o.order.id, reference: o.order.reference, day: localDate(l.deliveryRecord.recordedAt), customerId: o.order.customerId, customer: o.order.customer.name,
      productId: o.productId, productKey: `${o.productId ?? product.trim().toUpperCase()}|${unit}`, product, unit,
      accepted: l.acceptedQuantity.toString(), rejected: l.rejectedQuantity.toString(), price: (o.approvedUnitPrice ?? o.customerUnitPrice)?.toString() ?? null,
      reason: label(mapRejectionReasonToCategory(l.rejectionReason)) ?? (l.rejectionReason?.trim() || "No reason given"),
      recorded: l.dispositionRecordedAt !== null, thrown: (l.writtenOffQuantity ?? 0).toString(),
      ...(withLoss && l.writtenOffQuantity?.greaterThan(0) ? { cost: returnedUnitCost(o, costs, l.dispatchLine.dispatchRecord.departedAt ?? l.deliveryRecord.recordedAt) } : {}),
      claim: l.claimLine ? { id: l.claimLine.claim.id, reference: l.claimLine.claim.claimReference } : null,
    };
  });
  return { ...buildReturnsReport(lines, withLoss), truncated: found.length > MAX_LINES, olderDamaged };
}

/** Credit notes SAP issued in the period, by their date. Not for one product: a credit note has only a total. */
async function loadCredits(f: ReportFilters): Promise<Credits | null> {
  if (f.productId) return null;
  const notes = await prisma.creditNote.findMany({
    where: {
      isDemo: false,
      ...(f.customerId ? { OR: [{ claim: { customerId: f.customerId } }, { sapInvoice: { matchedCustomerId: f.customerId } }] } : {}),
      AND: [
        // A note that names no currency has the currency of its invoice.
        { OR: [{ currencyCode: f.currency }, { currencyCode: null, OR: [{ sapInvoice: { currencyCode: f.currency } }, { claim: { sapInvoice: { currencyCode: f.currency } } }] }] },
        { OR: [{ creditNoteDate: { gte: new Date(`${f.from}T00:00:00Z`), lte: new Date(`${f.to}T00:00:00Z`) } }, { creditNoteDate: null, recordedAt: { gte: startOfLocalDay(f.from), lt: startOfLocalDay(addDays(f.to, 1)) } }] },
      ],
    },
    select: { amount: true, claimId: true },
  });
  const total = (rows: typeof notes) => Number(rows.reduce((s, n) => s.plus(n.amount), new Prisma.Decimal(0)).toFixed(2));
  const unlinked = notes.filter((n) => n.claimId === null);
  return { notes: notes.length, amount: total(notes), unlinked: unlinked.length, unlinkedAmount: total(unlinked) };
}

export async function getLossReport(f: ReportFilters, now: Date, withCost: boolean): Promise<LossReport> {
  const failed: string[] = [];
  const read = async <T,>(what: string, from: Promise<T>): Promise<T | null> => { try { return await from; } catch (error) { console.error(`Lost sales report, ${what} failed:`, error); failed.push(what); return null; } };
  const days = (Date.parse(f.to) - Date.parse(f.from)) / 86_400_000 + 1;
  const [shortage, claims, returns, credits] = await Promise.all([
    read("lost sales", getShortageReport({ ...f, period: days <= 14 ? "day" : days <= 120 ? "week" : "month" })),
    read("claims", loadClaims(f, now)),
    read("returned goods", loadReturns(f, withCost)),
    read("credit notes", loadCredits(f)),
  ]);
  return { shortage, claims, returns, credits, failed };
}
