import "server-only";
import { prisma } from "@/lib/prisma";
import { getSettingValues } from "@/lib/admin/settings-store";
import { suggestTripStopOrder } from "@/lib/maps/trip-route";
import { DAY_KEYS, DAY_NAMES, addDays, directorWindow, localDate, monthLabel, startOfLocalDay, paceToTarget, percentChange, BUSINESS_TIME_ZONE_LABEL, type DayKey, type DirectorView, type Window } from "@/lib/director/period";
import { livePositions, windowFacts, type WindowFacts } from "@/lib/director/day-facts";
import { positions } from "@/lib/director/queries";
import { buildAttention, buildChanges, type Comparable } from "@/lib/director/summary";
import { assembleBrief } from "@/lib/director/brief-build";
import { assembleAnalysis } from "@/lib/director/analysis-build";
import type { DChart, DCompleteness, DirectorReport, DKpi, DSection } from "@/lib/director/types";

/**
 * Milestone 18 -- the Director's Command Centre: one tab per business day
 * (Monday to Saturday, Sunday when there was activity) and a weekly summary.
 * A day tab shows ONLY what happened that day; the weekly summary adds the
 * days up. Callers MUST have passed requireManagementReportAccess.
 */

const money = (v: string | number | null | undefined) => (v === null || v === undefined ? "—" : `USD ${Number(v).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const pct = (v: number | null) => (v === null ? "—" : `${v}%`);
const n = (v: number) => v.toLocaleString("en-GB");
const num = (v: string) => Number(v);

// Fixed colour tokens, one meaning each, used in every chart and legend.
export const COLORS = {
  orders: "var(--chart-1)",
  rate: "#17251E",
  requested: "#4C78A8",
  unavailable: "#E45756",
  moneyIn: "#2E8B57",
  delivered: "#72B7B2",
  confirmedLost: "#B22222",
  awaiting: "#F2A541",
  rejected: "#E45756",
  tripCost: "#8E6C8A",
  claims: "#D4A017",
  after: "#3A7D44",
} as const;

function kpi(label: string, value: string, previous: string | null, change: number | null, polarity: DKpi["polarity"], basis: string, tone?: DKpi["tone"]): DKpi {
  return { label, value, previous, change, polarity, basis, tone };
}

function headline(f: WindowFacts, p: WindowFacts | null, scope: string): DKpi[] {
  const ch = (a: number | null, b: number | null) => (a === null || b === null ? null : percentChange(a, b));
  return [
    kpi("Orders received", n(f.orders.received), p ? n(p.orders.received) : null, p ? percentChange(f.orders.received, p.orders.received) : null, "up-good", `Orders received ${scope}`),
    kpi("Orders started", pct(f.orders.approvalRate), p ? pct(p.orders.approvalRate) : null, ch(f.orders.approvalRate, p?.orders.approvalRate ?? null), "up-good", `Of the ${f.orders.received} order(s) received ${scope}, the share now in picking or further along (SalesFlow records no separate approval step)`),
    kpi("Picking availability rate", pct(f.picking.availabilityRate), p ? pct(p.picking.availabilityRate) : null, ch(f.picking.availabilityRate, p?.picking.availabilityRate ?? null), "up-good", `Found / requested quantity, ${f.picking.lines} picking line(s) started ${scope}`),
    kpi("Orders awaiting fulfilment", n(f.orders.awaitingFulfilment), p ? n(p.orders.awaitingFulfilment) : null, null, "down-good", `Orders received ${scope} that are in picking but not yet dispatched`),
    kpi("Delivery acceptance rate", pct(f.deliveries.acceptanceRate), p ? pct(p.deliveries.acceptanceRate) : null, ch(f.deliveries.acceptanceRate, p?.deliveries.acceptanceRate ?? null), "up-good", `Accepted / dispatched quantity, ${f.deliveries.count} delivery(ies) recorded ${scope}`),
    kpi("Money invoiced", money(f.invoiced.usdTotal), p ? money(p.invoiced.usdTotal) : null, p ? percentChange(num(f.invoiced.usdTotal), num(p.invoiced.usdTotal)) : null, "up-good", `${f.invoiced.usdCount} USD invoice(s) dated ${scope}${f.invoiced.otherCurrency ? `; ${f.invoiced.otherCurrency} in other currencies not added` : ""}`, "money-in"),
    kpi("Lost through unavailability", money(f.picking.unavailableValue), p ? money(p.picking.unavailableValue) : null, p ? percentChange(num(f.picking.unavailableValue), num(p.picking.unavailableValue)) : null, "down-good", `Requested but not found at picking ${scope}, at order prices; of lines raised, ${money(f.lost.confirmed.value)} confirmed lost and ${money(f.lost.awaiting.value)} awaiting the customer`, "money-out"),
    kpi("Invoice claims reported", n(f.claims.opened), p ? n(p.claims.opened) : null, null, "down-good", `${f.claims.stillOpen} of them still open`),
    kpi("Claims financial exposure", money(f.claims.exposureUsd), p ? money(p.claims.exposureUsd) : null, null, "down-good", `Potential credit on the claims reported ${scope}${f.claims.exposureOther.length ? `; also ${f.claims.exposureOther.map((e) => `${e.currency} ${e.amount}`).join(", ")}` : ""}`, "money-out"),
    kpi("Trip cost", money(f.trips.costUsd), p ? money(p.trips.costUsd) : null, p ? percentChange(num(f.trips.costUsd), num(p.trips.costUsd)) : null, "down-good", `${f.trips.departed} trip(s) that left ${scope} (actual once settled, advance before)`, "money-out"),
    kpi("Contribution after goods and delivery", money(f.contribution.summary.completeAmount), p ? money(p.contribution.summary.completeAmount) : null, p ? percentChange(num(f.contribution.summary.completeAmount), num(p.contribution.summary.completeAmount)) : null, "up-good", `Sales minus goods cost, write-offs and trip cash cost, for the ${f.contribution.summary.completeTrips} trip(s) ${scope} with every line costed (${f.contribution.summary.provisionalTrips} provisional). ${f.contribution.summary.partialTrips} partial and ${f.contribution.summary.notComputedTrips} not computed trip(s) are not in it. Not full profit: overheads are excluded`, "money-in"),
  ];
}

function pipelineChart(f: WindowFacts, scope: string): DChart {
  return {
    kind: "hbars",
    title: `Where the orders received ${scope} are now`,
    howToRead: "Each bar counts orders received in this period by the stage they have reached now. Hover for the exact count.",
    format: "count",
    series: [{ key: "orders", label: "Orders", color: COLORS.orders }],
    rows: f.orders.pipeline.filter((s) => s.count > 0 || ["AWAITING_APPROVAL", "APPROVED", "READY_TO_INVOICE", "DELIVERED"].includes(s.key)).map((s) => ({ label: s.label, values: { orders: s.count } })),
    emptyText: `No order was received ${scope}.`,
  };
}

function moneyChart(f: WindowFacts, scope: string): DChart {
  const row = (label: string, inV: number | null, outV: number | null) => ({ label, values: { in: inV, out: outV } });
  return {
    kind: "hbars",
    title: `Money in against money lost or spent ${scope}`,
    howToRead: "Green bars are money coming in, red bars money lost or spent. They are different things and are never added together. Hover for exact USD.",
    format: "usd",
    series: [
      { key: "in", label: "Money in", color: COLORS.moneyIn, stack: "m" },
      { key: "out", label: "Money lost or spent", color: COLORS.unavailable, stack: "m" },
    ],
    rows: [
      row("Invoiced", num(f.invoiced.usdTotal), null),
      row("Delivered (accepted)", num(f.deliveries.salesUsd), null),
      row("Unavailable at picking", null, num(f.picking.unavailableValue)),
      row("Confirmed lost", null, num(f.lost.confirmed.value)),
      row("Awaiting customer decision", null, num(f.lost.awaiting.value)),
      row("Rejected at delivery", null, num(f.deliveries.rejectedUsd)),
      row("Claims exposure", null, num(f.claims.exposureUsd)),
      row("Trip cost", null, num(f.trips.costUsd)),
    ],
    emptyText: `No money moved ${scope}.`,
  };
}

function requestedChart(f: WindowFacts, scope: string): DChart {
  return {
    kind: "hbars",
    title: `Requested against unavailable, by product (${scope})`,
    howToRead: "For the 10 products with the most value short: the value requested at picking (blue) and the part that was not available (red), at order prices.",
    format: "usd",
    series: [
      { key: "requested", label: "Requested", color: COLORS.requested },
      { key: "unavailable", label: "Unavailable", color: COLORS.unavailable },
    ],
    rows: f.picking.byProduct.slice(0, 10).map((p) => ({ label: p.name, values: { requested: p.requestedValue, unavailable: p.unavailableValue } })),
    emptyText: `No picking started ${scope}.`,
  };
}

function invoiceTripChart(f: WindowFacts, scope: string): DChart {
  const rows = f.invoiced.rows.filter((r) => r.invoiceTotal !== null && r.currency.toUpperCase() === "USD").slice(0, 15);
  return {
    kind: "hbars",
    title: `Each invoice against the trip cost of delivering it (${scope})`,
    howToRead: "Per invoice, named by its customer: the invoice value and its share of the trip cost (the trip's cost split by the trip's allocation method). Hover for the invoice number. No bar for trip cost = not on a trip yet, or the trip has no cost recorded.",
    format: "usd",
    series: [
      { key: "invoice", label: "Invoice value", color: COLORS.moneyIn },
      { key: "trip", label: "Trip cost share", color: COLORS.tripCost },
    ],
    rows: rows.map((r) => ({ label: `${r.customer} · ${r.invoiceNumber}`, values: { invoice: num(r.invoiceTotal!), trip: r.tripCostShare === null ? null : num(r.tripCostShare) } })),
    emptyText: `No USD invoice is dated ${scope}.`,
  };
}

function invoiceSection(f: WindowFacts, scope: string): DSection {
  const c = f.invoiced.combined;
  return {
    id: "invoices-trips",
    title: "Invoices and what it cost to deliver them",
    howToRead: `Every invoice dated ${scope}, with the trip that carried the order and the order's share of that trip's cost. "After delivery cost" = invoice value minus that share.`,
    kpis: [
      kpi("Invoices with a trip cost", `${c.invoices} of ${f.invoiced.count}`, null, null, "neutral", "The rest are not on a trip yet, or the trip has no USD cost"),
      kpi("Invoiced (those invoices)", money(c.invoiced), null, null, "up-good", "USD", "money-in"),
      kpi("Trip cost of delivering them", money(c.tripCost), null, null, "down-good", "Allocated trip cost, USD", "money-out"),
      kpi("After delivery cost", money(c.afterDeliveryCost), null, null, "up-good", "Invoiced minus trip cost, combined", "money-in"),
    ],
    charts: [invoiceTripChart(f, scope)],
    table: {
      columns: ["Invoice", "Order", "Customer", "Invoice value", "Trip", "Trip cost share", "Cost basis", "After delivery cost"],
      rows: f.invoiced.rows.map((r) => [r.invoiceNumber, r.orderReference ?? "not matched", r.customer, r.invoiceTotal === null ? "no total" : `${r.currency} ${Number(r.invoiceTotal).toFixed(2)}`, r.tripReference ?? "—", r.tripCostShare === null ? "—" : money(r.tripCostShare), r.costBasis, r.afterDeliveryCost === null ? "—" : money(r.afterDeliveryCost)]),
      emptyText: `No invoice is dated ${scope}.`,
      // The trip page carries the profit graphs for the whole trip and each of its invoices.
      rowHrefs: f.invoiced.rows.map((r) => (r.tripId ? `/trips/${r.tripId}` : r.orderId ? `/orders/${r.orderId}` : null)),
    },
    completeness: { subject: "invoices", total: f.invoiced.count, parts: [{ label: "with trip cost", count: c.invoices, tone: "good" }, { label: "no trip cost yet", count: f.invoiced.count - c.invoices, tone: "warn" }] },
  };
}

function contributionChart(trips: WindowFacts["contribution"]["trips"], scope: string): DChart {
  const done = trips.filter((t) => t.status === "COMPLETE" && t.contribution !== null).slice(0, 12);
  return {
    kind: "hbars",
    title: `Where each trip's sales went (${scope})`,
    howToRead: "Per trip with every line priced and costed: sales (TSP), what the goods cost (TPP), the trip cost (fuel, tolls, allowance) and the contribution left. Open a trip from the table below for the full breakdown and each invoice. Overheads are not included.",
    format: "usd",
    series: [
      { key: "tsp", label: "Sales (TSP)", color: COLORS.moneyIn },
      { key: "tpp", label: "Goods cost (TPP)", color: COLORS.unavailable },
      { key: "trip", label: "Trip cost", color: COLORS.tripCost },
      { key: "net", label: "Contribution", color: COLORS.requested },
    ],
    rows: done.map((t) => ({ label: t.reference, values: { tsp: num(t.tsp), tpp: num(t.tppCosted), trip: t.tripCost === null ? null : num(t.tripCost), net: num(t.contribution!) } })),
    emptyText: `No trip with every line costed left ${scope}.`,
  };
}

