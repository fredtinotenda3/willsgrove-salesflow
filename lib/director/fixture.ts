import { buildBrief, buildCompleteness, buildLadder, buildMoney, buildNeedsYou, type DirectorBrief } from "@/lib/director/brief";
import { buildCustomers, buildDeliveryOutcomes, buildFlow, buildInsights, buildRepeatShortages, buildSupply, buildTrips, withRecency, type DeliveryIn, type FlowEvent, type ShortLine, type TripInput } from "@/lib/director/analysis";
import type { DirectorAnalysis } from "@/lib/director/analysis-build";

/**
 * Milestone 42 -- SAMPLE data for the development-only fixture page (/reports/director/fixture), used to take
 * screenshots at fixed widths. Every name and number here is invented and is never written to a database; the page
 * that renders it refuses to run in production. Built through the real pure builders so the layout is exercised by the
 * same code paths as live data.
 */

/** The fixture page exists only in development and test builds; anything else (production, unset) is refused. */
export function fixtureAllowed(env: string | undefined): boolean {
  return env === "development" || env === "test";
}

const T0 = Date.UTC(2026, 11, 21, 6, 0);
const at = (h: number) => new Date(T0 + h * 3_600_000);
const CUSTOMERS = ["Sample Store A", "Sample Store B", "Sample Store C", "Sample Store D"];

