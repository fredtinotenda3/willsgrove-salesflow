import { describe, it, expect, beforeAll, afterAll } from "vitest";

/**
 * Milestone 43 -- on the database:
 *   - delivered and returned value at the ORDER price when no approved price exists (the approval workflow does not
 *     exist, so reading the approved price alone valued every delivery at nothing);
 *   - the same fallback in the management picking-shortage report;
 *   - overdue deliveries and pending approval requests for the Director's Needs you.
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 npm test (never against production). Self-contained demo rows, removed after.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M43T${Date.now().toString(36).toUpperCase()}`;
const DAY = "2025-07-09"; // a past Wednesday no other test writes to
const AT = new Date(`${DAY}T08:00:00Z`);

describe.skipIf(!RUN)("M43 Director Stage 1 on the database", () => {
  let adminId = "";
  let customerId = "";
  const orderIds: string[] = [];
  let approvalId = "";
  let sessionId = "";

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    adminId = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    customerId = (await prisma.customer.create({ data: { sapCustomerCode: TAG, name: `${TAG} customer`, isDemo: true }, select: { id: true } })).id;
    const yesterday = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);

    // A: overdue -- requested yesterday-ish, nothing delivered; priced only by the order price.
    const a = await prisma.customerOrder.create({
      data: { reference: generateOrderReference(), customerId, createdById: adminId, source: "MANUAL", status: "RECEIVED", currency: "USD", receivedAt: new Date(), requestedDeliveryDate: new Date(`${yesterday}T00:00:00Z`), isDemo: true, lines: { create: [{ lineNumber: 1, originalProductDescription: `${TAG} cabbage`, requestedQuantity: "10", requestedUnitCode: "EA", customerUnitPrice: "3.00", isDemo: true }] } },
      select: { id: true },
    });
    orderIds.push(a.id);

    // B: delivered on DAY: 5 dispatched at 4.00 (order price only), 4 accepted, 1 rejected; and picked 2 short.
    const b = await prisma.customerOrder.create({
      data: { reference: generateOrderReference(), customerId, createdById: adminId, source: "MANUAL", status: "READY_TO_INVOICE", currency: "USD", receivedAt: AT, isDemo: true, lines: { create: [{ lineNumber: 1, originalProductDescription: `${TAG} tomatoes`, requestedQuantity: "7", requestedUnitCode: "KG", customerUnitPrice: "4.00", isDemo: true }] } },
      select: { id: true, lines: { select: { id: true } } },
    });
    orderIds.push(b.id);
    const lineId = b.lines[0].id;
    sessionId = (await prisma.pickingSession.create({ data: { orderId: b.id, status: "AUTHORIZED", startedById: adminId, startedAt: AT, isDemo: true, lines: { create: [{ orderLineId: lineId, requestedQuantity: "7", foundQuantity: "5", unavailableQuantity: "2" }] } }, select: { id: true } })).id;
    const dispatch = await prisma.dispatchRecord.create({ data: { orderId: b.id, status: "DELIVERED", createdById: adminId, departedAt: AT, isDemo: true, lines: { create: [{ orderLineId: lineId, dispatchedQuantity: "5" }] } }, select: { id: true, lines: { select: { id: true } } } });
    await prisma.deliveryRecord.create({ data: { dispatchRecordId: dispatch.id, outcome: "PARTIALLY_REJECTED", recordedById: adminId, recordedAt: new Date(`${DAY}T10:00:00Z`), isDemo: true, lines: { create: [{ dispatchLineId: dispatch.lines[0].id, acceptedQuantity: "4", rejectedQuantity: "1" }] } } });

    approvalId = (await prisma.approvalRequest.create({ data: { module: "TRIPS", actionType: "TRIP_ADVANCE_EXCEEDS_THRESHOLD", requiredApproverRole: "SALES_MANAGER", requestedById: adminId, submittedValues: {}, submittedAt: new Date(Date.now() - 3 * 86_400_000), isDemo: true, createdAt: new Date(Date.now() - 3 * 86_400_000) }, select: { id: true } })).id;
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    await prisma.approvalRequest.deleteMany({ where: { id: approvalId } });
    const dispatches = await prisma.dispatchRecord.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } });
    const dIds = dispatches.map((d) => d.id);
    await prisma.deliveryLine.deleteMany({ where: { deliveryRecord: { dispatchRecordId: { in: dIds } } } });
    await prisma.deliveryRecord.deleteMany({ where: { dispatchRecordId: { in: dIds } } });
    await prisma.dispatchLine.deleteMany({ where: { dispatchRecordId: { in: dIds } } });
    await prisma.dispatchRecord.deleteMany({ where: { id: { in: dIds } } });
    await prisma.pickingLine.deleteMany({ where: { pickingSessionId: sessionId } });
    await prisma.pickingSession.deleteMany({ where: { id: sessionId } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orderIds } } });
    await prisma.customer.deleteMany({ where: { id: customerId } });
    await prisma.user.deleteMany({ where: { id: adminId } });
  });

  it("values deliveries and returns at the order price when there is no approved price", async () => {
    const { windowFacts } = await import("@/lib/director/day-facts");
    const { deliveriesIn } = await import("@/lib/director/analysis-queries");
    const w = { from: new Date(`${DAY}T00:00:00+02:00`), to: new Date(`${DAY}T23:59:59+02:00`), label: DAY };
    const f = await windowFacts(w, true);
    expect(f.deliveries.salesUsd).toBe("16.00");
    expect(f.deliveries.rejectedUsd).toBe("4.00");
    expect(f.deliveries.unpricedLines).toBe(0);
    const mine = (await deliveriesIn(w, true)).find((d) => d.orderId === orderIds[1])!;
    expect(mine).toMatchObject({ dispatchedUsd: 20, rejectedUsd: 4, unpricedLines: 0 });
  });

  it("values picking shortages in Management reports at the order price", async () => {
    const { getPickingShortagesBreakdown } = await import("@/lib/reporting/management-reports");
    const { parseReportFilters } = await import("@/lib/reporting/filters");
    const parsed = parseReportFilters(new URLSearchParams({ dateFrom: DAY, dateTo: DAY, customerId, includeDemo: "true" }));
    if (!parsed.ok) throw new Error(parsed.message);
    const r = await getPickingShortagesBreakdown({ ...parsed.filters, includeDemo: true });
    const row = r.topProducts.find((p) => p.productDescription === `${TAG} tomatoes`)!;
    expect(Number(row.totalUnavailableValue)).toBe(8);
    expect(row.linesWithoutPrice).toBe(0);
  });

  it("finds overdue deliveries (demo excluded unless asked) and pending approval requests", async () => {
    const { overdueDeliveries, pendingApprovalRequests } = await import("@/lib/director/brief-queries");
    const { localDate } = await import("@/lib/director/period");
    const today = localDate(new Date());
    const od = (await overdueDeliveries(today, true)).rows.find((o) => o.id === orderIds[0])!;
    expect(od.valueUsd).toBe("30.00");
    expect(od.daysLate).toBeGreaterThanOrEqual(1);
    expect((await overdueDeliveries(today, false)).rows.some((o) => o.id === orderIds[0])).toBe(false);
    // the delivered order is not overdue
    expect((await overdueDeliveries(today, true)).rows.some((o) => o.id === orderIds[1])).toBe(false);
    const ap = (await pendingApprovalRequests(new Date(), true)).find((x) => x.id === approvalId)!;
    expect(ap).toMatchObject({ module: "TRIPS", record: "Approval request", valueUsd: null });
    expect(ap.ageDays).toBeGreaterThanOrEqual(2);
  });
});
