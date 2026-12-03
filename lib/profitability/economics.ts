import { Prisma } from "@prisma/client";
import { allocateTripCost, type AllocationOrder } from "@/lib/trips/allocation";
import type { CostAllocationMethodValue } from "@/lib/trips/constants";
import type { LineCostResult } from "@/lib/costs/product-cost";

/**
 * Milestone 17D -- trip and order economics (pure).
 *
 * The pricing currency is USD. Every figure here is USD; an order priced in
 * another currency, or a trip whose cost is in another currency, is LEFT OUT
 * and counted ("excluded"), never converted or added.
 *
 * Two profit levels, never blended:
 *   Delivery-adjusted sales = sales value (prices as entered) - the trip
 *                             cost allocated to the order
 *   True margin             = delivery-adjusted sales - product cost; ONLY
 *                             for an order whose every line has a cost loaded
 *                             in the line's unit; otherwise null and the
 *                             reason is given
 * Sales value = accepted quantity x approved price once delivered, else
 * dispatched quantity x price ("provisional").
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const ZERO = new Prisma.Decimal(0);
export const PRICING_CURRENCY = "USD";

export type EconLineInput = {
  productId: string | null;
  productName: string;
  sapItemCode: string | null;
  unit: string;
  quantity: string;
  unitPrice: string | null;
  delivered: boolean;
  rejectedQuantity: string;
  cost: LineCostResult;
};

export type EconOrderInput = { orderId: string; reference: string; customerId: string; customerName: string; currency: string; stopKey: string; lines: EconLineInput[] };

export type CostBreakdownInput = { category: string; amount: string };

export type EconTripInput = {
  tripId: string;
  reference: string;
  status: string;
  date: string;
  vehicleId: string;
  vehicleLabel: string;
  driverId: string;
  driverName: string;
  corridorId: string | null;
  corridorName: string | null;
  actualKm: number | null;
  routedKm: number | null;
  routedBasis: string | null;
  /** USD trip cost total and its bases (from computeTripCost); null when the trip has no USD cost. */
  costUsd: { total: string; bases: string[]; provisional: boolean } | null;
  /** Currencies other than USD that carry cost on this trip (excluded, counted). */
  otherCostCurrencies: string[];
  /** USD cost by category, for the cost-structure views. Sums to costUsd.total. */
  costBreakdown: CostBreakdownInput[];
  allocationMethod: CostAllocationMethodValue;
  advanceIssuedUsd: string | null;
  actualCashUsd: string | null;
  fuelLitres: number | null;
  fuelStandardL100: number | null;
  orders: EconOrderInput[];
};

export type OrderEconomics = {
  tripId: string;
  orderId: string;
  reference: string;
  customerId: string;
  customerName: string;
  sales: string | null;
  valueBasis: "actual" | "provisional";
  allocatedCost: string | null;
  deliveryAdjusted: string | null;
  productCost: string | null;
  trueMargin: string | null;
  marginNote: string | null;
  lossOnDelivery: boolean;
  rejectedValue: string;
};

export type LineEconomics = { tripId: string; orderId: string; customerId: string; productId: string | null; productName: string; sales: string; allocatedCost: string; productCost: string | null };

export type TripEconomics = {
  tripId: string;
  reference: string;
  date: string;
  status: string;
  vehicleId: string;
  vehicleLabel: string;
  driverId: string;
  driverName: string;
  corridorId: string | null;
  corridorName: string | null;
  drops: number;
  orders: number;
  sales: string;
  cost: string | null;
  costBases: string[];
  provisional: boolean;
  deliveryAdjusted: string | null;
  trueMargin: string | null;
  costedOrders: number;
  km: number | null;
  kmBasis: "ACTUAL" | "ROUTED" | "ESTIMATED" | null;
  profitPerKm: string | null;
  costPerKm: string | null;
  costPerDrop: string | null;
  advanceVsActual: string | null;
  fuelL100: number | null;
  fuelStandardL100: number | null;
  excludedOrders: number;
  missingPriceOrders: number;
  otherCostCurrencies: string[];
};

export type EconomicsResult = { trips: TripEconomics[]; orders: OrderEconomics[]; lines: LineEconomics[]; costBreakdown: { tripId: string; date: string; category: string; amount: string }[] };

