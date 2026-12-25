/**
 * Milestone 41 -- the Director's briefing (pure). Turns facts the Director report already loads into:
 *   - the money ladder (Ordered, Approved, Delivered, Invoiced, Collected),
 *   - "Needs you" (a ranked queue of decisions, money at risk first),
 *   - the completeness meter (every data gap as a task with a link),
 *   - the two-minute brief (sentences from fixed templates, each linking to its evidence).
 *
 * Rules (from the brief):
 *   - an order is never revenue: each ladder step is its own value with its own basis;
 *   - collected cash is not tracked, so it is UNAVAILABLE ("not tracked yet"), never zero;
 *   - a missing cost is never zero, a pending claim is not a confirmed loss, a cash advance is not an expense;
 *   - USD only in sums; other currencies are counted and named, never added;
 *   - cost-derived figures (contribution, missing-cost tasks) are produced only when `canSeeCosts`;
 *   - every sentence comes from a fixed template over real numbers; a template with nothing to say is left out.
 */

export type Basis = "ACTUAL" | "SETTLED" | "PROVISIONAL" | "ESTIMATED" | "PENDING" | "MISSING" | "UNAVAILABLE";

export const BASIS_LABEL: Record<Basis, string> = {
  ACTUAL: "Actual",
  SETTLED: "Settled",
  PROVISIONAL: "Provisional",
  ESTIMATED: "Estimated",
  PENDING: "Pending",
  MISSING: "Missing",
  UNAVAILABLE: "Unavailable",
};

const money = (v: number) => `USD ${v.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const n = (v: number) => v.toLocaleString("en-GB");
const toNum = (v: string | number | null | undefined) => (v === null || v === undefined || v === "" ? 0 : Number(v));

// ---------------------------------------------------------------------------------------------------------------- ladder

export type LadderStep = {
  key: "ordered" | "approved" | "delivered" | "invoiced" | "collected";
  label: string;
  /** USD, 2 decimals; null when the step is not measured (collected) or nothing could be valued. */
  value: string | null;
  count: number | null;
  basis: Basis;
  /** What the figure is and what it leaves out, in one line. */
  note: string;
  /** Where the records behind the figure are. */
  href: string | null;
};

export type LadderInput = {
  ordered: { valueUsd: string; orders: number; unpricedLines: number; otherCurrencyOrders: number };
  approved: { valueUsd: string; orders: number; unpricedLines: number; otherCurrencyOrders: number };
  delivered: { valueUsd: string; deliveries: number; unpricedLines: number };
  invoiced: { valueUsd: string; invoices: number; otherCurrencyInvoices: number; notAdded: number };
  scope: string;
  /**
   * Milestone 43: whether SalesFlow records order approval at all. It does not today (orders go from received to
   * picking), and then the Approved rung is Unavailable -- never a measured-looking zero. Defaults to true.
   */
  approvalRecorded?: boolean;
};

function gaps(parts: string[]): string {
  const p = parts.filter(Boolean);
  return p.length ? ` Not included: ${p.join("; ")}.` : "";
}

export function buildLadder(i: LadderInput): LadderStep[] {
  return [
    {
      key: "ordered",
      label: "Ordered",
      value: toNum(i.ordered.valueUsd).toFixed(2),
      count: i.ordered.orders,
      basis: i.ordered.unpricedLines > 0 ? "ESTIMATED" : "ACTUAL",
      note: `${n(i.ordered.orders)} order(s) received ${i.scope}, requested quantity at order prices. An order is not revenue.${gaps([i.ordered.unpricedLines ? `${i.ordered.unpricedLines} line(s) without a price` : "", i.ordered.otherCurrencyOrders ? `${i.ordered.otherCurrencyOrders} order(s) in other currencies` : ""])}`,
      href: "/orders",
    },
    i.approvalRecorded === false
      ? {
          key: "approved",
          label: "Approved",
          value: null,
          count: null,
          basis: "UNAVAILABLE",
          note: "SalesFlow does not record order approval: orders go from received straight to picking. Not zero, just not a step that exists yet.",
          href: null,
        }
      : {
      key: "approved",
      label: "Approved",
      value: toNum(i.approved.valueUsd).toFixed(2),
      count: i.approved.orders,
      basis: i.approved.unpricedLines > 0 ? "ESTIMATED" : "ACTUAL",
      note: `${n(i.approved.orders)} order(s) approved ${i.scope}, requested quantity at approved prices.${gaps([i.approved.unpricedLines ? `${i.approved.unpricedLines} line(s) without a price` : "", i.approved.otherCurrencyOrders ? `${i.approved.otherCurrencyOrders} order(s) in other currencies` : ""])}`,
      href: "/orders?status=APPROVED",
    },
    {
      key: "delivered",
      label: "Delivered",
      value: toNum(i.delivered.valueUsd).toFixed(2),
      count: i.delivered.deliveries,
      basis: i.delivered.unpricedLines > 0 ? "ESTIMATED" : "ACTUAL",
      note: `Accepted by the customer at ${n(i.delivered.deliveries)} delivery(ies) recorded ${i.scope}, at the order's prices.${gaps([i.delivered.unpricedLines ? `${i.delivered.unpricedLines} line(s) without a USD price` : ""])}`,
      href: "/deliveries/history",
    },
    {
      key: "invoiced",
      label: "Invoiced",
      value: toNum(i.invoiced.valueUsd).toFixed(2),
      count: i.invoiced.invoices,
      basis: "ACTUAL",
      note: `${n(i.invoiced.invoices)} SAP invoice(s) dated ${i.scope}, USD, excluding VAT.${gaps([i.invoiced.otherCurrencyInvoices ? `${i.invoiced.otherCurrencyInvoices} invoice(s) in other currencies` : "", i.invoiced.notAdded ? `${i.invoiced.notAdded} not added (typed in SalesFlow, or VAT treatment not confirmed)` : ""])}`,
      href: "/invoice-reconciliation",
    },
    {
      key: "collected",
      label: "Collected",
      value: null,
      count: null,
      basis: "UNAVAILABLE",
      note: "Cash received from customers is not tracked in SalesFlow yet, so it is not shown. It is not zero.",
      href: null,
    },
  ];
}

