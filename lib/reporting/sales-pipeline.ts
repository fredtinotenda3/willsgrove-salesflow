import "server-only";
import { REAL_DEMAND } from "@/lib/order-demand";
import { ACCEPTED_ORDER, orderDayWhere } from "@/lib/metrics/order-day";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { sumDecimalStrings, formatScaledDecimal } from "@/lib/fulfilment/decimal";
import type { ReportFilters } from "@/lib/reporting/types";
import { demoWhere, dateRangeToDateOnlyFilter, dateRangeToTimestampFilter, defaultDateRange } from "@/lib/reporting/filters";

/**
 * Milestone 11 (Operational BI), spec section 4: "movement of customer
 * demand through the sales process," with conversion rates and
 * stage-to-stage bottlenecks, and the explicit warning "avoid misleading
 * conversion percentages caused by mixing different date cohorts."
 *
 * Methodology (the one genuinely nontrivial design decision in this
 * file): a conversion rate here is NEVER (count of stage B in range) /
 * (count of stage A in range) -- that ratios two independently-dated
 * populations and is exactly the "mixing different date cohorts" the
 * spec warns against (a quotation issued this week can easily have come
 * from a request received last week, so dividing this week's issued
 * count by this week's received count answers a different, meaningless
 * question). Instead, every rate here fixes ONE cohort by a single
 * anchor date field, then asks what fraction of THAT SAME cohort has
 * reached the next state AS OF NOW:
 *
 *   - requestsProcessedRate: of MessageIntake rows with receivedAt in
 *     range, what fraction are now CONVERTED or LINKED.
 *   - quotationAcceptanceRate: of Quotation rows with issuedAt in range,
 *     what fraction are now ACCEPTED.
 *   - quotationToOrderConversionRate: of Quotation rows that were
 *     ACCEPTED (respondedAt in range), what fraction now have
 *     convertedAt set.
 *   - ordersCompared/Dispatched/DeliveredRate (M91): of the orders dated
 *     in the period, what fraction have now been compared, have left on
 *     a truck, have been delivered.
 *
 * Each rate's own cohort can still include records whose outcome hasn't
 * happened yet (a request received yesterday may not have been actioned
 * yet) -- that's correct, not a bug: it is reported as "not yet
 * processed," never silently dropped from the denominator.
 *
 * orderStatus/quotationStatus are deliberately NOT applied anywhere in
 * this function, for the same reason as lib/reporting/
 * fulfilment-intelligence.ts's own fulfilmentStatus: this report's whole
 * output already IS a breakdown by status (ordersCompared/
 * ordersDelivered/ordersRejected/ordersCancelled; quotationsAccepted/
 * quotationsRejected/quotationsExpired/quotationsCancelled) -- an
 * equality filter would just collapse the funnel down to a number
 * that's already visible in the unfiltered response. Both filters DO
 * have real effect on the list-shaped drill-downs this funnel's own
 * numbers link out to (the /orders and /quotations list pages, and
 * lib/reporting/management-reports.ts's "outstanding-orders"/
 * "awaiting-fulfilment" list reports, which apply orderStatus for real).
 */

export type SalesPipelineFunnel = {
  requestsReceived: number;
  requestsProcessed: number;
  requestsIgnoredOrDuplicate: number;
  requestsProcessedRatePercent: number | null;

  quotationsCreated: number;
  quotationsIssued: number;
  /** M91: one row per currency; it used to be every currency added into one number. */
  quotationsIssuedValue: { currency: string; value: string }[];
  quotationsAccepted: number;
  quotationsRejected: number;
  quotationsExpired: number;
  quotationsCancelled: number;
  quotationAcceptanceRatePercent: number | null;

  acceptedQuotationsInCohort: number;
  acceptedQuotationsConvertedToOrder: number;
  quotationToOrderConversionRatePercent: number | null;

  ordersReceived: number;
  /** M91: how far the orders of this period have come, each a share of the same orders. Approval and picking are no longer steps. */
  ordersCompared: number;
  ordersDispatched: number;
  ordersDelivered: number;
  ordersRejected: number;
  ordersCancelled: number;
  ordersComparedRatePercent: number | null;
  ordersDispatchedRatePercent: number | null;
  ordersDeliveredRatePercent: number | null;

  /** Order lines of these orders that were not fully supplied. Quantities are not added: kilograms and packets are different things. */
  linesNotSupplied: number;
};

