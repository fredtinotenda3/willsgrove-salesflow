import type { DItem } from "@/lib/director/types";

/**
 * Milestone 17C -- the deterministic "what changed / what needs a decision"
 * summary that opens every Director view (pure).
 *
 * Only structural rules: a count above zero, a figure that moved, a target
 * the business set itself. No invented thresholds -- where a line depends
 * on a review age it uses the configured management setting, and says so.
 */

export type Comparable = { label: string; current: number; previous: number | null; polarity: "up-good" | "down-good" | "neutral"; format?: (n: number) => string };

export function buildChanges(items: readonly Comparable[], priorLabel: string): DItem[] {
  const out: DItem[] = [];
  for (const c of items) {
    if (c.previous === null || c.current === c.previous) continue;
    const f = c.format ?? ((n: number) => String(n));
    const up = c.current > c.previous;
    const good = c.polarity === "neutral" ? null : (c.polarity === "up-good") === up;
    out.push({ severity: good === false ? "attention" : "info", text: `${c.label}: ${f(c.current)} (${up ? "up" : "down"} from ${f(c.previous)}, ${priorLabel})` });
  }
  return out;
}

export type DecisionInputs = {
  recommendations: { priority: "CRITICAL" | "HIGH"; title: string; id: string }[];
  pendingApprovals: { count: number; oldestHours: number | null };
  overdueAdvances: { count: number; totalUsd: string | null };
  awaitingCustomerDecision: { count: number; valueUsd: string; unpriced: number };
  invoicingBacklog: { count: number; oldestDays: number | null };
  deliveryExceptions: number;
  lossMakingOrders: number;
  pace: { label: string; percentOfTarget: number; aheadBy: number; unit: string }[];
  plannedTripsWithUnpinnedStops: number;
  slippingOrders: { count: number; ageDays: number };
};

export function buildDecisions(i: DecisionInputs): DItem[] {
  const out: DItem[] = [];
  for (const r of i.recommendations) out.push({ severity: r.priority === "CRITICAL" ? "critical" : "high", text: r.title, href: `/reports/decision-intelligence` });
  if (i.overdueAdvances.count > 0) out.push({ severity: "high", text: `${i.overdueAdvances.count} trip(s) have cash advances past the settlement deadline${i.overdueAdvances.totalUsd ? ` (USD ${i.overdueAdvances.totalUsd} issued)` : ""}.`, href: "/trips?status=UNSETTLED" });
  if (i.pendingApprovals.count > 0) out.push({ severity: "attention", text: `${i.pendingApprovals.count} approval request(s) waiting${i.pendingApprovals.oldestHours !== null ? `, oldest ${formatHours(i.pendingApprovals.oldestHours)}` : ""}.`, href: "/approvals" });
  if (i.awaitingCustomerDecision.count > 0) out.push({ severity: "attention", text: `${i.awaitingCustomerDecision.count} unavailable line(s) await the customer's decision (USD ${i.awaitingCustomerDecision.valueUsd} at order prices${i.awaitingCustomerDecision.unpriced ? `, ${i.awaitingCustomerDecision.unpriced} unpriced` : ""}) -- not yet lost.`, href: "/lost-sales" });
  if (i.invoicingBacklog.count > 0) out.push({ severity: "attention", text: `${i.invoicingBacklog.count} picked order(s) not yet invoiced${i.invoicingBacklog.oldestDays !== null ? `, oldest ${i.invoicingBacklog.oldestDays} day(s)` : ""}. Goods cannot leave until invoiced.`, href: "/orders" });
  if (i.slippingOrders.count > 0) out.push({ severity: "attention", text: `${i.slippingOrders.count} open order(s) are older than ${i.slippingOrders.ageDays} days (management review age) and not delivered.`, href: "/orders" });
  if (i.deliveryExceptions > 0) out.push({ severity: "attention", text: `${i.deliveryExceptions} delivery(ies) in the period were partly or fully rejected.`, href: "/deliveries/history" });
  if (i.lossMakingOrders > 0) out.push({ severity: "attention", text: `${i.lossMakingOrders} delivered order(s) cost more to deliver than they sold for (delivery-adjusted sales below zero).`, href: "/reports/profitability" });
  for (const p of i.pace) if (p.aheadBy < 0) out.push({ severity: "attention", text: `${p.label} is ${p.percentOfTarget}% of the weekly target, ${Math.abs(p.aheadBy)} ${p.unit} behind a straight-line pace.` });
  if (i.plannedTripsWithUnpinnedStops > 0) out.push({ severity: "info", text: `${i.plannedTripsWithUnpinnedStops} planned trip(s) have stops without a confirmed pin, so they cannot be routed.`, href: "/routes-costs?tab=locations&filter=unpinned" });
  return out;
}

export function formatHours(h: number): string {
  if (h < 48) return `${Math.round(h)} h`;
  return `${Math.floor(h / 24)} days`;
}
