/**
 * Where an order lives in the app, by stage (client-safe constants).
 *
 *   Orders page    intake -> approval -> picked/invoiced, until it leaves the warehouse
 *   Picking page   status PICKING only
 *   Dispatch page  out for delivery (a dispatch has DEPARTED, not yet all delivered)
 *   Delivered      every live dispatch delivered (Delivered Orders page)
 *
 * The Orders page tabs below are "views" over that first stage. "Dispatched"
 * and "Picking" are not tabs here -- those orders are on their own pages; the
 * summary cards link there.
 */
export const ORDER_VIEWS = [
  "OPEN",
  "RECEIVED",
  "PENDING_VERIFICATION",
  "READY_FOR_APPROVAL",
  "APPROVED",
  "READY_TO_INVOICE",
  "INVOICED",
  "REJECTED",
  "CANCELLED",
] as const;

export type OrderView = (typeof ORDER_VIEWS)[number];

export const ORDER_VIEW_LABELS: Record<OrderView, string> = {
  OPEN: "All open",
  RECEIVED: "Received",
  PENDING_VERIFICATION: "Pending Verification",
  READY_FOR_APPROVAL: "Ready for Approval",
  APPROVED: "Approved",
  READY_TO_INVOICE: "Ready to Invoice",
  INVOICED: "Invoiced – awaiting dispatch",
  REJECTED: "Rejected",
  CANCELLED: "Cancelled",
};

export function isOrderView(value: string): value is OrderView {
  return (ORDER_VIEWS as readonly string[]).includes(value);
}
