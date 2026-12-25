import type { Prisma } from "@prisma/client";
import type { OrderView } from "@/lib/order-views";

/**
 * One definition of "which page does this order belong on", shared by the
 * Orders list, the Picking queue, the Dispatch queue, Delivered Orders and
 * the Orders-page summary cards, so the counts always match the pages.
 *
 * There is no DISPATCHED OrderStatus: dispatch state lives on DispatchRecord.
 * An order has left the warehouse once any non-cancelled dispatch DEPARTED or
 * was DELIVERED; it is fully delivered once it has a DELIVERED dispatch and no
 * dispatch still PLANNED/DEPARTED.
 */
export const LEFT_WAREHOUSE: Prisma.CustomerOrderWhereInput = {
  dispatchRecords: { some: { status: { in: ["DEPARTED", "DELIVERED"] } } },
};

export const FULLY_DELIVERED: Prisma.CustomerOrderWhereInput = {
  status: "READY_TO_INVOICE",
  dispatchRecords: { some: { status: "DELIVERED" }, none: { status: { in: ["PLANNED", "DEPARTED"] } } },
};

/** Dispatch page: out of the warehouse, not yet fully delivered. */
export const DISPATCHED_NOT_DELIVERED: Prisma.CustomerOrderWhereInput = {
  AND: [LEFT_WAREHOUSE, { NOT: FULLY_DELIVERED }],
};

/** Picking page. */
export const IN_PICKING: Prisma.CustomerOrderWhereInput = { status: "PICKING" };

// Milestone 51: line-level (an invoice line matched to this order), like order progress and dispatch.
const HAS_LIVE_INVOICE: Prisma.CustomerOrderWhereInput = {
  matchedSapInvoiceLines: { some: { sapInvoice: { isCancelledOrReversed: false } } },
};

const ORDERS_PAGE_STATUSES = ["AWAITING_ACCEPTANCE", "DRAFT", "RECEIVED", "PENDING_VERIFICATION", "READY_FOR_APPROVAL", "APPROVED", "READY_TO_INVOICE"] as const;

/** Orders page views: intake -> approval -> picked/invoiced, until the order leaves the warehouse. */
export function orderViewWhere(view: OrderView): Prisma.CustomerOrderWhereInput {
  const inWarehouse: Prisma.CustomerOrderWhereInput = { NOT: LEFT_WAREHOUSE };
  switch (view) {
    case "OPEN":
      return { AND: [inWarehouse, { status: { in: [...ORDERS_PAGE_STATUSES] } }] };
    case "READY_TO_INVOICE":
      return { AND: [inWarehouse, { status: "READY_TO_INVOICE" }, { NOT: HAS_LIVE_INVOICE }] };
    case "INVOICED":
      return { AND: [inWarehouse, { status: "READY_TO_INVOICE" }, HAS_LIVE_INVOICE] };
    default:
      return { AND: [inWarehouse, { status: view }] };
  }
}