export type SalesPipelineBottleneck = {
  /** e.g. "Quotation drafted to issued" */
  transition: string;
  averageDays: number | null;
  /** How many records had both timestamps and so contributed to the average -- shown so a 1-record average is never mistaken for a stable trend. */
  sampleSize: number;
};

export type SalesPipelineReport = {
  dateFrom: string;
  dateTo: string;
  funnel: SalesPipelineFunnel;
  bottlenecks: SalesPipelineBottleneck[];
};

function ratePercent(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null;
  return Math.round((numerator / denominator) * 1000) / 10; // one decimal place
}

function averageDaysBetween(rows: readonly { from: Date; to: Date }[]): number | null {
  if (rows.length === 0) return null;
  const totalMs = rows.reduce((sum, row) => sum + (row.to.getTime() - row.from.getTime()), 0);
  return Math.round((totalMs / rows.length / (1000 * 60 * 60 * 24)) * 10) / 10;
}

/** Written on trips recorded from paper despatch sheets (lib/trips/backfill.ts sheetMarker). */
const PAPER_TRIP_MARK = "[despatch-sheet:";

/** Pairs without both times, or in the wrong order (a record corrected later), are left out and so not in the sample size. */
function timing(transition: string, pairs: readonly (readonly [Date | null, Date | null])[]): SalesPipelineBottleneck {
  const rows = pairs.flatMap(([from, to]) => (from && to && to >= from ? [{ from, to }] : []));
  return { transition, averageDays: averageDaysBetween(rows), sampleSize: rows.length };
}