export function fixtureBriefing(): { brief: DirectorBrief; analysis: DirectorAnalysis; title: string } {
  const scope = "on Monday 21 Dec (sample)";
  const needsYou = buildNeedsYou({
    awaitingApproval: [],
    approvalRequests: [{ id: "fx-a1", module: "QUOTATIONS", record: "QT-SAMPLE-0007 · Sample Store B", valueUsd: "612.00", ageDays: 1 }],
    overdue: {
      total: 2,
      rows: [
        { id: "fx-o1", reference: "ORD-SAMPLE-0001", customer: CUSTOMERS[0], due: "2026-12-18", daysLate: 3, valueUsd: "1842.50" },
        { id: "fx-o2", reference: "ORD-SAMPLE-0002", customer: CUSTOMERS[1], due: "2026-12-20", daysLate: 1, valueUsd: "240.00" },
      ],
    },
    invoicingBacklog: { count: 3, oldestDays: 2, first: { id: "fx-o3", reference: "ORD-SAMPLE-0003", customer: CUSTOMERS[2] } },
    unsettled: [{ tripId: "fx-t1", reference: "TRP-SAMPLE-01", issuedUsd: "180.00", otherCurrencies: ["ZWG 1500.00"], ageHours: 52, overdue: true }],
    openClaims: { count: 2, exposureUsd: "96.40", oldestDays: 5 },
    customerDecisions: { count: 4, oldestDays: 1 },
    slipping: { count: 0, ageDays: 14, oldest: null },
    missingCosts: { lines: 3, trips: 1 },
    recommendations: [],
    approvalUrgentDays: 1,
  });
  const completeness = buildCompleteness({ trips: { total: 5, complete: 3, partial: 1, notComputed: 1, provisional: 2 }, missingCostLines: 3, invoicesWithoutTripCost: 2, unpricedPickingLines: 0, unpricedOrderLines: 1, canSeeCosts: true });
  const brief: DirectorBrief = {
    sentences: buildBrief({ scope, priorLabel: "Monday 14 Dec (sample)", invoiced: { current: 5230.4, previous: 4810 }, ordersReceived: { current: 9, previous: 7 }, shortage: { unavailableUsd: 214.6, availabilityRate: 95.9, confirmedLostUsd: 64.6, awaitingUsd: 150 }, rejections: { deliveries: 1, rejectedUsd: 38.25 }, contribution: { completeTrips: 3, amountUsd: 1104.32, provisional: 2, partialTrips: 1 }, needsYou, completeness }),
    ladder: buildLadder({ scope, approvalRecorded: false, ordered: { valueUsd: "6120.75", orders: 9, unpricedLines: 1, otherCurrencyOrders: 0 }, approved: { valueUsd: "5480.00", orders: 7, unpricedLines: 0, otherCurrencyOrders: 0 }, delivered: { valueUsd: "4975.10", deliveries: 4, unpricedLines: 0 }, invoiced: { valueUsd: "5230.40", invoices: 5, otherCurrencyInvoices: 1, notAdded: 0 } }),
    needsYou,
    money: buildMoney({ scope, invoiced: { usd: "5230.40", count: 5, otherCurrency: 1, notAdded: 0 }, contribution: { completeTrips: 3, amount: "1104.32", provisional: 2, partialTrips: 1, partialAmount: "210.00", notComputed: 1, trips: 5 }, lost: { confirmedUsd: "64.60", confirmedCount: 2, awaitingUsd: "150.00", awaitingCount: 4 }, claims: { raisedUsd: "40.00", raisedCount: 1, openNowUsd: "96.40", openNowCount: 2, otherCurrencies: [] }, returnsAtDeliveryUsd: "38.25", creditNotes: { usd: "0.00", count: 0, otherCurrency: 0 }, unsettledCashUsd: "180.00", unsettledTrips: 1 }),
    completeness,
    canSeeCosts: true,
  };

  const events: FlowEvent[] = [];
  const stageHours: [FlowEvent["stage"], number[]][] = [
    ["to-picking", [3, 6, 10.5, 29, 32.5, 8, 11]],
    ["picking", [0.5, 0.8, 1.2, 0.6, 0.9]],
    ["to-departure", [18, 22, 6, 30, 14, 20]],
    ["on-road", [3, 4, 2]],
  ];
  stageHours.forEach(([stage, hs]) => hs.forEach((h, i) => events.push({ stage, start: at(0), end: at(h), orderId: `fx-o${i + 1}`, reference: `ORD-SAMPLE-${String(i + 1).padStart(4, "0")}`, customer: CUSTOMERS[i % 4] })));
  const flow = buildFlow(events, { "to-picking": { count: 6, oldestHours: 30 }, picking: { count: 1, oldestHours: 1 }, "to-departure": { count: 5, oldestHours: 41 }, "on-road": { count: 2, oldestHours: 6 } }, scope);

  const shorts: ShortLine[] = [
    { orderId: "fx-o1", reference: "ORD-SAMPLE-0001", customer: CUSTOMERS[0], product: "Sample Cabbage", unit: "EA", requested: 40, found: 25, unavailable: 15, priceUsd: 1.2 },
    { orderId: "fx-o2", reference: "ORD-SAMPLE-0002", customer: CUSTOMERS[1], product: "Sample Cabbage", unit: "EA", requested: 30, found: 20, unavailable: 10, priceUsd: 1.2 },
    { orderId: "fx-o4", reference: "ORD-SAMPLE-0004", customer: CUSTOMERS[3], product: "Sample Cabbage", unit: "EA", requested: 20, found: 12, unavailable: 8, priceUsd: 1.2 },
    { orderId: "fx-o3", reference: "ORD-SAMPLE-0003", customer: CUSTOMERS[2], product: "Sample Tomatoes", unit: "KG", requested: 100, found: 60, unavailable: 40, priceUsd: 1.85 },
  ];
  const supply = buildSupply({ availabilityRate: 95.9, requestedValue: "5230.00", unavailableValue: "214.60", unpricedLines: 0, byProduct: [{ name: "Sample Tomatoes", requestedValue: 900, unavailableValue: 74, units: "KG", requestedQty: 486, unavailableQty: 40 }, { name: "Sample Cabbage", requestedValue: 420, unavailableValue: 39.6, units: "EA", requestedQty: 350, unavailableQty: 33 }], shortLines: shorts });

  const trip = (n: number, corridor: string, tsp: number, tpp: number, cost: number | null, status: TripInput["status"], basis: TripInput["basis"]): TripInput => ({
    tripId: `fx-t${n}`,
    reference: `TRP-SAMPLE-0${n}`,
    date: "2026-12-21",
    corridor,
    vehicle: `SAMPLE ${n}`,
    driver: `Sample driver ${n}`,
    drops: 2 + (n % 3),
    status,
    basis,
    tsp: tsp.toFixed(2),
    tppCosted: tpp.toFixed(2),
    tripCost: cost === null ? null : cost.toFixed(2),
    contribution: status === "COMPLETE" && cost !== null ? (tsp - tpp - cost).toFixed(2) : null,
    partialAmount: null,
    missingCostLines: status === "PARTIAL" ? 3 : 0,
    missingPriceLines: 0,
    costBreakdown: cost === null ? [] : [{ label: "Fuel", amount: (cost * 0.6).toFixed(2) }, { label: "Tolls", amount: (cost * 0.15).toFixed(2) }, { label: "Allowances", amount: (cost * 0.25).toFixed(2) }],
    km: n === 5 ? null : 120 + n * 35,
    kmBasis: n % 2 ? "ACTUAL" : "ESTIMATED",
  });
  const trips = buildTrips([trip(1, "Sample North", 1800, 1250, 160, "COMPLETE", "SETTLED"), trip(2, "Sample North", 1400, 1010, 140, "COMPLETE", "PROVISIONAL"), trip(3, "Sample West", 1350, 980, 120, "COMPLETE", "PROVISIONAL"), trip(4, "Sample West", 700, 400, 90, "PARTIAL", "PROVISIONAL"), trip(5, "Sample East", 300, 0, null, "NOT_COMPUTED", null)], true);

  const deliveries: DeliveryIn[] = [0, 1, 2, 3, 4].map((i) => ({
    deliveryId: `fx-d${i}`,
    orderId: `fx-o${i + 1}`,
    reference: `ORD-SAMPLE-${String(i + 1).padStart(4, "0")}`,
    customer: i < 4 ? CUSTOMERS[0] : CUSTOMERS[1],
    outcome: i === 1 || i === 3 ? "PARTIALLY_REJECTED" : "ACCEPTED_IN_FULL",
    dispatchedUsd: 300,
    acceptedUsd: i === 1 ? 140 : i === 3 ? 276 : 300,
    rejectedUsd: i === 1 ? 160 : i === 3 ? 24 : 0,
    unpricedLines: 0,
    rejections: i === 1 ? [{ reason: "Over-ripe (sample)", quantity: 40, unit: "KG", valueUsd: 160, product: "Sample Tomatoes" }] : i === 3 ? [{ reason: null, quantity: 20, unit: "EA", valueUsd: 24, product: "Sample Cabbage" }] : [],
  }));
  const invoices = [0, 1, 2, 3].map((i) => ({ invoiceNumber: `SAMPLE-INV-${i + 1}`, orderId: `fx-o${i + 1}`, orderReference: `ORD-SAMPLE-000${i + 1}`, customer: CUSTOMERS[i], currency: "USD", invoiceTotal: (1500 - i * 200).toFixed(2) }));

  const analysis: DirectorAnalysis = {
    flow,
    supply,
    trips: trips.trips,
    routes: trips.routes,
    repeatShortages: buildRepeatShortages([...shorts, { ...shorts[0], orderId: "fx-o9", reference: "ORD-SAMPLE-0009" }]),
    tripStatus: { planned: 2, lateToLeave: 1, out: 3, oldestOutHours: 9.5, backNotSettled: 2, settlementOverdue: 1, settlementDueHours: 48 },
    deliveries: buildDeliveryOutcomes(deliveries),
    customers: withRecency(buildCustomers(invoices, deliveries, shorts), new Map([[CUSTOMERS[0], { daysSinceLastInvoice: 0, openClaims: 1 }], [CUSTOMERS[1], { daysSinceLastInvoice: 6, openClaims: 0 }]])),
    productDeclines: { previousFrom: "2026-12-20", previousTo: "2026-12-20", rows: [{ product: "Sample Butternut", sapItemCode: "SAMPLE-ITEM-1", productId: null, currentUsd: 120, previousUsd: 410, declineUsd: 290 }] },
    insights: buildInsights({ starts: [], deliveries, shortLines: shorts, trips: trips.trips }, true),
    lookback: { from: new Date(T0 - 28 * 86_400_000).toISOString(), to: new Date(T0).toISOString() },
    canSeeCosts: true,
    scope,
  };
  return { brief, analysis, title: "Monday 21 Dec 2026 (sample data)" };
}
