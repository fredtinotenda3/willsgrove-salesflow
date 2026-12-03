import "server-only";
import { getSettingValues } from "@/lib/admin/settings-store";
import { getClaimComposition } from "@/lib/invoice-claims/composition-queries";
import { formatCurrencyAmount } from "@/lib/format/currency";
import { loadEconomics, type Economics } from "@/lib/profitability/queries";
import { groupLinesByProduct, groupOrders, rankBy, waterfallTotals, type GroupRow } from "@/lib/profitability/economics";
import { directorPeriods, paceToTarget, percentChange, BUSINESS_TIME_ZONE_LABEL, type DirectorView, type Window } from "@/lib/director/period";
import { lostSaleReasons, periodFacts, positions, repeatedShortages, type PeriodFacts, type Positions } from "@/lib/director/queries";
import { buildChanges, buildDecisions, formatHours, type Comparable } from "@/lib/director/summary";
import type { DCompleteness, DirectorReport, DKpi, DSection } from "@/lib/director/types";

/**
 * Milestone 17C -- assembles one Director view. Callers MUST have passed
 * requireManagementReportAccess (money, margins and cash are manager-only).
 */

const usd = (v: string | number | null) => (v === null ? "not available" : formatCurrencyAmount("USD", v));
const n = (v: number) => v.toLocaleString("en-GB");
const date = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "—");

const TITLES: Record<DirectorView, string> = {
  daily: "Daily view",
  "week-start": "Monday view (week start)",
  "mid-week": "Wednesday view (mid-week)",
  "week-end": "Friday view (week end)",
};

const REASON_LABELS: Record<string, string> = {
  PRODUCT_UNAVAILABLE: "Product unavailable",
  INSUFFICIENT_QUANTITY: "Insufficient quantity",
  CUSTOMER_CANCELLED: "Customer cancelled",
  CUSTOMER_SOURCED_ELSEWHERE: "Customer sourced elsewhere",
  DELIVERY_OR_TIMING_ISSUE: "Delivery or timing issue",
  QUALITY_RELATED_ISSUE: "Quality issue",
  SUBSTITUTE_REJECTED: "Substitute rejected",
  OTHER: "Other",
};

function kpi(label: string, cur: number, prev: number | null, polarity: DKpi["polarity"], basis: string, fmt: (x: number) => string = n): DKpi {
  return { label, value: fmt(cur), previous: prev === null ? null : fmt(prev), change: prev === null ? null : percentChange(cur, prev), polarity, basis };
}

function tripCompleteness(e: Economics, subject: string): DCompleteness {
  const settled = e.trips.filter((t) => t.costBases.includes("ACTUAL") && !t.provisional).length;
  const missing = e.trips.filter((t) => t.cost === null).length;
  return { subject, total: e.trips.length, parts: [{ label: "settled (actual cost)", count: settled, tone: "good" }, { label: "provisional (advance or standard only)", count: e.trips.length - settled - missing, tone: "warn" }, { label: "no USD cost recorded", count: missing, tone: "missing" }] };
}

function econTotals(e: Economics) {
  const w = waterfallTotals(e.orders);
  const tripCost = e.trips.reduce((s, t) => s + (t.cost ? Number(t.cost) : 0), 0);
  return { ...w, tripCost, lossMaking: e.orders.filter((o) => o.lossOnDelivery).length };
}