// ------------------------------------------------------------------------------------------------------------- needs you

export type NeedsYouKind = "order-approval" | "approval-request" | "overdue-delivery" | "invoicing-backlog" | "unsettled-cash" | "open-claims" | "customer-decisions" | "slipping-orders" | "missing-costs" | "recommendation";

export type NeedsYouRow = {
  kind: NeedsYouKind;
  severity: "urgent" | "watch" | "info";
  title: string;
  /** The record (or records) concerned, e.g. "ORD-... · TM Chinhoyi". */
  record: string;
  ageDays: number | null;
  /** Money at risk in USD, null when the item has no money attached. */
  impactUsd: string | null;
  impactBasis: Basis;
  /** One short verb phrase for the action link. */
  action: string;
  href: string;
};

const SEVERITY_RANK: Record<NeedsYouRow["severity"], number> = { urgent: 0, watch: 1, info: 2 };

/** Urgent first; inside a severity, the most money at risk first, then the oldest. Stable. */
export function rankNeedsYou(rows: readonly NeedsYouRow[]): NeedsYouRow[] {
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const s = SEVERITY_RANK[a.r.severity] - SEVERITY_RANK[b.r.severity];
      if (s !== 0) return s;
      const m = toNum(b.r.impactUsd) - toNum(a.r.impactUsd);
      if (m !== 0) return m;
      const age = (b.r.ageDays ?? -1) - (a.r.ageDays ?? -1);
      return age !== 0 ? age : a.i - b.i;
    })
    .map((x) => x.r);
}

