import { Prisma } from "@prisma/client";
import { z } from "zod";
import { advanceLineSchema } from "@/lib/trips/validation";
import { HIRED_NO_DRIVER_ALLOWANCE, stopKeyForOrder } from "@/lib/trips/rules";
import { litresText } from "@/lib/trips/despatch-core";

/**
 * Milestone 19A -- trip-first dispatch (pure): the request schema for the
 * Plan trip screen and the numbers its summary line shows.
 *
 * "Same customer and place = one drop" is not new logic: it is the existing
 * drop identity (stopKeyForOrder, used by every dispatch since 17A) -- the
 * customer location when the order has one, else the customer plus the
 * normalised delivery address, else the customer alone.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
export const MAX_ORDERS_PER_PLAN = 30;

/**
 * Milestone 40: the truck for this trip is hired. What is paid to its owner is recorded once for the trip as a
 * "Vehicle hire" cost (USD). It is not cash handed to the crew, but it is part of the trip cost taken off the
 * contribution, like fuel and tolls.
 */
export const vehicleHireSchema = z.object({
  amount: z
    .string()
    .trim()
    .regex(/^\d{1,14}(\.\d{1,4})?$/, "Hire cost must be a number, e.g. 250 or 250.50.")
    .refine((v) => Number(v) > 0, "Hire cost must be more than zero."),
  hiredFrom: z.string().trim().min(2, "Say who the truck is hired from.").max(120),
  note: z.string().trim().max(500).optional(),
});
export type VehicleHireInput = z.infer<typeof vehicleHireSchema>;

export const planTripSchema = z
  .object({
    vehicleId: z.string().min(1, "Choose the vehicle."),
    driverId: z.string().min(1, "Choose the driver."),
    assistantId: z.string().min(1, "Choose the driver's assistant."),
    /** Milestone 20: a run carries one or two assistants; the second is optional. */
    secondAssistantId: z.string().min(1).optional(),
    plannedDepartureAt: z.string().datetime({ offset: true }).optional(),
    orderIds: z.array(z.string().min(1)).min(1, "Tick at least one invoiced order.").max(MAX_ORDERS_PER_PLAN, `A trip takes at most ${MAX_ORDERS_PER_PLAN} orders at once.`),
    /** Drop number per order, when the person merged or split drops by hand; absent = the default rule. */
    drops: z.record(z.string().min(1), z.number().int().min(1).max(MAX_ORDERS_PER_PLAN)).optional(),
    advances: z.array(advanceLineSchema).max(20).optional(),
    /** Milestone 32: nights the crew will be away (for the accommodation standard). */
    nightsAway: z.number().int().min(0).max(60).optional(),
    advanceReason: z.string().trim().max(1000).optional(),
    notes: z.string().trim().max(1000).optional(),
    /** Milestone 60: written at the top of the Despatch Sheet, and the diesel budget in litres. */
    loaderChecker: z.string().trim().max(80).optional(),
    plannedDieselLitres: litresText.optional(),
    /** Milestone 40: present only when the truck is hired for this trip. */
    vehicleHire: vehicleHireSchema.optional(),
    /** Milestone 69: whose truck it is, as the person said; remembered on the truck. */
    truckIsHired: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    if (new Set(v.orderIds).size !== v.orderIds.length) ctx.addIssue({ code: "custom", path: ["orderIds"], message: "An order can be ticked only once." });
    if (v.vehicleHire && v.truckIsHired === false) ctx.addIssue({ code: "custom", path: ["vehicleHire"], message: "Our own truck has no hire cost." });
    if (v.vehicleHire && v.advances?.some((a) => a.purpose === "DRIVER_ALLOWANCE")) ctx.addIssue({ code: "custom", path: ["advances"], message: HIRED_NO_DRIVER_ALLOWANCE });
    for (const [i, a] of (v.advances ?? []).entries()) {
      if (a.purpose === "ACCOMMODATION" && a.standardRateId && Number(a.standardQuantity ?? "1") !== (v.nightsAway ?? 0)) ctx.addIssue({ code: "custom", path: ["advances", i, "standardQuantity"], message: "The accommodation standard must be for the nights away on this trip. Fill the standard cash again." });
      if (a.varianceReason && !a.standardRateId) ctx.addIssue({ code: "custom", path: ["advances", i, "varianceReason"], message: "A reason for a difference is kept only on a line filled from a standard." });
    }
    if (v.secondAssistantId && v.secondAssistantId === v.assistantId) ctx.addIssue({ code: "custom", path: ["secondAssistantId"], message: "The second assistant must be a different person from the first." });
    if (v.drops) {
      const ids = new Set(v.orderIds);
      if (Object.keys(v.drops).some((k) => !ids.has(k))) ctx.addIssue({ code: "custom", path: ["drops"], message: "A drop was set for an order that is not on this trip." });
      if (Object.keys(v.drops).length !== v.orderIds.length) ctx.addIssue({ code: "custom", path: ["drops"], message: "Set a drop for every order, or none." });
    }
  });
