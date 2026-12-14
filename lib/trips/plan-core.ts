import { Prisma } from "@prisma/client";
import { z } from "zod";
import { advanceLineSchema } from "@/lib/trips/validation";
import { stopKeyForOrder } from "@/lib/trips/rules";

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
    advanceReason: z.string().trim().max(1000).optional(),
    notes: z.string().trim().max(1000).optional(),
  })
  .superRefine((v, ctx) => {
    if (new Set(v.orderIds).size !== v.orderIds.length) ctx.addIssue({ code: "custom", path: ["orderIds"], message: "An order can be ticked only once." });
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