function contributionSection(f: WindowFacts, scope: string): DSection {
  const c = f.contribution;
  const s = c.summary;
  const rows = c.trips.slice().sort((a, b) => a.date.localeCompare(b.date) || a.reference.localeCompare(b.reference));
  const notes: string[] = [
    "Contribution = sales minus the cost of the goods, minus written-off rejected goods, minus the trip's cash cost. Overheads (depreciation, insurance, driver pay beyond the allowance, warehouse costs) are not included, so it is not full profit.",
    "Goods cost is the latest dated purchase price on or before the trip date. Fresh produce prices move daily and differ by supplier, so check the cost dates on the trip page.",
    "Spoilage and shrinkage in the warehouse are not captured yet.",
  ];
  if (s.provisionalTrips > 0) notes.push(`${s.provisionalTrips} trip(s) use the cash advance as the trip cost because they are not settled yet: provisional.`);
  if (s.unaccountedTrips > 0) notes.push(`${s.unaccountedTrips} settled trip(s) do not balance: cash was handed out that the settlement does not account for (or the crew overspent). Their trip cost is the recorded spend, so check them.`);
  if (s.partialTrips > 0) notes.push(`${s.partialTrips} trip(s) are partial: ${s.missingCostLines} line(s) have no purchase cost. Their partial figure (${money(s.partialAmount)}) is shown apart and is not in the complete total.`);
  if (s.notComputedTrips > 0) notes.push(`${s.notComputedTrips} trip(s) could not be computed (no price, no cost or no trip cost recorded).`);
  if (s.dispositionNotRecorded > 0) notes.push(`Disposition not recorded on ${s.dispositionNotRecorded} rejected line(s); that stock is treated as back in stock until staff record it.`);
  if (c.invoiceDiffers > 0) notes.push(`${c.invoiceDiffers} invoice(s) have a total that differs from their order. Review them.`);
  if (c.invoiceNotOnOne > 0) notes.push(`${c.invoiceNotOnOne} invoice(s) cover several orders and were not compared to one order.`);
  if (c.truncated) notes.push("Only the first 2000 trips of the period are included.");
  return {
    id: "contribution",
    title: "Contribution after goods and delivery",
    howToRead: `Trips that left ${scope}. Only trips with every line priced and costed are added into the complete total; a trip missing a cost is partial and is never mixed in. USD only.`,
    kpis: [
      kpi("Contribution (complete trips)", money(s.completeAmount), null, null, "up-good", `${s.completeTrips} trip(s) with every line costed; ${s.settledTrips} settled, ${s.provisionalTrips} provisional`, "money-in"),
      kpi("Partial (costed lines only)", money(s.partialAmount), null, null, "neutral", `${s.partialTrips} trip(s) with ${s.missingCostLines} line(s) lacking a cost`),
      kpi("Written off", money(s.writeOff), null, null, "down-good", "Rejected goods recorded as thrown away, at purchase cost", "money-out"),
    ],
    table: {
      columns: ["Trip", "Date", "Basis", "Sales", "Goods cost", "Write-off", "Trip cost", "Contribution per trip", "Missing cost lines"],
      rows: rows.map((t) => [t.reference, t.date, t.basis === "SETTLED" ? "Settled" : t.basis === "PROVISIONAL" ? "Provisional" : "No trip cost", money(t.tsp), money(t.tppCosted), money(t.writeOff), t.tripCost === null ? "—" : money(t.tripCost), t.status === "COMPLETE" ? money(t.contribution!) : t.status === "PARTIAL" ? `${money(t.partial!.amount)} (partial)` : "not computed", String(t.missingCostLines)]),
      emptyText: `No trip left ${scope}.`,
      rowHrefs: rows.map((t) => `/trips/${t.tripId}`),
    },
    charts: [contributionChart(rows, scope)],
    completeness: { subject: "trips", total: s.trips, parts: [{ label: "complete", count: s.completeTrips, tone: "good" }, { label: "partial (a line has no cost)", count: s.partialTrips, tone: "warn" }, { label: "not computed", count: s.notComputedTrips, tone: "missing" }] },
    notes,
    links: [{ label: "What Contribution means and its limits", href: "/trips/contribution-guide" }],
  };
}

