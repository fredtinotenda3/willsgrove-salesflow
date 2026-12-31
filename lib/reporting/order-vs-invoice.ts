import "server-only";
import { classifyInvoice } from "@/lib/invoiced-revenue/core";
import { ACCEPTED_ORDER, orderDay, orderDayWhere } from "@/lib/metrics/order-day";
import { prisma } from "@/lib/prisma";
import { bucketKeyForDate, bucketLabelForKey, type LostSalesAnalyticsPeriod } from "@/lib/lost-sales/analytics-validation";

/**
 * Milestone 68 -- what customers ordered against what SAP invoiced of those same orders, over time.
 *
 * Every figure stands on the order date (M91), so the two lines of one day are about the same orders and their
 * gap means something: it is split into what still waits for its invoice and what was not invoiced after comparing.
 * An order is never revenue: "ordered" is demand (accepted orders, quantity x order price), "invoiced" is the net of
 * the SAP invoice lines matched to those orders. One currency at a time; a line without a price is counted, not guessed.
 */
export type OrderVsInvoicePoint = { bucket: string; label: string; orders: number; ordered: number; invoiced: number; waiting: number; unpriced: number };
export type OrderVsInvoiceTrend = { currency: string; points: OrderVsInvoicePoint[]; totals: Omit<OrderVsInvoicePoint, "bucket" | "label">; /** M91: invoices in here whose own numbers do not prove that their lines exclude VAT. */ unproven: number };
export type TrendFilters = { dateFrom: string; dateTo: string; period: LostSalesAnalyticsPeriod; currency: string; customerId?: string | null; productId?: string | null; category?: string | null };

export type TrendOrder = { /** Order date, YYYY-MM-DD. */ day: string; compared: boolean; lines: { quantity: number; price: number | null; invoiced: number }[] };

const round = (n: number) => Math.round(n * 100) / 100;

/** Pure: every period between the dates is present, also the empty ones. */
export function buildTrend(orders: readonly TrendOrder[], f: Pick<TrendFilters, "dateFrom" | "dateTo" | "period" | "currency">, unproven = 0): OrderVsInvoiceTrend {
  const points = new Map<string, OrderVsInvoicePoint>();
  const empty = () => ({ orders: 0, ordered: 0, invoiced: 0, waiting: 0, unpriced: 0 });
  for (let day = new Date(`${f.dateFrom}T00:00:00Z`), n = 0; day <= new Date(`${f.dateTo}T00:00:00Z`) && n < 800; day = new Date(day.getTime() + 86_400_000), n++) {
    const bucket = bucketKeyForDate(day, f.period);
    if (!points.has(bucket)) points.set(bucket, { bucket, label: bucketLabelForKey(bucket, f.period), ...empty() });
  }
  const totals = empty();
  for (const o of orders) {
    const point = points.get(bucketKeyForDate(new Date(`${o.day}T00:00:00Z`), f.period));
    if (!point || o.lines.length === 0) continue;
    const ordered = o.lines.reduce((s, l) => s + (l.price === null ? 0 : l.quantity * l.price), 0);
    const invoiced = o.lines.reduce((s, l) => s + l.invoiced, 0);
    const add = { orders: 1, ordered, invoiced, waiting: o.compared ? 0 : Math.max(0, ordered - invoiced), unpriced: o.lines.filter((l) => l.price === null).length };
    for (const k of ["orders", "ordered", "invoiced", "waiting", "unpriced"] as const) {
      point[k] += add[k];
      totals[k] += add[k];
    }
  }
  const tidy = <T extends Omit<OrderVsInvoicePoint, "bucket" | "label">>(p: T): T => ({ ...p, ordered: round(p.ordered), invoiced: round(p.invoiced), waiting: round(p.waiting) });
  return { currency: f.currency, points: [...points.values()].map(tidy), totals: tidy(totals), unproven };
}

export async function getOrderVsInvoiceTrend(f: TrendFilters): Promise<OrderVsInvoiceTrend> {
  const line = { ...(f.productId ? { productId: f.productId } : {}), ...(f.category ? { product: { category: f.category } } : {}) };
  const orders = await prisma.customerOrder.findMany({
    where: {
      isDemo: false,
      ...ACCEPTED_ORDER,
      ...orderDayWhere(f.dateFrom, f.dateTo),
      currency: f.currency,
      ...(f.customerId ? { customerId: f.customerId } : {}),
      lines: { some: line },
    },
    select: {
      orderDate: true,
      createdAt: true,
      comparedAt: true,
      lines: {
        where: line,
        select: {
          requestedQuantity: true, approvedUnitPrice: true, customerUnitPrice: true,
          matchedSapInvoiceLines: { where: { sapInvoice: { isDemo: false, isCancelledOrReversed: false, OR: [{ currencyCode: f.currency }, { currencyCode: null }] } }, select: { sapInvoiceId: true, netAmount: true, lineTotal: true } },
        },
      },
    },
  });
  const invoiceIds = [...new Set(orders.flatMap((o) => o.lines.flatMap((l) => l.matchedSapInvoiceLines.map((m) => m.sapInvoiceId))))];
  // An uploaded invoice was checked line by line against its own totals; only an import can leave the VAT question open.
  const imported = invoiceIds.length === 0 ? [] : await prisma.sapInvoice.findMany({ where: { id: { in: invoiceIds }, source: { not: "DOCUMENT_UPLOAD" } }, select: { source: true, subtotal: true, taxTotal: true, total: true, lines: { select: { lineTotal: true, netAmount: true } } } });
  const unproven = imported.filter((i) => !classifyInvoice(i).lineNetKnown).length;
  return buildTrend(
    orders.map((o) => ({
      day: orderDay(o),
      compared: o.comparedAt !== null,
      lines: o.lines.map((l) => {
        const price = l.approvedUnitPrice ?? l.customerUnitPrice;
        return { quantity: Number(l.requestedQuantity), price: price === null ? null : Number(price), invoiced: l.matchedSapInvoiceLines.reduce((s, m) => s + Number(m.netAmount ?? m.lineTotal ?? 0), 0) };
      }),
    })),
    f,
    unproven,
  );
}
