import "server-only";
import { getSalesPipelineReport } from "@/lib/reporting/sales-pipeline";
import { getFulfilmentIntelligenceReport } from "@/lib/reporting/fulfilment-intelligence";
import { getInvoiceClaimsDashboard } from "@/lib/invoice-claims/dashboard";
import { getClaimComposition } from "@/lib/invoice-claims/composition-queries";
import { suppliedPercent } from "@/lib/lost-sales/shortage-report";
import { getShortageReport, parseShortageFilters } from "@/lib/lost-sales/shortage-report-queries";
import { getWriteOffs } from "@/lib/lost-sales/write-offs";
import { DEFINITIONS, OPEN_CLAIMS_HREF, openClaimCount } from "@/lib/metrics/definitions";
import { dateRangeToTimestampFilter } from "@/lib/reporting/filters";
import { getOperationalDashboard, type OperationalDashboard } from "@/lib/reporting/operational-dashboard";
import { formatOrderAmount } from "@/lib/order-display";
import type { ReportFilters, DrillDownLink } from "@/lib/reporting/types";
import { deltaPercent, resolveComparisonRanges } from "@/lib/reporting/decision-dashboard-period";

/**
 * Final completion phase, section 3 ("genuine decision-support
 * dashboard"): this is the one new composition this rebuild needed.
 * Spec section 2's rule governs here exactly as it does everywhere else
 * in lib/reporting/ -- every figure below comes from an already-built,
 * already-correct aggregate function (sales-pipeline, fulfilment-
 * intelligence, financial-exposure, lost-sales analytics, the existing
 * operational action-queue). Nothing here re-derives business logic a
 * second time; this module's only genuinely new computation is the
 * period-over-period comparison itself (current period vs. the
 * immediately preceding period of equal length), which no existing
 * report computes.
 *
 * M91: each card says exactly what the page behind it says. "Supplied" and "Lost Sales" are the lost sales page's own
 * report; open claims and their value count the same claims; goods thrown away are valued at purchase cost. The order
 * approval and picking cards are gone: neither is a step any more, so both measured nothing.
 *
 * Role-based access (spec: "role-appropriate content using the existing
 * permission system"): follows this codebase's own pre-existing,
 * documented two-tier precedent (lib/reporting/access.ts's own module
 * comment) rather than inventing a new one -- operational KPIs are
 * visible to every authenticated role (SALESPERSON/SALES_MANAGER/
 * ADMINISTRATOR), exactly like the rest of the M11 operational surface;
 * the two KPIs that are literally a money exposure figure (claims
 * financial exposure, estimated lost-sales value) are marked
 * `visibility: "management"` and the page itself (not this module)
 * decides whether to render them, matching "never rely on hiding a UI
 * component as the sole security control" -- the underlying report
 * functions this module calls are the same open-to-all-roles aggregate
 * functions already used by the fully-open lost-sales/financial-exposure
 * report pages, so hiding the tile is a UX/relevance choice for the
 * dashboard specifically, not this app's actual authorization boundary
 * for that data (which remains each report page/route's own check).
 */

/** A product must have run short on this many separate demand records to count as a REPEATED shortage. */
export const REPEAT_SHORTAGE_MIN_DEMANDS = 3;

export type DashboardArea = "sales_orders" | "picking_fulfilment" | "dispatch_delivery" | "financial_exposure" | "claims" | "lost_sales";

export type DashboardKpiComparison =
  | { kind: "period"; priorValue: string; deltaPercent: number | null; periodLabel: string; sampleSize?: number }
  | { kind: "pointInTime"; asOfLabel: string };

export type DashboardKpi = {
  id: string;
  area: DashboardArea;
  label: string;
  value: string;
  /** Only set for a money figure that is genuinely a per-currency breakdown (never summed across currencies -- see financial-exposure.ts). */
  currencyBreakdown?: { currencyCode: string; amount: string }[];
  unit: "count" | "percent" | "currency" | "days";
  comparison: DashboardKpiComparison;
  visibility: "all" | "management";
  drillDown: DrillDownLink;
  definition: string;
};