function orderSales(order: EconOrderInput): { value: Prisma.Decimal | null; delivered: boolean; qty: Prisma.Decimal; units: Set<string>; rejected: Prisma.Decimal } {
  let value: Prisma.Decimal | null = ZERO;
  let delivered = true;
  let qty = ZERO;
  let rejected = ZERO;
  const units = new Set<string>();
  for (const l of order.lines) {
    if (!l.delivered) delivered = false;
    qty = qty.plus(D(l.quantity));
    units.add(l.unit);
    if (l.unitPrice !== null) rejected = rejected.plus(D(l.rejectedQuantity).times(D(l.unitPrice)));
    value = value === null || l.unitPrice === null ? null : value.plus(D(l.quantity).times(D(l.unitPrice)));
  }
  return { value, delivered, qty, units, rejected };
}

export function computeEconomics(trips: readonly EconTripInput[]): EconomicsResult {
  const outTrips: TripEconomics[] = [];
  const outOrders: OrderEconomics[] = [];
  const outLines: LineEconomics[] = [];
  const outBreakdown: EconomicsResult["costBreakdown"] = [];

  for (const trip of trips) {
    const usdOrders = trip.orders.filter((o) => o.currency === PRICING_CURRENCY);
    const excluded = trip.orders.length - usdOrders.length;
    const valued = usdOrders.map((o) => ({ order: o, ...orderSales(o) }));
    const priced = valued.filter((v) => v.value !== null);
    const missingPrice = valued.length - priced.length;
    const salesTotal = priced.reduce((s, v) => s.plus(v.value!), ZERO);

    // Allocation over ALL USD orders (an unpriced order still occupies a drop);
    // SALES_VALUE refuses when a value is missing, and the trip then shows no allocation.
    let shares = new Map<string, Prisma.Decimal>();
    if (trip.costUsd && D(trip.costUsd.total).greaterThan(0) && usdOrders.length > 0) {
      const alloc: AllocationOrder[] = valued.map((v) => ({ orderId: v.order.orderId, stopKey: v.order.stopKey, salesValue: v.value === null ? null : v.value.toFixed(2), salesCurrency: PRICING_CURRENCY, quantity: v.qty.toFixed(4), unit: v.units.size === 1 ? [...v.units][0] : null }));
      const result = allocateTripCost(trip.costUsd.total, trip.allocationMethod, alloc);
      if (result.ok) shares = new Map(result.shares.map((s) => [s.orderId, D(s.amount)]));
    }

    let tripTrue = ZERO;
    let costedOrders = 0;
    for (const v of valued) {
      const allocated = shares.get(v.order.orderId) ?? null;
      const sales = v.value;
      const deliveryAdjusted = sales !== null && allocated !== null ? sales.minus(allocated) : null;
      // Product cost: every line costed, else the first reason.
      let productCost: Prisma.Decimal | null = ZERO;
      let note: string | null = null;
      for (const l of v.order.lines) {
        if (l.cost.status === "COSTED") productCost = productCost === null ? null : productCost.plus(D(l.cost.cost));
        else {
          productCost = null;
          note ??= l.cost.status === "COST_NOT_LOADED" ? `Cost not loaded for ${l.productName}` : `Cost is per ${l.cost.costUnit}, sold per ${l.cost.lineUnit} (${l.productName})`;
        }
      }
      if (sales === null) note = "A line has no approved price";
      else if (allocated === null && note === null) note = trip.costUsd ? "Trip cost could not be allocated" : "No USD trip cost recorded";
      const trueMargin = deliveryAdjusted !== null && productCost !== null ? deliveryAdjusted.minus(productCost) : null;
      if (trueMargin !== null) {
        tripTrue = tripTrue.plus(trueMargin);
        costedOrders += 1;
      }
      outOrders.push({
        tripId: trip.tripId,
        orderId: v.order.orderId,
        reference: v.order.reference,
        customerId: v.order.customerId,
        customerName: v.order.customerName,
        sales: sales?.toFixed(2) ?? null,
        valueBasis: v.delivered ? "actual" : "provisional",
        allocatedCost: allocated?.toFixed(2) ?? null,
        deliveryAdjusted: deliveryAdjusted?.toFixed(2) ?? null,
        productCost: productCost?.toFixed(2) ?? null,
        trueMargin: trueMargin?.toFixed(2) ?? null,
        marginNote: trueMargin === null ? note : null,
        lossOnDelivery: deliveryAdjusted !== null && deliveryAdjusted.isNegative(),
        rejectedValue: v.rejected.toFixed(2),
      });
      // Lines: the order's allocated cost split by line sales value (equal split when the order has no value).
      if (sales !== null) {
        const n = v.order.lines.length;
        v.order.lines.forEach((l) => {
          const lineSales = D(l.quantity).times(D(l.unitPrice!));
          const weight = sales.isZero() ? D(1).dividedBy(n) : lineSales.dividedBy(sales);
          outLines.push({ tripId: trip.tripId, orderId: v.order.orderId, customerId: v.order.customerId, productId: l.productId, productName: l.productName, sales: lineSales.toFixed(2), allocatedCost: (allocated ?? ZERO).times(weight).toFixed(4), productCost: l.cost.status === "COSTED" ? l.cost.cost : null });
        });
      }
    }

    const cost = trip.costUsd ? D(trip.costUsd.total) : null;
    const km = trip.actualKm ?? trip.routedKm;
    const kmBasis = trip.actualKm !== null ? "ACTUAL" : trip.routedKm !== null ? ((trip.routedBasis as TripEconomics["kmBasis"]) ?? null) : null;
    const drops = new Set(usdOrders.map((o) => o.stopKey)).size;
    const adjusted = cost !== null && missingPrice === 0 ? salesTotal.minus(cost) : null;
    outTrips.push({
      tripId: trip.tripId,
      reference: trip.reference,
      date: trip.date,
      status: trip.status,
      vehicleId: trip.vehicleId,
      vehicleLabel: trip.vehicleLabel,
      driverId: trip.driverId,
      driverName: trip.driverName,
      corridorId: trip.corridorId,
      corridorName: trip.corridorName,
      drops,
      orders: usdOrders.length,
      sales: salesTotal.toFixed(2),
      cost: cost?.toFixed(2) ?? null,
      costBases: trip.costUsd?.bases ?? ["MISSING"],
      provisional: trip.costUsd?.provisional ?? false,
      deliveryAdjusted: adjusted?.toFixed(2) ?? null,
      trueMargin: costedOrders > 0 && costedOrders === valued.length ? tripTrue.toFixed(2) : null,
      costedOrders,
      km,
      kmBasis,
      profitPerKm: adjusted !== null && km ? adjusted.dividedBy(km).toFixed(2) : null,
      costPerKm: cost !== null && km ? cost.dividedBy(km).toFixed(2) : null,
      costPerDrop: cost !== null && drops > 0 ? cost.dividedBy(drops).toFixed(2) : null,
      advanceVsActual: trip.advanceIssuedUsd !== null && trip.actualCashUsd !== null ? D(trip.actualCashUsd).minus(D(trip.advanceIssuedUsd)).toFixed(2) : null,
      fuelL100: trip.fuelLitres !== null && trip.actualKm ? Math.round((trip.fuelLitres / trip.actualKm) * 10000) / 100 : null,
      fuelStandardL100: trip.fuelStandardL100,
      excludedOrders: excluded,
      missingPriceOrders: missingPrice,
      otherCostCurrencies: trip.otherCostCurrencies,
    });
    for (const b of trip.costBreakdown) outBreakdown.push({ tripId: trip.tripId, date: trip.date, category: b.category, amount: b.amount });
  }
  return { trips: outTrips, orders: outOrders, lines: outLines, costBreakdown: outBreakdown };
}