function flowSection(cur: PeriodFacts, prev: PeriodFacts, c: Window, p: Window): DSection {
  return {
    id: "flow",
    title: "Order flow",
    howToRead: `Counts in ${c.label}, with ${p.label} in brackets. Received = orders created (drafts excluded); picked = picking authorised; invoiced = SAP invoices dated in the period; dispatched = orders that left; delivered = deliveries recorded.`,
    kpis: [
      kpi("Orders received", cur.ordersReceived, prev.ordersReceived, "up-good", "Orders created, drafts excluded"),
      kpi("Orders picked", cur.ordersPicked, prev.ordersPicked, "up-good", "Picking authorised"),
      kpi("Invoices", cur.invoices.count, prev.invoices.count, "up-good", "SAP invoices dated in the period, not cancelled"),
      { label: "Invoiced value (USD)", value: usd(cur.invoices.usdTotal), previous: usd(prev.invoices.usdTotal), change: percentChange(Number(cur.invoices.usdTotal), Number(prev.invoices.usdTotal)), polarity: "up-good", basis: `SAP invoice totals in USD${cur.invoices.otherCurrency ? `; ${cur.invoices.otherCurrency} invoice(s) in other currencies not included` : ""}${cur.invoices.usdMissingTotal ? `; ${cur.invoices.usdMissingTotal} without a total` : ""}` },
      kpi("Orders dispatched", cur.ordersDispatched, prev.ordersDispatched, "up-good", "Orders with a dispatch that departed"),
      kpi("Deliveries recorded", cur.deliveries.count, prev.deliveries.count, "up-good", "Delivery outcomes recorded"),
      { label: "Delivered sales (USD)", value: usd(cur.deliveries.salesUsd), previous: usd(prev.deliveries.salesUsd), change: percentChange(Number(cur.deliveries.salesUsd), Number(prev.deliveries.salesUsd)), polarity: "up-good", basis: `Accepted quantity x approved price (prices as entered)${cur.deliveries.unpricedLines ? `; ${cur.deliveries.unpricedLines} unpriced line(s) not valued` : ""}` },
    ],
    completeness: { subject: "deliveries recorded", total: cur.deliveries.count, parts: [{ label: "valued in USD", count: cur.deliveries.count - cur.deliveries.otherCurrency, tone: cur.deliveries.unpricedLines ? "warn" : "good" }, { label: "in another currency (not valued)", count: cur.deliveries.otherCurrency, tone: "missing" }] },
    notes: cur.deliveries.unpricedLines ? [`${cur.deliveries.unpricedLines} delivered line(s) have no approved price and are not in the delivered sales value.`] : undefined,
    chart: {
      title: "Where orders are in the flow",
      howToRead: "Each pair of bars is one stage: this period against the comparison period. A stage far below the one before it is where work is waiting.",
      currentLabel: c.label,
      previousLabel: p.label,
      bars: [
        { label: "Received", current: cur.ordersReceived, previous: prev.ordersReceived },
        { label: "Picked", current: cur.ordersPicked, previous: prev.ordersPicked },
        { label: "Invoiced", current: cur.invoices.count, previous: prev.invoices.count },
        { label: "Dispatched", current: cur.ordersDispatched, previous: prev.ordersDispatched },
        { label: "Delivered", current: cur.deliveries.count, previous: prev.deliveries.count },
      ],
    },
  };
}

function lostSection(cur: PeriodFacts, prev: PeriodFacts, label: string): DSection {
  const l = cur.leakage.lost;
  const lp = prev.leakage.lost;
  return {
    id: "lost",
    title: "Availability failures and lost sales",
    howToRead: `Lines that could not be supplied in ${label}. Confirmed lost and awaiting the customer's decision are separate: a pending decision can still become a substitute or a back order, so the two are never added.`,
    kpis: [
      kpi("Lines short at picking", l.failures, lp.failures, "down-good", "Unfulfilled demand lines created"),
      { label: "Confirmed lost (USD)", value: usd(l.confirmed.value), previous: usd(lp.confirmed.value), change: null, polarity: "down-good", basis: `${l.confirmed.count} line(s) at order prices${l.confirmed.unpriced ? `; ${l.confirmed.unpriced} unpriced, not valued` : ""}` },
      { label: "Awaiting customer decision (USD)", value: usd(l.awaiting.value), previous: usd(lp.awaiting.value), change: null, polarity: "neutral", basis: `${l.awaiting.count} line(s), not yet lost${l.awaiting.unpriced ? `; ${l.awaiting.unpriced} unpriced` : ""}` },
    ],
  };
}

