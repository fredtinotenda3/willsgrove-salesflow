/**
 * "What to do" lines for the Lost Sales analytics charts and the
 * dashboard. Pure functions over figures the page already computed
 * (lib/lost-sales/analytics-queries.ts) -- no query, no invented number:
 * every sentence quotes a value from the data and names the action it
 * points to. A chart with nothing worth acting on gets a calm "no action"
 * line rather than a generic tip.
 *
 * Quantities are only compared within one unit: when the scope mixes
 * units (KG with PNT, say) a rate is still meaningful per product, so the
 * product-level wording is used instead of an overall quantity total.
 */
import type {
  LostSalesAnalyticsResult,
  LostSalesCustomerBreakdown,
  LostSalesProductBreakdown,
} from "@/lib/lost-sales/analytics-queries";

export type Insight = { tone: "action" | "watch" | "ok"; text: string };

const num = (v: string | number | null | undefined) => {
  const n = typeof v === "number" ? v : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);
const qty = (v: number) => (Number.isInteger(v) ? v.toLocaleString("en-US") : v.toLocaleString("en-US", { maximumFractionDigits: 2 }));
const money = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const productLabel = (p: LostSalesProductBreakdown) => `${p.productDescriptionSnapshot}${p.sapItemCodeSnapshot ? ` (${p.sapItemCodeSnapshot})` : ""}`;
const unitOf = (p: LostSalesProductBreakdown) => (p.unitOfMeasure ? ` ${p.unitOfMeasure}` : "");

export function trendInsight(a: LostSalesAnalyticsResult): Insight {
  const requested = num(a.kpis.totalRequestedQuantity);
  const unavailable = num(a.kpis.totalUnavailableQuantity);
  if (a.sampleSize === 0 || requested === 0) return { tone: "ok", text: "No shortages recorded in this period -- nothing to act on." };
  const rate = a.kpis.shortageRatePercent ?? pct(unavailable, requested);
  // Worst bucket by rate, among buckets with real demand.
  const worst = [...a.trend]
    .filter((p) => num(p.requestedQuantity) > 0 && num(p.unavailableQuantity) > 0)
    .sort((x, y) => num(y.unavailableQuantity) / num(y.requestedQuantity) - num(x.unavailableQuantity) / num(x.requestedQuantity))[0];
  const worstText = worst ? ` Worst period: ${worst.label} (${pct(num(worst.unavailableQuantity), num(worst.requestedQuantity))}% unavailable).` : "";
  if (rate >= 10)
    return { tone: "action", text: `${rate}% of requested quantity could not be supplied.${worstText} Check stock planning for that period's top shortage products below.` };
  if (rate > 0) return { tone: "watch", text: `${rate}% of requested quantity was unavailable.${worstText} Keep watching -- act if it rises above 10%.` };
  return { tone: "ok", text: "Every requested unit was found in this period." };
}

export function lostValueInsight(a: LostSalesAnalyticsResult): Insight {
  const estimated = num(a.kpis.totalEstimatedLostValue);
  const confirmed = num(a.kpis.totalConfirmedLostValue);
  const requested = num(a.kpis.totalRequestedValue);
  if (estimated === 0) return { tone: "ok", text: "No lost value in this period." };
  const unconfirmed = Math.max(0, estimated - confirmed);
  const parts = [`Lost value is ${money(estimated)}${requested > 0 ? ` (${pct(estimated, requested)}% of requested value)` : ""}, of which ${money(confirmed)} is confirmed lost.`];
  if (unconfirmed > 0) parts.push(`${money(unconfirmed)} is still recoverable or undecided -- follow up outstanding shortages (substitute, back-order or confirm) before they become losses.`);
  if (a.kpis.demandsWithoutEstimate > 0) parts.push(`${a.kpis.demandsWithoutEstimate} shortage(s) have no price, so the true value is higher.`);
  return { tone: unconfirmed > 0 ? "action" : "watch", text: parts.join(" ") };
}

export function topProductsInsight(rows: LostSalesProductBreakdown[], a: LostSalesAnalyticsResult): Insight {
  if (rows.length === 0) return { tone: "ok", text: "No product had unavailable quantity in this period." };
  const top = rows[0]!;
  const totalUnavailable = num(a.kpis.totalUnavailableQuantity);
  const sameUnit = !a.kpis.mixedUnitsOfMeasure;
  const share = sameUnit && totalUnavailable > 0 ? ` -- ${pct(num(top.unavailableQuantity), totalUnavailable)}% of all unavailable quantity` : "";
  const topThree = rows.slice(0, 3);
  return {
    tone: "action",
    text: `${productLabel(top)} is the biggest shortage: ${qty(num(top.unavailableQuantity))}${unitOf(top)} unavailable across ${top.affectedOrderCount} order(s)${share}. Raise its reorder level or line up an alternative supplier${topThree.length > 1 ? `; also check ${topThree.slice(1).map(productLabel).join(" and ")}` : ""}.`,
  };
}