export type NeedsYouInput = {
  awaitingApproval: { id: string; reference: string; customer: string; valueUsd: string | null; ageDays: number }[];
  invoicingBacklog: { count: number; oldestDays: number | null; first: { id: string; reference: string; customer: string } | null };
  unsettled: { tripId: string; reference: string; issuedUsd: string | null; otherCurrencies: string[]; ageHours: number | null; overdue: boolean }[];
  openClaims: { count: number; exposureUsd: string; oldestDays: number | null };
  customerDecisions: { count: number; oldestDays: number | null };
  slipping: { count: number; ageDays: number; oldest: { id: string; reference: string; customer: string; ageDays: number } | null };
  missingCosts: { lines: number; trips: number } | null;
  recommendations: { id: string; priority: "CRITICAL" | "HIGH"; title: string }[];
  /** An approval older than this many days is urgent rather than "watch". */
  approvalUrgentDays: number;
  /** Milestone 43: pending approval requests (price exceptions on quotations, order and trip approvals). */
  approvalRequests?: { id: string; module: string; record: string; valueUsd: string | null; ageDays: number }[];
  /** Milestone 43: orders past their requested delivery date and not delivered; most valuable first. */
  overdue?: { total: number; rows: { id: string; reference: string; customer: string; due: string; daysLate: number; valueUsd: string | null }[] };
};

const MODULE_LABEL: Record<string, string> = { QUOTATIONS: "Quotation price exception", ORDERS: "Order approval", TRIPS: "Trip approval" };
const MAX_OVERDUE_ROWS = 5;