function exceptionsSection(cur: PeriodFacts, prev: PeriodFacts, label: string): DSection {
  return {
    id: "exceptions",
    title: "Claims, credit notes and delivery exceptions",
    howToRead: `Raised in ${label}. A claim is a customer dispute; a credit note is money given back in SAP. Rejected value is the rejected quantity at the approved price.`,
    kpis: [
      kpi("Claims opened", cur.leakage.claimsOpened, prev.leakage.claimsOpened, "down-good", "Invoice claims created"),
      { label: "Credit notes (USD)", value: usd(cur.leakage.creditNotes.usd), previous: usd(prev.leakage.creditNotes.usd), change: null, polarity: "down-good", basis: `${cur.leakage.creditNotes.count} credit note(s) dated in the period${cur.leakage.creditNotes.otherCurrencyCount ? `; ${cur.leakage.creditNotes.otherCurrencyCount} in another or unrecorded currency not included` : ""}` },
      kpi("Deliveries partly or fully rejected", cur.deliveries.exceptions, prev.deliveries.exceptions, "down-good", `${cur.deliveries.outcomes.PARTIALLY_REJECTED ?? 0} partly, ${cur.deliveries.outcomes.FULLY_REJECTED ?? 0} fully`),
      { label: "Rejected at delivery (USD)", value: usd(cur.deliveries.rejectedUsd), previous: usd(prev.deliveries.rejectedUsd), change: null, polarity: "down-good", basis: "Rejected quantity x approved price" },
    ],
  };
}

function backlogSection(pos: Positions): DSection {
  return {
    id: "backlog",
    title: "Invoicing backlog (now)",
    howToRead: "Orders picked and authorised but with no SAP invoice yet. Goods cannot be dispatched until invoiced. Age counts from when the order became ready to invoice.",
    kpis: [
      { label: "Orders waiting to be invoiced", value: n(pos.invoicingBacklog.count), previous: null, change: null, polarity: "down-good", basis: "Position now" },
      { label: "Oldest waiting", value: pos.invoicingBacklog.oldestDays === null ? "none" : `${pos.invoicingBacklog.oldestDays} day(s)`, previous: null, change: null, polarity: "down-good", basis: "Position now" },
    ],
    table: { columns: ["Order", "Customer", "Waiting (days)"], rows: pos.invoicingBacklog.rows.map((r) => [r.reference, r.customer, String(r.ageDays)]), emptyText: "Nothing is waiting to be invoiced." },
  };
}

function approvalsSection(pos: Positions): DSection {
  return {
    id: "approvals",
    title: "Approvals waiting (now)",
    howToRead: "Approval requests still pending, by area.",
    kpis: [{ label: "Pending approvals", value: n(pos.approvals.count), previous: null, change: null, polarity: "down-good", basis: pos.approvals.oldestHours === null ? "Position now" : `Oldest ${formatHours(pos.approvals.oldestHours)}` }],
    table: { columns: ["Area", "Pending"], rows: pos.approvals.byModule.map(([m, c]) => [m, String(c)]), emptyText: "No approval is waiting." },
  };
}

function cashSection(cur: PeriodFacts, prev: PeriodFacts, pos: Positions, label: string): DSection {
  return {
    id: "cash",
    title: "Trip cash advances",
    howToRead: `Advances handed out in ${label}, and every advance not yet settled now. Overdue = not settled within the configured hours after the truck returned (${pos.unsettled.dueHours} h).`,
    kpis: [
      { label: "Advances issued (USD)", value: usd(cur.advances.usd), previous: usd(prev.advances.usd), change: null, polarity: "neutral", basis: `${cur.advances.count} advance line(s) issued${cur.advances.otherCurrency ? `; ${cur.advances.otherCurrency} in other currencies` : ""}` },
      { label: "Trips with unsettled cash", value: n(pos.unsettled.count), previous: null, change: null, polarity: "down-good", basis: pos.unsettled.totals.length ? pos.unsettled.totals.map((t) => formatCurrencyAmount(t.currency, t.amount)).join(" · ") : "None" },
      { label: "Overdue settlements", value: n(pos.unsettled.overdueCount), previous: null, change: null, polarity: "down-good", basis: pos.unsettled.overdueUsd ? `USD ${pos.unsettled.overdueUsd} issued on overdue trips` : "None overdue" },
    ],
    table: { columns: ["Trip", "Driver · vehicle", "Issued", "Unsettled for", "Overdue"], rows: pos.unsettled.rows.map((r) => [r.reference, `${r.driverName} · ${r.vehicleRegistration}`, r.issued.map((i) => formatCurrencyAmount(i.currency, i.amount)).join(" · "), r.ageHours === null ? "—" : formatHours(r.ageHours), r.overdue ? "Yes" : "No"]), emptyText: "Every advance has been settled." },
  };
}