export type DecisionDashboard = {
  asOf: string;
  periodLabel: string;
  dateFrom: string;
  dateTo: string;
  kpis: DashboardKpi[];
  exceptions: OperationalDashboard["actionQueues"];
  /**
   * Products that have run short on at least REPEAT_SHORTAGE_MIN_DEMANDS
   * orders in the lost sales window: a repeated shortage, not a one-off.
   */
  repeatedProductShortages: { productId: string | null; sapItemCode: string | null; name: string; demandCount: number; unavailableQuantity: string; unitOfMeasure: string | null; href: string }[];
  /** Exposed so the page's own pipeline-stage visualization can reuse the exact same already-fetched snapshot rather than this module's caller re-fetching getOperationalDashboard a second time. */
  snapshot: OperationalDashboard["snapshot"];
};

// deltaPercent / resolveComparisonRanges now live in
// lib/reporting/decision-dashboard-period.ts (pure, DB-free, imported
// above) -- see that file's own module comment for why this one function
// pair, unlike the rest of this file, has its own unit-testable home.

export async function getDecisionDashboard(viewerId: string, viewerRole: string, filters: ReportFilters): Promise<DecisionDashboard> {
  const { current, prior, periodLabel } = resolveComparisonRanges(filters);
  const currentFilters: ReportFilters = { ...filters, dateFrom: current.dateFrom, dateTo: current.dateTo };
  const priorFilters: ReportFilters = { ...filters, dateFrom: prior.dateFrom, dateTo: prior.dateTo };

  // The lost sales page's own dates (30 days unless chosen), so the card and the page it opens show the same total.
  const lostFilters = parseShortageFilters((key) => (key === "dateFrom" ? filters.dateFrom : key === "dateTo" ? filters.dateTo : key === "customerId" ? filters.customerId : key === "productId" ? filters.productId : null));
  const lostRange = { from: lostFilters.from, to: lostFilters.to };
  const mayRead = viewerRole === "SALES_MANAGER" || viewerRole === "ADMINISTRATOR";
  const [currentPipeline, priorPipeline, currentFulfilment, priorFulfilment, claims, unresolvedClaims, shortage, zwgShortage, writeOffs, operational] = await Promise.all([
    getSalesPipelineReport(currentFilters),
    getSalesPipelineReport(priorFilters),
    getFulfilmentIntelligenceReport(currentFilters),
    getFulfilmentIntelligenceReport(priorFilters),
    getInvoiceClaimsDashboard({ includeDemo: filters.includeDemo }),
    getClaimComposition({ includeDemo: filters.includeDemo, unresolvedOnly: true, topProducts: 1 }),
    getShortageReport(lostFilters),
    getShortageReport({ ...lostFilters, currency: "ZWG" }),
    // Purchase costs are read for managers only, not just hidden from the others.
    getWriteOffs({ includeDemo: filters.includeDemo, customerId: filters.customerId, dateRange: dateRangeToTimestampFilter({ dateFrom: lostRange.from, dateTo: lostRange.to }) }, mayRead),
    getOperationalDashboard(viewerId, viewerRole, filters),
  ]);

  // Open claims only (M91). Every claim ever raised was added here, the closed ones too.
  const claimsExposureBreakdown = unresolvedClaims.summary.valueByCurrency
    .filter((bucket) => Number(bucket.value) > 0)
    .map((bucket) => ({ currencyCode: bucket.currency, amount: formatOrderAmount(bucket.value, bucket.currency) }));
  const lostBreakdown = [
    { currencyCode: "USD", amount: shortage.totals.lost },
    { currencyCode: "ZWG", amount: zwgShortage.totals.lost },
  ].filter((b) => b.amount > 0).map((b) => ({ currencyCode: b.currencyCode, amount: formatOrderAmount(b.amount.toFixed(2), b.currencyCode) }));
  const openClaimsCount = openClaimCount(claims.statusCounts);
  const lostDays = Math.round((Date.parse(lostRange.to) - Date.parse(lostRange.from)) / 86_400_000) + 1;
  const lostHref = `/lost-sales/analytics?${new URLSearchParams({ dateFrom: lostRange.from, dateTo: lostRange.to })}`;
  const share = (v: number | null) => (v === null ? "—" : `${v}%`);
  const suppliedNow = suppliedPercent(shortage.totals.lostPercent);
  const suppliedBefore = suppliedPercent(shortage.before.lostPercent);

  const kpis: DashboardKpi[] = [
    {
      id: "ordersReceived",
      area: "sales_orders",
      label: "Orders Received",
      value: String(currentPipeline.funnel.ordersReceived),
      unit: "count",
      comparison: {
        kind: "period",
        priorValue: String(priorPipeline.funnel.ordersReceived),
        deltaPercent: deltaPercent(currentPipeline.funnel.ordersReceived, priorPipeline.funnel.ordersReceived),
        periodLabel,
      },
      visibility: "all",
      drillDown: { label: "View orders", href: "/orders" },
      definition: DEFINITIONS.ordersReceived,
    },
    {
      id: "suppliedRate",
      area: "picking_fulfilment",
      label: `Supplied, ${lostDays} days`,
      value: share(suppliedNow),
      unit: "percent",
      comparison: {
        kind: "period",
        priorValue: share(suppliedBefore),
        deltaPercent: suppliedNow !== null && suppliedBefore !== null ? deltaPercent(suppliedNow, suppliedBefore) : null,
        periodLabel: `vs. previous ${lostDays} days`,
        sampleSize: shortage.totals.orders,
      },
      visibility: "all",
      drillDown: { label: "View lost sales", href: lostHref },
      definition: DEFINITIONS.supplied,
    },
    {
      id: "ordersAwaitingComparison",
      area: "picking_fulfilment",
      label: "Orders to Compare",
      value: String(operational.snapshot.ordersAwaitingComparison),
      unit: "count",
      comparison: { kind: "pointInTime", asOfLabel: "current backlog" },
      visibility: "all",
      drillDown: { label: "Compare orders with their invoices", href: "/invoicing" },
      definition: "Orders not yet compared with their SAP invoice -- a current backlog, not a period flow.",
    },
    {
      id: "deliveryAcceptanceRate",
      area: "dispatch_delivery",
      label: "Delivery Acceptance Rate",
      value: currentFulfilment.rates.deliveryAcceptanceRatePercent === null ? "—" : `${currentFulfilment.rates.deliveryAcceptanceRatePercent}%`,
      unit: "percent",
      comparison: {
        kind: "period",
        priorValue: priorFulfilment.rates.deliveryAcceptanceRatePercent === null ? "—" : `${priorFulfilment.rates.deliveryAcceptanceRatePercent}%`,
        deltaPercent:
          currentFulfilment.rates.deliveryAcceptanceRatePercent !== null && priorFulfilment.rates.deliveryAcceptanceRatePercent !== null
            ? deltaPercent(currentFulfilment.rates.deliveryAcceptanceRatePercent, priorFulfilment.rates.deliveryAcceptanceRatePercent)
            : null,
        periodLabel,
        sampleSize: currentFulfilment.rates.deliveryLineSampleSize,
      },
      visibility: "all",
      drillDown: { label: "View fulfilment report", href: "/reports/fulfilment" },
      definition: "Of dispatched quantity with a recorded delivery outcome in the period, the fraction the customer actually accepted.",
    },
    {
      id: "openInvoiceClaims",
      area: "claims",
      label: "Open Invoice Claims",
      value: String(openClaimsCount),
      unit: "count",
      comparison: { kind: "pointInTime", asOfLabel: "current position" },
      visibility: "all",
      drillDown: { label: "View open claims", href: OPEN_CLAIMS_HREF },
      definition: DEFINITIONS.openClaims,
    },
    {
      id: "claimsFinancialExposure",
      area: "financial_exposure",
      label: "Value of Open Claims",
      value: claimsExposureBreakdown[0]
        ? claimsExposureBreakdown.length > 1
          ? `${claimsExposureBreakdown[0].amount} +${claimsExposureBreakdown.length - 1} more`
          : claimsExposureBreakdown[0].amount
        : "$0.00",
      currencyBreakdown: claimsExposureBreakdown,
      unit: "currency",
      comparison: { kind: "pointInTime", asOfLabel: "current position" },
      visibility: "management",
      drillDown: { label: "View open claims", href: OPEN_CLAIMS_HREF },
      definition: "What customers dispute on open claims, at invoice prices, by currency. Not a credit note.",
    },
    {
      id: "estimatedLostSalesValue",
      area: "lost_sales",
      label: `Lost Sales, ${lostDays} days`,
      value: lostBreakdown[0] ? (lostBreakdown.length > 1 ? `${lostBreakdown[0].amount} +1 more` : lostBreakdown[0].amount) : "$0.00",
      currencyBreakdown: lostBreakdown,
      unit: "currency",
      // Dollars against dollars; with another currency in the figure there is no single change to show.
      comparison:
        zwgShortage.totals.lost > 0
          ? { kind: "pointInTime", asOfLabel: `last ${lostDays} days` }
          : { kind: "period", priorValue: formatOrderAmount(shortage.before.lost.toFixed(2), "USD"), deltaPercent: deltaPercent(shortage.totals.lost, shortage.before.lost), periodLabel: `vs. previous ${lostDays} days`, sampleSize: shortage.totals.orders },
      visibility: "management",
      drillDown: { label: "View lost sales", href: lostHref },
      definition: DEFINITIONS.lostSales,
    },
    {
      id: "returnedGoodsLostSalesValue",
      area: "lost_sales",
      label: `Goods Thrown Away, ${lostDays} days`,
      value: writeOffs.value !== null ? formatOrderAmount(writeOffs.value, "USD") : writeOffs.thrownAwayLines > 0 ? "Cost missing" : "$0.00",
      unit: "currency",
      comparison: { kind: "pointInTime", asOfLabel: writeOffs.notRecordedLines > 0 ? `${writeOffs.notRecordedLines} returned, not recorded` : `last ${lostDays} days` },
      visibility: "management",
      drillDown: { label: "View returned goods", href: `/lost-sales/returned-goods?from=${lostRange.from}&to=${lostRange.to}` },
      definition: `${DEFINITIONS.thrownAway}${writeOffs.notValuedLines > 0 ? ` ${writeOffs.notValuedLines} line(s) have no cost and are not in the figure.` : ""}`,
    },
  ];

  // One genuinely new exception, reusing a figure fulfilment-intelligence.ts
  // already computes (app/reports/fulfilment/page.tsx's own "Overdue to
  // depart" row) but that the pre-existing action queue never surfaced --
  // a concrete, data-supported delay signal, not an invented one. Appended
  // after the pre-existing queue rather than inserted into it, so this
  // dashboard-specific addition never changes operational-dashboard.ts's
  // own, separately-tested output.
  const dispatchesOverdue = currentFulfilment.dispatchDelivery.dispatchesOverdueToDepart;
  const exceptions: OperationalDashboard["actionQueues"] = [
    ...operational.actionQueues,
    {
      label: "Dispatches overdue to depart",
      count: dispatchesOverdue,
      severity: dispatchesOverdue > 0 ? "urgent" : "info",
      drillDown: { label: "View fulfilment report", href: "/reports/fulfilment" },
    },
  ];

  const repeatedProductShortages = [...shortage.products]
    .filter((product) => product.ordersShort >= REPEAT_SHORTAGE_MIN_DEMANDS)
    .sort((a, b) => b.ordersShort - a.ordersShort || b.lost - a.lost)
    .slice(0, 5)
    .map((product) => ({
      productId: product.productId,
      sapItemCode: product.sapItemCode,
      name: product.product,
      demandCount: product.ordersShort,
      unavailableQuantity: String(product.short),
      unitOfMeasure: product.unit || null,
      href: product.productId ? `${lostHref}&productId=${product.productId}` : lostHref,
    }));

  return {
    asOf: new Date().toISOString(),
    periodLabel,
    dateFrom: current.dateFrom,
    dateTo: current.dateTo,
    kpis,
    repeatedProductShortages,
    exceptions,
    snapshot: operational.snapshot,
  };
}