function tripCompleteness(f: WindowFacts, subject: string): DCompleteness {
  return { subject, total: f.trips.departed, parts: [{ label: "settled (actual cost)", count: f.trips.settled, tone: "good" }, { label: "provisional (advance/standard)", count: f.trips.departed - f.trips.settled - f.trips.noCost, tone: "warn" }, { label: "no USD cost", count: f.trips.noCost, tone: "missing" }] };
}

async function plannedTripsIn(w: Window, includeDemo: boolean) {
  const trips = await prisma.trip.findMany({ where: { status: "PLANNED", plannedDepartureAt: { gte: w.from, lt: w.to }, ...(includeDemo ? {} : { isDemo: false }) }, orderBy: { plannedDepartureAt: "asc" }, take: 30, select: { id: true, reference: true, vehicle: { select: { registrationNumber: true } }, driver: { select: { name: true } }, stops: { select: { customerLocation: { select: { geoBasis: true } }, dispatchRecords: { select: { status: true } } } } } });
  return Promise.all(
    trips.map(async (t) => {
      const live = t.stops.filter((s) => s.dispatchRecords.some((d) => d.status !== "CANCELLED"));
      const unpinned = live.filter((s) => s.customerLocation?.geoBasis !== "ACTUAL_PIN").length;
      const s = unpinned === 0 && live.length > 1 ? await suggestTripStopOrder(t.id) : null;
      return { id: t.id, reference: t.reference, vehicle: t.vehicle.registrationNumber, driver: t.driver.name, stops: live.length, unpinned, currentKm: s?.ok ? s.currentKm : null, suggestedKm: s?.ok ? s.suggestedKm : null, savingKm: s?.ok && !s.sameOrder ? s.differenceKm : s?.ok ? 0 : null };
    })
  );
}