export function buildNeedsYou(i: NeedsYouInput): NeedsYouRow[] {
  const rows: NeedsYouRow[] = [];
  for (const o of i.awaitingApproval) {
    rows.push({
      kind: "order-approval",
      severity: o.ageDays >= i.approvalUrgentDays ? "urgent" : "watch",
      title: "Order waiting for approval",
      record: `${o.reference} · ${o.customer}`,
      ageDays: o.ageDays,
      impactUsd: o.valueUsd,
      impactBasis: o.valueUsd === null ? "MISSING" : "ESTIMATED",
      action: "Review and approve",
      href: `/orders/${o.id}`,
    });
  }
  for (const a of i.approvalRequests ?? []) {
    rows.push({
      kind: "approval-request",
      severity: a.ageDays >= i.approvalUrgentDays ? "urgent" : "watch",
      title: `${MODULE_LABEL[a.module] ?? "Approval"} waiting for a decision`,
      record: a.record,
      ageDays: a.ageDays,
      impactUsd: a.valueUsd,
      // The value of the quotation the decision is about: pending, not money lost or won.
      impactBasis: a.valueUsd === null ? "UNAVAILABLE" : "PENDING",
      action: "Decide",
      href: `/approvals/${a.id}`,
    });
  }
  const overdueRows = i.overdue?.rows ?? [];
  for (const o of overdueRows.slice(0, MAX_OVERDUE_ROWS)) {
    rows.push({
      kind: "overdue-delivery",
      severity: o.daysLate >= 2 ? "urgent" : "watch",
      title: `Delivery overdue by ${n(o.daysLate)} day${o.daysLate === 1 ? "" : "s"}`,
      record: `${o.reference} · ${o.customer} · due ${o.due}`,
      // The title already says how late it is; an "age" beside it would repeat it as if it were something else.
      ageDays: null,
      impactUsd: o.valueUsd,
      impactBasis: o.valueUsd === null ? "MISSING" : "ESTIMATED",
      action: "Open the order",
      href: `/orders/${o.id}`,
    });
  }
  if (i.overdue && i.overdue.total > Math.min(MAX_OVERDUE_ROWS, overdueRows.length)) {
    const more = i.overdue.total - Math.min(MAX_OVERDUE_ROWS, overdueRows.length);
    rows.push({ kind: "overdue-delivery", severity: "watch", title: `${n(more)} more overdue deliver${more === 1 ? "y" : "ies"}`, record: "Past the customer's requested delivery date, not yet delivered", ageDays: null, impactUsd: null, impactBasis: "UNAVAILABLE", action: "See open orders", href: "/orders" });
  }
  for (const t of i.unsettled) {
    rows.push({
      kind: "unsettled-cash",
      severity: t.overdue ? "urgent" : "watch",
      title: t.overdue ? "Trip cash past the settlement deadline" : "Trip cash not settled yet",
      record: `${t.reference}${t.otherCurrencies.length ? ` · also ${t.otherCurrencies.join(", ")}` : ""}`,
      ageDays: t.ageHours === null ? null : Math.floor(t.ageHours / 24),
      impactUsd: t.issuedUsd,
      // A cash advance is not an expense: it is cash out that the settlement still has to account for.
      impactBasis: "PROVISIONAL",
      action: "Settle the trip",
      href: `/trips/${t.tripId}`,
    });
  }
  if (i.openClaims.count > 0) {
    rows.push({
      kind: "open-claims",
      severity: "watch",
      title: `${n(i.openClaims.count)} open invoice claim(s)`,
      record: "Potential credit, not a confirmed loss",
      ageDays: i.openClaims.oldestDays,
      impactUsd: toNum(i.openClaims.exposureUsd) > 0 ? toNum(i.openClaims.exposureUsd).toFixed(2) : null,
      impactBasis: "PENDING",
      action: "Resolve claims",
      href: "/invoice-claims",
    });
  }
  if (i.invoicingBacklog.count > 0) {
    rows.push({
      kind: "invoicing-backlog",
      severity: (i.invoicingBacklog.oldestDays ?? 0) >= 2 ? "urgent" : "watch",
      title: `${n(i.invoicingBacklog.count)} picked order(s) waiting to be invoiced`,
      record: i.invoicingBacklog.first ? `Oldest: ${i.invoicingBacklog.first.reference} · ${i.invoicingBacklog.first.customer}` : "",
      ageDays: i.invoicingBacklog.oldestDays,
      impactUsd: null,
      impactBasis: "UNAVAILABLE",
      action: "Open the oldest",
      href: i.invoicingBacklog.first ? `/orders/${i.invoicingBacklog.first.id}` : "/fulfilment",
    });
  }
  if (i.customerDecisions.count > 0) {
    rows.push({
      kind: "customer-decisions",
      severity: "watch",
      title: `${n(i.customerDecisions.count)} unavailable line(s) waiting for the customer's decision`,
      record: "Not lost yet: may still become a substitute or a back order",
      ageDays: i.customerDecisions.oldestDays,
      impactUsd: null,
      impactBasis: "PENDING",
      action: "Chase decisions",
      href: "/lost-sales",
    });
  }
  if (i.slipping.count > 0 && i.slipping.oldest) {
    rows.push({
      kind: "slipping-orders",
      severity: "watch",
      title: `${n(i.slipping.count)} open order(s) older than ${i.slipping.ageDays} days`,
      record: `Oldest: ${i.slipping.oldest.reference} · ${i.slipping.oldest.customer}`,
      ageDays: i.slipping.oldest.ageDays,
      impactUsd: null,
      impactBasis: "UNAVAILABLE",
      action: "Open the oldest",
      href: `/orders/${i.slipping.oldest.id}`,
    });
  }
  if (i.missingCosts && i.missingCosts.lines > 0) {
    rows.push({
      kind: "missing-costs",
      severity: "watch",
      title: `${n(i.missingCosts.lines)} sold line(s) have no buying cost`,
      record: `${n(i.missingCosts.trips)} trip(s) cannot show a complete contribution`,
      ageDays: null,
      impactUsd: null,
      impactBasis: "MISSING",
      action: "Add buying costs",
      href: "/prices?tab=buying",
    });
  }
  for (const r of i.recommendations) {
    rows.push({ kind: "recommendation", severity: r.priority === "CRITICAL" ? "urgent" : "watch", title: r.title, record: "Decision intelligence", ageDays: null, impactUsd: null, impactBasis: "UNAVAILABLE", action: "Review", href: "/reports/decision-intelligence" });
  }
  return rankNeedsYou(rows);
}

// ---------------------------------------------------------------------------------------------------------- completeness

