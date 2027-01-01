import "server-only";
import { REAL_DEMAND } from "@/lib/order-demand";
import { cache } from "react";
import { prisma } from "@/lib/prisma";
import { getSettingValues } from "@/lib/admin/settings-store";
import { classifyInvoice } from "@/lib/invoiced-revenue/core";
import { loadEconomics } from "@/lib/profitability/queries";
import { weeklySeries, weekList, type WeekPoint } from "@/lib/profitability/views";
import { finishIntelligence, type ManagementIntelligence } from "@/lib/management-intelligence/types";
import { NO_CUSTOMER, addDays, customerStandings, dayLabel, daysBetween, dependence, mondayOf, oddPrices, productOutlook, salesChange, weeklyTotals, STANDING_RULES, type CustomerStanding, type Demand, type Dependence, type OddPrice, type ProductOutlook, type Sale, type SalesChange } from "./analysis";
import { buildOutlookFindings, OUTLOOK_CURRENCY, OUTLOOK_REPORT_ID, type TripCostChange } from "./findings";
import { forecastWeeks, type Forecast } from "./stats";

/**
 * Milestone 71 -- the business outlook, read from the records other pages already use: SAP invoices with a proven net
 * value (the invoiced-revenue rule), accepted customer orders, claims, and the trip economics. Read only; nothing is
 * stored. Demo records are never included. One currency at a time.
 */
export const HISTORY_WEEKS = 26;
const MAX_INVOICES = 6000;
const MAX_ORDERS = 6000;
const TRIP_WEEKS = 12;

export type BusinessOutlook = {
  today: string;
  currency: string;
  from: string;
  sales: { weeks: { week: string; amount: number }[]; forecast: Forecast; invoices: number; lastInvoice: string | null; notProven: number };
  change: SalesChange | null;
  dependence: Dependence | null;
  customers: CustomerStanding[];
  products: ProductOutlook[];
  oddPrices: OddPrice[];
  /** Trips are costed in USD, so this is null for another currency. */
  trips: WeekPoint[] | null;
  tripCost: TripCostChange;
  staleInvoices: string | null;
  staleOrders: string | null;
  truncated: boolean;
  intelligence: ManagementIntelligence;
};

const norm = (s: string | null | undefined) => (s ?? "").trim().toUpperCase();
const productKey = (code: string | null, id: string | null, description: string) => norm(code) || id || description.trim().toLowerCase();
const num = (v: { toString(): string } | null | undefined) => (v === null || v === undefined ? null : Number(v));
export const harareDay = (d: Date) => new Date(d.getTime() + 2 * 3_600_000).toISOString().slice(0, 10);

/** Records that stop before last week would read as a collapse in trade, so nothing is forecast from them. */
export function staleness(last: string | null, today: string, what: string): string | null {
  if (last === null) return `No ${what} recorded in the last ${HISTORY_WEEKS} weeks.`;
  return last < addDays(mondayOf(today), -7) ? `The last ${what} is dated ${dayLabel(last)}, ${daysBetween(last, today)} days ago. Bring the records up to date first; until then nothing is forecast from them.` : null;
}

