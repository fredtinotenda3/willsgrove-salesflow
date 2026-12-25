import type { Basis } from "@/lib/director/brief";

/**
 * Milestone 42 -- the Director briefing's evidence sections (Flow, Supply, Trips and routes, Customers and products,
 * Insights, Methodology). PURE: every input is already-loaded facts, every output is plain data the page renders.
 *
 * Rules that hold throughout:
 *   - USD only is added; anything else is counted and named.
 *   - A statistic is shown only when its sample reaches the stated minimum; below it the page says "too few to call"
 *     and shows the count, never a number that looks measured.
 *   - An insight exists only when a written rule, a minimum sample and an evidence list all hold. No insight is better
 *     than a guessed one.
 *   - Cost, margin and contribution are built only when `canSeeCosts` is true.
 */

export const MIN_FLOW_SAMPLE = 5;
export const MIN_ROUTE_TRIPS = 3;
export const LOOKBACK_DAYS = 28;
/** Milestone 44: a customer-and-product pair counts as a repeat shortage from this many different orders. */
export const MIN_REPEAT_ORDERS = 2;
/** Milestone 44: an abnormal-trip-cost insight needs this many trips with a cost per drop in the lookback. */
export const MIN_TRIP_COST_SAMPLE = 8;

const usd = (v: number) => `USD ${v.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (v: string | number | null | undefined) => {
  const x = typeof v === "number" ? v : Number(v ?? 0);
  return Number.isFinite(x) ? x : 0;
};
const round1 = (v: number) => Math.round(v * 10) / 10;

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function hoursLabel(h: number | null): string {
  if (h === null) return "—";
  if (h < 1) return `${Math.round(h * 60)} min`;
  if (h < 48) return `${round1(h)} h`;
  return `${round1(h / 24)} days`;
}

/** One evidence row in a "show the lines" drill-down. */
export type EvidenceRow = { cells: string[]; href: string | null };
export type Evidence = { columns: string[]; rows: EvidenceRow[]; total: number };

const evidence = (columns: string[], rows: EvidenceRow[], cap = 25): Evidence => ({ columns, rows: rows.slice(0, cap), total: rows.length });

// ------------------------------------------------------------------------------------------------------------------ flow

/**
 * Milestone 43: the steps SalesFlow actually records. There is no order-approval step (orders go from received to
 * picking), so the first step runs from the order being received to picking starting.
 */
export type FlowStageKey = "to-picking" | "picking" | "to-departure" | "on-road";
export const FLOW_STAGES: { key: FlowStageKey; label: string; from: string; to: string }[] = [
  { key: "to-picking", label: "Waiting to pick", from: "order received", to: "picking started" },
  { key: "picking", label: "Picking", from: "picking started", to: "picking authorised" },
  { key: "to-departure", label: "Waiting to leave", from: "picking authorised", to: "truck departed" },
  { key: "on-road", label: "On the road", from: "truck departed", to: "delivery recorded" },
];

/** A measured step: start and end instants, and the record it belongs to. Ends inside the window define the sample. */
export type FlowEvent = { stage: FlowStageKey; start: Date; end: Date; reference: string; orderId: string; customer: string };
export type FlowWip = Record<FlowStageKey, { count: number; oldestHours: number | null }>;

export type FlowStage = {
  key: FlowStageKey;
  label: string;
  definition: string;
  sample: number;
  excluded: number;
  medianHours: number | null;
  p90Hours: number | null;
  enough: boolean;
  wipNow: number;
  wipOldestHours: number | null;
  evidence: Evidence;
};

export type Flow = { stages: FlowStage[]; bottleneck: { key: FlowStageKey; label: string; reason: string } | null; note: string };

function p90(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(s.length * 0.9) - 1)];
}

export function buildFlow(events: readonly FlowEvent[], wip: FlowWip, scope: string): Flow {
  const stages: FlowStage[] = FLOW_STAGES.map((st) => {
    const mine = events.filter((e) => e.stage === st.key);
    const valid = mine.filter((e) => e.end.getTime() >= e.start.getTime());
    const hours = valid.map((e) => (e.end.getTime() - e.start.getTime()) / 3_600_000);
    const enough = valid.length >= MIN_FLOW_SAMPLE;
    const rows = valid
      .map((e) => ({ e, h: (e.end.getTime() - e.start.getTime()) / 3_600_000 }))
      .sort((a, b) => b.h - a.h)
      .map(({ e, h }) => ({ cells: [e.reference, e.customer, hoursLabel(h)], href: `/orders/${e.orderId}` }));
    return {
      key: st.key,
      label: st.label,
      definition: `From ${st.from} to ${st.to}; steps that finished ${scope}.`,
      sample: valid.length,
      excluded: mine.length - valid.length,
      medianHours: enough ? median(hours) : null,
      p90Hours: enough ? p90(hours) : null,
      enough,
      wipNow: wip[st.key].count,
      wipOldestHours: wip[st.key].oldestHours,
      evidence: evidence(["Order", "Customer", "Time in step"], rows),
    };
  });
  const measured = stages.filter((s) => s.enough && s.medianHours !== null);
  let bottleneck: Flow["bottleneck"] = null;
  if (measured.length >= 2) {
    const top = [...measured].sort((a, b) => b.medianHours! - a.medianHours!)[0];
    bottleneck = { key: top.key, label: top.label, reason: `Longest typical wait: half the orders took ${hoursLabel(top.medianHours)} or more in "${top.label}" (${top.sample} measured), and ${top.wipNow} order(s) are in it now.` };
  }
  const note =
    measured.length >= 2
      ? `The bottleneck is the step with the longest median time among steps with at least ${MIN_FLOW_SAMPLE} measured orders.`
      : `Fewer than two steps have ${MIN_FLOW_SAMPLE} or more measured orders ${scope}, so no bottleneck is named. Try the weekly summary.`;
  return { stages, bottleneck, note };
}

// ---------------------------------------------------------------------------------------------------------------- supply

export type ShortLine = {
  orderId: string;
  reference: string;
  customer: string;
  product: string;
  unit: string;
  requested: number;
  found: number;
  unavailable: number;
  /** USD unit price, null when unpriced or another currency. */
  priceUsd: number | null;
};
export type ProductTotals = { name: string; requestedValue: number; unavailableValue: number; units: string; requestedQty?: number | null; unavailableQty?: number | null };

export type SupplyProduct = {
  name: string;
  units: string;
  requestedValue: number;
  unavailableValue: number;
  /** Milestone 44: quantities, only when every line of the product uses one unit (never added across units). */
  requestedQty: number | null;
  unavailableQty: number | null;
  availability: number | null;
  ordersShort: number;
  evidence: Evidence;
};
export type Supply = {
  availabilityRate: number | null;
  requestedValue: number;
  unavailableValue: number;
  unpricedLines: number;
  products: SupplyProduct[];
  shortLines: number;
};

export function buildSupply(i: { availabilityRate: number | null; requestedValue: string; unavailableValue: string; unpricedLines: number; byProduct: ProductTotals[]; shortLines: ShortLine[] }): Supply {
  const byName = new Map<string, ShortLine[]>();
  for (const l of i.shortLines) byName.set(l.product, [...(byName.get(l.product) ?? []), l]);
  const products: SupplyProduct[] = i.byProduct
    .filter((p) => p.unavailableValue > 0 || byName.has(p.name))
    .map((p) => {
      const lines = byName.get(p.name) ?? [];
      return {
        name: p.name,
        units: p.units,
        requestedValue: p.requestedValue,
        unavailableValue: p.unavailableValue,
        requestedQty: p.requestedQty ?? null,
        unavailableQty: p.unavailableQty ?? null,
        availability: p.requestedValue > 0 ? round1(((p.requestedValue - p.unavailableValue) / p.requestedValue) * 100) : null,
        ordersShort: new Set(lines.map((l) => l.orderId)).size,
        evidence: evidence(
          ["Order", "Customer", "Requested", "Found", "Short", "Value short"],
          lines.map((l) => ({ cells: [l.reference, l.customer, `${l.requested} ${l.unit}`, `${l.found} ${l.unit}`, `${l.unavailable} ${l.unit}`, l.priceUsd === null ? "no USD price" : usd(l.unavailable * l.priceUsd)], href: `/orders/${l.orderId}` }))
        ),
      };
    })
    .sort((a, b) => b.unavailableValue - a.unavailableValue || b.ordersShort - a.ordersShort);
  return { availabilityRate: i.availabilityRate, requestedValue: num(i.requestedValue), unavailableValue: num(i.unavailableValue), unpricedLines: i.unpricedLines, products, shortLines: i.shortLines.length };
}

export type RepeatShortage = { customer: string; product: string; orders: number; lines: number; shortUsd: number; unpricedLines: number; evidence: Evidence };

/**
 * Milestone 44: the same product short for the same customer on MIN_REPEAT_ORDERS or more different orders over the
 * lookback. A customer who keeps getting short on one product is the case management can act on (stock, substitute,
 * or tell the customer), so it is listed separately from the period's product totals.
 */
export function buildRepeatShortages(lines: readonly ShortLine[]): RepeatShortage[] {
  const groups = new Map<string, ShortLine[]>();
  for (const l of lines) {
    const k = `${l.customer}\u0000${l.product}`;
    groups.set(k, [...(groups.get(k) ?? []), l]);
  }
  return [...groups.values()]
    .map((ls) => ({ ls, orders: new Set(ls.map((l) => l.orderId)).size }))
    .filter((g) => g.orders >= MIN_REPEAT_ORDERS)
    .map(({ ls, orders }) => ({
      customer: ls[0].customer,
      product: ls[0].product,
      orders,
      lines: ls.length,
      shortUsd: Math.round(ls.reduce((s, l) => s + (l.priceUsd === null ? 0 : l.unavailable * l.priceUsd), 0) * 100) / 100,
      unpricedLines: ls.filter((l) => l.priceUsd === null).length,
      evidence: evidence(["Order", "Requested", "Short"], ls.map((l) => ({ cells: [l.reference, `${l.requested} ${l.unit}`, `${l.unavailable} ${l.unit}`], href: `/orders/${l.orderId}` }))),
    }))
    .sort((a, b) => b.orders - a.orders || b.shortUsd - a.shortUsd || a.customer.localeCompare(b.customer));
}

// ------------------------------------------------------------------------------------------------------- trips and routes

export type TripInput = {
  tripId: string;
  reference: string;
  date: string;
  corridor: string | null;
  vehicle: string;
  driver: string;
  drops: number;
  status: "COMPLETE" | "PARTIAL" | "NOT_COMPUTED";
  basis: "PROVISIONAL" | "SETTLED" | null;
  tsp: string;
  tppCosted: string;
  tripCost: string | null;
  contribution: string | null;
  partialAmount: string | null;
  missingCostLines: number;
  missingPriceLines: number;
  costBreakdown: { label: string; amount: string }[];
  /** Milestone 44: distance -- odometer when recorded, else the routed estimate. */
  km?: number | null;
  kmBasis?: "ACTUAL" | "ESTIMATED" | null;
};

export type TripRow = {
  tripId: string;
  reference: string;
  date: string;
  corridor: string;
  vehicle: string;
  driver: string;
  drops: number;
  salesUsd: number;
  /** Null when the viewer may not see costs. */
  goodsCostUsd: number | null;
  tripCostUsd: number | null;
  contributionUsd: number | null;
  marginPct: number | null;
  basis: Basis;
  note: string;
  evidence: Evidence | null;
  /** Milestone 44: distance and its basis (odometer = Actual, routed = Estimated); null when unknown. */
  km: number | null;
  kmBasis: Basis | null;
  /** Trip cash cost (incl. vehicle hire) per drop and per km; null without cost permission, cost or distance. */
  costPerDropUsd: number | null;
  costPerKmUsd: number | null;
  /** Basis of the per-km figure: the weaker of the cost basis and the distance basis. */
  costPerKmBasis: Basis | null;
};

export type RouteRow = { corridor: string; trips: number; completeTrips: number; salesUsd: number; contributionUsd: number | null; medianMarginPct: number | null; enough: boolean };

function perUnitCosts(t: TripInput, canSeeCosts: boolean): Pick<TripRow, "km" | "kmBasis" | "costPerDropUsd" | "costPerKmUsd" | "costPerKmBasis"> {
  const km = t.km !== undefined && t.km !== null && t.km > 0 ? t.km : null;
  const kmBasis: Basis | null = km === null ? null : t.kmBasis === "ACTUAL" ? "ACTUAL" : "ESTIMATED";
  const cost = canSeeCosts && t.tripCost !== null ? num(t.tripCost) : null;
  const costBasis: Basis = t.basis === "SETTLED" ? "SETTLED" : "PROVISIONAL";
  return {
    km,
    kmBasis,
    costPerDropUsd: cost !== null && t.drops > 0 ? Math.round((cost / t.drops) * 100) / 100 : null,
    costPerKmUsd: cost !== null && km !== null ? Math.round((cost / km) * 100) / 100 : null,
    // An estimated distance makes the per-km figure an estimate, whatever the cost basis.
    costPerKmBasis: cost !== null && km !== null ? (kmBasis === "ESTIMATED" ? "ESTIMATED" : costBasis) : null,
  };
}

function tripBasis(t: TripInput): Basis {
  if (t.status === "NOT_COMPUTED") return "MISSING";
  if (t.status === "PARTIAL") return "ESTIMATED";
  return t.basis === "SETTLED" ? "SETTLED" : "PROVISIONAL";
}

export function buildTrips(trips: readonly TripInput[], canSeeCosts: boolean): { trips: TripRow[]; routes: RouteRow[] } {
  const rows: TripRow[] = trips.map((t) => {
    const sales = num(t.tsp);
    const complete = t.status === "COMPLETE" && t.contribution !== null;
    const contribution = complete ? num(t.contribution) : null;
    const basis = tripBasis(t);
    const note =
      t.status === "NOT_COMPUTED"
        ? "No trip cost or no prices: no contribution."
        : t.status === "PARTIAL"
          ? `${t.missingCostLines} line(s) without a buying cost${t.missingPriceLines ? `, ${t.missingPriceLines} without a price` : ""}: partial, not added.`
          : t.basis === "SETTLED"
            ? "Settled."
            : "Not settled: trip cost is the cash advance.";
    return {
      tripId: t.tripId,
      reference: t.reference,
      date: t.date,
      corridor: t.corridor ?? "No corridor",
      vehicle: t.vehicle,
      driver: t.driver,
      drops: t.drops,
      salesUsd: sales,
      goodsCostUsd: canSeeCosts ? num(t.tppCosted) : null,
      tripCostUsd: canSeeCosts && t.tripCost !== null ? num(t.tripCost) : null,
      contributionUsd: canSeeCosts ? contribution : null,
      marginPct: canSeeCosts && contribution !== null && sales > 0 ? round1((contribution / sales) * 100) : null,
      basis: canSeeCosts ? basis : "UNAVAILABLE",
      note: canSeeCosts ? note : "Costs hidden: needs the prices permission.",
      evidence: canSeeCosts ? evidence(["Trip cost item", "Amount"], t.costBreakdown.map((c) => ({ cells: [c.label, usd(num(c.amount))], href: `/trips/${t.tripId}` }))) : null,
      ...perUnitCosts(t, canSeeCosts),
    };
  });
  const groups = new Map<string, TripRow[]>();
  for (const r of rows) groups.set(r.corridor, [...(groups.get(r.corridor) ?? []), r]);
  const routes: RouteRow[] = [...groups.entries()]
    .map(([corridor, rs]) => {
      const complete = rs.filter((r) => r.contributionUsd !== null);
      const margins = complete.filter((r) => r.marginPct !== null).map((r) => r.marginPct!);
      const enough = canSeeCosts && margins.length >= MIN_ROUTE_TRIPS;
      return {
        corridor,
        trips: rs.length,
        completeTrips: complete.length,
        salesUsd: rs.reduce((s, r) => s + r.salesUsd, 0),
        contributionUsd: canSeeCosts && complete.length ? complete.reduce((s, r) => s + r.contributionUsd!, 0) : null,
        medianMarginPct: enough ? round1(median(margins)!) : null,
        enough,
      };
    })
    .sort((a, b) => b.salesUsd - a.salesUsd);
  return { trips: rows, routes };
}

// ------------------------------------------------------------------------------------------------- customers and products

export type InvoiceRowIn = { invoiceNumber: string; orderId: string | null; orderReference: string | null; customer: string; currency: string; invoiceTotal: string | null; basis?: "ACTUAL" | "UNCONFIRMED" | "RECORDED" };
export type DeliveryIn = {
  deliveryId: string;
  orderId: string;
  reference: string;
  customer: string;
  outcome: string;
  dispatchedUsd: number;
  rejectedUsd: number;
  unpricedLines: number;
  /** Milestone 44: accepted value, and one entry per line with a rejection (reason as recorded, may be blank). */
  acceptedUsd?: number;
  rejections?: { reason: string | null; quantity: number; unit: string; valueUsd: number | null; product: string }[];
};

export type DeliveryOutcomes = {
  deliveries: number;
  dispatchedUsd: number;
  acceptedUsd: number;
  rejectedUsd: number;
  /** Accepted ÷ dispatched value; null with nothing priced dispatched. */
  acceptedPct: number | null;
  unpricedLines: number;
  reasons: { reason: string; lines: number; valueUsd: number; unpricedLines: number; evidence: Evidence }[];
};

const NO_REASON = "No reason recorded";

/**
 * Milestone 44: how deliveries went -- the accepted share of the value dispatched, and the recorded rejection reasons
 * grouped as written (case and spacing ignored). A blank reason is shown as such, never guessed.
 */
export function buildDeliveryOutcomes(deliveries: readonly DeliveryIn[]): DeliveryOutcomes {
  const dispatched = deliveries.reduce((a, d) => a + d.dispatchedUsd, 0);
  const accepted = deliveries.reduce((a, d) => a + (d.acceptedUsd ?? 0), 0);
  const rejected = deliveries.reduce((a, d) => a + d.rejectedUsd, 0);
  const groups = new Map<string, { label: string; rows: { d: DeliveryIn; r: NonNullable<DeliveryIn["rejections"]>[number] }[] }>();
  for (const d of deliveries)
    for (const r of d.rejections ?? []) {
      const label = r.reason && r.reason.trim() ? r.reason.trim().replace(/\s+/g, " ") : NO_REASON;
      const key = label.toLowerCase();
      const g = groups.get(key) ?? { label, rows: [] };
      g.rows.push({ d, r });
      groups.set(key, g);
    }
  const reasons = [...groups.values()]
    .map((g) => ({
      reason: g.label,
      lines: g.rows.length,
      valueUsd: Math.round(g.rows.reduce((a, x) => a + (x.r.valueUsd ?? 0), 0) * 100) / 100,
      unpricedLines: g.rows.filter((x) => x.r.valueUsd === null).length,
      evidence: evidence(["Order", "Customer", "Product", "Rejected", "Value"], g.rows.map(({ d, r }) => ({ cells: [d.reference, d.customer, r.product, `${r.quantity} ${r.unit}`, r.valueUsd === null ? "no USD price" : usd(r.valueUsd)], href: `/orders/${d.orderId}` }))),
    }))
    .sort((a, b) => b.valueUsd - a.valueUsd || b.lines - a.lines);
  return {
    deliveries: deliveries.length,
    dispatchedUsd: Math.round(dispatched * 100) / 100,
    acceptedUsd: Math.round(accepted * 100) / 100,
    rejectedUsd: Math.round(rejected * 100) / 100,
    acceptedPct: dispatched > 0 ? round1((accepted / dispatched) * 100) : null,
    unpricedLines: deliveries.reduce((a, d) => a + d.unpricedLines, 0),
    reasons,
  };
}

/** Milestone 44: trips right now, by stage (live, whichever period is shown). */
export type TripStatusNow = {
  planned: number;
  /** Planned trips whose planned departure time has passed. */
  lateToLeave: number;
  out: number;
  /** Hours since the longest-running trip on the road left; null with none out. */
  oldestOutHours: number | null;
  backNotSettled: number;
  /** Back, and past the settlement deadline set in Settings. */
  settlementOverdue: number;
  settlementDueHours: number;
};

export type CustomerRow = {
  customer: string;
  invoices: number;
  invoicedUsd: number;
  otherCurrencyInvoices: number;
  deliveries: number;
  rejectedUsd: number;
  rejectionPct: number | null;
  shortUsd: number;
  evidence: Evidence;
  /** Milestone 44, from Customer intelligence: days since the last qualifying SAP invoice (as of the period end). */
  daysSinceLastInvoice?: number | null;
  /** Milestone 44, from Customer intelligence: open claims as of the period end. */
  openClaims?: number | null;
};

export type CustomerRecency = { daysSinceLastInvoice: number | null; openClaims: number };

/** Milestone 44: add the Customer intelligence recency and open-claims figures to the period's customer rows. */
export function withRecency(rows: readonly CustomerRow[], recency: ReadonlyMap<string, CustomerRecency>): CustomerRow[] {
  return rows.map((r) => {
    const x = recency.get(r.customer);
    return { ...r, daysSinceLastInvoice: x ? x.daysSinceLastInvoice : null, openClaims: x ? x.openClaims : null };
  });
}

/** Milestone 44, from Product intelligence: a product invoiced for less (USD) than in the period before. */
export type ProductDecline = { product: string; sapItemCode: string; productId: string | null; currentUsd: number; previousUsd: number; declineUsd: number };

export function buildCustomers(invoices: readonly InvoiceRowIn[], deliveries: readonly DeliveryIn[], shortLines: readonly ShortLine[]): CustomerRow[] {
  const names = new Set([...invoices.map((i) => i.customer), ...deliveries.map((d) => d.customer), ...shortLines.map((l) => l.customer)]);
  return [...names]
    .map((customer) => {
      const inv = invoices.filter((i) => i.customer === customer);
      const usdInv = inv.filter((i) => i.currency.toUpperCase() === "USD");
      const del = deliveries.filter((d) => d.customer === customer);
      const dispatched = del.reduce((s, d) => s + d.dispatchedUsd, 0);
      const rejected = del.reduce((s, d) => s + d.rejectedUsd, 0);
      const short = shortLines.filter((l) => l.customer === customer && l.priceUsd !== null).reduce((s, l) => s + l.unavailable * l.priceUsd!, 0);
      const rows: EvidenceRow[] = [
        ...inv.map((i) => ({ cells: ["Invoice", i.invoiceNumber, i.orderReference ?? "not matched", i.invoiceTotal === null ? (i.basis === "RECORDED" ? "not added: typed in SalesFlow" : "not added: VAT treatment not confirmed") : `${i.currency} ${num(i.invoiceTotal).toFixed(2)} excl. VAT`], href: i.orderId ? `/orders/${i.orderId}` : null })),
        ...del.map((d) => ({ cells: ["Delivery", d.outcome.replaceAll("_", " ").toLowerCase(), d.reference, d.rejectedUsd > 0 ? `${usd(d.rejectedUsd)} rejected` : "nothing rejected"], href: `/orders/${d.orderId}` })),
      ];
      return {
        customer,
        invoices: inv.length,
        invoicedUsd: usdInv.reduce((s, i) => s + num(i.invoiceTotal), 0),
        otherCurrencyInvoices: inv.length - usdInv.length,
        deliveries: del.length,
        rejectedUsd: rejected,
        rejectionPct: dispatched > 0 ? round1((rejected / dispatched) * 100) : null,
        shortUsd: short,
        evidence: evidence(["Record", "Number / outcome", "Order", "Amount"], rows),
      };
    })
    .sort((a, b) => b.invoicedUsd - a.invoicedUsd || b.rejectedUsd - a.rejectedUsd || a.customer.localeCompare(b.customer));
}

// -------------------------------------------------------------------------------------------------------------- insights

export type InsightRule = {
  id: string;
  title: string;
  rule: string;
  minSample: string;
  needsCosts: boolean;
  evidenceQuery: string;
  /** Milestone 44: why the pattern matters, and what management could look at -- fixed text, never generated. */
  whyItMatters: string;
  consider: string;
};

export const INSIGHT_RULES: InsightRule[] = [
  {
    id: "slow-start",
    title: "Orders wait long before picking starts",
    rule: "The median time from order received to picking started, over the last 28 days, is 24 hours or more.",
    minSample: "At least 10 orders whose picking started in the 28 days.",
    needsCosts: false,
    evidenceQuery: "First picking session per order started in the 28 days ending with this period; time = picking startedAt − order receivedAt.",
    whyItMatters: "Every hour before picking is an hour less to find stock and still deliver on the customer's date.",
    consider: "Who starts picking and when: a cut-off time for same-day picking, or starting picking as orders arrive rather than in one batch.",
  },
  {
    id: "customer-rejections",
    title: "A customer rejects a high share at delivery",
    rule: "A customer rejected 10% or more of the USD value dispatched to them over the last 28 days.",
    minSample: "At least 4 recorded deliveries to that customer in the 28 days.",
    needsCosts: false,
    evidenceQuery: "Delivery records in the 28 days; rejected quantity × order price ÷ dispatched quantity × order price, per customer (USD orders).",
    whyItMatters: "Rejected goods have already cost buying, picking and transport, and usually come back as a claim or a write-off.",
    consider: "The rejection reasons in Trips and delivery, and whether quality, ripeness or quantities sent match what this customer accepts.",
  },
  {
    id: "product-short",
    title: "A product is repeatedly short at picking",
    rule: "The same product was short (unavailable quantity above zero) on 3 or more different orders in the last 28 days.",
    minSample: "At least 3 different orders.",
    needsCosts: false,
    evidenceQuery: "Picking lines with unavailableQuantity > 0 in picking sessions started in the 28 days, grouped by product.",
    whyItMatters: "A product that is short again and again is a lost sale the business can see coming.",
    consider: "Buying or growing more of it, agreeing a substitute with the customers who order it, or telling customers before picking.",
  },
  {
    id: "route-low-contribution",
    title: "A route earns little per trip",
    rule: "The median contribution margin (contribution ÷ selling value) of a corridor's fully costed trips in the last 28 days is below 5%.",
    minSample: "At least 4 fully costed trips on that corridor in the 28 days.",
    needsCosts: true,
    evidenceQuery: "Trips that left in the 28 days, contribution from the Director contribution method (lib/contribution), complete trips only.",
    whyItMatters: "A route that keeps little after goods and trip cost may not pay for the overheads that Contribution leaves out.",
    consider: "Drop density on the route, a minimum order for its customers, the prices on that route, or combining it with another.",
  },
  {
    id: "trip-cost-outlier",
    title: "A trip cost far more per drop than usual",
    rule: "A trip that left in this period cost twice or more the median cash cost per drop of trips in the last 28 days.",
    minSample: "At least 8 trips with a cost and at least one drop in the 28 days.",
    needsCosts: true,
    evidenceQuery: "Trip cash cost (fuel, tolls, allowances, vehicle hire) ÷ drops, for trips that left in the 28 days ending with this period.",
    whyItMatters: "An unusual trip cost is either a real problem (a breakdown, a detour, a hired truck) or a recording mistake; both change Contribution.",
    consider: "Open the trip: check the cost lines and the drops recorded, and whether the cash advance was settled correctly.",
  },
];

export type Insight = {
  ruleId: string;
  title: string;
  finding: string;
  rule: string;
  minSample: string;
  sample: number;
  evidenceQuery: string;
  evidence: Evidence;
  /** Milestone 44: money involved, with its basis; null when the pattern has no honest money figure. */
  impactUsd: number | null;
  impactBasis: Basis;
  impactLabel: string;
  whyItMatters: string;
  consider: string;
};

export type InsightInputs = {
  /** "Waiting to pick" steps (received → picking started) over the lookback. */
  starts: FlowEvent[];
  deliveries: DeliveryIn[];
  shortLines: ShortLine[];
  trips: TripRow[] | null;
  /** Milestone 44: trips that left in the period itself (the abnormal-cost rule looks at these against the lookback). */
  periodTrips?: TripRow[] | null;
};

export function buildInsights(i: InsightInputs, canSeeCosts: boolean): Insight[] {
  const out: Insight[] = [];
  const rule = (id: string) => INSIGHT_RULES.find((r) => r.id === id)!;
  const make = (id: string, finding: string, sample: number, ev: Evidence, impact: { usd: number | null; basis: Basis; label: string } = { usd: null, basis: "UNAVAILABLE", label: "No money figure for this pattern" }): Insight => {
    const r = rule(id);
    return { ruleId: id, title: r.title, finding, rule: r.rule, minSample: r.minSample, sample, evidenceQuery: r.evidenceQuery, evidence: ev, impactUsd: impact.usd, impactBasis: impact.basis, impactLabel: impact.label, whyItMatters: r.whyItMatters, consider: r.consider };
  };

  const appr = i.starts.filter((e) => e.end.getTime() >= e.start.getTime());
  if (appr.length >= 10) {
    const hrs = appr.map((e) => (e.end.getTime() - e.start.getTime()) / 3_600_000);
    const m = median(hrs)!;
    if (m >= 24) {
      const rows = appr
        .map((e) => ({ e, h: (e.end.getTime() - e.start.getTime()) / 3_600_000 }))
        .sort((a, b) => b.h - a.h)
        .map(({ e, h }) => ({ cells: [e.reference, e.customer, hoursLabel(h)], href: `/orders/${e.orderId}` }));
      out.push(make("slow-start", `Half of the ${appr.length} orders picked in the last 28 days waited ${hoursLabel(m)} or more from being received to picking starting.`, appr.length, evidence(["Order", "Customer", "Waited"], rows)));
    }
  }

  const byCustomer = new Map<string, DeliveryIn[]>();
  for (const d of i.deliveries) byCustomer.set(d.customer, [...(byCustomer.get(d.customer) ?? []), d]);
  for (const [customer, ds] of byCustomer) {
    if (ds.length < 4) continue;
    const dispatched = ds.reduce((s, d) => s + d.dispatchedUsd, 0);
    const rejected = ds.reduce((s, d) => s + d.rejectedUsd, 0);
    if (dispatched <= 0) continue;
    const pct = (rejected / dispatched) * 100;
    if (pct < 10) continue;
    out.push(
      make(
        "customer-rejections",
        `${customer} rejected ${round1(pct)}% (${usd(rejected)} of ${usd(dispatched)}) of what was delivered over ${ds.length} deliveries in the last 28 days.`,
        ds.length,
        evidence(["Order", "Outcome", "Rejected"], ds.map((d) => ({ cells: [d.reference, d.outcome.replaceAll("_", " ").toLowerCase(), usd(d.rejectedUsd)], href: `/orders/${d.orderId}` }))),
        { usd: Math.round(rejected * 100) / 100, basis: "ACTUAL", label: "Rejected at delivery, at order prices" }
      )
    );
  }

  const byProduct = new Map<string, ShortLine[]>();
  for (const l of i.shortLines) byProduct.set(l.product, [...(byProduct.get(l.product) ?? []), l]);
  const productInsights: Insight[] = [];
  for (const [product, ls] of byProduct) {
    const orders = new Set(ls.map((l) => l.orderId)).size;
    if (orders < 3) continue;
    const value = ls.reduce((s, l) => s + (l.priceUsd === null ? 0 : l.unavailable * l.priceUsd), 0);
    productInsights.push(
      make(
        "product-short",
        `${product} was short on ${orders} different orders in the last 28 days${value > 0 ? ` (${usd(value)} not supplied)` : ""}.`,
        orders,
        evidence(["Order", "Customer", "Short"], ls.map((l) => ({ cells: [l.reference, l.customer, `${l.unavailable} ${l.unit}`], href: `/orders/${l.orderId}` }))),
        { usd: value > 0 ? Math.round(value * 100) / 100 : null, basis: value > 0 ? (ls.some((l) => l.priceUsd === null) ? "ESTIMATED" : "ACTUAL") : "MISSING", label: value > 0 ? "Not supplied, at order prices" : "Short lines have no USD price" }
      )
    );
  }
  out.push(...productInsights.sort((a, b) => b.sample - a.sample).slice(0, 5));

  if (canSeeCosts && i.trips) {
    const byCorridor = new Map<string, TripRow[]>();
    for (const t of i.trips) if (t.marginPct !== null && t.corridor !== "No corridor") byCorridor.set(t.corridor, [...(byCorridor.get(t.corridor) ?? []), t]);
    for (const [corridor, ts] of byCorridor) {
      if (ts.length < 4) continue;
      const m = median(ts.map((t) => t.marginPct!))!;
      if (m >= 5) continue;
      out.push(
        make(
          "route-low-contribution",
          `Fully costed trips on ${corridor} kept a median of ${round1(m)}% of their selling value after goods and trip cost (${ts.length} trips, last 28 days).`,
          ts.length,
          evidence(["Trip", "Date", "Sales", "Contribution", "Margin"], ts.map((t) => ({ cells: [t.reference, t.date, usd(t.salesUsd), usd(t.contributionUsd ?? 0), `${t.marginPct}%`], href: `/trips/${t.tripId}` }))),
          { usd: Math.round(ts.reduce((a, t) => a + (t.contributionUsd ?? 0), 0) * 100) / 100, basis: ts.some((t) => t.basis === "PROVISIONAL") ? "PROVISIONAL" : "SETTLED", label: "Contribution of these trips together" }
        )
      );
    }

    // Abnormal trip cost: a period trip at twice or more the lookback median cost per drop.
    const sample = i.trips.filter((t) => t.costPerDropUsd !== null);
    if (sample.length >= MIN_TRIP_COST_SAMPLE) {
      const med = median(sample.map((t) => t.costPerDropUsd!))!;
      for (const t of i.periodTrips ?? []) {
        if (t.costPerDropUsd === null || med <= 0 || t.costPerDropUsd < 2 * med) continue;
        out.push(
          make(
            "trip-cost-outlier",
            `${t.reference} (${t.date}, ${t.corridor}) cost ${usd(t.costPerDropUsd)} per drop over ${t.drops} drop(s), against a 28-day median of ${usd(med)} per drop.`,
            sample.length,
            evidence(["Trip cost item", "Amount"], (t.evidence?.rows ?? []).map((r) => ({ cells: r.cells, href: `/trips/${t.tripId}` }))),
            { usd: Math.round((t.costPerDropUsd - med) * t.drops * 100) / 100, basis: t.basis === "SETTLED" ? "SETTLED" : "PROVISIONAL", label: "Above the median per drop, on this trip" }
          )
        );
      }
    }
  }
  return out;
}

// ----------------------------------------------------------------------------------------------------------- methodology

export const METHODOLOGY: { term: string; meaning: string }[] = [
  { term: "Period", meaning: "A business day, a Monday-to-Sunday week or a calendar month in Harare time (UTC+2). A day is compared with the same weekday a week earlier, a week with the previous week and a month with the previous month, each to the same point while the period is still running." },
  { term: "Needs you", meaning: "Live now, whichever period is shown: pending approval requests, deliveries past the customer's requested date, unsettled trip cash, the invoicing backlog, open claims, customer decisions, slow orders and missing buying costs. Ranked urgent first, then by money at risk, then by age; at most 7 rows." },
  { term: "Ordered", meaning: "Orders received in the period, requested quantity at the order's prices. An order is not revenue." },
  { term: "Approved", meaning: "SalesFlow has no order-approval step today: orders go from received straight to picking. The Approved rung shows Unavailable until approvals are recorded. Pending approval requests (quotation price exceptions) appear in Needs you." },
  { term: "Delivered", meaning: "Quantity the customer accepted at deliveries recorded in the period, at the order's prices (approved price where one exists)." },
  { term: "Invoiced", meaning: "SAP invoices dated in the period, USD, excluding VAT (the invoice sub total), cancelled or reversed invoices excluded." },
  { term: "Collected", meaning: "Not tracked in SalesFlow. Shown as Unavailable, never as zero." },
  { term: "Contribution", meaning: "Selling value of a trip's priced lines, less their buying cost, less the trip's cash cost (fuel, tolls, allowances, and vehicle hire on a hired truck). Overheads are not deducted. Only fully costed trips are added; this is the Director contribution method, separate from the older trip-cost report." },
  { term: "Basis", meaning: "Actual: recorded. Settled: trip settled, costs final. Provisional: not settled yet, the cash advance stands in for the cost. Estimated: some lines have no price. Pending: waiting for a decision (claims, customer choices), not a loss. Missing: an input is not recorded. Unavailable: not tracked at all." },
  { term: "Currencies", meaning: "USD and ZWG are never added together. Other currencies are counted and named." },
  { term: "Flow times", meaning: `Measured from record timestamps for steps that finished in the period. A median is shown only with at least ${MIN_FLOW_SAMPLE} measured orders; steps whose end is before their start (back-dated records) are left out and counted.` },
  { term: "Routes", meaning: `A corridor's median margin is shown only with at least ${MIN_ROUTE_TRIPS} fully costed trips in the period.` },
  { term: "Insights", meaning: "Shown only when a written rule, its minimum sample and the evidence list all hold, over the 28 days ending with the period. If none holds, none is shown." },
  { term: "Demo data", meaning: "Demo records are excluded from every figure." },
];