function deliveryResultSection(e: Economics, ePrev: Economics | null, label: string, priorLabel: string): DSection {
  const t = econTotals(e);
  const tp = ePrev ? econTotals(ePrev) : null;
  return {
    id: "delivery-result",
    title: "Delivery cost and delivery-adjusted result",
    howToRead: `Trips that departed in ${label}. Delivery cost is the trip's cost (actual once settled, otherwise the advance -- provisional). Delivery-adjusted sales = sales value of those orders minus their share of trip cost. True margin also subtracts product cost, only for orders whose every line has a cost loaded.`,
    kpis: [
      kpi("Trips", e.trips.length, ePrev ? ePrev.trips.length : null, "neutral", "Departed in the period"),
      { label: "Trip cost (USD)", value: usd(t.tripCost.toFixed(2)), previous: tp ? usd(tp.tripCost.toFixed(2)) : null, change: tp ? percentChange(t.tripCost, tp.tripCost) : null, polarity: "down-good", basis: "Actual where settled, advance or standard otherwise" },
      { label: "Sales on these trips (USD)", value: usd(t.sales), previous: tp ? usd(tp.sales) : null, change: tp ? percentChange(Number(t.sales), Number(tp.sales)) : null, polarity: "up-good", basis: `${t.includedOrders} order(s) with a price and an allocated cost` },
      { label: "Delivery-adjusted sales (USD)", value: usd(t.deliveryAdjusted), previous: tp ? usd(tp.deliveryAdjusted) : null, change: tp ? percentChange(Number(t.deliveryAdjusted), Number(tp.deliveryAdjusted)) : null, polarity: "up-good", basis: "Sales minus allocated trip cost" },
      { label: "True margin (USD)", value: t.costedOrders ? usd(t.trueMargin) : "cost not loaded", previous: tp && tp.costedOrders ? usd(tp.trueMargin) : null, change: null, polarity: "up-good", basis: `${t.costedOrders} of ${t.includedOrders} order(s) fully costed; the rest are not in this figure` },
      kpi("Orders that lost money on delivery", t.lossMaking, tp ? tp.lossMaking : null, "down-good", "Delivery-adjusted sales below zero"),
    ],
    completeness: tripCompleteness(e, "trips in the period"),
    notes: ePrev ? [`Comparison: ${priorLabel}.`] : undefined,
  };
}

function groupTable(rows: GroupRow[], noun: string): DSection["table"] {
  const best = rankBy(rows, (r) => r.deliveryAdjusted, "desc", 3);
  const worst = rankBy(rows, (r) => r.deliveryAdjusted, "asc", 3).filter((r) => !best.includes(r));
  return {
    columns: ["", noun, "Sales (USD)", "Delivery cost (USD)", "Delivery-adjusted (USD)", "True margin (USD)"],
    rows: [...best.map((r) => ["Best", r.label, r.sales, r.cost, r.deliveryAdjusted, r.trueMargin ?? "cost not loaded"]), ...worst.map((r) => ["Worst", r.label, r.sales, r.cost, r.deliveryAdjusted, r.trueMargin ?? "cost not loaded"])],
    emptyText: `No ${noun.toLowerCase()} with priced and costed deliveries in the period.`,
  };
}