export type CompletenessTask = { label: string; count: number; href: string };
export type Completeness = {
  /** Share of trips in the period whose contribution is complete (every line costed); null when there were no trips. */
  percent: number | null;
  summary: string;
  tasks: CompletenessTask[];
};

export type CompletenessInput = {
  trips: { total: number; complete: number; partial: number; notComputed: number; provisional: number };
  missingCostLines: number;
  invoicesWithoutTripCost: number;
  unpricedPickingLines: number;
  unpricedOrderLines: number;
  canSeeCosts: boolean;
};

export function buildCompleteness(i: CompletenessInput): Completeness {
  const tasks: CompletenessTask[] = [];
  if (i.canSeeCosts && i.missingCostLines > 0) tasks.push({ label: `${n(i.missingCostLines)} line(s) on trips have no buying cost, so ${n(i.trips.partial)} trip(s) show only a partial contribution`, count: i.missingCostLines, href: "/prices?tab=buying" });
  if (i.trips.notComputed > 0) tasks.push({ label: `${n(i.trips.notComputed)} trip(s) have no trip cost or no prices, so no contribution can be computed`, count: i.trips.notComputed, href: "/trips" });
  if (i.trips.provisional > 0) tasks.push({ label: `${n(i.trips.provisional)} trip(s) are not settled: their trip cost is the cash advance (provisional)`, count: i.trips.provisional, href: "/trips?status=UNSETTLED" });
  if (i.invoicesWithoutTripCost > 0) tasks.push({ label: `${n(i.invoicesWithoutTripCost)} invoice(s) have no trip cost yet (not dispatched, or the trip has no USD cost)`, count: i.invoicesWithoutTripCost, href: "/trips/plan" });
  if (i.unpricedOrderLines > 0) tasks.push({ label: `${n(i.unpricedOrderLines)} order line(s) have no price, so they are not in the ordered value`, count: i.unpricedOrderLines, href: "/orders" });
  if (i.unpricedPickingLines > 0) tasks.push({ label: `${n(i.unpricedPickingLines)} picking line(s) have no USD price, so their shortage is not valued`, count: i.unpricedPickingLines, href: "/fulfilment" });
  const percent = i.trips.total === 0 ? null : Math.round((i.trips.complete / i.trips.total) * 100);
  const summary =
    percent === null
      ? "No trip left in this period, so there is no contribution to check."
      : `${percent}% of trips (${n(i.trips.complete)} of ${n(i.trips.total)}) have a complete contribution${tasks.length ? `; ${tasks.length} gap(s) to close` : ""}.`;
  return { percent, summary, tasks };
}

// ----------------------------------------------------------------------------------------------------------- the brief

export type BriefSentence = { text: string; href: string | null };

export type BriefInput = {
  scope: string;
  priorLabel: string;
  invoiced: { current: number; previous: number | null };
  ordersReceived: { current: number; previous: number | null };
  shortage: { unavailableUsd: number; availabilityRate: number | null; confirmedLostUsd: number; awaitingUsd: number };
  rejections: { deliveries: number; rejectedUsd: number };
  contribution: { completeTrips: number; amountUsd: number; provisional: number; partialTrips: number } | null;
  needsYou: NeedsYouRow[];
  completeness: Completeness;
};

export function change(current: number, previous: number | null, fmt: (v: number) => string = n): string {
  if (previous === null) return "";
  if (previous === 0) return current === 0 ? " (same as the comparison period)" : " (none in the comparison period)";
  const pct = Math.round(((current - previous) / previous) * 1000) / 10;
  return pct === 0 ? " (unchanged)" : ` (${pct > 0 ? "up" : "down"} ${Math.abs(pct)}% from ${fmt(previous)})`;
}

