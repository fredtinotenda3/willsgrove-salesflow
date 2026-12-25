import { describe, it, expect, beforeAll, afterAll } from "vitest";

/**
 * Milestone 45 (redesign Stage 3) -- on the database:
 *   - global search finds orders, customers, products and trips by reference/name/code, skips demo records, and
 *     returns no money fields;
 *   - the Orders list carries when each order entered its current stage (latest status history into that status)
 *     and when its on-the-road dispatches left.
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 npm test (never against production). Rows are tagged and removed after.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M45T${Date.now().toString(36).toUpperCase()}`;

describe.skipIf(!RUN)("M45 Stage 3 on the database", () => {
  let adminId = "";
  const customerIds: string[] = [];
  const productIds: string[] = [];
  const orderIds: string[] = [];
  let tripId = "";
  let vehicleId = "";
  const personnelIds: string[] = [];
  let dispatchId = "";
  const entered = new Date("2026-12-20T08:00:00Z");
  const left = new Date("2026-12-21T06:00:00Z");

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    adminId = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    const real = await prisma.customer.create({ data: { sapCustomerCode: `${TAG}-R`, name: `${TAG} Real Grocer` }, select: { id: true } });
    const demo = await prisma.customer.create({ data: { sapCustomerCode: `${TAG}-D`, name: `${TAG} Demo Grocer`, isDemo: true }, select: { id: true } });
    customerIds.push(real.id, demo.id);
    productIds.push((await prisma.product.create({ data: { sapItemCode: `${TAG}-P1`, itemName: `${TAG} butternut` }, select: { id: true } })).id);
    productIds.push((await prisma.product.create({ data: { sapItemCode: `${TAG}-P2`, itemName: `${TAG} demo squash`, isDemo: true }, select: { id: true } })).id);

    const picking = await prisma.customerOrder.create({
      data: { reference: generateOrderReference(), customerPoReference: `${TAG}-PO1`, customerId: real.id, createdById: adminId, source: "MANUAL", status: "PICKING", currency: "USD", lines: { create: [{ lineNumber: 1, originalProductDescription: `${TAG} butternut`, requestedQuantity: "4", requestedUnitCode: "EA", customerUnitPrice: "2.00" }] } },
      select: { id: true },
    });
    orderIds.push(picking.id);
    await prisma.orderStatusHistory.createMany({
      data: [
        { orderId: picking.id, fromStatus: null, toStatus: "RECEIVED", changedById: adminId, createdAt: new Date("2026-12-19T08:00:00Z") },
        { orderId: picking.id, fromStatus: "RECEIVED", toStatus: "PICKING", changedById: adminId, createdAt: entered },
        // A later timeline note (an edit) must not reset the time in stage.
        { orderId: picking.id, fromStatus: "PICKING", toStatus: "PICKING", changedById: adminId, notes: "Line 1 corrected", createdAt: new Date("2026-12-21T12:00:00Z") },
      ],
    });

    const onRoad = await prisma.customerOrder.create({
      data: { reference: generateOrderReference(), customerId: real.id, createdById: adminId, source: "MANUAL", status: "READY_TO_INVOICE", currency: "USD", lines: { create: [{ lineNumber: 1, originalProductDescription: `${TAG} butternut`, requestedQuantity: "4", requestedUnitCode: "EA", customerUnitPrice: "2.00" }] } },
      select: { id: true },
    });
    orderIds.push(onRoad.id);
    dispatchId = (await prisma.dispatchRecord.create({ data: { orderId: onRoad.id, status: "DEPARTED", createdById: adminId, departedAt: left }, select: { id: true } })).id;

    const demoOrder = await prisma.customerOrder.create({
      data: { reference: generateOrderReference(), customerPoReference: `${TAG}-PO2`, customerId: demo.id, createdById: adminId, source: "MANUAL", status: "RECEIVED", currency: "USD", isDemo: true },
      select: { id: true },
    });
    orderIds.push(demoOrder.id);

    const driver = await prisma.personnel.create({ data: { name: `${TAG} driver`, role: "DRIVER", createdById: adminId }, select: { id: true } });
    const assistant = await prisma.personnel.create({ data: { name: `${TAG} assistant`, role: "DRIVER_ASSISTANT", createdById: adminId }, select: { id: true } });
    personnelIds.push(driver.id, assistant.id);
    vehicleId = (await prisma.vehicle.create({ data: { registrationNumber: `${TAG}-TRUCK`, createdById: adminId }, select: { id: true } })).id;
    tripId = (await prisma.trip.create({ data: { reference: `TRP-${TAG}`, vehicleId, driverId: driver.id, assistantId: assistant.id, createdById: adminId }, select: { id: true } })).id;
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    await prisma.trip.deleteMany({ where: { id: tripId } });
    await prisma.vehicle.deleteMany({ where: { id: vehicleId } });
    await prisma.personnel.deleteMany({ where: { id: { in: personnelIds } } });
    await prisma.dispatchRecord.deleteMany({ where: { id: dispatchId } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orderIds } } });
    await prisma.product.deleteMany({ where: { id: { in: productIds } } });
    await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
    await prisma.user.deleteMany({ where: { id: adminId } });
  });

  it("finds each kind by reference, name or code, without demo records or money", async () => {
    const { globalSearch } = await import("@/lib/search/global-search");
    const r = (await globalSearch(TAG.toLowerCase()))!;
    expect(r.hits.customer.map((h) => h.label)).toEqual([`${TAG} Real Grocer`]);
    expect(r.hits.product.map((h) => h.label)).toEqual([`${TAG}-P1`]);
    expect(r.hits.order.map((h) => h.id).sort()).toEqual([orderIds[0], orderIds[1]].sort());
    expect(r.hits.trip.map((h) => h.id)).toEqual([tripId]);
    expect(r.hits.trip[0]!.detail).toContain(`${TAG}-TRUCK`);
    expect(r.hits.order.find((h) => h.id === orderIds[0])!.detail).toContain(`PO ${TAG}-PO1`);
    expect(JSON.stringify(r)).not.toMatch(/2\.00|USD|price|cost|margin/i);

    const byPo = (await globalSearch(`${TAG}-PO2`))!;
    expect(byPo.hits.order).toEqual([]);
    const byTruck = (await globalSearch(`${TAG}-truck`))!;
    expect(byTruck.hits.trip.map((h) => h.id)).toEqual([tripId]);
    expect(await globalSearch("x")).toBeNull();
  });

  it("gives the Orders list each order's stage start", async () => {
    const { listOrders, parseOrderListQuery } = await import("@/lib/order-queries");
    const parsed = parseOrderListQuery(new URLSearchParams({ search: TAG, pageSize: "50", view: "" }));
    if (!parsed.ok) throw new Error(parsed.message);
    const { orders } = await listOrders(parsed.query);
    const picking = orders.find((o) => o.id === orderIds[0])!;
    expect(picking.statusSince).toBe(entered.toISOString());
    const onRoad = orders.find((o) => o.id === orderIds[1])!;
    expect(onRoad.statusSince).toBeNull();
    expect(onRoad.onRoadSince).toEqual([left.toISOString()]);

    const { orderStageAge, orderRowNextStep } = await import("@/lib/order-row-guide");
    const now = new Date("2026-12-22T08:00:00Z");
    expect(orderStageAge(picking, now)?.text).toBe("2d");
    expect(orderRowNextStep(picking)?.label).toBe("Compare with invoice");
    expect(orderStageAge(onRoad, now)?.text).toBe("26h");
  });
});
