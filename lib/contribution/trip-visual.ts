/**
 * Pure figures behind the trip profit graphs, from the trip result the page already computed:
 * contribution = sales (TSP) - goods cost (TPP) - written-off goods - trip cost (fuel + tolls + allowance + vehicle hire + other).
 * Nothing here recomputes money from scratch beyond grouping the cost lines and subtracting; when the result is
 * not complete (a line has no price or cost) nothing is produced, so a graph never shows a partial figure as final.
 */
import type { OrderContribution, TripContribution } from "@/lib/contribution/core";

export type CostGroupKey = "fuel" | "tolls" | "allowance" | "hire" | "other";
export const COST_GROUP_LABEL: Record<CostGroupKey, string> = { fuel: "Fuel", tolls: "Tolls", allowance: "Allowance", hire: "Vehicle hire", other: "Other trip costs" };

export function costGroupOf(label: string): CostGroupKey {
  const l = label.toLowerCase();
  if (l.includes("fuel") || l.includes("diesel")) return "fuel";
  if (l.includes("toll")) return "tolls";
  // Milestone 33: crew meals are the allowance in this business (the cash book's "team meals" money).
  if (l.includes("allowance") || l.includes("meal")) return "allowance";
  // Milestone 40: the hire of a hired truck.
  if (l.includes("hire")) return "hire";
  return "other";
}

export type WaterfallStep = { key: string; label: string; kind: "total" | "minus" | "result"; amount: number };
export type TripVisual = {
  steps: WaterfallStep[];
  costGroups: { key: CostGroupKey; label: string; amount: number }[];
  tsp: number;
  tpp: number;
  writeOff: number;
  tripCost: number;
  net: number;
  hasTripCost: boolean;
};

const n = (v: string | null | undefined) => (v === null || v === undefined ? 0 : Number(v));
const r2 = (v: number) => Math.round(v * 100) / 100;

export function buildTripVisual(trip: TripContribution): TripVisual | null {
  if (trip.status !== "COMPLETE" || trip.contribution === null) return null;
  const sums = new Map<CostGroupKey, number>();
  for (const b of trip.costBreakdown) sums.set(costGroupOf(b.label), (sums.get(costGroupOf(b.label)) ?? 0) + n(b.amount));
  const groups = (["fuel", "tolls", "allowance", "hire", "other"] as const).map((key) => ({ key, label: COST_GROUP_LABEL[key], amount: r2(sums.get(key) ?? 0) })).filter((g) => g.amount > 0);
  const tripCost = n(trip.tripCost);
  // The breakdown must add up to the trip cost; if it does not (rounding or a line we cannot group), the rest is "Other".
  const grouped = groups.reduce((s, g) => s + g.amount, 0);
  const gap = r2(tripCost - grouped);
  if (gap > 0.004) {
    const other = groups.find((g) => g.key === "other");
    if (other) other.amount = r2(other.amount + gap);
    else groups.push({ key: "other", label: COST_GROUP_LABEL.other, amount: gap });
  }
  const tsp = n(trip.tsp);
  const tpp = n(trip.tppCosted);
  const writeOff = n(trip.writeOff);
  const steps: WaterfallStep[] = [
    { key: "tsp", label: "TSP", kind: "total", amount: tsp },
    { key: "tpp", label: "TPP", kind: "minus", amount: tpp },
    ...(writeOff > 0 ? [{ key: "writeoff", label: "Written off", kind: "minus" as const, amount: writeOff }] : []),
    ...groups.map((g) => ({ key: g.key, label: g.label, kind: "minus" as const, amount: g.amount })),
    { key: "net", label: "Contribution", kind: "result", amount: n(trip.contribution) },
  ];
  return { steps, costGroups: groups, tsp, tpp, writeOff, tripCost, net: n(trip.contribution), hasTripCost: trip.tripCost !== null };
}

export type InvoiceVisualRow = {
  orderId: string;
  reference: string;
  invoice: string;
  drop: number;
  customer: string;
  tsp: number;
  tpp: number;
  margin: number;
  writeOff: number;
  share: number;
  net: number;
};

/** One row per COMPLETE order, with the drop number counted in the order the drops first appear. */
export function buildInvoiceRows(orders: readonly OrderContribution[], invoiceNumbers: ReadonlyMap<string, string[]>): InvoiceVisualRow[] {
  const dropOf = new Map<string, number>();
  for (const o of orders) if (!dropOf.has(o.stopKey)) dropOf.set(o.stopKey, dropOf.size + 1);
  return orders
    .filter((o) => o.status === "COMPLETE" && o.tsp !== null && o.tpp !== null && o.contribution !== null)
    .map((o) => ({
      orderId: o.orderId,
      reference: o.reference,
      invoice: (invoiceNumbers.get(o.orderId) ?? []).join(", ") || "no invoice yet",
      drop: dropOf.get(o.stopKey) ?? 0,
      customer: o.customerName,
      tsp: n(o.tsp),
      tpp: n(o.tpp),
      margin: r2(n(o.tsp) - n(o.tpp)),
      writeOff: n(o.writeOff),
      share: n(o.tripShare),
      net: n(o.contribution),
    }));
}

/** Waterfall geometry: every bar's top and bottom value, so the drawing is only scaling. */
export function waterfallBars(steps: readonly WaterfallStep[]): { step: WaterfallStep; from: number; to: number }[] {
  let running = 0;
  return steps.map((s) => {
    if (s.kind === "total") {
      running = s.amount;
      return { step: s, from: 0, to: s.amount };
    }
    if (s.kind === "minus") {
      const from = running;
      running = r2(running - s.amount);
      return { step: s, from, to: running };
    }
    return { step: s, from: 0, to: s.amount };
  });
}
