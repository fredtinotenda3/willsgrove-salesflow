import { describe, it, expect, beforeAll, afterAll } from "vitest";

/**
 * Milestone 40 -- a trip on a hired truck. Plan trip with "Hired truck" records the hire once as a VEHICLE_HIRE cost
 * line (USD, actual); it is part of the trip cost on the trip page and in the trip contribution (TSP - TPP - trip cash
 * - vehicle hire), while other cost lines (vehicle running etc.) stay outside the contribution as before. A trip on our
 * own truck gets no hire line.
 *
 * Built through the real picking and planning code, on an invoiced order (SAP invoice line matched to the order line).
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 npm test (never against production). Self-contained demo rows, removed after.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M40T${Date.now().toString(36).toUpperCase()}`;

describe.skipIf(!RUN)("M40 hired truck: vehicle hire in the trip cost", () => {
  let adminId = "";
  let customerId = "";
  let driverId = "";
  let assistantId = "";
  const vehicleIds: string[] = [];
  const orderIds: string[] = [];
  const batchIds: string[] = [];
  const tripIds: string[] = [];

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    adminId = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    customerId = (await prisma.customer.create({ data: { sapCustomerCode: TAG, name: `${TAG} customer`, isDemo: true }, select: { id: true } })).id;
    driverId = (await prisma.personnel.create({ data: { name: `${TAG} driver`, role: "DRIVER", createdById: adminId, isDemo: true }, select: { id: true } })).id;
    assistantId = (await prisma.personnel.create({ data: { name: `${TAG} assistant`, role: "DRIVER_ASSISTANT", createdById: adminId, isDemo: true }, select: { id: true } })).id;
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const dispatches = await prisma.dispatchRecord.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } });
    const dIds = dispatches.map((d) => d.id);
    await prisma.dispatchLine.deleteMany({ where: { dispatchRecordId: { in: dIds } } });
    await prisma.dispatchRecord.deleteMany({ where: { id: { in: dIds } } });
    await prisma.tripCostLine.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.tripCashAdvance.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.tripStop.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.trip.deleteMany({ where: { id: { in: tripIds } } });
    await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoice: { importBatchId: { in: batchIds } } } });
    await prisma.sapInvoice.deleteMany({ where: { importBatchId: { in: batchIds } } });
    await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: { in: batchIds } } });
    const sessions = await prisma.pickingSession.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } });
    await prisma.pickingLine.deleteMany({ where: { pickingSessionId: { in: sessions.map((s) => s.id) } } });
    await prisma.pickingSession.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orderIds } } });
    await prisma.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
    await prisma.personnel.deleteMany({ where: { id: { in: [driverId, assistantId] } } });
    await prisma.customer.deleteMany({ where: { id: customerId } });
    await prisma.auditEvent.deleteMany({ where: { actorId: adminId } });
    await prisma.user.deleteMany({ where: { id: adminId } });
  });

  /** An invoiced order with one line: 10 EA at 15.00, cost 10.00 (sales 150, goods 100), picked and authorised. */
  async function invoicedOrder() {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    const { startPickingSession } = await import("@/lib/picking/start-picking");
    const { recordPickedLine } = await import("@/lib/picking/record-picked-line");
    const { completePickingSession } = await import("@/lib/picking/complete-picking");
    const { authorizePickingSession } = await import("@/lib/picking/authorize-picking");
    const order = await prisma.customerOrder.create({
      data: {
        reference: generateOrderReference(),
        customerId,
        createdById: adminId,
        source: "MANUAL",
        status: "RECEIVED",
        currency: "USD",
        orderDate: new Date("2026-12-21T06:00:00Z"),
        receivedAt: new Date("2026-12-21T06:05:00Z"),
        isDemo: true,
        lines: { create: [{ lineNumber: 1, originalProductDescription: `${TAG} cabbage`, requestedQuantity: "10.0000", requestedUnitCode: "EA", customerUnitPrice: "15.0000", unitCost: "10.0000", unitCostSource: "ENTERED", isDemo: true }] },
      },
      select: { id: true, lines: { select: { id: true } } },
    });
    orderIds.push(order.id);
    const lineId = order.lines[0].id;
    const started = await startPickingSession(order.id, adminId);
    if (!started.ok) throw new Error(started.message);
    await recordPickedLine(started.session.id, lineId, "10.0000", "0.0000", undefined, adminId);
    const completed = await completePickingSession(started.session.id, adminId);
    if (!completed.ok) throw new Error(completed.message);
    const authorized = await authorizePickingSession(started.session.id, adminId);
    if (!authorized.ok) throw new Error(authorized.message);
    await prisma.customerOrder.update({ where: { id: order.id }, data: { status: "READY_TO_INVOICE" } });

    const batch = await prisma.sapInvoiceImportBatch.create({ data: { originalFileName: `${TAG}.csv`, uploadedById: adminId, columnMapping: {}, totalRows: 1, importedInvoiceCount: 1, importedLineCount: 1, duplicateRowCount: 0, invalidRowCount: 0, isDemo: true }, select: { id: true } });
    batchIds.push(batch.id);
    await prisma.sapInvoice.create({
      data: {
        importBatchId: batch.id,
        sapDocNum: `${TAG}-${orderIds.length}`,
        customerSapCode: TAG,
        customerName: `${TAG} customer`,
        matchedCustomerId: customerId,
        matchedOrderId: order.id,
        invoiceDate: new Date(),
        currencyCode: "USD",
        total: "150.0000",
        rawSourceData: {},
        isDemo: true,
        lines: { create: [{ lineNumber: 1, sapItemCode: `${TAG}-ITEM`, sapItemDescription: `${TAG} cabbage`, quantityInvoiced: "10.0000", unitPrice: "15.0000", lineTotal: "150.0000", matchedOrderLineId: lineId, rawSourceData: {}, isDemo: true }] },
      },
    });
    return order.id;
  }

  async function vehicle(n: number) {
    const { prisma } = await import("@/lib/prisma");
    const v = await prisma.vehicle.create({ data: { registrationNumber: `${TAG}-${n}`, createdById: adminId, isDemo: true }, select: { id: true } });
    vehicleIds.push(v.id);
    return v.id;
  }

  it("a hired truck: the hire is one VEHICLE_HIRE cost line, in the trip cost and taken off the contribution", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { planTrip } = await import("@/lib/trips/plan");
    const orderId = await invoicedOrder();
    const result = await planTrip(
      {
        vehicleId: await vehicle(1),
        driverId,
        assistantId,
        orderIds: [orderId],
        advances: [{ currency: "USD", amount: "100.00", purpose: "FUEL", receivedById: driverId }],
        vehicleHire: { amount: "250.00", hiredFrom: "Moyo Transport", note: "paid by transfer" },
      },
      adminId
    );
    expect(result.ok, result.ok ? "" : result.message).toBe(true);
    if (!result.ok) return;
    tripIds.push(result.tripId);

    const lines = await prisma.tripCostLine.findMany({ where: { tripId: result.tripId }, select: { category: true, basis: true, currency: true, amount: true, description: true, voidedAt: true } });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ category: "VEHICLE_HIRE", basis: "ACTUAL", currency: "USD", description: "Hired from Moyo Transport -- paid by transfer", voidedAt: null });
    expect(Number(lines[0].amount)).toBe(250);
    expect(await prisma.auditEvent.count({ where: { entityId: result.tripId, action: "TRIP_COST_LINE_ADDED" } })).toBe(1);

    const { getTripDetail } = await import("@/lib/trips/queries");
    const detail = await getTripDetail(result.tripId);
    expect(detail?.cost.find((c) => c.currency === "USD")).toMatchObject({ total: "350.00", costLinesActual: "250.00" });

    const { loadContribution } = await import("@/lib/contribution/queries");
    const [trip] = (await loadContribution([result.tripId])).trips;
    expect(trip.tripCost).toBe("350.00");
    expect(trip.costBreakdown).toEqual([{ label: "Fuel", amount: "100.00" }, { label: "Vehicle hire", amount: "250.00" }]);
    // 150 sales - 100 goods - 100 fuel - 250 hire
    expect(trip.contribution).toBe("-300.00");

    // A vehicle-running cost line is still outside the contribution, as before this milestone.
    const { addTripCostLine } = await import("@/lib/trips/service");
    expect(await addTripCostLine(result.tripId, { basis: "ACTUAL", category: "VEHICLE_RUNNING", currency: "USD", amount: "40.00" }, adminId)).toEqual({ ok: true });
    const again = (await loadContribution([result.tripId])).trips[0];
    expect(again.tripCost).toBe("350.00");
    expect(again.contribution).toBe("-300.00");
  });

  it("M72: a hired truck with no trip cash still costs its hire, shown as provisional", async () => {
    const { planTrip } = await import("@/lib/trips/plan");
    const orderId = await invoicedOrder();
    const result = await planTrip({ vehicleId: await vehicle(3), driverId, assistantId, orderIds: [orderId], vehicleHire: { amount: "20.00", hiredFrom: "Moyo Transport" } }, adminId);
    expect(result.ok, result.ok ? "" : result.message).toBe(true);
    if (!result.ok) return;
    tripIds.push(result.tripId);
    const { loadContribution } = await import("@/lib/contribution/queries");
    const [trip] = (await loadContribution([result.tripId])).trips;
    // 150 sales - 100 goods - 20 hire
    expect(trip).toMatchObject({ status: "COMPLETE", tripCost: "20.00", contribution: "30.00", basis: "PROVISIONAL", hireOnly: true, settledWithoutSpend: false, costBreakdown: [{ label: "Vehicle hire", amount: "20.00" }] });
    const { getTripDetail } = await import("@/lib/trips/queries");
    expect((await getTripDetail(result.tripId))?.cost.find((c) => c.currency === "USD")).toMatchObject({ total: "20.00", provisional: true });
  });

  it("our own truck: no hire line and the trip cost is the cash only", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { planTrip } = await import("@/lib/trips/plan");
    const orderId = await invoicedOrder();
    const result = await planTrip({ vehicleId: await vehicle(2), driverId, assistantId, orderIds: [orderId], advances: [{ currency: "USD", amount: "100.00", purpose: "FUEL", receivedById: driverId }] }, adminId);
    expect(result.ok, result.ok ? "" : result.message).toBe(true);
    if (!result.ok) return;
    tripIds.push(result.tripId);
    expect(await prisma.tripCostLine.count({ where: { tripId: result.tripId } })).toBe(0);
    const { loadContribution } = await import("@/lib/contribution/queries");
    const [trip] = (await loadContribution([result.tripId])).trips;
    expect(trip.tripCost).toBe("100.00");
    expect(trip.contribution).toBe("-50.00");
  });
});