export async function buildDirectorReport(view: DirectorView, now: Date, anchor: string | null, includeDemo: boolean): Promise<DirectorReport> {
  const periods = directorPeriods(view, now, anchor);
  const settings = await getSettingValues();
  const reviewAge = settings["management.outstandingOrderAgeDays"] ?? 14;
  const [cur, prev, pos, econ, econPrev] = await Promise.all([
    periodFacts(periods.current, includeDemo),
    periodFacts(periods.prior, includeDemo),
    positions(now, includeDemo, reviewAge),
    loadEconomics({ from: periods.current.from, to: periods.current.to, includeDemo }),
    loadEconomics({ from: periods.prior.from, to: periods.prior.to, includeDemo }),
  ]);
  const c = periods.current;
  const p = periods.prior;
  const totals = econTotals(econ);

  const salesTarget = settings["director.weeklySalesTargetUsd"] ?? 0;
  const dropsTarget = settings["director.weeklyDeliveriesTarget"] ?? 0;
  const weekly = view !== "daily";
  const salesPace = paceToTarget(Number(cur.deliveries.salesUsd), salesTarget, periods.daysElapsed);
  const dropsPace = paceToTarget(cur.deliveries.count, dropsTarget, periods.daysElapsed);
  const pace = weekly
    ? [salesPace.status === "ok" ? { label: "Delivered sales", percentOfTarget: salesPace.percentOfTarget, aheadBy: salesPace.aheadBy, unit: "USD" } : null, dropsPace.status === "ok" ? { label: "Deliveries", percentOfTarget: dropsPace.percentOfTarget, aheadBy: dropsPace.aheadBy, unit: "deliveries" } : null].filter((x): x is NonNullable<typeof x> => x !== null)
    : [];

  const comparables: Comparable[] = [
    { label: "Orders received", current: cur.ordersReceived, previous: prev.ordersReceived, polarity: "up-good" },
    { label: "Deliveries", current: cur.deliveries.count, previous: prev.deliveries.count, polarity: "up-good" },
    { label: "Delivered sales", current: Number(cur.deliveries.salesUsd), previous: Number(prev.deliveries.salesUsd), polarity: "up-good", format: (x) => usd(x.toFixed(2)) },
    { label: "Delivery exceptions", current: cur.deliveries.exceptions, previous: prev.deliveries.exceptions, polarity: "down-good" },
    { label: "Lines short at picking", current: cur.leakage.lost.failures, previous: prev.leakage.lost.failures, polarity: "down-good" },
    { label: "Claims opened", current: cur.leakage.claimsOpened, previous: prev.leakage.claimsOpened, polarity: "down-good" },
  ];
  const changes = buildChanges(comparables, p.label);
  const decisions = buildDecisions({
    recommendations: pos.recommendations,
    pendingApprovals: { count: pos.approvals.count, oldestHours: pos.approvals.oldestHours },
    overdueAdvances: { count: pos.unsettled.overdueCount, totalUsd: pos.unsettled.overdueUsd },
    awaitingCustomerDecision: { count: cur.leakage.lost.awaiting.count, valueUsd: cur.leakage.lost.awaiting.value, unpriced: cur.leakage.lost.awaiting.unpriced },
    invoicingBacklog: { count: pos.invoicingBacklog.count, oldestDays: pos.invoicingBacklog.oldestDays },
    deliveryExceptions: cur.deliveries.exceptions,
    lossMakingOrders: totals.lossMaking,
    pace,
    plannedTripsWithUnpinnedStops: pos.plannedTrips.filter((t) => t.unpinned > 0).length,
    slippingOrders: weekly ? { count: pos.openOrders.slipping.count, ageDays: reviewAge } : { count: 0, ageDays: reviewAge },
  });

  const sections: DSection[] = [];
  const targetSection = (): DSection => ({
    id: "targets",
    title: "Targets",
    howToRead: `Weekly targets from Administration > Configuration. Straight-line pace = target x days elapsed / 7 (${periods.daysElapsed.toFixed(1)} of 7 days); it is a straight line, not a forecast.`,
    kpis: [
      salesPace.status === "ok" ? { label: "Delivered sales vs target", value: `${salesPace.percentOfTarget}% of ${usd(salesTarget)}`, previous: null, change: null, polarity: "up-good", basis: `${usd(cur.deliveries.salesUsd)} so far; straight-line pace ${usd(salesPace.straightLineByNow)}` } : { label: "Delivered sales vs target", value: "no target set", previous: null, change: null, polarity: "neutral", basis: "Set director.weeklySalesTargetUsd" },
      dropsPace.status === "ok" ? { label: "Deliveries vs target", value: `${dropsPace.percentOfTarget}% of ${n(dropsTarget)}`, previous: null, change: null, polarity: "up-good", basis: `${cur.deliveries.count} so far; straight-line pace ${dropsPace.straightLineByNow}` } : { label: "Deliveries vs target", value: "no target set", previous: null, change: null, polarity: "neutral", basis: "Set director.weeklyDeliveriesTarget" },
    ],
  });

  if (view === "daily") {
    sections.push(flowSection(cur, prev, c, p), lostSection(cur, prev, c.label), backlogSection(pos), exceptionsSection(cur, prev, c.label), approvalsSection(pos), cashSection(cur, prev, pos, c.label), deliveryResultSection(econ, econPrev, c.label, p.label));
  } else if (view === "week-start") {
    const [shortages] = await Promise.all([repeatedShortages(c, includeDemo, settings["management.repeatShortageLines"] ?? 3)]);
    sections.push(
      flowSection(cur, prev, c, p),
      deliveryResultSection(econ, econPrev, c.label, p.label),
      targetSection(),
      {
        id: "carry-over",
        title: "Carried into this week (now)",
        howToRead: "Open positions as at now, whenever they started.",
        kpis: [
          { label: "Open orders not delivered", value: n(pos.openOrders.count), previous: null, change: null, polarity: "down-good", basis: "Position now" },
          { label: "Waiting to be invoiced", value: n(pos.invoicingBacklog.count), previous: null, change: null, polarity: "down-good", basis: pos.invoicingBacklog.oldestDays === null ? "Position now" : `Oldest ${pos.invoicingBacklog.oldestDays} day(s)` },
          { label: "Awaiting customer decision", value: n(pos.awaitingDecisions.count), previous: null, change: null, polarity: "down-good", basis: pos.awaitingDecisions.oldestDays === null ? "Position now" : `Oldest ${pos.awaitingDecisions.oldestDays} day(s)` },
          { label: "Open claims", value: n(pos.openClaims.count), previous: null, change: null, polarity: "down-good", basis: pos.openClaims.oldestDays === null ? "Position now" : `Oldest ${pos.openClaims.oldestDays} day(s)` },
          { label: "Pending approvals", value: n(pos.approvals.count), previous: null, change: null, polarity: "down-good", basis: pos.approvals.oldestHours === null ? "Position now" : `Oldest ${formatHours(pos.approvals.oldestHours)}` },
          { label: "Trips with unsettled cash", value: n(pos.unsettled.count), previous: null, change: null, polarity: "down-good", basis: `${pos.unsettled.overdueCount} overdue` },
        ],
      },
      { id: "order-book", title: "Open order book by age (now)", howToRead: "Orders not yet delivered, by days since they were received.", table: { columns: ["Age", "Orders"], rows: pos.openOrders.buckets.map((b) => [b.label, String(b.count)]), emptyText: "No open orders." } },
      {
        id: "planned-trips",
        title: "Planned trips and consolidation",
        howToRead: `Trips planned and not yet departed. ${pos.readyToDispatch} invoiced order(s) are not on any trip yet: open a planned trip and use "Orders that could join" to see which add the fewest extra km.`,
        table: { columns: ["Trip", "Planned departure", "Vehicle", "Driver", "Corridor", "Stops", "Stops not pinned"], rows: pos.plannedTrips.map((t) => [t.reference, date(t.plannedDepartureAt), t.vehicle, t.driver, t.corridor ?? "—", String(t.stops), String(t.unpinned)]), emptyText: "No trips are planned." },
      },
      { id: "availability-risk", title: "Availability risks (last week)", howToRead: `Products short on at least ${settings["management.repeatShortageLines"] ?? 3} order lines last week (the configured repeated-shortage line).`, table: { columns: ["Product", "Lines short", "Quantity unavailable"], rows: shortages.map((s) => [s.product, String(s.lines), s.unavailable]), emptyText: "No product ran short repeatedly last week." } },
      approvalsSection(pos),
      cashSection(cur, prev, pos, c.label)
    );
  } else if (view === "mid-week") {
    sections.push(
      flowSection(cur, prev, c, p),
      targetSection(),
      { id: "slipping", title: "Slipping orders (now)", howToRead: `Open orders older than ${reviewAge} days (management review age, Administration > Configuration) and not delivered.`, table: { columns: ["Order", "Customer", "Stage", "Age (days)"], rows: pos.openOrders.slipping.rows.map((r) => [r.reference, r.customer, r.status, String(r.ageDays)]), emptyText: "No open order is older than the review age." } },
      lostSection(cur, prev, c.label),
      exceptionsSection(cur, prev, c.label),
      deliveryResultSection(econ, econPrev, c.label, p.label),
      { id: "actions", title: "Corrective actions open", howToRead: "Open CRITICAL and HIGH recommendations from Decision Intelligence (M15), oldest first.", table: { columns: ["Priority", "Recommendation"], rows: pos.recommendations.map((r) => [r.priority, r.title]), emptyText: "No critical or high recommendation is open." } },
      cashSection(cur, prev, pos, c.label)
    );
  } else {
    const [reasons, claims] = await Promise.all([lostSaleReasons(c, includeDemo), getClaimComposition({ unresolvedOnly: true, includeDemo, topProducts: 5 })]);
    const usdExposure = claims.summary.valueByCurrency.find((v) => v.currency === "USD");
    const byCustomer = groupOrders(econ.orders, (o) => ({ key: o.customerId, label: o.customerName }));
    const tripById = new Map(econ.trips.map((t) => [t.tripId, t]));
    const byCorridor = groupOrders(econ.orders, (o) => { const t = tripById.get(o.tripId)!; return { key: t.corridorId ?? "none", label: t.corridorName ?? "No corridor set" }; });
    const byDriver = groupOrders(econ.orders, (o) => { const t = tripById.get(o.tripId)!; return { key: t.driverId, label: t.driverName }; });
    const byVehicle = groupOrders(econ.orders, (o) => { const t = tripById.get(o.tripId)!; return { key: t.vehicleId, label: t.vehicleLabel }; });
    const products = groupLinesByProduct(econ.lines).map((r) => ({ key: r.key, label: r.label, sales: r.sales, cost: r.allocatedCost, deliveryAdjusted: r.deliveryAdjusted, trueMargin: r.trueMargin, costedShare: r.lines ? r.costedLines / r.lines : 0, count: r.lines, costPercentOfSales: null }));
    const w = waterfallTotals(econ.orders);
    sections.push(
      flowSection(cur, prev, c, p),
      targetSection(),
      { id: "best-worst-customers", title: "Best and worst customers", howToRead: "Ranked by delivery-adjusted sales on trips that departed this week (top 3, then bottom 3).", table: groupTable(byCustomer, "Customer"), completeness: tripCompleteness(econ, "trips this week") },
      { id: "best-worst-products", title: "Best and worst products", howToRead: "Ranked by delivery-adjusted sales; each order's trip-cost share is split across its lines by line value.", table: groupTable(products, "Product") },
      { id: "best-worst-routes", title: "Best and worst routes", howToRead: "By corridor set on the trip.", table: groupTable(byCorridor, "Corridor") },
      { id: "best-worst-drivers", title: "Best and worst drivers", howToRead: "By the trip's driver. Reflects the routes and customers each driver was given, not only the driver.", table: groupTable(byDriver, "Driver") },
      { id: "best-worst-vehicles", title: "Best and worst vehicles", howToRead: "By the trip's vehicle.", table: groupTable(byVehicle, "Vehicle") },
      { id: "lost-causes", title: "Lost sales and their causes", howToRead: "Lost-sale confirmations recorded this week, by reason. Value at the stored estimate where priced.", table: { columns: ["Reason", "Confirmations", "Value (USD)", "Unpriced"], rows: reasons.map((r) => [REASON_LABELS[r.reason] ?? r.reason, String(r.count), r.value, String(r.unpriced)]), emptyText: "No lost sale was confirmed this week." } },
      { id: "claims-exposure", title: "Claims exposure", howToRead: "Disputed value of unresolved claims as at now (not limited to the week), at invoice prices. A claim is a dispute, not a credit.", kpis: [{ label: "Unresolved claim lines", value: n(claims.summary.claimLineCount), previous: null, change: null, polarity: "down-good", basis: "Position now" }, { label: "Disputed value (USD)", value: usdExposure ? usd(usdExposure.value) : "none", previous: null, change: null, polarity: "down-good", basis: `${claims.summary.valueIncompleteLines} line(s) without a price not valued` }, kpi("Claims opened this week", cur.leakage.claimsOpened, prev.leakage.claimsOpened, "down-good", "Invoice claims created")] },
      {
        id: "margin",
        title: "Delivery-adjusted sales and true margin",
        howToRead: "From sales to true margin for trips that departed this week. True margin covers only fully-costed orders; the uncosted part is shown, not hidden.",
        kpis: [
          { label: "Sales (USD)", value: usd(w.sales), previous: null, change: null, polarity: "up-good", basis: `${w.includedOrders} order(s)` },
          { label: "Delivery cost (USD)", value: usd(w.deliveryCost), previous: null, change: null, polarity: "down-good", basis: "Allocated trip cost" },
          { label: "Delivery-adjusted sales (USD)", value: usd(w.deliveryAdjusted), previous: null, change: null, polarity: "up-good", basis: "Sales minus delivery cost" },
          { label: "Product cost (USD)", value: w.costedOrders ? usd(w.productCost) : "cost not loaded", previous: null, change: null, polarity: "down-good", basis: `${w.costedOrders} fully-costed order(s)` },
          { label: "True margin (USD)", value: w.costedOrders ? usd(w.trueMargin) : "cost not loaded", previous: null, change: null, polarity: "up-good", basis: `Fully-costed orders only; ${usd(w.uncostedAdjusted)} of delivery-adjusted sales is on orders without full cost` },
        ],
        completeness: { subject: "orders this week", total: w.includedOrders, parts: [{ label: "fully costed", count: w.costedOrders, tone: "good" }, { label: "cost not loaded", count: w.includedOrders - w.costedOrders, tone: "missing" }] },
      },
      {
        id: "next-week",
        title: "Risks into next week (now)",
        howToRead: "Open positions that will carry into next week.",
        kpis: [
          { label: "Planned trips", value: n(pos.plannedTrips.length), previous: null, change: null, polarity: "neutral", basis: `${pos.plannedTrips.filter((t) => t.unpinned > 0).length} with stops not pinned` },
          { label: "Invoiced, not on a trip", value: n(pos.readyToDispatch), previous: null, change: null, polarity: "down-good", basis: "Position now" },
          { label: "Waiting to be invoiced", value: n(pos.invoicingBacklog.count), previous: null, change: null, polarity: "down-good", basis: "Position now" },
          { label: "Awaiting customer decision", value: n(pos.awaitingDecisions.count), previous: null, change: null, polarity: "down-good", basis: "Position now" },
          { label: "Unsettled trip cash", value: n(pos.unsettled.count), previous: null, change: null, polarity: "down-good", basis: `${pos.unsettled.overdueCount} overdue` },
        ],
      },
      cashSection(cur, prev, pos, c.label)
    );
  }

  const notes = [
    `Times are ${BUSINESS_TIME_ZONE_LABEL}. ${periods.partial ? "The period is still running: figures are to the time shown." : ""}`.trim(),
    "Money is in USD, the pricing currency, at prices as entered (no VAT adjustment). Figures in other currencies are counted and named, never converted or added.",
    "Period figures cover the window shown; figures marked \"now\" are positions at the moment the view was generated.",
    "Trip cost is actual once a trip is settled (cash spent plus fuel drawn on the company fuel account); before that it is the advance issued, which is provisional.",
    "Demo data is excluded.",
  ];
  if (econ.truncated) notes.push("More than 2,000 trips fell in the period; only the first 2,000 are included in trip figures.");

  return {
    view,
    title: TITLES[view],
    generatedAt: now.toISOString(),
    currentLabel: c.label,
    priorLabel: p.label,
    partial: periods.partial,
    anchorDate: periods.anchorDate,
    completeness: tripCompleteness(econ, "trips in the period"),
    changes,
    decisions,
    sections,
    notes,
  };
}
