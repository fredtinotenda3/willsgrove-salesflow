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

/** Orders left in picking from before Milestone 58. */
export const IN_PICKING: Prisma.CustomerOrderWhereInput = { status: "PICKING" };

// A live invoice belongs to the order it was verified against, and to every order one of its lines is matched to.
const LIVE = { some: { isCancelledOrReversed: false } } as const;
const HAS_LIVE_INVOICE: Prisma.CustomerOrderWhereInput = {
  OR: [{ assignedSapInvoices: LIVE }, { matchedSapInvoiceLines: { some: { sapInvoice: { isCancelledOrReversed: false } } } }],
};

const CLOSED: Prisma.CustomerOrderWhereInput = { status: { in: ["CANCELLED", "REJECTED"] } };
const NOT_ACCEPTED: Prisma.CustomerOrderWhereInput = { status: { in: ["AWAITING_ACCEPTANCE", "DRAFT"] } };
const ACTIVE: Prisma.CustomerOrderWhereInput = { NOT: { OR: [CLOSED, NOT_ACCEPTED] } };
const IN_WAREHOUSE: Prisma.CustomerOrderWhereInput = { NOT: LEFT_WAREHOUSE };
const AT_INVOICING: Prisma.CustomerOrderWhereInput = { OR: [{ status: "READY_TO_INVOICE" }, HAS_LIVE_INVOICE] };

/**
 * Milestone 65 -- the one sequence every accepted order follows. The steps never overlap and leave nothing out, so
 * the cards add up to the total:
 *   RECEIVED           recorded; correct it, print and send it to invoicing
 *   TO_COMPARE         sent to invoicing (or its SAP invoice is already in), not compared yet
 *   READY_TO_DISPATCH  compared with its SAP invoice, still here
 *   DISPATCHED         out for delivery
 *   DELIVERED          every dispatch delivered
 * Outside the sequence: portal orders not accepted (NOT_ACCEPTED) and cancelled or rejected ones (CLOSED).
 */
export const ORDER_STEP_WHERE = {
  RECEIVED: { AND: [ACTIVE, IN_WAREHOUSE, { comparedAt: null }, { NOT: AT_INVOICING }] },
  TO_COMPARE: { AND: [ACTIVE, IN_WAREHOUSE, { comparedAt: null }, AT_INVOICING] },
  READY_TO_DISPATCH: { AND: [ACTIVE, IN_WAREHOUSE, { comparedAt: { not: null } }] },
  DISPATCHED: { AND: [ACTIVE, DISPATCHED_NOT_DELIVERED] },
  DELIVERED: { AND: [ACTIVE, FULLY_DELIVERED] },
  NOT_ACCEPTED,
  CLOSED,
} satisfies Record<string, Prisma.CustomerOrderWhereInput>;

/** Orders page views. */
export function orderViewWhere(view: OrderView): Prisma.CustomerOrderWhereInput {
  switch (view) {
    case "ALL":
      return {};
    case "OPEN":
      return { AND: [IN_WAREHOUSE, { NOT: CLOSED }] };
    case "RECEIVED":
      return ORDER_STEP_WHERE.RECEIVED;
    case "TO_COMPARE":
      return ORDER_STEP_WHERE.TO_COMPARE;
    case "READY_TO_DISPATCH":
      return ORDER_STEP_WHERE.READY_TO_DISPATCH;
    default:
      return { AND: [IN_WAREHOUSE, { status: view }] };
  }
}
