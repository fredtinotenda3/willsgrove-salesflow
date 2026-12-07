import type { DItem } from "@/lib/director/types";

/**
 * Milestone 17C / 18 -- the deterministic "needs attention / what changed"
 * summary at the top of every Director tab (pure). It only uses the tab's
 * own window: a Tuesday tab never lists a Monday item. Rules are
 * structural (a count above zero, a figure that moved); nothing here is an
 * invented threshold.
 */

export type Comparable = { label: string; current: number; previous: number | null; polarity: "up-good" | "down-good" | "neutral"; format?: (n: number) => string };

export function buildChanges(items: readonly Comparable[], priorLabel: string): DItem[] {
  const out: DItem[] = [];
  for (const c of items) {
    if (c.previous === null || c.current === c.previous) continue;
    const f = c.format ?? ((n: number) => String(n));
    const up = c.current > c.previous;
    const good = c.polarity === "neutral" ? null : (c.polarity === "up-good") === up;
    out.push({ severity: good === false ? "attention" : "info", text: `${c.label}: ${f(c.current)} (${up ? "up" : "down"} from ${f(c.previous)} on ${priorLabel})` });
  }
  return out;
}

export type AttentionInputs = {
  scope: string; // "today", "on Tuesday", "this week" ...
  awaitingApproval: number;
  awaitingFulfilment: number;
  awaitingCustomerDecision: { count: number; valueUsd: string };
  confirmedLost: { count: number; valueUsd: string };
  deliveryExceptions: number;
  claimsOpened: { count: number; exposureUsd: string };
  invoicesWithoutTripCost: number;
  lossMakingOrders: number;
  plannedTrips: { reference: string; unpinned: number; savingKm: number | null }[];
  /** Live items, only passed for today's tab. */
  live?: { recommendations: { priority: "CRITICAL" | "HIGH"; title: string }[]; overdueSettlements: number };
};

export function buildAttention(i: AttentionInputs): DItem[] {
  const out: DItem[] = [];
  for (const r of i.live?.recommendations ?? []) out.push({ severity: r.priority === "CRITICAL" ? "critical" : "high", text: `${r.title} (open now)`, href: "/reports/decision-intelligence" });
  if (i.live && i.live.overdueSettlements > 0) out.push({ severity: "high", text: `${i.live.overdueSettlements} trip(s) have cash advances past the settlement deadline (now).`, href: "/trips?status=UNSETTLED" });
  if (i.awaitingApproval > 0) out.push({ severity: "attention", text: `${i.awaitingApproval} order(s) received ${i.scope} are still waiting for review or approval.`, href: "/orders" });
  if (i.awaitingFulfilment > 0) out.push({ severity: "attention", text: `${i.awaitingFulfilment} order(s) received ${i.scope} are approved but not yet dispatched.`, href: "/fulfilment" });
  if (i.awaitingCustomerDecision.count > 0) out.push({ severity: "attention", text: `${i.awaitingCustomerDecision.count} unavailable line(s) raised ${i.scope} await the customer's decision (USD ${i.awaitingCustomerDecision.valueUsd}) -- not lost yet.`, href: "/lost-sales" });
  if (i.confirmedLost.count > 0) out.push({ severity: "attention", text: `${i.confirmedLost.count} line(s) raised ${i.scope} were confirmed lost (USD ${i.confirmedLost.valueUsd}).`, href: "/lost-sales/analytics" });
  if (i.deliveryExceptions > 0) out.push({ severity: "attention", text: `${i.deliveryExceptions} delivery(ies) recorded ${i.scope} were partly or fully rejected.`, href: "/deliveries/history" });
  if (i.claimsOpened.count > 0) out.push({ severity: "attention", text: `${i.claimsOpened.count} invoice claim(s) reported ${i.scope}, USD ${i.claimsOpened.exposureUsd} potential credit.`, href: "/invoice-claims" });
  if (i.lossMakingOrders > 0) out.push({ severity: "attention", text: `${i.lossMakingOrders} order(s) on trips that left ${i.scope} cost more to deliver than they sold for.`, href: "/reports/profitability" });
  if (i.invoicesWithoutTripCost > 0) out.push({ severity: "info", text: `${i.invoicesWithoutTripCost} invoice(s) dated ${i.scope} have no trip cost yet (not dispatched, or the trip has no USD cost).` });
  for (const t of i.plannedTrips) {
    if (t.unpinned > 0) out.push({ severity: "info", text: `Planned trip ${t.reference}: ${t.unpinned} stop(s) have no confirmed pin, so it cannot be routed.`, href: "/routes-costs?tab=locations&filter=unpinned" });
    else if (t.savingKm !== null && t.savingKm > 0) out.push({ severity: "info", text: `Planned trip ${t.reference}: a different stop order is ${t.savingKm} km shorter (estimated). Review it on the trip.`, href: "/trips/planner" });
  }
  return out;
}

export function formatHours(h: number): string {
  if (h < 48) return `${Math.round(h)} h`;
  return `${Math.floor(h / 24)} days`;
}
