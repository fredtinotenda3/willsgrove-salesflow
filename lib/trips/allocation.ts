import { Prisma } from "@prisma/client";
import type { CostAllocationMethodValue } from "@/lib/trips/constants";

/**
 * Milestone 17A -- splitting one trip cost across the trip's orders (pure).
 *
 * One call allocates ONE amount in ONE currency. The caller runs it once per
 * currency and basis; amounts are never combined across currencies.
 *
 * Methods (docs/milestones/m17-metric-definitions.md, "Allocation"):
 *   PER_DROP_THEN_VALUE  amount / number of drops to each drop; inside a drop,
 *                        by sales value (equal split when the drop's orders
 *                        have no value between them)  -- the default
 *   SALES_VALUE          amount x order value / trip value
 *   EQUAL_PER_ORDER      amount / number of orders
 *   QUANTITY_SINGLE_UNIT amount x order quantity / trip quantity -- only when
 *                        every order is measured in the same single unit
 *
 * Refusals are explicit ({ ok: false, reason }), never a silent fallback:
 * a value split over orders priced in different currencies has no meaning
 * ("mixed currency, not computed"), and neither does a quantity split over
 * kilograms and punnets.
 *
 * Rounding: every share is rounded to 4 decimals and the rounding remainder
 * goes to the last order in the stable order (drop key, then order id), so
 * the shares always add up to the trip amount exactly.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const SCALE = 4;

export type AllocationOrder = {
  orderId: string;
  /** Drop identity (TripStop.stopKey); orders sharing a key share a drop. */
  stopKey: string;
  /** Net sales value of this order on the trip, in `salesCurrency`. Null when it has no price. */
  salesValue: string | null;
  salesCurrency: string;
  /** Total quantity on the trip and its single unit; null unit = mixed units within the order. */
  quantity: string | null;
  unit: string | null;
};

export type AllocationShare = { orderId: string; stopKey: string; amount: string; sharePercent: string };

export type AllocationResult =
  | { ok: true; method: CostAllocationMethodValue; shares: AllocationShare[]; explanation: string }
  | { ok: false; method: CostAllocationMethodValue; reason: string };

function stableOrder(orders: readonly AllocationOrder[]): AllocationOrder[] {
  return [...orders].sort((a, b) => a.stopKey.localeCompare(b.stopKey) || a.orderId.localeCompare(b.orderId));
}

/** Weights -> shares that sum exactly to `amount`. Weights must be >= 0 with a positive total. */
function distribute(amount: Prisma.Decimal, ordered: readonly AllocationOrder[], weights: readonly Prisma.Decimal[]): AllocationShare[] {
  const total = weights.reduce((s, w) => s.plus(w), D(0));
  let running = D(0);
  return ordered.map((order, i) => {
    const isLast = i === ordered.length - 1;
    const share = isLast ? amount.minus(running) : amount.times(weights[i]).dividedBy(total).toDecimalPlaces(SCALE, Prisma.Decimal.ROUND_HALF_UP);
    running = running.plus(share);
    const pct = amount.isZero() ? D(0) : share.dividedBy(amount).times(100);
    return { orderId: order.orderId, stopKey: order.stopKey, amount: share.toFixed(SCALE), sharePercent: pct.toFixed(2) };
  });
}

function sameCurrency(orders: readonly AllocationOrder[]): boolean {
  return new Set(orders.map((o) => o.salesCurrency)).size <= 1;
}

export function allocateTripCost(amountRaw: string, method: CostAllocationMethodValue, orders: readonly AllocationOrder[]): AllocationResult {
  const amount = D(amountRaw);
  if (orders.length === 0) return { ok: false, method, reason: "The trip carries no orders to allocate to." };
  const ordered = stableOrder(orders);

  switch (method) {
    case "EQUAL_PER_ORDER":
      return { ok: true, method, shares: distribute(amount, ordered, ordered.map(() => D(1))), explanation: `Split equally across ${ordered.length} order(s).` };

    case "SALES_VALUE": {
      if (!sameCurrency(ordered)) return { ok: false, method, reason: "Mixed currency, not computed: the orders are priced in different currencies." };
      const missing = ordered.filter((o) => o.salesValue === null).length;
      if (missing > 0) return { ok: false, method, reason: `Sales value is missing for ${missing} order(s).` };
      const weights = ordered.map((o) => D(o.salesValue as string));
      if (weights.some((w) => w.isNegative())) return { ok: false, method, reason: "An order has a negative sales value." };
      if (weights.every((w) => w.isZero())) return { ok: false, method, reason: "The orders have no sales value between them." };
      return { ok: true, method, shares: distribute(amount, ordered, weights), explanation: "Split by each order's share of the trip's sales value." };
    }

    case "QUANTITY_SINGLE_UNIT": {
      const units = new Set(ordered.map((o) => o.unit));
      if (units.has(null) || units.size !== 1) return { ok: false, method, reason: "Not computed: the orders are not all measured in one unit of measure." };
      if (ordered.some((o) => o.quantity === null)) return { ok: false, method, reason: "Quantity is missing for an order." };
      const weights = ordered.map((o) => D(o.quantity as string));
      if (weights.every((w) => w.isZero())) return { ok: false, method, reason: "The orders carry no quantity." };
      return { ok: true, method, shares: distribute(amount, ordered, weights), explanation: `Split by quantity (${[...units][0]}).` };
    }

    case "PER_DROP_THEN_VALUE": {
      const drops = new Map<string, AllocationOrder[]>();
      for (const o of ordered) drops.set(o.stopKey, [...(drops.get(o.stopKey) ?? []), o]);
      const dropCount = drops.size;
      // Weight per order = (1 / drops) x (its share of the drop). Expressed with
      // a common denominator so `distribute` keeps the exact-sum guarantee.
      const weights: Prisma.Decimal[] = [];
      let equalSplitDrops = 0;
      for (const order of ordered) {
        const drop = drops.get(order.stopKey) as AllocationOrder[];
        if (drop.length === 1) {
          weights.push(D(1));
          continue;
        }
        if (!sameCurrency(drop)) return { ok: false, method, reason: "Mixed currency, not computed: orders in one drop are priced in different currencies." };
        const values = drop.map((o) => (o.salesValue === null ? null : D(o.salesValue)));
        const usable = values.every((v) => v !== null && !v.isNegative()) && values.some((v) => v !== null && v.greaterThan(0));
        if (!usable) {
          weights.push(D(1).dividedBy(drop.length));
          if (drop[0].orderId === order.orderId) equalSplitDrops += 1;
          continue;
        }
        const dropTotal = (values as Prisma.Decimal[]).reduce((s, v) => s.plus(v), D(0));
        weights.push(D(order.salesValue as string).dividedBy(dropTotal));
      }
      const note = equalSplitDrops > 0 ? ` ${equalSplitDrops} drop(s) had no usable sales value and were split equally between their orders.` : "";
      return {
        ok: true,
        method,
        shares: distribute(amount, ordered, weights),
        explanation: `Split equally across ${dropCount} drop(s), then by sales value within each drop.${note}`,
      };
    }

    default: {
      const exhaustive: never = method;
      throw new Error(`Unhandled allocation method: ${String(exhaustive)}`);
    }
  }
}