function routeSection(f: WindowFacts, planned: Awaited<ReturnType<typeof plannedTripsIn>>, scope: string): DSection {
  return {
    id: "trips-routes",
    title: "Trips and routes",
    howToRead: `Trips that left ${scope} with what they carried and cost, and trips planned to leave ${scope} with a shorter stop order where one was found (estimated distances). The route planner groups every order waiting to be dispatched into suggested runs.`,
    kpis: [
      kpi("Trips that left", n(f.trips.departed), null, null, "neutral", "Departed in the period"),
      kpi("Sales they carried", money(f.trips.salesUsd), null, null, "up-good", "Trips with a USD cost and priced orders", "money-in"),
      kpi("Their cost", money(f.trips.costUsd), null, null, "down-good", "Actual once settled", "money-out"),
      kpi("After delivery cost", money(f.trips.deliveryAdjustedUsd), null, null, "up-good", "Sales minus trip cost (delivery-adjusted)", "money-in"),
    ],
    table: {
      columns: ["Trip", "Corridor", "Vehicle", "Driver", "Drops", "Sales", "Cost (basis)", "After delivery cost", "Km (basis)"],
      rowHrefs: f.trips.rows.map((t) => `/trips/${t.tripId}`),
      rows: f.trips.rows.map((t) => [t.reference, t.corridorName ?? "—", t.vehicleLabel, t.driverName, String(t.drops), money(t.sales), t.cost === null ? "no USD cost" : `${money(t.cost)} (${t.costBases.join("+").toLowerCase()})`, t.deliveryAdjusted === null ? "—" : money(t.deliveryAdjusted), t.km === null ? "—" : `${t.km} (${(t.kmBasis ?? "").toLowerCase()})`]),
      emptyText: `No trip left ${scope}.`,
    },
    notes: planned.length
      ? planned.map((p) => `Planned ${p.reference} (${p.vehicle}, ${p.driver}, ${p.stops} stop(s)): ${p.unpinned ? `${p.unpinned} stop(s) not pinned -- cannot be routed` : p.currentKm === null ? "single stop" : p.savingKm ? `current order ${p.currentKm} km, suggested ${p.suggestedKm} km -- ${p.savingKm} km shorter` : `current order ${p.currentKm} km is already the shortest found`}.`)
      : [`No trip is planned to leave ${scope}.`],
    completeness: tripCompleteness(f, "trips that left"),
    links: [{ label: "Open the route planner", href: "/trips/planner" }, { label: "Trips", href: "/trips" }],
  };
}

function scopeOf(view: DirectorView, partial: boolean, anchor = ""): string {
  if (view === "week") return partial ? "this week" : "that week";
  if (view === "month") return partial ? "this month" : `in ${monthLabel(anchor)}`;
  return partial ? "today" : `on ${DAY_NAMES[view]}`;
}

/**
 * One business day, or (Milestone 43) one calendar month: the same sections over a different window. For the month
 * view `weekStart` is the 1st of the month (see resolveDirectorPeriod).
 */