/** Fixed templates over real facts; a template with nothing to report is left out (silence beats speculation). */
export function buildBrief(i: BriefInput): BriefSentence[] {
  const out: BriefSentence[] = [];
  out.push({ text: `Invoiced ${money(i.invoiced.current)} ${i.scope}${change(i.invoiced.current, i.invoiced.previous, money)}; compared with ${i.priorLabel}.`, href: "#b-customers" });
  out.push({ text: `${n(i.ordersReceived.current)} order(s) received${change(i.ordersReceived.current, i.ordersReceived.previous)}.`, href: "#b-flow" });
  if (i.shortage.unavailableUsd > 0) {
    out.push({
      text: `${money(i.shortage.unavailableUsd)} requested could not be supplied at picking${i.shortage.availabilityRate === null ? "" : ` (${i.shortage.availabilityRate}% availability)`}: ${money(i.shortage.confirmedLostUsd)} confirmed lost, ${money(i.shortage.awaitingUsd)} still awaiting the customer.`,
      href: "#b-supply",
    });
  }
  if (i.rejections.deliveries > 0) out.push({ text: `${n(i.rejections.deliveries)} delivery(ies) were partly or fully rejected (${money(i.rejections.rejectedUsd)} returned).`, href: "#b-trips" });
  if (i.contribution && i.contribution.completeTrips > 0) {
    out.push({
      text: `Contribution on ${n(i.contribution.completeTrips)} fully costed trip(s): ${money(i.contribution.amountUsd)}${i.contribution.provisional ? ` (${n(i.contribution.provisional)} provisional, not settled)` : ""}${i.contribution.partialTrips ? `; ${n(i.contribution.partialTrips)} partial trip(s) are left out` : ""}.`,
      href: "#b-trips",
    });
  }
  const urgent = i.needsYou.filter((r) => r.severity === "urgent").length;
  if (i.needsYou.length > 0) out.push({ text: `${n(i.needsYou.length)} item(s) need you${urgent ? `, ${n(urgent)} urgent` : ""}. First: ${i.needsYou[0].title.toLowerCase()}${i.needsYou[0].record ? ` (${i.needsYou[0].record})` : ""}.`, href: "#needs-you" });
  else out.push({ text: "Nothing needs your decision right now.", href: null });
  if (i.completeness.tasks.length > 0) out.push({ text: i.completeness.summary, href: "#completeness" });
  return out;
}

// ----------------------------------------------------------------------------------------------------------------- money

export type MoneyFigure = {
  key: string;
  label: string;
  /** USD, 2 decimals; null = cannot be known (shown as the basis, never as zero). */
  value: string | null;
  basis: Basis;
  note: string;
  href: string | null;
  tone: "in" | "out" | "neutral";
};

export type MoneyInput = {
  scope: string;
  invoiced: { usd: string; count: number; otherCurrency: number; notAdded: number };
  contribution: { completeTrips: number; amount: string; provisional: number; partialTrips: number; partialAmount: string; notComputed: number; trips: number; costDates?: { oldest: string; newest: string } | null } | null;
  lost: { confirmedUsd: string; confirmedCount: number; awaitingUsd: string; awaitingCount: number };
  claims: { raisedUsd: string; raisedCount: number; openNowUsd: string; openNowCount: number; otherCurrencies: string[] };
  returnsAtDeliveryUsd: string;
  creditNotes: { usd: string; count: number; otherCurrency: number };
  unsettledCashUsd: string | null;
  unsettledTrips: number;
};