export function topCustomersInsight(rows: LostSalesCustomerBreakdown[]): Insight {
  if (rows.length === 0) return { tone: "ok", text: "No customer was short-supplied in this period." };
  const top = rows[0]!;
  return {
    tone: "action",
    text: `${top.customerName} was short-supplied on ${top.affectedOrderCount} order(s)${top.shortageRatePercent != null ? ` (${Math.round(top.shortageRatePercent)}% of what they asked for)` : ""}. Call the account to agree substitutes or priority allocation before the next order.`,
  };
}

export function shortageRateInsight(rows: Array<LostSalesProductBreakdown | LostSalesCustomerBreakdown>, kind: "product" | "customer"): Insight {
  const chronic = rows.filter((r) => (r.shortageRatePercent ?? 0) >= 50);
  if (rows.length === 0) return { tone: "ok", text: `Not enough repeat demand yet (3+ records per ${kind}) to rank shortage rates.` };
  const name = (r: LostSalesProductBreakdown | LostSalesCustomerBreakdown) => ("customerName" in r ? r.customerName : productLabel(r));
  if (chronic.length > 0)
    return {
      tone: "action",
      text: `${chronic.length} ${kind}(s) are short on half or more of their demand${chronic[0] ? `, led by ${name(chronic[0])} at ${Math.round(chronic[0].shortageRatePercent ?? 0)}%` : ""}. These are structural, not one-off: ${kind === "product" ? "review minimum stock and supplier lead times" : "review how stock is allocated to them"}.`,
    };
  const top = rows[0]!;
  return { tone: "watch", text: `Highest repeat shortage rate is ${name(top)} at ${Math.round(top.shortageRatePercent ?? 0)}% -- below the 50% "chronic" level.` };
}

export function compositionInsight(a: LostSalesAnalyticsResult): Insight {
  const c = a.composition;
  const total = num(c.totalUnavailableQuantity);
  if (total === 0) return { tone: "ok", text: "No unavailable quantity to account for." };
  const pending = num(c.outstandingQuantity) + num(c.undecidedQuantity);
  const lost = num(c.confirmedLostQuantity);
  if (pending > 0)
    return {
      tone: "action",
      text: `${pct(pending, total)}% of unavailable quantity is still pending or has no recorded outcome. Resolve these on the Lost Sales list (supply, substitute, cancel or confirm lost) so the figures reflect reality.`,
    };
  return { tone: lost > 0 ? "watch" : "ok", text: `Every unavailable unit has an outcome; ${pct(lost, total)}% ended as confirmed lost.` };
}

export function lossReasonInsight(rows: LostSalesAnalyticsResult["lossReasonBreakdown"]): Insight {
  if (rows.length === 0) return { tone: "ok", text: "No confirmed lost sales in this period." };
  const total = rows.reduce((s, r) => s + r.recordCount, 0);
  const top = [...rows].sort((x, y) => y.recordCount - x.recordCount)[0]!;
  const unspecified = rows.find((r) => /^unspecified$/i.test(r.reason) || r.reason.trim() === "");
  const parts = [`"${top.reason || "Unspecified"}" explains ${pct(top.recordCount, total)}% of confirmed losses -- fix that cause first.`];
  if (unspecified && unspecified !== top) parts.push(`${unspecified.recordCount} loss(es) have no reason recorded; record one when confirming losses.`);
  return { tone: "action", text: parts.join(" ") };
}

// ---------------------------------------------------------------------------
// Earned vs lost (dashboard + analytics)
// ---------------------------------------------------------------------------

export type EarnedVsLostTotals = { currency: string; invoiced: number; estimatedLost: number; confirmedLost: number };

export function earnedVsLostInsight(totals: EarnedVsLostTotals[]): Insight {
  const withActivity = totals.filter((t) => t.invoiced > 0 || t.estimatedLost > 0);
  if (withActivity.length === 0) return { tone: "ok", text: "No invoiced sales or shortages in this period yet." };
  const main = [...withActivity].sort((a, b) => b.invoiced + b.estimatedLost - (a.invoiced + a.estimatedLost))[0]!;
  const potential = main.invoiced + main.estimatedLost;
  const lossShare = pct(main.estimatedLost, potential);
  const open = Math.max(0, main.estimatedLost - main.confirmedLost);
  if (main.estimatedLost === 0) return { tone: "ok", text: `${main.currency} ${money(main.invoiced)} invoiced with no recorded shortages.` };
  const text = `${main.currency}: ${money(main.invoiced)} invoiced vs ${money(main.estimatedLost)} lost to shortages (${lossShare}% of potential sales); ${money(main.confirmedLost)} confirmed lost.`;
  if (lossShare >= 10)
    return { tone: "action", text: `${text} Shortages are a material revenue leak -- open Lost Sales analytics and fix the top shortage products.${open > 0 ? ` ${money(open)} is still recoverable.` : ""}` };
  return { tone: open > 0 ? "watch" : "ok", text: `${text}${open > 0 ? ` Follow up the ${money(open)} not yet resolved.` : ""}` };
}