export async function buildDayReport(view: DayKey | "month", weekStart: string, now: Date, includeDemo: boolean, brief: { canSeeCosts: boolean } | null = null): Promise<DirectorReport> {
  const w = directorWindow(view, weekStart, now);
  const scope = scopeOf(view, w.partial, w.date);
  const name = view === "month" ? monthLabel(w.date) : DAY_NAMES[view];
  const base = { view, title: view === "month" ? "Monthly summary" : `${DAY_NAMES[view]} report`, weekStart, date: w.date, generatedAt: now.toISOString(), currentLabel: w.current.label, priorLabel: w.comparison.label, partial: w.partial, future: w.future };
  if (w.future) {
    return { ...base, completeness: { subject: "events", total: 0, parts: [] }, headline: [], attention: [], changes: [], sections: [], notes: [`${name}${view === "month" ? "" : ` ${w.date}`} has not started yet. Nothing has happened to report.`] };
  }
  const [f, p, planned] = await Promise.all([windowFacts(w.current, includeDemo), windowFacts(w.comparison, includeDemo), plannedTripsIn(w.current, includeDemo)]);
  const live = w.partial ? await Promise.all([livePositions(includeDemo), positions(now, includeDemo, (await getSettingValues())["management.outstandingOrderAgeDays"] ?? 14)]) : null;

  const comparables: Comparable[] = [
    { label: "Orders received", current: f.orders.received, previous: p.orders.received, polarity: "up-good" },
    { label: "Money invoiced", current: num(f.invoiced.usdTotal), previous: num(p.invoiced.usdTotal), polarity: "up-good", format: (x) => money(x) },
    { label: "Delivered (accepted) value", current: num(f.deliveries.salesUsd), previous: num(p.deliveries.salesUsd), polarity: "up-good", format: (x) => money(x) },
    { label: "Lost through unavailability", current: num(f.picking.unavailableValue), previous: num(p.picking.unavailableValue), polarity: "down-good", format: (x) => money(x) },
    { label: "Deliveries rejected", current: f.deliveries.exceptions, previous: p.deliveries.exceptions, polarity: "down-good" },
    { label: "Invoice claims reported", current: f.claims.opened, previous: p.claims.opened, polarity: "down-good" },
  ];
  const awaitingApproval = f.orders.pipeline.filter((s) => s.key === "AWAITING_REVIEW" || s.key === "AWAITING_APPROVAL").reduce((a, s) => a + s.count, 0);
  const attention = buildAttention({
    scope,
    awaitingApproval,
    awaitingFulfilment: f.orders.awaitingFulfilment,
    awaitingCustomerDecision: { count: f.lost.awaiting.count, valueUsd: f.lost.awaiting.value },
    confirmedLost: { count: f.lost.confirmed.count, valueUsd: f.lost.confirmed.value },
    deliveryExceptions: f.deliveries.exceptions,
    claimsOpened: { count: f.claims.opened, exposureUsd: f.claims.exposureUsd },
    invoicesWithoutTripCost: f.invoiced.count - f.invoiced.combined.invoices,
    lossMakingOrders: 0,
    plannedTrips: planned.map((t) => ({ reference: t.reference, unpinned: t.unpinned, savingKm: t.savingKm })),
    live: live ? { recommendations: live[1].recommendations, overdueSettlements: live[1].unsettled.overdueCount } : undefined,
  });

  const sections: DSection[] = [
    {
      id: "orders",
      title: "Orders and the order pipeline",
      howToRead: `What happened to orders ${scope}: received, approved, picked, invoiced, dispatched and delivered are each counted when that step happened ${scope}. The chart follows the orders RECEIVED ${scope} to where they are now.`,
      kpis: [
        kpi("Received", n(f.orders.received), n(p.orders.received), percentChange(f.orders.received, p.orders.received), "up-good", "Orders received"),
        kpi("Approved", f.orders.approvedInWindow || p.orders.approvedInWindow ? n(f.orders.approvedInWindow) : "not recorded", f.orders.approvedInWindow || p.orders.approvedInWindow ? n(p.orders.approvedInWindow) : null, null, "up-good", "SalesFlow has no order-approval step: orders go from received to picking"),
        kpi("Picked", n(f.orders.pickedInWindow), n(p.orders.pickedInWindow), null, "up-good", "Picking authorised"),
        kpi("Invoiced", n(f.invoiced.count), n(p.invoiced.count), null, "up-good", "SAP invoices dated"),
        kpi("Dispatched", n(f.orders.dispatchedInWindow), n(p.orders.dispatchedInWindow), null, "up-good", "Orders whose truck left"),
        kpi("Delivered", n(f.deliveries.count), n(p.deliveries.count), null, "up-good", "Delivery outcomes recorded"),
      ],
      charts: [pipelineChart(f, scope)],
    },
    {
      id: "availability",
      title: "Picking availability: requested against unavailable",
      howToRead: `Picking started ${scope}. Availability = found / requested quantity. Values are at order prices in USD${f.picking.unpricedLines ? `; ${f.picking.unpricedLines} line(s) without a USD price are not valued` : ""}.`,
      kpis: [
        kpi("Picking availability rate", pct(f.picking.availabilityRate), pct(p.picking.availabilityRate), null, "up-good", `${f.picking.lines} line(s)`),
        kpi("Value requested", money(f.picking.requestedValue), money(p.picking.requestedValue), null, "neutral", "At order prices"),
        kpi("Value unavailable", money(f.picking.unavailableValue), money(p.picking.unavailableValue), null, "down-good", "At order prices", "money-out"),
      ],
      charts: [requestedChart(f, scope)],
      table: { columns: ["Product", "Units", "Requested (USD)", "Unavailable (USD)", "Available"], rows: f.picking.byProduct.map((r) => [r.name, r.units, r.requestedValue.toFixed(2), r.unavailableValue.toFixed(2), r.requestedValue ? `${Math.round(((r.requestedValue - r.unavailableValue) / r.requestedValue) * 1000) / 10}%` : "—"]), emptyText: `No picking started ${scope}.` },
    },
    {
      id: "money",
      title: "Money in against money lost",
      howToRead: `Money that came in ${scope} (invoiced; delivered and accepted) beside every kind of loss or cost ${scope}. Confirmed lost and awaiting the customer are separate: a pending decision may still become a substitute or a back order.`,
      charts: [moneyChart(f, scope)],
    },
    invoiceSection(f, scope),
    contributionSection(f, scope),
    {
      id: "claims",
      title: "Invoice claims",
      howToRead: `Claims reported ${scope} and the credit they could cost${live ? ". The last two figures are positions now, for every open claim" : ""}.`,
      kpis: [
        kpi("Claims reported", n(f.claims.opened), n(p.claims.opened), null, "down-good", "Claim date in the period"),
        kpi("Of those, still open", n(f.claims.stillOpen), null, null, "down-good", "Open, under investigation or awaiting"),
        kpi("Exposure raised", money(f.claims.exposureUsd), money(p.claims.exposureUsd), null, "down-good", "Potential credit, USD", "money-out"),
        ...(live ? [kpi("Open claims (now)", n(live[0].openClaims), null, null, "down-good", "Every open claim, any date"), kpi("Claims exposure (now)", money(live[0].exposureUsd), null, null, "down-good", "Every open claim, USD", "money-out")] : []),
      ],
      links: [{ label: "Invoice claims", href: "/invoice-claims" }],
    },
    routeSection(f, planned, scope),
  ];
  if (live) sections.push({ id: "now", title: "Right now (live positions)", howToRead: "Positions at this moment, whenever they started -- shown only on today's tab.", kpis: [kpi("Orders awaiting fulfilment (all)", n(live[0].awaitingFulfilment), null, null, "down-good", "Approved or picking, not dispatched, any receipt date"), kpi("Waiting to be invoiced (all)", n(live[1].invoicingBacklog.count), null, null, "down-good", live[1].invoicingBacklog.oldestDays === null ? "None" : `Oldest ${live[1].invoicingBacklog.oldestDays} day(s)`), kpi("Pending approvals", n(live[1].approvals.count), null, null, "down-good", "All areas"), kpi("Trips with unsettled cash", n(live[1].unsettled.count), null, null, "down-good", `${live[1].unsettled.overdueCount} overdue`)] });

  return {
    ...base,
    completeness: tripCompleteness(f, "trips that left"),
    headline: headline(f, p, scope),
    attention,
    changes: buildChanges(comparables, w.comparison.label),
    sections,
    notes: notes(w.partial),
    ...(await briefingExtras(w, f, p, scope, now, includeDemo, brief)),
  };
}

