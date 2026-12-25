import "server-only";
import { getSettingValues } from "@/lib/admin/settings-store";
import { localDate, type DirectorWindow } from "@/lib/director/period";
import type { WindowFacts } from "@/lib/director/day-facts";
import { livePositions } from "@/lib/director/day-facts";
import { positions } from "@/lib/director/queries";
import { approvalIsRecorded, creditNotesIn, ladderOrderValues, ordersAwaitingApproval, overdueDeliveries, pendingApprovalRequests } from "@/lib/director/brief-queries";
import { buildBrief, buildCompleteness, buildLadder, buildMoney, buildNeedsYou, type DirectorBrief } from "@/lib/director/brief";

/**
 * Milestone 41 -- assembles the Director's briefing for one tab from the facts the report already loaded (f, p) plus
 * the few it did not (order values, the approval queue, credit notes, positions now). "Needs you" and the unsettled
 * cash are positions NOW on every tab: a decision waiting today is shown whichever day the Director is looking at.
 */
export async function assembleBrief(w: DirectorWindow, f: WindowFacts, p: WindowFacts, scope: string, now: Date, includeDemo: boolean, canSeeCosts: boolean): Promise<DirectorBrief> {
  const settings = await getSettingValues();
  const slippingDays = settings["management.outstandingOrderAgeDays"] ?? 14;
  const [values, approvals, pos, live, credits, approvalRecorded, approvalRequests, overdue] = await Promise.all([
    ladderOrderValues(w.current, includeDemo),
    ordersAwaitingApproval(now, includeDemo),
    positions(now, includeDemo, slippingDays),
    livePositions(includeDemo),
    creditNotesIn(includeDemo, localDate(w.current.from), localDate(new Date(w.current.to.getTime() - 1))),
    approvalIsRecorded(includeDemo),
    pendingApprovalRequests(now, includeDemo),
    overdueDeliveries(localDate(now), includeDemo),
  ]);

  const s = f.contribution.summary;
  // The dates the buying costs of the fully costed trips were read as of (shown beside the figure).
  const complete = f.contribution.trips.filter((t) => t.status === "COMPLETE");
  const oldest = complete.map((t) => t.oldestCostDate).filter((d): d is string => d !== null).sort()[0] ?? null;
  const newest = complete.map((t) => t.newestCostDate).filter((d): d is string => d !== null).sort().at(-1) ?? null;
  const contribution = canSeeCosts ? { completeTrips: s.completeTrips, amount: s.completeAmount, provisional: s.provisionalTrips, partialTrips: s.partialTrips, partialAmount: s.partialAmount, notComputed: s.notComputedTrips, trips: s.trips, costDates: oldest && newest ? { oldest, newest } : null } : null;

  const unsettledUsd = pos.unsettled.rows.flatMap((r) => r.issued.filter((x) => x.currency === "USD")).reduce((a, x) => a + Number(x.amount), 0);

  const needsYou = buildNeedsYou({
    awaitingApproval: approvals.rows,
    invoicingBacklog: { count: pos.invoicingBacklog.count, oldestDays: pos.invoicingBacklog.oldestDays, first: pos.invoicingBacklog.rows[0] ? { id: pos.invoicingBacklog.rows[0].id, reference: pos.invoicingBacklog.rows[0].reference, customer: pos.invoicingBacklog.rows[0].customer } : null },
    unsettled: pos.unsettled.rows.map((r) => ({ tripId: r.tripId, reference: r.reference, issuedUsd: r.issued.find((x) => x.currency === "USD")?.amount ?? null, otherCurrencies: r.issued.filter((x) => x.currency !== "USD").map((x) => `${x.currency} ${x.amount}`), ageHours: r.ageHours, overdue: r.overdue })),
    openClaims: { count: live.openClaims, exposureUsd: live.exposureUsd, oldestDays: pos.openClaims.oldestDays },
    customerDecisions: { count: pos.awaitingDecisions.count, oldestDays: pos.awaitingDecisions.oldestDays },
    slipping: { count: pos.openOrders.slipping.count, ageDays: slippingDays, oldest: pos.openOrders.slipping.rows[0] ? { id: pos.openOrders.slipping.rows[0].id, reference: pos.openOrders.slipping.rows[0].reference, customer: pos.openOrders.slipping.rows[0].customer, ageDays: pos.openOrders.slipping.rows[0].ageDays } : null },
    missingCosts: canSeeCosts ? { lines: s.missingCostLines, trips: s.partialTrips } : null,
    recommendations: pos.recommendations,
    approvalUrgentDays: 1,
    approvalRequests,
    overdue,
  });

  const completeness = buildCompleteness({
    trips: { total: s.trips, complete: s.completeTrips, partial: s.partialTrips, notComputed: s.notComputedTrips, provisional: s.provisionalTrips },
    missingCostLines: s.missingCostLines,
    invoicesWithoutTripCost: f.invoiced.count - f.invoiced.combined.invoices,
    unpricedPickingLines: f.picking.unpricedLines,
    unpricedOrderLines: values.ordered.unpricedLines,
    canSeeCosts,
  });

  const ladder = buildLadder({
    scope,
    approvalRecorded,
    ordered: values.ordered,
    approved: values.approved,
    delivered: { valueUsd: f.deliveries.salesUsd, deliveries: f.deliveries.count, unpricedLines: f.deliveries.unpricedLines },
    invoiced: { valueUsd: f.invoiced.usdTotal, invoices: f.invoiced.usdCount, otherCurrencyInvoices: f.invoiced.otherCurrency, notAdded: f.invoiced.usdNotAdded },
  });

  const money = buildMoney({
    scope,
    invoiced: { usd: f.invoiced.usdTotal, count: f.invoiced.usdCount, otherCurrency: f.invoiced.otherCurrency, notAdded: f.invoiced.usdNotAdded },
    contribution,
    lost: { confirmedUsd: f.lost.confirmed.value, confirmedCount: f.lost.confirmed.count, awaitingUsd: f.lost.awaiting.value, awaitingCount: f.lost.awaiting.count },
    claims: { raisedUsd: f.claims.exposureUsd, raisedCount: f.claims.opened, openNowUsd: live.exposureUsd, openNowCount: live.openClaims, otherCurrencies: f.claims.exposureOther.map((e) => `${e.currency} ${e.amount}`) },
    returnsAtDeliveryUsd: f.deliveries.rejectedUsd,
    creditNotes: { usd: credits.usd, count: credits.usdCount, otherCurrency: credits.otherCurrency },
    unsettledCashUsd: pos.unsettled.rows.length ? unsettledUsd.toFixed(2) : "0.00",
    unsettledTrips: pos.unsettled.rows.length,
  });

  const sentences = buildBrief({
    scope,
    priorLabel: w.comparison.label,
    invoiced: { current: Number(f.invoiced.usdTotal), previous: Number(p.invoiced.usdTotal) },
    ordersReceived: { current: f.orders.received, previous: p.orders.received },
    shortage: { unavailableUsd: Number(f.picking.unavailableValue), availabilityRate: f.picking.availabilityRate, confirmedLostUsd: Number(f.lost.confirmed.value), awaitingUsd: Number(f.lost.awaiting.value) },
    rejections: { deliveries: f.deliveries.exceptions, rejectedUsd: Number(f.deliveries.rejectedUsd) },
    contribution: contribution ? { completeTrips: contribution.completeTrips, amountUsd: Number(contribution.amount), provisional: contribution.provisional, partialTrips: contribution.partialTrips } : null,
    needsYou,
    completeness,
  });

  return { sentences, ladder, needsYou, money, completeness, canSeeCosts };
}
