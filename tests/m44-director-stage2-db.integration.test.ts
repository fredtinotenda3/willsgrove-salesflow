import { describe, it, expect, beforeAll, afterAll } from "vitest";

/**
 * Milestone 44 -- Stage 2 queries on the database: rejection reasons and accepted value from real delivery lines,
 * per-product quantities in the period facts, the live trip status (a planned trip past its planned departure), and
 * the reused Customer / Product intelligence queries. OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 npm test (never
 * against production). Self-contained demo rows, removed afterwards.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M44T${Date.now().toString(36).toUpperCase()}`;
const DAY = "2025-08-13"; // a past Wednesday no other test writes to
const AT = new Date(`${DAY}T08:00:00Z`);

describe.skipIf(!RUN)("M44 Director Stage 2 on the database", () => {
  let adminId = "";
  let customerId = "";
  let orderId = "";
  let sessionId = "";
  let dispatchId = "";
  let tripId = "";
  const personnel: string[] = [];
  let vehicleId = "";

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    adminId = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    customerId = (await prisma.customer.create({ data: { sapCustomerCode: TAG, name: `${TAG} customer`, isDemo: true }, select: { id: true } })).id;
    const o = await prisma.customerOrder.create({
      data: { reference: generateOrderReference(), customerId, createdById: adminId, source: "MANUAL", status: "READY_TO_INVOICE", currency: "USD", receivedAt: AT, isDemo: true, lines: { create: [{ lineNumber: 1, originalProductDescription: `${TAG} tomatoes`, requestedQuantity: "10", requestedUnitCode: "KG", customerUnitPrice: "2.50", isDemo: true }, { lineNumber: 2, originalProductDescription: `${TAG} cabbage`, requestedQuantity: "4", requestedUnitCode: "EA", isDemo: true }] } },
      select: { id: true, lines: { select: { id: true, lineNumber: true }, orderBy: { lineNumber: "asc" } } },
    });
    orderId = o.id;
    const [l1, l2] = o.lines;
    sessionId = (await prisma.pickingSession.create({ data: { orderId, status: "AUTHORIZED", startedById: adminId, startedAt: AT, isDemo: true, lines: { create: [{ orderLineId: l1.id, requestedQuantity: "10", foundQuantity: "8", unavailableQuantity: "2" }, { orderLineId: l2.id, requestedQuantity: "4", foundQuantity: "4", unavailableQuantity: "0" }] } }, select: { id: true } })).id;
    const dispatch = await prisma.dispatchRecord.create({ data: { orderId, status: "DELIVERED", createdById: adminId, departedAt: AT, isDemo: true, lines: { create: [{ orderLineId: l1.id, dispatchedQuantity: "8" }, { orderLineId: l2.id, dispatchedQuantity: "4" }] } }, select: { id: true, lines: { select: { id: true, orderLineId: true } } } });
    dispatchId = dispatch.id;
    const dl = (id: string) => dispatch.lines.find((x) => x.orderLineId === id)!.id;
    await prisma.deliveryRecord.create({ data: { dispatchRecordId: dispatchId, outcome: "PARTIALLY_REJECTED", recordedById: adminId, recordedAt: new Date(`${DAY}T10:00:00Z`), isDemo: true, lines: { create: [{ dispatchLineId: dl(l1.id), acceptedQuantity: "6", rejectedQuantity: "2", rejectionReason: "Over-ripe" }, { dispatchLineId: dl(l2.id), acceptedQuantity: "3", rejectedQuantity: "1", rejectionReason: null }] } } });

    // A planned trip whose planned departure has passed.
    const driver = await prisma.personnel.create({ data: { name: `${TAG} driver`, role: "DRIVER", createdById: adminId, isDemo: true }, select: { id: true } });
    const assistant = await prisma.personnel.create({ data: { name: `${TAG} assistant`, role: "DRIVER_ASSISTANT", createdById: adminId, isDemo: true }, select: { id: true } });
    personnel.push(driver.id, assistant.id);
    vehicleId = (await prisma.vehicle.create({ data: { registrationNumber: `${TAG}`, createdById: adminId, isDemo: true }, select: { id: true } })).id;
    tripId = (await prisma.trip.create({ data: { reference: `TRP-${TAG}`, vehicleId, driverId: driver.id, assistantId: assistant.id, createdById: adminId, status: "PLANNED", plannedDepartureAt: new Date(Date.now() - 3_600_000), isDemo: true }, select: { id: true } })).id;
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    await prisma.trip.deleteMany({ where: { id: tripId } });
    await prisma.vehicle.deleteMany({ where: { id: vehicleId } });
    await prisma.personnel.deleteMany({ where: { id: { in: personnel } } });
    await prisma.deliveryLine.deleteMany({ where: { deliveryRecord: { dispatchRecordId: dispatchId } } });
    await prisma.deliveryRecord.deleteMany({ where: { dispatchRecordId: dispatchId } });
    await prisma.dispatchLine.deleteMany({ where: { dispatchRecordId: dispatchId } });
    await prisma.dispatchRecord.deleteMany({ where: { id: dispatchId } });
    await prisma.pickingLine.deleteMany({ where: { pickingSessionId: sessionId } });
    await prisma.pickingSession.deleteMany({ where: { id: sessionId } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId } });
    await prisma.orderLine.deleteMany({ where: { orderId } });
    await prisma.customerOrder.deleteMany({ where: { id: orderId } });
    await prisma.customer.deleteMany({ where: { id: customerId } });
    await prisma.user.deleteMany({ where: { id: adminId } });
  });

  const w = { from: new Date(`${DAY}T00:00:00+02:00`), to: new Date(`${DAY}T23:59:59+02:00`), label: DAY };

  it("reads accepted value and every rejected line with its recorded reason, priced or not", async () => {
    const { deliveriesIn } = await import("@/lib/director/analysis-queries");
    const { buildDeliveryOutcomes } = await import("@/lib/director/analysis");
    const d = (await deliveriesIn(w, true)).find((x) => x.orderId === orderId)!;
    expect(d).toMatchObject({ dispatchedUsd: 20, acceptedUsd: 15, rejectedUsd: 5, unpricedLines: 1 });
    expect(d.rejections).toEqual([
      { reason: "Over-ripe", quantity: 2, unit: "KG", valueUsd: 5, product: `${TAG} tomatoes` },
      { reason: null, quantity: 1, unit: "EA", valueUsd: null, product: `${TAG} cabbage` },
    ]);
    const o = buildDeliveryOutcomes([d]);
    expect(o.acceptedPct).toBe(75);
    expect(o.reasons.map((r) => r.reason)).toEqual(["Over-ripe", "No reason recorded"]);
  });

  it("carries per-product quantities in the period facts", async () => {
    const { windowFacts } = await import("@/lib/director/day-facts");
    const f = await windowFacts(w, true);
    const tom = f.picking.byProduct.find((p) => p.name === `${TAG} tomatoes`)!;
    expect(tom).toMatchObject({ requestedQty: 10, unavailableQty: 2, requestedValue: 25, unavailableValue: 5 });
  });

  it("counts a planned trip past its planned departure as late to leave (demo excluded unless asked)", async () => {
    const { tripStatusNow } = await import("@/lib/director/analysis-queries");
    const withDemo = await tripStatusNow(new Date(), true);
    const without = await tripStatusNow(new Date(), false);
    expect(withDemo.lateToLeave - without.lateToLeave).toBeGreaterThanOrEqual(1);
    expect(withDemo.planned - without.planned).toBeGreaterThanOrEqual(1);
    expect(withDemo.settlementDueHours).toBeGreaterThanOrEqual(0); // Settings default is 0: due on return
  });

  it("runs the reused Customer and Product intelligence queries for a period", async () => {
    const { customerRecency, productDeclines } = await import("@/lib/director/intelligence-queries");
    const rec = await customerRecency(DAY, DAY, true);
    expect(rec instanceof Map).toBe(true);
    const pd = await productDeclines(DAY, DAY, true);
    expect(pd.previousFrom).toBe("2025-08-12");
    expect(Array.isArray(pd.rows)).toBe(true);
  });
});
