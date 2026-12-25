import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { listUnsettledAdvances } from "@/lib/trips/queries";

/**
 * Milestone 17C -- the facts behind the Director views. Two kinds, never
 * mixed: PERIOD facts (things that happened inside a window) and POSITIONS
 * (what is open right now, regardless of when it started). Money is USD
 * (the pricing currency); other currencies are counted, never added.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const OPEN_ORDER_STATUSES = ["AWAITING_ACCEPTANCE", "RECEIVED", "PENDING_VERIFICATION", "READY_FOR_APPROVAL", "APPROVED", "PICKING", "READY_TO_INVOICE"] as const;
const OPEN_CLAIM_STATUSES = ["OPEN", "UNDER_INVESTIGATION", "AWAITING_CUSTOMER", "AWAITING_INTERNAL_ACTION", "APPROVED", "PARTIALLY_RESOLVED"] as const;

export async function positions(now: Date, includeDemo: boolean, slippingAgeDays: number) {
  const demo = includeDemo ? {} : { isDemo: false };
  const [backlogOrders, openOrders, approvals, unsettled, openClaims, awaiting, recs, plannedTrips, readyToDispatch] = await Promise.all([
    prisma.customerOrder.findMany({
      where: { status: "READY_TO_INVOICE", matchedSapInvoices: { none: { isCancelledOrReversed: false } }, ...demo },
      select: { id: true, reference: true, customer: { select: { name: true } }, statusHistory: { where: { toStatus: "READY_TO_INVOICE" }, orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true } }, updatedAt: true },
      take: 2000,
    }),
    prisma.customerOrder.findMany({
      where: { status: { in: [...OPEN_ORDER_STATUSES] }, dispatchRecords: { none: { status: "DELIVERED" } }, ...demo },
      select: { id: true, reference: true, createdAt: true, status: true, customer: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
      take: 5000,
    }),
    prisma.approvalRequest.findMany({ where: { status: "PENDING" }, select: { createdAt: true, module: true } }),
    listUnsettledAdvances(includeDemo),
    prisma.invoiceClaim.findMany({ where: { status: { in: [...OPEN_CLAIM_STATUSES] }, ...demo }, select: { createdAt: true } }),
    prisma.unfulfilledDemand.findMany({ where: { status: { in: ["PENDING_DECISION", "AWAITING_SUPPLY"] }, outstandingQuantity: { gt: 0 }, ...demo }, select: { createdAt: true } }),
    prisma.decisionRecommendation.findMany({ where: { status: { in: ["OPEN", "ACKNOWLEDGED", "IN_PROGRESS"] }, priority: { in: ["CRITICAL", "HIGH"] }, ...demo }, orderBy: [{ priority: "asc" }, { createdAt: "asc" }], take: 20, select: { id: true, priority: true, title: true } }),
    prisma.trip.findMany({
      where: { status: "PLANNED", ...demo },
      orderBy: [{ plannedDepartureAt: "asc" }, { createdAt: "asc" }],
      take: 200,
      select: { id: true, reference: true, plannedDepartureAt: true, vehicle: { select: { registrationNumber: true } }, driver: { select: { name: true } }, corridor: { select: { name: true } }, stops: { select: { customerLocation: { select: { geoBasis: true } }, dispatchRecords: { select: { status: true } } } } },
    }),
    prisma.customerOrder.count({ where: { status: "READY_TO_INVOICE", matchedSapInvoices: { some: { isCancelledOrReversed: false } }, dispatchRecords: { none: { status: { not: "CANCELLED" } } }, ...demo } }),
  ]);

  const ageDays = (d: Date) => Math.floor((now.getTime() - d.getTime()) / 86400000);
  const backlog = backlogOrders.map((o) => ({ id: o.id, reference: o.reference, customer: o.customer.name, since: o.statusHistory[0]?.createdAt ?? o.updatedAt })).sort((a, b) => a.since.getTime() - b.since.getTime());
  const buckets = [
    { label: "0-1 days", min: 0, max: 1 },
    { label: "2-3 days", min: 2, max: 3 },
    { label: "4-7 days", min: 4, max: 7 },
    { label: "8-14 days", min: 8, max: 14 },
    { label: "over 14 days", min: 15, max: Infinity },
  ].map((b) => ({ label: b.label, count: openOrders.filter((o) => ageDays(o.createdAt) >= b.min && ageDays(o.createdAt) <= b.max).length }));
  const slipping = openOrders.filter((o) => ageDays(o.createdAt) > slippingAgeDays);
  const overdue = unsettled.rows.filter((r) => r.overdue);
  const usdOverdue = overdue.flatMap((r) => r.issued.filter((i) => i.currency === "USD")).reduce((s, i) => s.plus(i.amount), D(0));
  const oldestApproval = approvals.reduce<Date | null>((m, a) => (m === null || a.createdAt < m ? a.createdAt : m), null);
  const oldestClaim = openClaims.reduce<Date | null>((m, a) => (m === null || a.createdAt < m ? a.createdAt : m), null);
  const oldestAwaiting = awaiting.reduce<Date | null>((m, a) => (m === null || a.createdAt < m ? a.createdAt : m), null);

  return {
    invoicingBacklog: { count: backlog.length, oldestDays: backlog[0] ? ageDays(backlog[0].since) : null, rows: backlog.slice(0, 50).map((b) => ({ ...b, ageDays: ageDays(b.since) })) },
    openOrders: { count: openOrders.length, buckets, slipping: { count: slipping.length, ageDays: slippingAgeDays, rows: slipping.slice(0, 50).map((o) => ({ id: o.id, reference: o.reference, customer: o.customer.name, status: o.status, ageDays: ageDays(o.createdAt) })) } },
    approvals: { count: approvals.length, oldestHours: oldestApproval ? (now.getTime() - oldestApproval.getTime()) / 3600000 : null, byModule: Object.entries(approvals.reduce<Record<string, number>>((m, a) => ((m[a.module] = (m[a.module] ?? 0) + 1), m), {})) },
    unsettled: { count: unsettled.rows.length, overdueCount: overdue.length, overdueUsd: overdue.length ? usdOverdue.toFixed(2) : null, totals: unsettled.totals, dueHours: unsettled.dueHours, rows: unsettled.rows },
    openClaims: { count: openClaims.length, oldestDays: oldestClaim ? ageDays(oldestClaim) : null },
    awaitingDecisions: { count: awaiting.length, oldestDays: oldestAwaiting ? ageDays(oldestAwaiting) : null },
    recommendations: recs.map((r) => ({ id: r.id, priority: r.priority as "CRITICAL" | "HIGH", title: r.title })),
    plannedTrips: plannedTrips.map((t) => {
      const live = t.stops.filter((s) => s.dispatchRecords.some((d) => d.status !== "CANCELLED"));
      return { id: t.id, reference: t.reference, plannedDepartureAt: t.plannedDepartureAt, vehicle: t.vehicle.registrationNumber, driver: t.driver.name, corridor: t.corridor?.name ?? null, stops: live.length, unpinned: live.filter((s) => s.customerLocation?.geoBasis !== "ACTUAL_PIN").length };
    }),
    readyToDispatch,
  };
}

export type Positions = Awaited<ReturnType<typeof positions>>;
