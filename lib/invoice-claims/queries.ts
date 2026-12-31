import "server-only";
import { OPEN_CLAIM_STATUSES, OPEN_CLAIMS_FILTER } from "@/lib/metrics/definitions";
import { Prisma } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";

/**
 * Milestone 6A. Live-aggregate reads -- never a stored running total. One
 * SAP invoice line can have claim lines filed against it from MULTIPLE
 * claims over time (two separate complaints about the same line, weeks
 * apart), so "how much of this line is already claimed" is always
 * re-summed from InvoiceClaimLine at the moment it's needed, exactly the
 * same "derive, don't store a second truth" convention
 * lib/invoice-reconciliation/match-invoice.ts's getInvoicedQuantity()
 * established for "how much of this order line is already invoiced."
 */

export type AlreadyClaimedQuantity = {
  acceptedQuantity: string;
  rejectedQuantity: string;
};

/**
 * Sums accepted/rejected quantity across every OTHER claim line against
 * this SapInvoiceLine (optionally excluding one claim line id, so an
 * UPDATE to an existing line can validate against everyone else's totals
 * without double-counting itself).
 */
export async function getAlreadyClaimedQuantity(
  tx: PrismaTransactionClient,
  sapInvoiceLineId: string,
  excludeClaimLineId?: string
): Promise<AlreadyClaimedQuantity> {
  const sum = await tx.invoiceClaimLine.aggregate({
    where: {
      sapInvoiceLineId,
      disputeType: "QUANTITY",
      ...(excludeClaimLineId ? { id: { not: excludeClaimLineId } } : {}),
    },
    _sum: { acceptedQuantity: true, rejectedQuantity: true },
  });

  return {
    acceptedQuantity: (sum._sum.acceptedQuantity ?? new Prisma.Decimal(0)).toString(),
    rejectedQuantity: (sum._sum.rejectedQuantity ?? new Prisma.Decimal(0)).toString(),
  };
}

/** Combined "already spoken for" quantity (accepted + rejected), as a decimal string. */
export async function getAlreadyClaimedTotal(
  tx: PrismaTransactionClient,
  sapInvoiceLineId: string,
  excludeClaimLineId?: string
): Promise<string> {
  const { acceptedQuantity, rejectedQuantity } = await getAlreadyClaimedQuantity(tx, sapInvoiceLineId, excludeClaimLineId);
  // Both values came from the same @db.Decimal(18,4) column via Prisma.Decimal,
  // so plain Prisma.Decimal arithmetic here is exact -- no float drift.
  return new Prisma.Decimal(acceptedQuantity).plus(new Prisma.Decimal(rejectedQuantity)).toString();
}

/**
 * Real-world fix (native Invoice Claims): the orderLineId-keyed twin of
 * getAlreadyClaimedQuantity/getAlreadyClaimedTotal above, for a claim
 * line raised directly against this business's own OrderLine instead of
 * a SapInvoiceLine. Deliberately a separate pair of functions, not one
 * shared function taking either id -- same small-duplicated-helper
 * convention as lib/customers.ts's isUniqueViolation, and it keeps each
 * function's Prisma `where` shape simple and exact rather than
 * conditional.
 */
export async function getAlreadyClaimedQuantityForOrderLine(
  tx: PrismaTransactionClient,
  orderLineId: string,
  excludeClaimLineId?: string
): Promise<AlreadyClaimedQuantity> {
  const sum = await tx.invoiceClaimLine.aggregate({
    where: {
      orderLineId,
      disputeType: "QUANTITY",
      ...(excludeClaimLineId ? { id: { not: excludeClaimLineId } } : {}),
    },
    _sum: { acceptedQuantity: true, rejectedQuantity: true },
  });

  return {
    acceptedQuantity: (sum._sum.acceptedQuantity ?? new Prisma.Decimal(0)).toString(),
    rejectedQuantity: (sum._sum.rejectedQuantity ?? new Prisma.Decimal(0)).toString(),
  };
}

export async function getAlreadyClaimedTotalForOrderLine(
  tx: PrismaTransactionClient,
  orderLineId: string,
  excludeClaimLineId?: string
): Promise<string> {
  const { acceptedQuantity, rejectedQuantity } = await getAlreadyClaimedQuantityForOrderLine(tx, orderLineId, excludeClaimLineId);
  return new Prisma.Decimal(acceptedQuantity).plus(new Prisma.Decimal(rejectedQuantity)).toString();
}

export type InvoiceClaimListFilters = {
  status?: string;
  category?: string;
  priority?: string;
  customerId?: string;
  sapInvoiceId?: string;
  /** Real-world fix (native Invoice Claims): filters to claims anchored to this order (sapInvoiceId null, orderId set) OR, for a SAP-linked claim, carrying it as the optional cross-reference -- same dual meaning InvoiceClaim.orderId itself has. */
  orderId?: string;
  assignedToId?: string;
  search?: string; // matches claimReference, sapInvoice.sapDocNum, or (native claims) order.reference
};

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

