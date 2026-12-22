import "server-only";
import { prisma } from "@/lib/prisma";
import { parseReportFilters } from "@/lib/reporting/filters";
import { getCustomerIntelligenceOverview } from "@/lib/reporting/customer-revenue-queries";
import { getProductDecliningActivityOverview } from "@/lib/reporting/product-revenue-queries";
import type { CustomerRecency, ProductDecline } from "@/lib/director/analysis";

/**
 * Milestone 44 -- the Director's Customers and products section REUSES the existing intelligence reports (same queries,
 * same rules, same demo exclusion) rather than re-deriving them. Dates are the period's Harare calendar dates.
 */
function filtersFor(dateFrom: string, dateTo: string, includeDemo: boolean) {
  const parsed = parseReportFilters(new URLSearchParams({ dateFrom, dateTo, ...(includeDemo ? { includeDemo: "true" } : {}) }));
  if (!parsed.ok) throw new Error(`Director intelligence filters: ${parsed.message}`);
  return parsed.filters;
}

/** Customer intelligence: days since each customer's last qualifying SAP invoice and their open claims, by name. */
export async function customerRecency(dateFrom: string, dateTo: string, includeDemo: boolean): Promise<Map<string, CustomerRecency>> {
  const report = await getCustomerIntelligenceOverview(filtersFor(dateFrom, dateTo, includeDemo), false);
  return new Map(report.rows.map((r) => [r.customerName, { daysSinceLastInvoice: r.daysSinceLastQualifyingInvoice, openClaims: r.openClaimsCountAsOfReportingDate }]));
}

/**
 * Product intelligence's declining-activity rule (USD only): products invoiced for less in this period than in the
 * period of the same length before it. Top `take` by the size of the drop.
 */
export async function productDeclines(dateFrom: string, dateTo: string, includeDemo: boolean, take = 5): Promise<{ previousFrom: string | null; previousTo: string | null; rows: ProductDecline[] }> {
  const report = await getProductDecliningActivityOverview({ ...filtersFor(dateFrom, dateTo, includeDemo), currency: "USD" });
  const usd = report.rows.filter((r) => r.currency.toUpperCase() === "USD").slice(0, take);
  const ids = usd.map((r) => r.productId).filter((x): x is string => x !== null);
  const names = new Map((await prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true, itemName: true } })).map((p) => [p.id, p.itemName]));
  return {
    previousFrom: report.previousPeriodFrom,
    previousTo: report.previousPeriodTo,
    rows: usd.map((r) => ({ product: (r.productId && names.get(r.productId)) || r.sapItemCode, sapItemCode: r.sapItemCode, productId: r.productId, currentUsd: Number(r.currentPeriodValue), previousUsd: Number(r.previousPeriodValue), declineUsd: Number(r.declineAmount) })),
  };
}