/** The Money panel. `contribution` is null for a user without cost permission: the figure is then not built at all. */
export function buildMoney(i: MoneyInput): MoneyFigure[] {
  const out: MoneyFigure[] = [
    { key: "invoiced", label: "Invoiced revenue", value: toNum(i.invoiced.usd).toFixed(2), basis: "ACTUAL", note: `${n(i.invoiced.count)} SAP invoice(s) dated ${i.scope}, excluding VAT (SAP total minus VAT).${i.invoiced.otherCurrency ? ` ${n(i.invoiced.otherCurrency)} invoice(s) in other currencies are not added.` : ""}${i.invoiced.notAdded ? ` ${n(i.invoiced.notAdded)} USD invoice(s) are not added: typed in SalesFlow, or a SAP import whose figures do not show the VAT.` : ""}`, href: "/reports/invoiced-revenue", tone: "in" },
  ];
  if (i.contribution) {
    const c = i.contribution;
    out.push(
      c.completeTrips === 0
        ? { key: "contribution", label: "Contribution after goods and delivery", value: null, basis: c.trips === 0 ? "UNAVAILABLE" : "MISSING", note: c.trips === 0 ? `No trip left ${i.scope}.` : `No trip ${i.scope} has every line costed (${n(c.partialTrips)} partial, ${n(c.notComputed)} not computed).`, href: "#b-trips", tone: "in" }
        : { key: "contribution", label: "Contribution after goods and delivery", value: toNum(c.amount).toFixed(2), basis: c.provisional > 0 ? "PROVISIONAL" : "SETTLED", note: `${n(c.completeTrips)} fully costed trip(s)${c.provisional ? `, ${n(c.provisional)} not settled (trip cost = cash advance)` : ""}.${c.costDates ? ` Buying costs as of ${c.costDates.oldest === c.costDates.newest ? c.costDates.oldest : `${c.costDates.oldest} to ${c.costDates.newest}`}.` : ""} ${c.partialTrips ? `${n(c.partialTrips)} partial trip(s) (${money(toNum(c.partialAmount))} on costed lines) are not added. ` : ""}Overheads are not deducted: this is the contribution, not the bottom line.`, href: "#b-trips", tone: "in" }
    );
  }
  out.push(
    { key: "lost-confirmed", label: "Lost sales, confirmed", value: toNum(i.lost.confirmedUsd).toFixed(2), basis: "ACTUAL", note: `${n(i.lost.confirmedCount)} unavailable line(s) raised ${i.scope} that the customer will not take.`, href: "/lost-sales/analytics", tone: "out" },
    { key: "lost-awaiting", label: "Awaiting the customer", value: toNum(i.lost.awaitingUsd).toFixed(2), basis: "PENDING", note: `${n(i.lost.awaitingCount)} unavailable line(s) raised ${i.scope}: not lost yet, may become a substitute or back order.`, href: "/lost-sales", tone: "neutral" },
    { key: "claims", label: "Claims exposure (open now)", value: toNum(i.claims.openNowUsd).toFixed(2), basis: "PENDING", note: `${n(i.claims.openNowCount)} open claim(s): potential credit, not a confirmed loss. Raised ${i.scope}: ${n(i.claims.raisedCount)} claim(s), ${money(toNum(i.claims.raisedUsd))}.${i.claims.otherCurrencies.length ? ` Also ${i.claims.otherCurrencies.join(", ")} (not added).` : ""}`, href: "/invoice-claims", tone: "out" },
    { key: "returns", label: "Returned at delivery", value: toNum(i.returnsAtDeliveryUsd).toFixed(2), basis: "ACTUAL", note: `Quantity rejected by customers at deliveries recorded ${i.scope}, at the order's prices.`, href: "#b-trips", tone: "out" },
    { key: "credit-notes", label: "Credit notes", value: toNum(i.creditNotes.usd).toFixed(2), basis: "ACTUAL", note: `${n(i.creditNotes.count)} SAP credit note(s) dated ${i.scope}.${i.creditNotes.otherCurrency ? ` ${n(i.creditNotes.otherCurrency)} in other currencies are not added.` : ""}`, href: "/returns-credits", tone: "out" },
    { key: "unsettled-cash", label: "Trip cash not yet settled (now)", value: i.unsettledCashUsd === null ? null : toNum(i.unsettledCashUsd).toFixed(2), basis: "PROVISIONAL", note: `${n(i.unsettledTrips)} trip(s) with cash handed out and no settlement. A cash advance is not an expense until the trip is settled.`, href: "/trips?status=UNSETTLED", tone: "neutral" }
  );
  return out;
}

export type DirectorBrief = {
  sentences: BriefSentence[];
  ladder: LadderStep[];
  needsYou: NeedsYouRow[];
  money: MoneyFigure[];
  completeness: Completeness;
  canSeeCosts: boolean;
};
