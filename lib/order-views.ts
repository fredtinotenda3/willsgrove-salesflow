/**
 * Orders page views (client-safe constants). Milestone 65: the tabs are the steps an order passes through, in order,
 * and each order is in exactly one step (lib/order-stage-where.ts ORDER_STEP_WHERE):
 *
 *   Received -> To compare -> Ready to dispatch -> Out for delivery -> Delivered
 *
 * Orders out for delivery and delivered ones have their own pages; the cards link there.
 */
export const ORDER_VIEWS = [
  "OPEN",
  "ALL",
  "AWAITING_ACCEPTANCE",
  "RECEIVED",
  "TO_COMPARE",
  "READY_TO_DISPATCH",
  "PENDING_VERIFICATION",
  "READY_FOR_APPROVAL",
  "APPROVED",
  "REJECTED",
  "CANCELLED",
] as const;

/**
 * The tabs shown. PENDING_VERIFICATION, READY_FOR_APPROVAL, APPROVED and REJECTED stay valid views for links and the
 * API, but nothing in the app moves an order into those states today.
 */
export const ORDER_TABS = ["OPEN", "AWAITING_ACCEPTANCE", "RECEIVED", "TO_COMPARE", "READY_TO_DISPATCH", "CANCELLED", "ALL"] as const satisfies readonly (typeof ORDER_VIEWS)[number][];

export type OrderView = (typeof ORDER_VIEWS)[number];

export const ORDER_VIEW_LABELS: Record<OrderView, string> = {
  OPEN: "All open",
  ALL: "Every order",
  AWAITING_ACCEPTANCE: "Awaiting acceptance (portal)",
  RECEIVED: "Received",
  TO_COMPARE: "To compare",
  READY_TO_DISPATCH: "Ready to dispatch",
  PENDING_VERIFICATION: "Pending Verification",
  READY_FOR_APPROVAL: "Ready for Approval",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  CANCELLED: "Cancelled",
};

export function isOrderView(value: string): value is OrderView {
  return (ORDER_VIEWS as readonly string[]).includes(value);
}