export type PlanTripInput = z.infer<typeof planTripSchema>;

export const addOrdersSchema = z
  .object({ orderIds: z.array(z.string().min(1)).min(1, "Tick at least one invoiced order.").max(MAX_ORDERS_PER_PLAN) })
  .superRefine((v, ctx) => {
    if (new Set(v.orderIds).size !== v.orderIds.length) ctx.addIssue({ code: "custom", path: ["orderIds"], message: "An order can be ticked only once." });
  });
export type AddOrdersInput = z.infer<typeof addOrdersSchema>;

export type PlanCandidate = {
  orderId: string;
  customerId: string;
  customerLocationId: string | null;
  deliveryAddress: string | null;
  currency: string;
  /** Value of the goods that would go on the trip (invoiced, not yet dispatched) at the order's prices; null when a line has no price. */
  value: string | null;
  /** What those goods cost us (quantity x unit cost), null when any line has no usable cost. Absent = not looked up. */
  goodsCost?: string | null;
  /** Lines of the goods about to go that have no usable cost. */
  costMissingLines?: number;
};

export type PlanSummary = {
  invoices: number;
  drops: number;
  sales: { currency: string; amount: string | null }[];
};

/** The default drop number of every selected order (1, 2, ... in order of first appearance) under the default rule: same customer and place = one drop. */
export function defaultDropNumbers(selected: readonly PlanCandidate[]): Record<string, number> {
  const numbers = new Map<string, number>();
  const out: Record<string, number> = {};
  for (const o of selected) {
    const key = stopKeyForOrder({ customerId: o.customerId, customerLocationId: o.customerLocationId, deliveryAddress: o.deliveryAddress });
    if (!numbers.has(key)) numbers.set(key, numbers.size + 1);
    out[o.orderId] = numbers.get(key)!;
  }
  return out;
}

/** The summary line under the order list: invoices ticked, drops they make, and sales per currency (never added across currencies). */
export function summarisePlan(selected: readonly PlanCandidate[], manualDrops?: Readonly<Record<string, number>>): PlanSummary {
  const drops = new Set(selected.map((o) => (manualDrops && manualDrops[o.orderId] !== undefined ? `manual:${manualDrops[o.orderId]}` : stopKeyForOrder({ customerId: o.customerId, customerLocationId: o.customerLocationId, deliveryAddress: o.deliveryAddress }))));
  const byCurrency = new Map<string, Prisma.Decimal | null>();
  for (const o of selected) {
    const current = byCurrency.get(o.currency);
    if (current === null || o.value === null) byCurrency.set(o.currency, null);
    else byCurrency.set(o.currency, (current ?? D(0)).plus(D(o.value)));
  }
  return {
    invoices: selected.length,
    drops: drops.size,
    sales: [...byCurrency.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => ({ currency, amount: amount === null ? null : amount.toFixed(2) })),
  };
}

