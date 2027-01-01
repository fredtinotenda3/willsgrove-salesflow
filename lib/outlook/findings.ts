/**
 * Milestone 71 -- recommendations from the business outlook (pure). They use the same shape, the same action tracking
 * and the same Action Centre as every other management finding; `basis` adds the calculation, what is assumed, and
 * how far to trust it. A rule that lacks records says so and gives no advice.
 */
import { formatMoney, formatQuantity } from "@/lib/format/analytics";
import { finishIntelligence, makeFinding, type EvidenceItem, type FindingLink, type ManagementFinding, type ManagementIntelligence } from "@/lib/management-intelligence/types";
import { NO_CUSTOMER, dayLabel, type CustomerStanding, type Dependence, type OddPrice, type ProductOutlook, type SalesChange } from "./analysis";
import { METHOD_LABELS, NEXT_WEEK, type Confidence } from "./stats";

export const OUTLOOK_REPORT_ID = "business-outlook";
export const OUTLOOK_CURRENCY = "USD";
const EACH = 5;

export type OutlookRules = { oneCustomerPercent: number; missingPercent: number; dropPercent: number };
export type TripCostChange = { beforePercent: number; nowPercent: number; beforeTrips: number; nowTrips: number; nowSales: number; nowCost: number } | null;
export type OutlookFacts = { change: SalesChange | null; dependence: Dependence | null; customers: CustomerStanding[]; products: ProductOutlook[]; oddPrices: OddPrice[]; tripCost: TripCostChange; staleInvoices: string | null; staleOrders: string | null };

const ev = (label: string, value: string): EvidenceItem => ({ label, value });
const link = (label: string, href: string): FindingLink => ({ label, href });
const usd = (n: number) => formatMoney(n.toFixed(2), OUTLOOK_CURRENCY);
const pct = (n: number) => `${n}%`;
const bySize = (n: number): Confidence => (n >= 20 ? "HIGH" : n >= 8 ? "MEDIUM" : "LOW");