export async function getSalesPipelineReport(filters: ReportFilters): Promise<SalesPipelineReport> {
  const { dateFrom, dateTo } = defaultDateRange();
  const effectiveFrom = filters.dateFrom ?? dateFrom;
  const effectiveTo = filters.dateTo ?? dateTo;
  const range = dateRangeToTimestampFilter({ dateFrom: effectiveFrom, dateTo: effectiveTo });
  const demo = demoWhere(filters);

  const customerFilter = filters.customerId ? { customerId: filters.customerId } : {};
  const salespersonFilter = filters.salespersonId ? { salespersonId: filters.salespersonId } : {};
  const orderLineProductFilter = filters.productId ? { lines: { some: { productId: filters.productId } } } : {};
  const quotationLineProductFilter = filters.productId ? { lines: { some: { productId: filters.productId } } } : {};

  // --- Requests (MessageIntake) cohort: receivedAt in range ---
  const intakeWhere: Prisma.MessageIntakeWhereInput = { ...demo, receivedAt: range, ...customerFilter };
  const [requestsReceived, requestsProcessed, requestsIgnoredOrDuplicate] = await Promise.all([
    prisma.messageIntake.count({ where: intakeWhere }),
    prisma.messageIntake.count({ where: { ...intakeWhere, status: { in: ["CONVERTED", "LINKED"] } } }),
    prisma.messageIntake.count({ where: { ...intakeWhere, status: { in: ["IGNORED", "DUPLICATE"] } } }),
  ]);

  // --- Quotations cohort A: quotationDate in range (created) ---
  const quotationCreatedWhere: Prisma.QuotationWhereInput = {
    ...demo,
    supersededAt: null,
    quotationDate: dateRangeToDateOnlyFilter({ dateFrom: effectiveFrom, dateTo: effectiveTo }),
    ...customerFilter,
    ...salespersonFilter,
    ...quotationLineProductFilter,
  };
  const quotationsCreated = await prisma.quotation.count({ where: quotationCreatedWhere });

  // --- Quotations cohort B: issuedAt in range (the rate's real anchor) ---
  const quotationIssuedWhere: Prisma.QuotationWhereInput = {
    ...demo,
    supersededAt: null,
    issuedAt: { not: null, ...range },
    ...customerFilter,
    ...salespersonFilter,
    ...quotationLineProductFilter,
  };
  const [quotationsIssued, quotationsIssuedValueRows, quotationsAcceptedFromIssuedCohort] = await Promise.all([
    prisma.quotation.count({ where: quotationIssuedWhere }),
    prisma.quotation.findMany({ where: quotationIssuedWhere, select: { total: true, currency: true } }),
    prisma.quotation.count({ where: { ...quotationIssuedWhere, status: "ACCEPTED" } }),
  ]);
  const quotationsIssuedValue = [...new Set(quotationsIssuedValueRows.map((q) => q.currency))]
    .sort()
    .map((currency) => ({ currency, value: formatScaledDecimal(sumDecimalStrings(quotationsIssuedValueRows.filter((q) => q.currency === currency).map((q) => q.total.toString()))) }));

  // --- Quotations cohort C: respondedAt in range AND status=ACCEPTED (anchor for the accept->order rate) ---
  const quotationAcceptedWhere: Prisma.QuotationWhereInput = {
    ...demo,
    status: "ACCEPTED",
    respondedAt: { not: null, ...range },
    ...customerFilter,
    ...salespersonFilter,
    ...quotationLineProductFilter,
  };
  const [acceptedQuotationsInCohort, acceptedQuotationsConvertedToOrder] = await Promise.all([
    prisma.quotation.count({ where: quotationAcceptedWhere }),
    prisma.quotation.count({ where: { ...quotationAcceptedWhere, convertedAt: { not: null } } }),
  ]);

  // Rejected/expired/cancelled, counted against their own natural anchor date (respondedAt for rejected, expiredAt for expired, cancelledAt for cancelled) rather than forcing all three onto issuedAt.
  const [quotationsRejected, quotationsExpired, quotationsCancelled] = await Promise.all([
    prisma.quotation.count({ where: { ...demo, status: "REJECTED", respondedAt: { not: null, ...range }, ...customerFilter, ...salespersonFilter } }),
    prisma.quotation.count({ where: { ...demo, status: "EXPIRED", expiredAt: { not: null, ...range }, ...customerFilter, ...salespersonFilter } }),
    prisma.quotation.count({ where: { ...demo, status: "CANCELLED", cancelledAt: { not: null, ...range }, ...customerFilter, ...salespersonFilter } }),
  ]);

  // --- Orders of the period, by order date (M91), and how far those same orders have come ---
  const orderScope: Prisma.CustomerOrderWhereInput = { ...demo, ...orderDayWhere(effectiveFrom, effectiveTo), ...customerFilter, ...salespersonFilter, ...orderLineProductFilter };
  const orderReceivedWhere: Prisma.CustomerOrderWhereInput = { ...orderScope, ...ACCEPTED_ORDER };
  const [ordersReceived, ordersCompared, ordersDispatched, ordersDelivered, ordersRejected, ordersCancelled, linesNotSupplied] = await Promise.all([
    prisma.customerOrder.count({ where: orderReceivedWhere }),
    prisma.customerOrder.count({ where: { ...orderReceivedWhere, comparedAt: { not: null } } }),
    prisma.customerOrder.count({ where: { ...orderReceivedWhere, dispatchRecords: { some: { status: { in: ["DEPARTED", "DELIVERED"] } } } } }),
    prisma.customerOrder.count({ where: { ...orderReceivedWhere, dispatchRecords: { some: { deliveryRecord: { isNot: null } } } } }),
    prisma.customerOrder.count({ where: { ...orderScope, ...REAL_DEMAND, status: "REJECTED" } }),
    prisma.customerOrder.count({ where: { ...orderScope, ...REAL_DEMAND, status: "CANCELLED" } }),
    prisma.orderLine.count({ where: { ...(filters.productId ? { productId: filters.productId } : {}), order: orderReceivedWhere, unfulfilledDemands: { some: { status: { not: "SUPERSEDED" }, confirmedLostQuantity: { gt: 0 } } } } }),
  ]);

  // --- Bottlenecks: average lag between consecutive lifecycle timestamps on the SAME record, over records in this window whose relevant stage actually happened (never padded with nulls as zero) ---
  const [quotationTimings, orderTimings] = await Promise.all([
    prisma.quotation.findMany({
      where: quotationCreatedWhere,
      select: { quotationDate: true, issuedAt: true, respondedAt: true, convertedAt: true },
    }),
    prisma.customerOrder.findMany({
      where: orderReceivedWhere,
      select: {
        createdAt: true, comparedAt: true,
        // A paper trip was typed in later with a set departure and delivery hour, so its times say nothing about speed.
        dispatchRecords: { where: { status: { in: ["DEPARTED", "DELIVERED"] }, OR: [{ tripId: null }, { trip: { OR: [{ notes: null }, { NOT: { notes: { contains: PAPER_TRIP_MARK } } }] } }] }, select: { departedAt: true, deliveryRecord: { select: { recordedAt: true } } } },
      },
    }),
  ]);

  const bottlenecks: SalesPipelineBottleneck[] = [
    (() => {
      const rows = quotationTimings.filter((q) => q.issuedAt !== null).map((q) => ({ from: q.quotationDate, to: q.issuedAt as Date }));
      return { transition: "Quotation drafted to issued", averageDays: averageDaysBetween(rows), sampleSize: rows.length };
    })(),
    (() => {
      const rows = quotationTimings.filter((q) => q.issuedAt !== null && q.respondedAt !== null).map((q) => ({ from: q.issuedAt as Date, to: q.respondedAt as Date }));
      return { transition: "Quotation issued to customer response", averageDays: averageDaysBetween(rows), sampleSize: rows.length };
    })(),
    (() => {
      const rows = quotationTimings.filter((q) => q.respondedAt !== null && q.convertedAt !== null).map((q) => ({ from: q.respondedAt as Date, to: q.convertedAt as Date }));
      return { transition: "Quotation accepted to order conversion", averageDays: averageDaysBetween(rows), sampleSize: rows.length };
    })(),
    timing("Order entered to compared with its invoice", orderTimings.map((o) => [o.createdAt, o.comparedAt])),
    timing("Compared to leaving on a truck", orderTimings.flatMap((o) => o.dispatchRecords.map((d) => [o.comparedAt, d.departedAt] as const))),
    timing("Leaving to delivered", orderTimings.flatMap((o) => o.dispatchRecords.map((d) => [d.departedAt, d.deliveryRecord?.recordedAt ?? null] as const))),
  ];

  return {
    dateFrom: effectiveFrom,
    dateTo: effectiveTo,
    funnel: {
      requestsReceived,
      requestsProcessed,
      requestsIgnoredOrDuplicate,
      requestsProcessedRatePercent: ratePercent(requestsProcessed, requestsReceived),
      quotationsCreated,
      quotationsIssued,
      quotationsIssuedValue,
      quotationsAccepted: quotationsAcceptedFromIssuedCohort,
      quotationsRejected,
      quotationsExpired,
      quotationsCancelled,
      quotationAcceptanceRatePercent: ratePercent(quotationsAcceptedFromIssuedCohort, quotationsIssued),
      acceptedQuotationsInCohort,
      acceptedQuotationsConvertedToOrder,
      quotationToOrderConversionRatePercent: ratePercent(acceptedQuotationsConvertedToOrder, acceptedQuotationsInCohort),
      ordersReceived,
      ordersCompared,
      ordersDispatched,
      ordersDelivered,
      ordersRejected,
      ordersCancelled,
      ordersComparedRatePercent: ratePercent(ordersCompared, ordersReceived),
      ordersDispatchedRatePercent: ratePercent(ordersDispatched, ordersReceived),
      ordersDeliveredRatePercent: ratePercent(ordersDelivered, ordersReceived),
      linesNotSupplied,
    },
    bottlenecks,
  };
}