// ---------------------------------------------------------------------------
// Aggregations
// ---------------------------------------------------------------------------

export type GroupRow = { key: string; label: string; sales: string; cost: string; deliveryAdjusted: string; trueMargin: string | null; costedShare: number; count: number; costPercentOfSales: number | null };

/** Groups order economics; true margin only when every order in the group is costed. */
export function groupOrders(orders: readonly OrderEconomics[], keyOf: (o: OrderEconomics) => { key: string; label: string }): GroupRow[] {
  const map = new Map<string, { label: string; sales: Prisma.Decimal; cost: Prisma.Decimal; adj: Prisma.Decimal; tm: Prisma.Decimal; costed: number; n: number }>();
  for (const o of orders) {
    if (o.sales === null || o.allocatedCost === null || o.deliveryAdjusted === null) continue;
    const { key, label } = keyOf(o);
    const row = map.get(key) ?? { label, sales: ZERO, cost: ZERO, adj: ZERO, tm: ZERO, costed: 0, n: 0 };
    row.sales = row.sales.plus(D(o.sales));
    row.cost = row.cost.plus(D(o.allocatedCost));
    row.adj = row.adj.plus(D(o.deliveryAdjusted));
    if (o.trueMargin !== null) {
      row.tm = row.tm.plus(D(o.trueMargin));
      row.costed += 1;
    }
    row.n += 1;
    map.set(key, row);
  }
  return [...map.entries()].map(([key, r]) => ({
    key,
    label: r.label,
    sales: r.sales.toFixed(2),
    cost: r.cost.toFixed(2),
    deliveryAdjusted: r.adj.toFixed(2),
    trueMargin: r.costed === r.n && r.n > 0 ? r.tm.toFixed(2) : null,
    costedShare: r.n === 0 ? 0 : r.costed / r.n,
    count: r.n,
    costPercentOfSales: r.sales.isZero() ? null : Number(r.cost.dividedBy(r.sales).times(100).toFixed(1)),
  }));
}