export async function buildWeekReport(weekStart: string, now: Date, includeDemo: boolean, brief: { canSeeCosts: boolean } | null = null): Promise<DirectorReport> {
  const w = directorWindow("week", weekStart, now);
  const scope = scopeOf("week", w.partial);
  const days = DAY_KEYS.map((k) => directorWindow(k, weekStart, now)).filter((d) => !d.future);
  const settings = await getSettingValues();
  const [f, p, ...perDay] = await Promise.all([windowFacts(w.current, includeDemo), windowFacts(w.comparison, includeDemo), ...days.map((d) => windowFacts(d.current, includeDemo))]);
  const showSun = days.length === 7 && (perDay[6].orders.received > 0 || perDay[6].deliveries.count > 0 || perDay[6].invoiced.count > 0);
  const cols = days.map((d, i) => ({ key: d.view as DayKey, facts: perDay[i] })).filter((c) => c.key !== "sun" || showSun);
  const label = (k: DayKey) => DAY_NAMES[k].slice(0, 3);
  const today = localDate(now);
  const highlight = (k: DayKey) => addDays(weekStart, DAY_KEYS.indexOf(k)) === today;

  const metricRows: [string, (x: WindowFacts) => string][] = [
    ["Orders received", (x) => n(x.orders.received)],
    ["Orders started (picking or further)", (x) => pct(x.orders.approvalRate)],
    ["Orders awaiting fulfilment (of those received)", (x) => n(x.orders.awaitingFulfilment)],
    ["Picking availability rate", (x) => pct(x.picking.availabilityRate)],
    ["Value requested at picking", (x) => money(x.picking.requestedValue)],
    ["Value unavailable at picking", (x) => money(x.picking.unavailableValue)],
    ["Delivery acceptance rate", (x) => pct(x.deliveries.acceptanceRate)],
    ["Deliveries recorded", (x) => n(x.deliveries.count)],
    ["Deliveries rejected (partly/fully)", (x) => n(x.deliveries.exceptions)],
    ["Money invoiced", (x) => money(x.invoiced.usdTotal)],
    ["Delivered (accepted) value", (x) => money(x.deliveries.salesUsd)],
    ["Confirmed lost", (x) => money(x.lost.confirmed.value)],
    ["Awaiting customer decision", (x) => money(x.lost.awaiting.value)],
    ["Invoice claims reported", (x) => n(x.claims.opened)],
    ["Claims exposure raised", (x) => money(x.claims.exposureUsd)],
    ["Trips that left", (x) => n(x.trips.departed)],
    ["Trip cost", (x) => money(x.trips.costUsd)],
    ["Invoiced minus trip cost (invoices with a trip cost)", (x) => money(x.invoiced.combined.afterDeliveryCost)],
  ];

  const salesTarget = settings["director.weeklySalesTargetUsd"] ?? 0;
  const dropsTarget = settings["director.weeklyDeliveriesTarget"] ?? 0;
  const elapsed = Math.min(7, (w.current.to.getTime() - w.current.from.getTime()) / 86400000);
  const sp = paceToTarget(num(f.deliveries.salesUsd), salesTarget, elapsed);
  const dp = paceToTarget(f.deliveries.count, dropsTarget, elapsed);

  const charts: DChart[] = [
    { kind: "bars", title: "Orders received and orders started, day by day", howToRead: "Bars: orders received each day. Line (right axis): the share of that day's orders now in picking or further along.", format: "count", rightFormat: "percent", series: [{ key: "orders", label: "Orders received", color: COLORS.orders }, { key: "rate", label: "Started", color: COLORS.rate, kind: "line", axis: "right" }], rows: cols.map((c) => ({ label: label(c.key), values: { orders: c.facts.orders.received, rate: c.facts.orders.approvalRate }, highlight: highlight(c.key) })), emptyText: "No orders this week." },
    { kind: "bars", title: "Requested against unavailable (trend)", howToRead: "Value requested at picking each day (blue) and the part that was unavailable (red), at order prices. Line (right axis): picking availability rate.", format: "usd", rightFormat: "percent", series: [{ key: "requested", label: "Requested", color: COLORS.requested }, { key: "unavailable", label: "Unavailable", color: COLORS.unavailable }, { key: "rate", label: "Availability rate", color: COLORS.rate, kind: "line", axis: "right" }], rows: cols.map((c) => ({ label: label(c.key), values: { requested: num(c.facts.picking.requestedValue), unavailable: num(c.facts.picking.unavailableValue), rate: c.facts.picking.availabilityRate }, highlight: highlight(c.key) })), emptyText: "No picking this week." },
    { kind: "bars", title: "Money invoiced against money lost through unavailability", howToRead: "Each day: invoiced (green) beside value unavailable at picking (red) and confirmed lost (dark red). Never added together.", format: "usd", series: [{ key: "invoiced", label: "Invoiced", color: COLORS.moneyIn }, { key: "unavailable", label: "Unavailable at picking", color: COLORS.unavailable }, { key: "lost", label: "Confirmed lost", color: COLORS.confirmedLost }], rows: cols.map((c) => ({ label: label(c.key), values: { invoiced: num(c.facts.invoiced.usdTotal), unavailable: num(c.facts.picking.unavailableValue), lost: num(c.facts.lost.confirmed.value) }, highlight: highlight(c.key) })), emptyText: "No money moved this week." },
    { kind: "bars", title: "Money we get against lost sales", howToRead: "Each day: value delivered and accepted (green) against lost sales -- confirmed lost (dark red) and awaiting the customer's decision (amber, not lost yet).", format: "usd", series: [{ key: "delivered", label: "Delivered (accepted)", color: COLORS.moneyIn }, { key: "lost", label: "Confirmed lost", color: COLORS.confirmedLost }, { key: "awaiting", label: "Awaiting decision", color: COLORS.awaiting }], rows: cols.map((c) => ({ label: label(c.key), values: { delivered: num(c.facts.deliveries.salesUsd), lost: num(c.facts.lost.confirmed.value), awaiting: num(c.facts.lost.awaiting.value) }, highlight: highlight(c.key) })), emptyText: "No deliveries or lost sales this week." },
    { kind: "bars", title: "Invoiced against trip cost", howToRead: "Each day: money invoiced (green) and the cost of the trips that left that day (purple).", format: "usd", series: [{ key: "invoiced", label: "Invoiced", color: COLORS.moneyIn }, { key: "trip", label: "Trip cost", color: COLORS.tripCost }], rows: cols.map((c) => ({ label: label(c.key), values: { invoiced: num(c.facts.invoiced.usdTotal), trip: num(c.facts.trips.costUsd) }, highlight: highlight(c.key) })), emptyText: "No invoices or trips this week." },
    { kind: "bars", title: "Invoice claims and exposure", howToRead: "Bars: claims reported each day. Line (right axis): the potential credit those claims raise, USD.", format: "count", rightFormat: "usd", series: [{ key: "claims", label: "Claims reported", color: COLORS.claims }, { key: "exposure", label: "Exposure (USD)", color: COLORS.confirmedLost, kind: "line", axis: "right" }], rows: cols.map((c) => ({ label: label(c.key), values: { claims: c.facts.claims.opened, exposure: num(c.facts.claims.exposureUsd) }, highlight: highlight(c.key) })), emptyText: "No claims this week." },
  ];

  const sections: DSection[] = [
    { id: "by-day", title: "Day by day", howToRead: "Each column is one business day and counts only what happened that day; the Week column is the whole week (rates are recomputed over the week, not averaged).", table: { columns: ["Measure", ...cols.map((c) => `${label(c.key)} ${addDays(weekStart, DAY_KEYS.indexOf(c.key)).slice(8)}`), "Week"], rows: metricRows.map(([name, fn]) => [name, ...cols.map((c) => fn(c.facts)), fn(f)]), emptyText: "", numbered: true } },
    { id: "trends", title: "The week in charts", howToRead: "Today's bar is outlined. Hover any bar for exact figures.", charts },
    { id: "orders", title: "Order pipeline for the week", howToRead: "Orders received this week, by the stage they have reached now.", charts: [pipelineChart(f, scope)] },
    {
      id: "targets",
      title: "Targets",
      howToRead: `Weekly targets from Administration > Configuration. Straight-line pace = target x days elapsed / 7 (${elapsed.toFixed(1)} of 7 days); a straight line, not a forecast.`,
      kpis: [
        sp.status === "ok" ? kpi("Delivered value vs target", `${sp.percentOfTarget}% of ${money(salesTarget)}`, null, null, "up-good", `${money(f.deliveries.salesUsd)} so far; straight-line pace ${money(sp.straightLineByNow)}`) : kpi("Delivered value vs target", "no target set", null, null, "neutral", "Set director.weeklySalesTargetUsd"),
        dp.status === "ok" ? kpi("Deliveries vs target", `${dp.percentOfTarget}% of ${n(dropsTarget)}`, null, null, "up-good", `${f.deliveries.count} so far; straight-line pace ${dp.straightLineByNow}`) : kpi("Deliveries vs target", "no target set", null, null, "neutral", "Set director.weeklyDeliveriesTarget"),
      ],
    },
    invoiceSection(f, scope),
    contributionSection(f, scope),
    routeSection(f, await plannedTripsIn({ from: startOfLocalDay(weekStart), to: startOfLocalDay(addDays(weekStart, 7)), label: "this week" }, includeDemo), "this week"),
  ];

  const comparables: Comparable[] = [
    { label: "Orders received", current: f.orders.received, previous: p.orders.received, polarity: "up-good" },
    { label: "Money invoiced", current: num(f.invoiced.usdTotal), previous: num(p.invoiced.usdTotal), polarity: "up-good", format: (x) => money(x) },
    { label: "Lost through unavailability", current: num(f.picking.unavailableValue), previous: num(p.picking.unavailableValue), polarity: "down-good", format: (x) => money(x) },
    { label: "Invoice claims reported", current: f.claims.opened, previous: p.claims.opened, polarity: "down-good" },
    { label: "Trip cost", current: num(f.trips.costUsd), previous: num(p.trips.costUsd), polarity: "down-good", format: (x) => money(x) },
  ];
  const attention = buildAttention({
    scope,
    awaitingApproval: f.orders.pipeline.filter((s) => s.key === "AWAITING_REVIEW" || s.key === "AWAITING_APPROVAL").reduce((a, s) => a + s.count, 0),
    awaitingFulfilment: f.orders.awaitingFulfilment,
    awaitingCustomerDecision: { count: f.lost.awaiting.count, valueUsd: f.lost.awaiting.value },
    confirmedLost: { count: f.lost.confirmed.count, valueUsd: f.lost.confirmed.value },
    deliveryExceptions: f.deliveries.exceptions,
    claimsOpened: { count: f.claims.opened, exposureUsd: f.claims.exposureUsd },
    invoicesWithoutTripCost: f.invoiced.count - f.invoiced.combined.invoices,
    lossMakingOrders: 0,
    plannedTrips: [],
  });
  if (sp.status === "ok" && sp.aheadBy < 0) attention.push({ severity: "attention", text: `Delivered value is ${sp.percentOfTarget}% of the weekly target, ${money(Math.abs(sp.aheadBy))} behind a straight-line pace.` });
  if (dp.status === "ok" && dp.aheadBy < 0) attention.push({ severity: "attention", text: `Deliveries are ${dp.percentOfTarget}% of the weekly target, ${Math.abs(dp.aheadBy)} behind a straight-line pace.` });

  return {
    view: "week",
    title: "Weekly summary",
    weekStart,
    date: weekStart,
    generatedAt: now.toISOString(),
    currentLabel: w.current.label,
    priorLabel: w.comparison.label,
    partial: w.partial,
    future: w.future,
    completeness: tripCompleteness(f, "trips that left this week"),
    headline: headline(f, p, scope),
    attention,
    changes: buildChanges(comparables, w.comparison.label),
    sections,
    notes: notes(w.partial),
    ...(await briefingExtras(w, f, p, scope, now, includeDemo, brief)),
  };
}