export async function getBusinessOutlook(currency: string, now: Date = new Date()): Promise<BusinessOutlook> {
  const today = harareDay(now);
  const from = addDays(mondayOf(today), -7 * HISTORY_WEEKS);
  const dateRange = { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${today}T00:00:00Z`) };
  const timeRange = { gte: new Date(`${from}T00:00:00+02:00`), lte: now };

  const [settings, invoiceRows, orderRows, claimRows, economics] = await Promise.all([
    getSettingValues(),
    prisma.sapInvoice.findMany({
      where: { isDemo: false, isCancelledOrReversed: false, invoiceDate: dateRange, currencyCode: { equals: currency, mode: "insensitive" } },
      orderBy: [{ invoiceDate: "desc" }, { id: "desc" }],
      take: MAX_INVOICES + 1,
      select: {
        id: true, sapDocNum: true, source: true, invoiceDate: true, subtotal: true, taxTotal: true, total: true, customerName: true,
        matchedCustomer: { select: { id: true, name: true } },
        lines: { select: { sapItemCode: true, sapItemDescription: true, quantityInvoiced: true, unitOfMeasure: true, lineTotal: true, netAmount: true } },
      },
    }),
    prisma.customerOrder.findMany({
      where: { isDemo: false, ...REAL_DEMAND, status: { notIn: ["DRAFT", "AWAITING_ACCEPTANCE", "CANCELLED", "REJECTED"] }, OR: [{ orderDate: dateRange }, { orderDate: null, createdAt: timeRange }] },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: MAX_ORDERS + 1,
      select: {
        id: true, orderDate: true, createdAt: true, comparedAt: true, currency: true, customerId: true, customer: { select: { name: true } },
        lines: {
          select: {
            productId: true, sapItemCodeSnapshot: true, originalProductDescription: true, product: { select: { itemName: true } }, requestedQuantity: true, requestedUnitCode: true, approvedUnitPrice: true, customerUnitPrice: true,
            unfulfilledDemands: { where: { isDemo: false, status: { not: "SUPERSEDED" } }, select: { confirmedLostQuantity: true } },
          },
        },
      },
    }),
    prisma.invoiceClaim.groupBy({ by: ["customerId"], where: { isDemo: false, createdAt: timeRange, status: { not: "REJECTED" } }, _count: { _all: true } }),
    currency === OUTLOOK_CURRENCY ? loadEconomics({ from: new Date(`${addDays(mondayOf(today), -7 * TRIP_WEEKS)}T00:00:00+02:00`), to: new Date(`${mondayOf(today)}T00:00:00+02:00`), includeDemo: false }) : null,
  ]);
  const truncated = invoiceRows.length > MAX_INVOICES || orderRows.length > MAX_ORDERS || Boolean(economics?.truncated);

  let notProven = 0;
  const sales: Sale[] = [];
  for (const inv of invoiceRows.slice(0, MAX_INVOICES)) {
    const basis = classifyInvoice(inv);
    if (basis.basis !== "ACTUAL") {
      if (basis.basis === "UNCONFIRMED") notProven += 1;
      continue;
    }
    sales.push({
      id: inv.id, number: inv.sapDocNum, date: inv.invoiceDate!.toISOString().slice(0, 10),
      customerId: inv.matchedCustomer?.id ?? null, customer: inv.matchedCustomer?.name ?? inv.customerName ?? NO_CUSTOMER,
      net: Number(basis.net),
      lines: basis.lineNetKnown ? inv.lines.map((l) => ({ product: productKey(l.sapItemCode, null, l.sapItemDescription ?? ""), name: l.sapItemDescription ?? l.sapItemCode ?? "Not named", unit: norm(l.unitOfMeasure), quantity: Number(l.quantityInvoiced), net: num(l.netAmount ?? l.lineTotal) ?? 0 })) : [],
    });
  }

  const demand: Demand[] = orderRows.slice(0, MAX_ORDERS).map((o) => ({
    id: o.id, date: o.orderDate ? o.orderDate.toISOString().slice(0, 10) : harareDay(o.createdAt), customerId: o.customerId, customer: o.customer.name, compared: o.comparedAt !== null,
    lines: o.lines.map((l) => {
      const quantity = Number(l.requestedQuantity);
      const missing = l.unfulfilledDemands.reduce((s, d) => s + (num(d.confirmedLostQuantity) ?? 0), 0);
      const price = norm(o.currency) === currency ? num(l.approvedUnitPrice ?? l.customerUnitPrice) : null;
      const priced = price !== null && price > 0;
      return { product: productKey(l.sapItemCodeSnapshot, l.productId, l.originalProductDescription), name: l.product?.itemName ?? l.originalProductDescription, unit: norm(l.requestedUnitCode), quantity, value: priced ? quantity * price : null, missing, missingValue: priced ? Math.min(missing, quantity) * price : null };
    }),
  }));

  const newest = (rows: readonly { date: string }[]) => rows.reduce<string | null>((m, r) => (r.date <= today && (m === null || r.date > m) ? r.date : m), null);
  const lastInvoice = newest(sales);
  const staleInvoices = staleness(lastInvoice, today, `${currency} SAP invoice`);
  const staleOrders = staleness(newest(demand), today, "customer order");

  const weeks = weeklyTotals(sales.map((s) => ({ date: s.date, amount: s.net })), today, from);
  const none = (reason: string): Forecast => ({ ok: false, weeks: weeks.length, reason });
  const forecast = staleInvoices ? none(staleInvoices) : truncated ? none("Too many records to read at once, so the oldest weeks are incomplete.") : forecastWeeks(weeks.map((w) => w.amount));
  const rules = { oneCustomerPercent: settings["outlook.oneCustomerPercent"]!, missingPercent: settings["outlook.missingPercent"]!, dropPercent: settings["outlook.dropPercent"]! };
  const change = truncated || staleInvoices ? null : salesChange(sales, today);
  const spread = dependence(sales, today);
  // Without up-to-date orders every customer would look late; without up-to-date invoices every customer would look lost.
  const customers = staleOrders || staleInvoices ? [] : customerStandings(demand, sales, new Map(claimRows.map((c) => [c.customerId, c._count._all])), today, { ...STANDING_RULES, missingPercent: rules.missingPercent, dropPercent: rules.dropPercent });
  const products = staleOrders || truncated ? [] : productOutlook(demand, today, from);
  const odd = oddPrices(sales, today);

  const trips = economics ? weeklySeries(economics, weekList(addDays(mondayOf(today), -1), TRIP_WEEKS)) : null;
  const known = (rows: WeekPoint[]) => ({ sales: rows.reduce((s, w) => s + w.sales, 0), cost: rows.reduce((s, w) => s + w.cost, 0), trips: rows.reduce((s, w) => s + w.trips, 0) });
  const [before, recent] = trips ? [known(trips.slice(-8, -4)), known(trips.slice(-4))] : [null, null];
  const share = (x: { sales: number; cost: number }) => Math.round((x.cost / x.sales) * 1000) / 10;
  const tripCost: TripCostChange = before && recent && before.sales > 0 && recent.sales > 0 && before.trips >= 5 && recent.trips >= 5 ? { beforePercent: share(before), nowPercent: share(recent), beforeTrips: before.trips, nowTrips: recent.trips, nowSales: recent.sales, nowCost: recent.cost } : null;

  return {
    today, currency, from,
    sales: { weeks, forecast, invoices: sales.length, lastInvoice, notProven },
    change, dependence: spread, customers, products, oddPrices: odd, trips, tripCost, staleInvoices, staleOrders, truncated,
    intelligence: currency === OUTLOOK_CURRENCY ? buildOutlookFindings({ change, dependence: spread, customers, products, oddPrices: odd, tripCost, staleInvoices, staleOrders }, rules) : finishIntelligence(OUTLOOK_REPORT_ID, [], [], false),
  };
}

/** The recommendations alone, always from the USD figures: what the Action Centre shows and what an action is checked against. */
export const getOutlookIntelligence = cache(async (): Promise<ManagementIntelligence> => (await getBusinessOutlook(OUTLOOK_CURRENCY)).intelligence);