export function clampPageSize(requested?: number): number {
  if (!requested || !Number.isFinite(requested) || requested < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(requested, MAX_PAGE_SIZE);
}

export async function listInvoiceClaims(filters: InvoiceClaimListFilters, page: number, pageSize: number) {
  const where: Prisma.InvoiceClaimWhereInput = {
    ...(filters.status === OPEN_CLAIMS_FILTER ? { status: { in: [...OPEN_CLAIM_STATUSES] } } : filters.status ? { status: filters.status as Prisma.InvoiceClaimWhereInput["status"] } : {}),
    ...(filters.category ? { category: filters.category as Prisma.InvoiceClaimWhereInput["category"] } : {}),
    ...(filters.priority ? { priority: filters.priority as Prisma.InvoiceClaimWhereInput["priority"] } : {}),
    ...(filters.customerId ? { customerId: filters.customerId } : {}),
    ...(filters.sapInvoiceId ? { sapInvoiceId: filters.sapInvoiceId } : {}),
    ...(filters.orderId ? { orderId: filters.orderId } : {}),
    ...(filters.assignedToId ? { assignedToId: filters.assignedToId } : {}),
    ...(filters.search
      ? {
          OR: [
            { claimReference: { contains: filters.search, mode: "insensitive" } },
            { sapInvoice: { sapDocNum: { contains: filters.search, mode: "insensitive" } } },
            // Real-world fix (native Invoice Claims): a native claim has
            // no SapInvoice to search by sapDocNum, so this search also
            // matches the business's own order reference -- the native
            // path's equivalent identifying document number.
            { order: { reference: { contains: filters.search, mode: "insensitive" } } },
            { customerComplaintReference: { contains: filters.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };

  const safePageSize = clampPageSize(pageSize);
  const safePage = Math.max(1, page);

  const [rows, total] = await prisma.$transaction([
    prisma.invoiceClaim.findMany({
      where,
      include: {
        sapInvoice: { select: { id: true, sapDocNum: true, invoiceDate: true, currencyCode: true } },
        // Real-world fix (native Invoice Claims): a native claim has no
        // sapInvoice to display -- this is its own identifying reference
        // and currency instead.
        order: { select: { id: true, reference: true, currency: true } },
        customer: { select: { id: true, name: true } },
        reportedBy: { select: { id: true, name: true } },
        assignedTo: { select: { id: true, name: true } },
        lines: { select: { id: true } },
      },
      orderBy: { createdAt: "desc" },
      skip: (safePage - 1) * safePageSize,
      take: safePageSize,
    }),
    prisma.invoiceClaim.count({ where }),
  ]);

  return { rows, total, page: safePage, pageSize: safePageSize, totalPages: Math.max(1, Math.ceil(total / safePageSize)) };
}

export async function getClaimDetail(claimId: string) {
  return prisma.invoiceClaim.findUnique({
    where: { id: claimId },
    include: {
      sapInvoice: {
        select: { id: true, sapDocNum: true, invoiceDate: true, currencyCode: true, matchedCustomerId: true, total: true },
      },
      // Real-world fix (native Invoice Claims): currency/reference added
      // so a native claim (sapInvoice null) still has something to
      // display in its place -- see app/invoice-claims/[id]/page.tsx.
      order: { select: { id: true, reference: true, currency: true } },
      customer: { select: { id: true, name: true, sapCustomerCode: true } },
      reportedBy: { select: { id: true, name: true } },
      reportedByPortalAccount: { select: { name: true } },
      assignedTo: { select: { id: true, name: true } },
      lines: {
        include: {
          sapInvoiceLine: {
            select: {
              id: true,
              lineNumber: true,
              sapItemCode: true,
              sapItemDescription: true,
              quantityInvoiced: true,
              unitPrice: true,
              lineTotal: true,
              unitOfMeasure: true,
            },
          },
          // Real-world fix (native Invoice Claims): the order-line
          // equivalent of the sapInvoiceLine include above, populated
          // only for a native claim line.
          orderLine: {
            select: {
              id: true,
              lineNumber: true,
              sapItemCodeSnapshot: true,
              originalProductDescription: true,
              requestedQuantity: true,
              requestedUnitCode: true,
              approvedUnitPrice: true,
              customerUnitPrice: true,
              lineTotal: true,
            },
          },
        },
        orderBy: { createdAt: "asc" },
      },
      resolutions: {
        include: {
          recordedBy: { select: { id: true, name: true } },
          approvedBy: { select: { id: true, name: true } },
          rejectedBy: { select: { id: true, name: true } },
        },
        orderBy: { recordedAt: "desc" },
      },
      attachments: {
        include: { uploadedBy: { select: { id: true, name: true } } },
        orderBy: { uploadedAt: "desc" },
      },
    },
  });
}

/** Every open (non-superseded) claim line raised against one SAP invoice, across all claims -- used by the create-claim form to show "already claimed" context before submission. */
export async function listClaimLinesForInvoiceLine(sapInvoiceLineId: string) {
  return prisma.invoiceClaimLine.findMany({
    where: { sapInvoiceLineId },
    select: {
      id: true,
      claimId: true,
      disputeType: true,
      acceptedQuantity: true,
      rejectedQuantity: true,
      disputedAmount: true,
      claim: { select: { claimReference: true, status: true } },
    },
    orderBy: { createdAt: "asc" },
  });
}

/** Real-world fix (native Invoice Claims): the orderLineId-keyed twin of listClaimLinesForInvoiceLine above, for the native create-claim form's own "already claimed" context. */
export async function listClaimLinesForOrderLine(orderLineId: string) {
  return prisma.invoiceClaimLine.findMany({
    where: { orderLineId },
    select: {
      id: true,
      claimId: true,
      disputeType: true,
      acceptedQuantity: true,
      rejectedQuantity: true,
      disputedAmount: true,
      claim: { select: { claimReference: true, status: true } },
    },
    orderBy: { createdAt: "asc" },
  });
}

export type RejectedDeliveryAwaitingClaim = {
  dispatchRecordId: string;
  orderId: string;
  orderReference: string;
  customerName: string;
  deliveredAt: string;
  orderLineId: string;
  description: string;
  sapItemCode: string | null;
  rejectedQuantity: string;
  rejectionReason: string | null;
};

/**
 * Real-world fix ("invoice-claims page... should show invoices with
 * products returned... on deliver the reason which we put if
 * rejected"). lib/fulfilment/delivery.ts's own module comment already
 * documents the intended design: recording a physical delivery
 * rejection "never creates an InvoiceClaim itself... surfaced to the UI
 * as a link into the EXISTING /invoice-claims/new flow" -- but nothing
 * ever actually surfaced that link anywhere, so a rejected delivery with
 * no claim filed for it was invisible: the Claims Queue only ever shows
 * claims that already exist, and showed "0 claims total" even with real
 * rejected product sitting unaddressed.
 *
 * Finds every DeliveryLine with rejectedQuantity > 0 whose order line has
 * NO InvoiceClaimLine against it yet -- neither the native (orderLineId)
 * nor the SAP-anchored (sapInvoiceLineId, via that SapInvoiceLine's own
 * matchedOrderLineId) path, so a claim filed either way correctly
 * removes the row from this list. Bounded the same way
 * listUnfulfilledDemands/listInvoiceClaims already bound their own
 * unfiltered lists (a page-sized, most-recent-first slice), since this
 * is a worklist to action, not a report to paginate through.
 */
export async function listRejectedDeliveriesAwaitingClaim(limit = 25): Promise<RejectedDeliveryAwaitingClaim[]> {
  const rejectedLines = await prisma.deliveryLine.findMany({
    where: {
      rejectedQuantity: { gt: 0 },
      dispatchLine: {
        orderLine: {
          AND: [
            { claimLines: { none: {} } },
            { matchedSapInvoiceLines: { every: { claimLines: { none: {} } } } },
          ],
        },
      },
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      rejectedQuantity: true,
      rejectionReason: true,
      createdAt: true,
      deliveryRecord: { select: { recordedAt: true } },
      dispatchLine: {
        select: {
          dispatchRecordId: true,
          orderLine: {
            select: {
              id: true,
              originalProductDescription: true,
              sapItemCodeSnapshot: true,
              product: { select: { sapItemCode: true } },
              order: { select: { id: true, reference: true, customer: { select: { name: true } } } },
            },
          },
        },
      },
    },
  });

  return rejectedLines.map((line) => ({
    dispatchRecordId: line.dispatchLine.dispatchRecordId,
    orderId: line.dispatchLine.orderLine.order.id,
    orderReference: line.dispatchLine.orderLine.order.reference,
    customerName: line.dispatchLine.orderLine.order.customer.name,
    deliveredAt: line.deliveryRecord.recordedAt.toISOString(),
    orderLineId: line.dispatchLine.orderLine.id,
    description: line.dispatchLine.orderLine.originalProductDescription,
    sapItemCode: line.dispatchLine.orderLine.product?.sapItemCode ?? line.dispatchLine.orderLine.sapItemCodeSnapshot ?? null,
    rejectedQuantity: line.rejectedQuantity.toString(),
    rejectionReason: line.rejectionReason,
  }));
}