/** Dashboard variant of trendInsight: works from the trend points alone. */
export function dashboardTrendInsight(trend: LostSalesAnalyticsResult["trend"]): Insight {
  const requested = trend.reduce((s, p) => s + num(p.requestedQuantity), 0);
  const unavailable = trend.reduce((s, p) => s + num(p.unavailableQuantity), 0);
  if (requested === 0) return { tone: "ok", text: "No shortages recorded in the last 30 days." };
  const mixed = trend.some((p) => p.mixedUnitsOfMeasure);
  const rate = pct(unavailable, requested);
  const recent = trend.slice(-7);
  const recentReq = recent.reduce((s, p) => s + num(p.requestedQuantity), 0);
  const recentRate = pct(recent.reduce((s, p) => s + num(p.unavailableQuantity), 0), recentReq);
  const unitNote = mixed ? " (several units combined -- see analytics for per-product detail)" : "";
  if (recentReq > 0 && recentRate >= rate + 5)
    return { tone: "action", text: `Shortages are rising: ${recentRate}% unavailable in the last 7 days vs ${rate}% over 30 days${unitNote}. Check today's top shortage products in Lost Sales analytics.` };
  if (rate >= 10) return { tone: "action", text: `${rate}% of requested quantity was unavailable over 30 days${unitNote}. Review stock for the top shortage products.` };
  return { tone: rate > 0 ? "watch" : "ok", text: rate > 0 ? `${rate}% unavailable over 30 days${unitNote} -- within normal range.` : "Everything requested was found." };
}

// ---------------------------------------------------------------------------
// Invoice claims (standardised-reason section)
// ---------------------------------------------------------------------------

type ReasonRowLike = {
  label: string;
  claimCount: number;
  openClaimCount: number;
  exposureByCurrency: { currency: string; value: string | number }[];
  quantityByUnit: { unit: string | null; rejected: string | number; returned: string | number }[];
  topCustomers: { customerName: string }[];
};

export function claimsByReasonInsight(rows: ReasonRowLike[], totalClaims: number): Insight {
  if (rows.length === 0 || totalClaims === 0) return { tone: "ok", text: "No invoice claims in this period." };
  const top = [...rows].sort((a, b) => b.claimCount - a.claimCount || a.label.localeCompare(b.label))[0]!;
  const open = rows.reduce((s, r) => s + r.openClaimCount, 0);
  const who = top.topCustomers[0] ? `, most often from ${top.topCustomers[0].customerName}` : "";
  return {
    tone: open > 0 ? "action" : "watch",
    text: `"${top.label}" is the most common claim reason (${top.claimCount} of ${totalClaims} claims${who}).${open > 0 ? ` ${open} claim(s) are still open -- resolve them before they age.` : ""} Fix the cause at source (picking, quality or pricing) to cut repeat claims.`,
  };
}

export function exposureByReasonInsight(rows: ReasonRowLike[]): Insight {
  const lines: string[] = [];
  const currencies = [...new Set(rows.flatMap((r) => r.exposureByCurrency.map((e) => e.currency)))].sort();
  for (const currency of currencies) {
    const ranked = rows
      .map((r) => ({ label: r.label, value: num(r.exposureByCurrency.find((e) => e.currency === currency)?.value) }))
      .filter((r) => r.value > 0)
      .sort((a, b) => b.value - a.value);
    const total = ranked.reduce((s, r) => s + r.value, 0);
    if (ranked[0]) lines.push(`${currency}: "${ranked[0].label}" carries ${pct(ranked[0].value, total)}% of ${money(total)} disputed`);
  }
  if (lines.length === 0) return { tone: "ok", text: "No priced disputed value in this period." };
  return { tone: "action", text: `${lines.join("; ")}. Settle the largest disputes first -- this is disputed value, not yet a credit note.` };
}

export function rejectedReturnedInsight(rows: ReasonRowLike[]): Insight {
  const gaps: string[] = [];
  const units = new Map<string, { rejected: number; returned: number; label: string | null }>();
  for (const r of rows)
    for (const q of r.quantityByUnit) {
      const key = q.unit ?? "";
      const agg = units.get(key) ?? { rejected: 0, returned: 0, label: q.unit };
      agg.rejected += num(q.rejected);
      agg.returned += num(q.returned);
      units.set(key, agg);
    }
  for (const agg of units.values()) {
    if (agg.rejected > agg.returned) gaps.push(`${qty(agg.rejected - agg.returned)} ${agg.label ?? "(no unit)"}`);
  }
  if (units.size === 0) return { tone: "ok", text: "No rejected quantity in this period." };
  if (gaps.length === 0) return { tone: "ok", text: "Every rejected quantity has a recorded physical return." };
  return {
    tone: "action",
    text: `Rejected but with no recorded physical return: ${gaps.join(", ")}. Check with drivers/warehouse whether the goods came back and record the receipt -- this is not proof the stock is missing.`,
  };
}
