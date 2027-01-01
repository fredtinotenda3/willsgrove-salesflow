import "server-only";
import { prisma } from "@/lib/prisma";
import { loadContribution } from "@/lib/contribution/queries";
import type { TripContribution } from "@/lib/contribution/core";
import { addDays, startOfLocalDay } from "@/lib/director/period";
import { ACCEPTED_ORDER, orderDayWhere } from "@/lib/metrics/order-day";
import { loadEconomics } from "@/lib/profitability/queries";
import { rankCustomers, type CustomerValue, type TripResult } from "./graphs-core";

/** Milestone 74 -- the two reads the Director's graphs need that no other page has. The rest reuse the dashboard's. */
export async function topCustomers(dateFrom: string, dateTo: string, currency = "USD"): Promise<CustomerValue[]> {
  const orders = await prisma.customerOrder.findMany({
    where: { isDemo: false, currency, ...ACCEPTED_ORDER, ...orderDayWhere(dateFrom, dateTo) },
    select: { customerId: true, customer: { select: { name: true } }, lines: { select: { requestedQuantity: true, approvedUnitPrice: true, customerUnitPrice: true } } },
  });
  return rankCustomers(orders.map((o) => ({ customerId: o.customerId, name: o.customer.name, lines: o.lines.map((l) => { const price = l.approvedUnitPrice ?? l.customerUnitPrice; return { quantity: Number(l.requestedQuantity), price: price === null ? null : Number(price) }; }) })));
}

/** Contribution of each trip that left in the period. The caller must already have checked the costs permission. */
export async function tripResults(dateFrom: string, dateTo: string): Promise<TripResult[]> {
  const econ = await loadEconomics({ from: startOfLocalDay(dateFrom), to: startOfLocalDay(addDays(dateTo, 1)), includeDemo: false });
  const contribution = await loadContribution(econ.trips.map((t) => t.tripId), { withInvoices: false });
  const routes = new Map(econ.trips.map((t) => [t.tripId, t.corridorName]));
  return contribution.trips.map((t) => ({ id: t.tripId, reference: t.reference, route: routes.get(t.tripId) ?? "No corridor", amount: t.status === "COMPLETE" && t.contribution !== null ? Number(t.contribution) : null, note: noteOf(t) }));
}

/** Why a trip has no result yet, or how final the one it has is. */
function noteOf(t: TripContribution): string {
  if (t.status === "NOT_COMPUTED") return "No trip cost or no prices: no contribution.";
  if (t.status === "PARTIAL") return `${t.missingCostLines} line(s) without a buying cost${t.missingPriceLines ? `, ${t.missingPriceLines} without a price` : ""}: partial, not added.`;
  return t.basis === "SETTLED" ? "Settled." : "Not settled: trip cost is the cash advance.";
}
