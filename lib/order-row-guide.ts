import { getEffectiveOrderStatus, getOrderNextActions, type EffectiveOrderStatusInput } from "./order-display";

/**
 * Milestone 45 (redesign Stage 3) -- what the Orders list shows per row besides the status: how long the order has
 * been in its CURRENT stage, and the one next step that moves it on. Pure and client-safe.
 *
 * Stage age is measured only from a timestamp that really marks the start of the displayed stage:
 *   Received / Picking / Waiting for SAP invoice  the latest status-history entry INTO that stored status
 *                                          (Received falls back to the order's creation: every order starts there)
 *   Dispatched                             the latest departure of a dispatch still on the road
 *   Invoiced, Partially invoiced, Delivered, Completed, Cancelled, Rejected, Draft
 *                                          not shown: no recorded timestamp marks when that stage began
 * An unknown start is null and is said so in words ("not recorded"), never shown as zero.
 *
 * The next step is a link to where the work is done; the server still enforces every gate there.
 */
export type OrderRowInput = EffectiveOrderStatusInput & {
  id: string;
  createdAt: string;
  /** createdAt of the latest OrderStatusHistory row whose toStatus is the order's current status, if any. */
  statusSince: string | null;
  /** departedAt of non-cancelled dispatches that are DEPARTED (still on the road). */
  onRoadSince: (string | null)[];
};

export type OrderRowNextStep = { label: string; href: string };
export type StageAge = { since: string; hours: number; text: string } | null;

// "Waiting for SAP invoice" starts when the order entered READY_TO_INVOICE, which is the moment it was sent (M57).
const TIMED_STAGES = new Set(["Received", "Picking", "Waiting for SAP invoice", "Dispatched"]);

export function orderStageAge(input: OrderRowInput, now: Date): StageAge {
  const { label } = getEffectiveOrderStatus(input);
  if (!TIMED_STAGES.has(label)) return null;
  let since: string | null = null;
  if (label === "Dispatched") {
    const times = input.onRoadSince.filter((t): t is string => Boolean(t)).sort();
    since = times.length ? times[times.length - 1]! : null;
  } else {
    since = input.statusSince ?? (input.status === "RECEIVED" ? input.createdAt : null);
  }
  if (!since) return null;
  const ms = now.getTime() - new Date(since).getTime();
  if (!Number.isFinite(ms)) return null;
  const hours = Math.max(0, ms / 3_600_000);
  return { since, hours, text: formatStageAge(hours) };
}

export function formatStageAge(hours: number): string {
  if (hours < 1) return "under 1h";
  if (hours < 48) return `${Math.floor(hours)}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function orderRowNextStep(input: OrderRowInput): OrderRowNextStep | null {
  const fulfil = `/fulfilment/${input.id}`;
  switch (input.status) {
    case "RECEIVED":
    case "PENDING_VERIFICATION":
    case "READY_FOR_APPROVAL":
    case "APPROVED":
      if (getOrderNextActions(input)[0]?.key === "COMPARE") return { label: "Compare with invoice", href: `/invoicing/${input.id}` };
      // M57: picking is replaced by sending the order to invoicing (warehouse form + SAP handover), done on the order page.
      return { label: "Send to invoicing", href: `/orders/${input.id}` };
    case "PICKING":
      // M58: picking is retired; an order left in it is compared with its SAP invoice.
      return { label: "Compare with invoice", href: `/invoicing/${input.id}` };
    case "READY_TO_INVOICE": {
      const first = getOrderNextActions(input)[0];
      if (!first) return null;
      if (first.key === "INVOICE") return { label: first.label, href: `/invoice-reconciliation/uploads?orderId=${input.id}` };
      if (first.key === "MARK_DONE" || first.key === "REPRINT") return { label: first.label, href: `/orders/${input.id}` };
      if (first.key === "COMPARE") return { label: first.label, href: `/invoicing/${input.id}` };
      if (first.key === "DELIVER_NO_TRIP") return { label: first.label, href: "/dispatch-list" };
      return { label: first.label, href: fulfil };
    }
    default:
      return null;
  }
}