export type ProductRow = { key: string; label: string; sales: string; allocatedCost: string; deliveryAdjusted: string; productCost: string | null; trueMargin: string | null; lines: number; costedLines: number };

export function groupLinesByProduct(lines: readonly LineEconomics[]): ProductRow[] {
  const map = new Map<string, { label: string; sales: Prisma.Decimal; alloc: Prisma.Decimal; pc: Prisma.Decimal; n: number; costed: number }>();
  for (const l of lines) {
    const key = l.productId ?? `unmatched:${l.productName}`;
    const row = map.get(key) ?? { label: l.productName, sales: ZERO, alloc: ZERO, pc: ZERO, n: 0, costed: 0 };
    row.sales = row.sales.plus(D(l.sales));
    row.alloc = row.alloc.plus(D(l.allocatedCost));
    if (l.productCost !== null) {
      row.pc = row.pc.plus(D(l.productCost));
      row.costed += 1;
    }
    row.n += 1;
    map.set(key, row);
  }
  return [...map.entries()].map(([key, r]) => {
    const adj = r.sales.minus(r.alloc);
    const all = r.costed === r.n;
    return { key, label: r.label, sales: r.sales.toFixed(2), allocatedCost: r.alloc.toFixed(2), deliveryAdjusted: adj.toFixed(2), productCost: all ? r.pc.toFixed(2) : null, trueMargin: all ? adj.minus(r.pc).toFixed(2) : null, lines: r.n, costedLines: r.costed };
  });
}

/** Rows ranked by a numeric string field; null values are kept out of the ranking. */
export function rankBy<T>(rows: readonly T[], value: (r: T) => string | null, direction: "desc" | "asc", limit: number): T[] {
  return rows
    .filter((r) => value(r) !== null)
    .sort((a, b) => (direction === "desc" ? Number(value(b)) - Number(value(a)) : Number(value(a)) - Number(value(b))))
    .slice(0, limit);
}

/** Totals for the waterfall: sales -> delivery-adjusted -> true margin (costed orders only). */
export function waterfallTotals(orders: readonly OrderEconomics[]) {
  let sales = ZERO;
  let cost = ZERO;
  let costedAdj = ZERO;
  let productCost = ZERO;
  let costedOrders = 0;
  let included = 0;
  for (const o of orders) {
    if (o.sales === null || o.allocatedCost === null || o.deliveryAdjusted === null) continue;
    included += 1;
    sales = sales.plus(D(o.sales));
    cost = cost.plus(D(o.allocatedCost));
    if (o.trueMargin !== null && o.productCost !== null) {
      costedAdj = costedAdj.plus(D(o.deliveryAdjusted));
      productCost = productCost.plus(D(o.productCost));
      costedOrders += 1;
    }
  }
  const adjusted = sales.minus(cost);
  return {
    includedOrders: included,
    costedOrders,
    sales: sales.toFixed(2),
    deliveryCost: cost.toFixed(2),
    deliveryAdjusted: adjusted.toFixed(2),
    uncostedAdjusted: adjusted.minus(costedAdj).toFixed(2),
    costedAdjusted: costedAdj.toFixed(2),
    productCost: productCost.toFixed(2),
    trueMargin: costedAdj.minus(productCost).toFixed(2),
  };
}

/** ISO week start (Monday, UTC date) of a YYYY-MM-DD date. */
export function weekStart(isoDate: string): string {
  const d = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}