/** The page's briefing and evidence sections, loaded together; the Excel export passes no `brief` and loads neither. */
async function briefingExtras(w: Parameters<typeof assembleBrief>[0], f: WindowFacts, p: WindowFacts, scope: string, now: Date, includeDemo: boolean, brief: { canSeeCosts: boolean } | null) {
  if (!brief) return {};
  const [b, a] = await Promise.all([assembleBrief(w, f, p, scope, now, includeDemo, brief.canSeeCosts), assembleAnalysis(w, f, scope, now, includeDemo, brief.canSeeCosts)]);
  return { brief: b, analysis: a };
}

function notes(partial: boolean): string[] {
  return [
    `Days are ${BUSINESS_TIME_ZONE_LABEL}, Monday to Sunday. A day tab counts only what happened that day; the comparison is the same weekday of the previous week.${partial ? " The period is still running: figures are to the time shown." : ""}`,
    "Money is USD at prices as entered (no VAT adjustment). Figures in other currencies are counted and named, never converted or added.",
    "Rates use their own cohort: orders started = of the orders received in the period, the share now in picking or further; awaiting fulfilment = of those orders, the ones in picking but not dispatched. SalesFlow records no separate order-approval step.",
    "Trip cost is actual once a trip is settled (cash plus fuel on the company fuel account); before that it is the advance issued, which is provisional.",
    "Demo data is excluded.",
  ];
}

export async function buildDirectorReport(view: DirectorView, weekStart: string, now: Date, includeDemo: boolean, brief: { canSeeCosts: boolean } | null = null): Promise<DirectorReport> {
  return view === "week" ? buildWeekReport(weekStart, now, includeDemo, brief) : buildDayReport(view, weekStart, now, includeDemo, brief);
}