export function buildOutlookFindings(f: OutlookFacts, rules: OutlookRules): ManagementIntelligence {
  const out: ManagementFinding[] = [];
  const gaps: string[] = [];
  const add = (input: Parameters<typeof makeFinding>[1]) => out.push(makeFinding(OUTLOOK_REPORT_ID, input));
  const page = link("Forecast and advice", "/reports/outlook");

  if (f.staleInvoices) gaps.push(f.staleInvoices);
  if (f.staleOrders) gaps.push(f.staleOrders);

  // 1. Products to buy more of.
  const buy = f.products.filter((p) => p.forecast.ok && p.missingRate !== null && p.missingRate * 100 >= rules.missingPercent && (p.expectedMissing ?? 0) > 0);
  for (const p of buy.slice(0, EACH)) {
    if (!p.forecast.ok) continue;
    const next = p.forecast.points[NEXT_WEEK]!;
    const rate = Math.round(p.missingRate! * 100);
    add({
      key: `buy-more:${p.key}`.slice(0, 200),
      topic: `buy-more:${p.key}`,
      tag: "shortage",
      title: `Buy more ${p.name}`,
      finding: `Customers will probably order about ${formatQuantity(String(next.expected))} ${p.unit} next week. We usually cannot supply ${rate}% of it, about ${formatQuantity(String(p.expectedMissing!))} ${p.unit}.`,
      evidence: [ev("Expected next week", `${formatQuantity(String(next.expected))} ${p.unit} (between ${formatQuantity(String(next.low))} and ${formatQuantity(String(next.high))})`), ev("Ordered last week", `${formatQuantity(String(p.lastWeek))} ${p.unit}`), ev("Not supplied in the last 8 weeks", `${rate}% on ${p.comparedOrders} compared orders`), ...(p.missingValue !== null ? [ev("Sales at risk next week", usd(p.missingValue))] : [])],
      businessImpact: p.missingValue !== null ? `About ${usd(p.missingValue)} of orders next week may not be invoiced if supply stays as it was.` : "Orders may not be invoiced. No price is recorded, so the value is not known.",
      recommendedAction: `Arrange about ${formatQuantity(String(p.expectedMissing!))} ${p.unit} more than usual for next week, or agree a substitute with customers before they order.`,
      responsibleFunction: "PURCHASING",
      priority: rate >= 40 ? "HIGH" : "MEDIUM",
      expectedOutcome: "A smaller share of this product missing on next week's invoices.",
      measurement: "Share not supplied after next week's orders are compared with their invoices.",
      links: [page, link("Lost sales", "/lost-sales")],
      basis: {
        kind: "FORECAST",
        calculation: `Expected order = ${METHOD_LABELS[p.forecast.method]}, over ${p.forecast.weeks} weeks. Expected shortage = expected order x the share not supplied.`,
        assumptions: ["Customers order as they did in past weeks; holidays, promotions and new customers are not known here.", "Supply stays as it was in the last 8 weeks.", "Stock in hand is not deducted, because SalesFlow does not hold it reliably."],
        confidence: p.comparedOrders < 8 ? "LOW" : p.forecast.confidence,
        confidenceWhy: `tested one week ahead on ${p.forecast.tests} past weeks, the forecast missed by ${p.forecast.missPercent ?? 0}% on average; ${p.comparedOrders} compared orders behind the shortage.`,
      },
    });
  }

  // 2. Customers who need attention.
  for (const c of f.customers.filter((x) => x.standing === "ATTENTION" && (x.overdue || (x.changePercent ?? 0) <= -rules.dropPercent)).slice(0, EACH)) {
    const value = Math.max(c.recent, c.earlier ?? 0);
    add({
      key: `customer-attention:${c.customerId}`,
      topic: `customer-attention:${c.customerId}`,
      tag: "customer",
      title: c.overdue ? `${c.name} has stopped ordering as usual` : `${c.name} is buying less`,
      finding: `${c.reasons.join(". ")}.`,
      evidence: [ev("Last order", `${dayLabel(c.lastOrder)} (${c.daysSince} days ago)`), ...(c.usualGap !== null ? [ev("Usual time between orders", `${c.usualGap} days, from ${c.orders} orders`)] : []), ev("Invoiced, last 8 weeks", usd(c.recent)), ...(c.earlier !== null ? [ev("Invoiced, 8 weeks before", usd(c.earlier))] : []), ...(c.missingPercent !== null ? [ev("Not supplied", pct(c.missingPercent))] : []), ev("Claims in 26 weeks", String(c.claims))],
      businessImpact: value > 0 ? `This customer was invoiced ${usd(value)} in its better 8 weeks of the last 16. That is what is at risk every 8 weeks.` : "The customer may be buying elsewhere. No invoiced value is recorded for these weeks.",
      recommendedAction: c.missingPercent !== null && c.missingPercent >= rules.missingPercent ? "Phone the customer, say what we can supply reliably, and agree the next order." : "Phone the customer, ask what changed and agree the next order.",
      responsibleFunction: "SALES",
      priority: c.overdue && value > 0 ? "HIGH" : "MEDIUM",
      expectedOutcome: "An order from the customer, or a known reason why not.",
      measurement: "Days since the last order, one week from now.",
      links: [link("Open the customer", `/customers/${c.customerId}`), page],
      basis: {
        kind: "ACTUAL",
        calculation: "Late = more than twice the customer's middle gap between order days, and longer than nearly every gap before. Sales compare 8 complete weeks with the 8 before.",
        assumptions: ["Orders placed but not yet entered in SalesFlow are not seen.", "This shows a change, not its cause."],
        confidence: bySize(c.orders),
        confidenceWhy: `${c.orders} orders in 26 weeks.`,
      },
    });
  }

  // 3. One customer carries too much.
  const top = f.dependence?.top[0];
  if (!f.dependence) gaps.push("Dependence on customers: no invoiced sales in the last 13 weeks.");
  else if (top && top.share >= rules.oneCustomerPercent && f.dependence.customers > 1) {
    add({
      key: "one-customer-share",
      topic: "one-customer-share",
      tag: "commercial",
      title: `${pct(top.share)} of sales come from ${top.name}`,
      finding: `${top.name} is ${pct(top.share)} of invoiced sales in the last 13 weeks. The five largest customers are ${pct(f.dependence.topFiveShare)}.`,
      evidence: [ev("Invoiced to this customer", usd(top.net)), ev("All invoiced sales", usd(f.dependence.net)), ev("Customers invoiced", String(f.dependence.customers)), ev("Spread like", `${f.dependence.likeEqual} equal customers`), ev("Rule", `raised at ${rules.oneCustomerPercent}%`)],
      businessImpact: `If this customer stops or pays late, about ${usd(top.net / 13)} of sales a week is affected.`,
      recommendedAction: "Agree terms and a regular order plan with this customer, and set a target for sales to other customers.",
      responsibleFunction: "MANAGEMENT",
      priority: top.share >= 50 ? "HIGH" : "MEDIUM",
      expectedOutcome: "A smaller share for the largest customer without losing its sales.",
      measurement: "The same share, 13 weeks from now.",
      links: [...(top.customerId ? [link("Open the customer", `/customers/${top.customerId}`)] : []), page],
      basis: { kind: "ACTUAL", calculation: "Customer's net invoiced sales / all net invoiced sales, last 91 days.", assumptions: ["Each customer record counts on its own. Branches of one chain are separate records, so a chain's true share is larger."], confidence: "HIGH", confidenceWhy: "counted from SAP invoices." },
    });
  }

  // 4. Sales are falling, beyond ordinary week-to-week change.
  if (!f.change) {
    if (!f.staleInvoices) gaps.push("Change in sales: 8 complete weeks of invoices are needed to compare 4 weeks with the 4 before.");
  } else if (f.change.percent !== null && f.change.percent <= -15) {
    const parts = [["smaller quantities", f.change.parts.quantity], ["lower prices", f.change.parts.price], ["products no longer sold", f.change.parts.stopped]] as const;
    const worst = [...parts].sort((a, b) => a[1] - b[1])[0]!;
    const customer = f.change.customers.find((c) => c.change < 0 && c.name !== NO_CUSTOMER);
    add({
      key: "sales-falling",
      topic: "sales-falling",
      tag: "financial",
      title: `Invoiced sales are down ${pct(Math.abs(f.change.percent))}`,
      finding: `The last 4 complete weeks were invoiced ${usd(f.change.now.net)}, against ${usd(f.change.before.net)} in the 4 weeks before.${worst[1] < 0 ? ` The largest part is ${worst[0]}: ${usd(worst[1])}.` : ""}`,
      evidence: [ev("Change", usd(f.change.change)), ev("From quantities", usd(f.change.parts.quantity)), ev("From prices", usd(f.change.parts.price)), ev("From products started or stopped", usd(f.change.parts.started + f.change.parts.stopped)), ...(customer ? [ev("Largest fall by customer", `${customer.name}, ${usd(customer.change)}`)] : [])],
      businessImpact: `At this level, sales are ${usd(Math.abs(f.change.change))} lower every 4 weeks.`,
      recommendedAction: customer ? `Start with ${customer.name}: check what was ordered, what was not supplied and what was not ordered.` : "Review the products and customers listed on the page.",
      responsibleFunction: "MANAGEMENT",
      priority: f.change.percent <= -30 ? "HIGH" : "MEDIUM",
      expectedOutcome: "The cause is known and sales recover or the plan is adjusted.",
      measurement: "The same comparison, 4 weeks from now.",
      links: [page, link("Order against invoice", "/insights")],
      basis: { kind: "ACTUAL", calculation: "Price part = change in average price x new quantity. Quantity part = change in quantity x old average price.", assumptions: ["All SAP invoices of these weeks are in SalesFlow.", "The parts show where the change is, not why customers changed."], confidence: bySize(Math.min(f.change.before.invoices, f.change.now.invoices)), confidenceWhy: `${f.change.before.invoices} invoices before, ${f.change.now.invoices} now.` },
    });
  }

  // 5. Trips take a larger share of sales.
  if (f.tripCost && f.tripCost.nowPercent - f.tripCost.beforePercent >= 3) {
    const t = f.tripCost;
    const points = Math.round((t.nowPercent - t.beforePercent) * 10) / 10;
    add({
      key: "trip-cost-share",
      topic: "trip-cost-share",
      tag: "financial",
      title: "Trips cost more for the same sales",
      finding: `Trip costs took ${pct(t.nowPercent)} of the sales carried in the last 4 weeks, against ${pct(t.beforePercent)} in the 4 weeks before.`,
      evidence: [ev("Trips", `${t.beforeTrips} before, ${t.nowTrips} now`), ev("Sales carried now", usd(t.nowSales)), ev("Trip costs now", usd(t.nowCost))],
      businessImpact: `The extra ${points} points cost about ${usd((t.nowSales * points) / 100)} in 4 weeks.`,
      recommendedAction: "Join small deliveries on the same road, and check the trips with the smallest loads first.",
      responsibleFunction: "OPERATIONS",
      priority: points >= 8 ? "HIGH" : "MEDIUM",
      expectedOutcome: "A lower trip cost for each dollar of sales carried.",
      measurement: "Trip cost as a share of sales, 4 weeks from now.",
      links: [link("Profitability", "/reports/profitability"), link("Route planner", "/trips/planner")],
      basis: { kind: "ESTIMATE", calculation: "Trip costs / sales carried, on trips with both known.", assumptions: ["Trips without a cost are left out, not counted as free.", "Costs not yet entered on a trip would raise the share."], confidence: bySize(Math.min(t.beforeTrips, t.nowTrips)), confidenceWhy: `${t.beforeTrips + t.nowTrips} trips in the 8 weeks.` },
    });
  }

  // 6. Prices that look wrong.
  if (f.oddPrices.length > 0) {
    const low = f.oddPrices.filter((o) => o.effect < 0);
    const lost = low.reduce((s, o) => s + o.effect, 0);
    const first = f.oddPrices[0]!;
    add({
      key: "odd-prices",
      topic: "odd-prices",
      tag: "financial",
      title: `${f.oddPrices.length} invoice price${f.oddPrices.length === 1 ? "" : "s"} far from usual`,
      finding: `The largest: ${first.product} on invoice ${first.invoice} at ${usd(first.price)} per ${first.unit}; usually ${usd(first.usual)}.`,
      evidence: [ev("Below usual", `${low.length} line${low.length === 1 ? "" : "s"}, ${usd(lost)}`), ev("Above usual", String(f.oddPrices.length - low.length)), ev("Compared with", "the 12 weeks before")],
      businessImpact: lost < 0 ? `If the low prices are mistakes, ${usd(Math.abs(lost))} was not charged.` : "A price above usual can become a claim.",
      recommendedAction: "Check each line on the page against the agreed price. Correct mistakes in SAP.",
      responsibleFunction: "FINANCE",
      priority: "MEDIUM",
      expectedOutcome: "Each price is confirmed as agreed or corrected.",
      measurement: "Lines on this list, after the next invoices.",
      links: [page, link("Prices against the order", "/insights?tab=lines&reason=price")],
      basis: { kind: "ESTIMATE", calculation: "At least 25% from the product's middle price, and outside 3.5 times its usual spread, with 8 or more earlier lines.", assumptions: ["A special price agreed with the customer looks the same as a mistake."], confidence: "MEDIUM", confidenceWhy: "the price is counted; whether it is a mistake is not known." },
    });
  }
  return finishIntelligence(OUTLOOK_REPORT_ID, out, gaps, true);
}
