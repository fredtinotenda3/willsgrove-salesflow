import "server-only";
import type { Prisma } from "@prisma/client";
import { isValidDateOnlyString } from "@/lib/dates";
import { isValidId } from "@/lib/http";
import type { LostSalesAnalyticsPeriod } from "@/lib/lost-sales/analytics-validation";
import { REAL_DEMAND } from "@/lib/order-demand";
import { prisma } from "@/lib/prisma";
import { buildShortageReport, type ShortageLine, type ShortageReport } from "./shortage-report";

/**
 * Milestone 90 -- the lines behind the lost sales page. Same orders as the supply shortfall report (M58): real, accepted
 * orders by the day they were taken, copies made from invoices left out. Only compared orders are counted, because
 * before that nobody knows what was short; the others are reported as waiting.
 */
export type ShortageFilters = { from: string; to: string; currency: "USD" | "ZWG"; customerId: string | null; productId: string | null; period: LostSalesAnalyticsPeriod };
export type ShortageData = ShortageReport & { waiting: number; truncated: boolean };

const DAY_MS = 86_400_000;
const HARARE_MS = 2 * 3_600_000;
const LINE_LIMIT = 40_000;
const harareDay = (at: Date | number) => new Date(Number(at) + HARARE_MS).toISOString().slice(0, 10);

/** The last 30 days in USD unless asked otherwise. Dates the wrong way round are swapped rather than refused. */
export function parseShortageFilters(get: (key: string) => string | null | undefined, now: Date = new Date()): ShortageFilters {
  const day = (key: string, otherwise: string) => { const v = get(key) ?? ""; return isValidDateOnlyString(v) ? v : otherwise; };
  const to = day("dateTo", harareDay(now));
  const from = day("dateFrom", new Date(Date.parse(`${to}T00:00:00Z`) - 29 * DAY_MS).toISOString().slice(0, 10));
  const [first, last] = from <= to ? [from, to] : [to, from];
  const days = (Date.parse(last) - Date.parse(first)) / DAY_MS + 1;
  const period = (["day", "week", "month"] as const).find((p) => p === get("period")) ?? (days <= 45 ? "day" : days <= 200 ? "week" : "month");
  const id = (key: string) => { const v = get(key) ?? ""; return isValidId(v) ? v : null; };
  return { from: first, to: last, currency: get("currency") === "ZWG" ? "ZWG" : "USD", customerId: id("customerId"), productId: id("productId"), period };
}

export async function getShortageReport(f: ShortageFilters): Promise<ShortageData> {
  const start = new Date(`${f.from}T00:00:00+02:00`);
  const end = new Date(new Date(`${f.to}T00:00:00+02:00`).getTime() + DAY_MS);
  // The same number of days just before, to compare with.
  const before = new Date(start.getTime() - (end.getTime() - start.getTime()));
  const where = {
    isDemo: false,
    ...REAL_DEMAND,
    currency: f.currency,
    status: { notIn: ["DRAFT", "AWAITING_ACCEPTANCE", "CANCELLED", "REJECTED"] },
    ...(f.customerId ? { customerId: f.customerId } : {}),
  } satisfies Prisma.CustomerOrderWhereInput;
  const [rows, waiting] = await Promise.all([
    prisma.orderLine.findMany({
      where: { ...(f.productId ? { productId: f.productId } : {}), order: { ...where, comparedAt: { not: null }, createdAt: { gte: before, lt: end } } },
      orderBy: { createdAt: "desc" },
      take: LINE_LIMIT + 1,
      select: {
        productId: true, sapItemCodeSnapshot: true, originalProductDescription: true, requestedQuantity: true, requestedUnitCode: true, approvedUnitPrice: true, customerUnitPrice: true,
        product: { select: { itemName: true } },
        order: { select: { id: true, reference: true, createdAt: true, customerId: true, customer: { select: { name: true } } } },
        unfulfilledDemands: { where: { isDemo: false, status: { not: "SUPERSEDED" } }, select: { confirmedLostQuantity: true, estimatedUnitPrice: true } },
      },
    }),
    prisma.customerOrder.count({ where: { ...where, comparedAt: null, createdAt: { gte: start, lt: end }, ...(f.productId ? { lines: { some: { productId: f.productId } } } : {}) } }),
  ]);
  const lines: ShortageLine[] = rows.slice(0, LINE_LIMIT).map((l) => {
    const price = l.approvedUnitPrice ?? l.customerUnitPrice;
    const short = l.unfulfilledDemands.filter((d) => Number(d.confirmedLostQuantity) > 0);
    const quantity = short.reduce((s, d) => s + Number(d.confirmedLostQuantity), 0);
    // One line can hold more than one shortage; each keeps the price it was recorded at.
    const value = short.reduce<number | null>((s, d) => { const p = d.estimatedUnitPrice ?? price; return s === null || p === null ? null : s + Number(d.confirmedLostQuantity) * Number(p); }, 0);
    return {
      orderId: l.order.id, reference: l.order.reference, day: harareDay(l.order.createdAt),
      customerId: l.order.customerId, customer: l.order.customer.name,
      productId: l.productId, sapItemCode: l.sapItemCodeSnapshot, product: l.product?.itemName ?? l.originalProductDescription, unit: (l.requestedUnitCode ?? "").trim().toUpperCase(),
      ordered: Number(l.requestedQuantity), price: price === null ? null : Number(price),
      short: quantity, shortPrice: quantity > 0 && value !== null ? value / quantity : null,
    };
  });
  return { ...buildShortageReport(lines, f), waiting, truncated: rows.length > LINE_LIMIT };
}