/** Cash lines given for the trip, summed per currency. */
export function summariseCash(lines: readonly { currency: string; amount: string }[]): { currency: string; amount: string }[] {
  const byCurrency = new Map<string, Prisma.Decimal>();
  for (const l of lines) {
    if (!/^\d{1,14}(\.\d{1,4})?$/.test(l.amount)) continue;
    byCurrency.set(l.currency.toUpperCase(), (byCurrency.get(l.currency.toUpperCase()) ?? D(0)).plus(D(l.amount)));
  }
  return [...byCurrency.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => ({ currency, amount: amount.toFixed(2) }));
}

/**
 * Dispatchable quantity of one order line: min(picked, invoiced) - dispatched,
 * never below zero. The same definition as lib/fulfilment/queries.ts and the
 * lock-protected re-check in lib/fulfilment/dispatch.ts.
 */
export function dispatchableQuantity(picked: Prisma.Decimal.Value, invoiced: Prisma.Decimal.Value, dispatched: Prisma.Decimal.Value): Prisma.Decimal {
  const p = D(picked);
  const i = D(invoiced);
  const covered = i.lessThan(p) ? i : p;
  const left = covered.minus(D(dispatched));
  return left.isNegative() ? D(0) : left;
}

export type PlanEstimate =
  | { status: "ESTIMATE"; sales: string; goodsCost: string; cash: string; contribution: string; vehicleHire?: string }
  | { status: "NOT_SHOWN"; reason: string };

/**
 * The contribution this plan would give, before the trip happens: sales - goods cost - the cash given (the provisional
 * trip cost). Shown only when every figure it needs exists: a missing price, cost or cash entry is never read as zero, and
 * orders in another currency are never mixed in. Write-offs cannot be known yet, so they are not in it. It is an estimate:
 * delivered quantities, rejections and the settled spend will change it.
 */
export function estimatePlanContribution(selected: readonly PlanCandidate[], cashUsd: string | null, vehicleHireUsd: string | null = null): PlanEstimate {
  if (selected.length === 0) return { status: "NOT_SHOWN", reason: "Tick at least one order." };
  if (selected.some((o) => o.currency !== "USD")) return { status: "NOT_SHOWN", reason: "An order is not in USD: currencies are never added together, so no estimate is shown." };
  if (selected.some((o) => o.value === null)) return { status: "NOT_SHOWN", reason: "A line on a ticked order has no price." };
  const noCost = selected.filter((o) => o.goodsCost === undefined || o.goodsCost === null || (o.costMissingLines ?? 0) > 0);
  if (noCost.length > 0) return { status: "NOT_SHOWN", reason: `${noCost.length} ticked order(s) have goods with no purchase cost, so the goods cost is incomplete.` };
  if (cashUsd === null || !D(cashUsd).greaterThan(0)) return { status: "NOT_SHOWN", reason: "Enter the cash given for the trip (fuel at least) to see the estimate." };
  const sales = selected.reduce((s, o) => s.plus(D(o.value as string)), D(0));
  const goods = selected.reduce((s, o) => s.plus(D(o.goodsCost as string)), D(0));
  const cash = D(cashUsd);
  // Milestone 40: a hired truck's hire is part of the trip cost (shown only when there is one).
  const hire = vehicleHireUsd !== null && /^\d{1,14}(\.\d{1,4})?$/.test(vehicleHireUsd.trim()) ? D(vehicleHireUsd.trim()) : D(0);
  const contribution = sales.minus(goods).minus(cash).minus(hire).toFixed(2);
  return { status: "ESTIMATE", sales: sales.toFixed(2), goodsCost: goods.toFixed(2), cash: cash.toFixed(2), contribution, ...(hire.greaterThan(0) ? { vehicleHire: hire.toFixed(2) } : {}) };
}
