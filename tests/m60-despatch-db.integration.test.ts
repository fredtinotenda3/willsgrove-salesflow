import { describe, it, expect, beforeAll, afterAll } from "vitest";

/**
 * Milestone 60 on the database: plan a trip with a loader and a diesel budget, then save its Despatch
 * Sheet. All data is synthetic and tagged. OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production).
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M60T${Date.now().toString(36).toUpperCase()}`;

describe.skipIf(!RUN)("M60 on the database", () => {
  const ids = { admin: "", customer: "", driver: "", assistant: "", vehicle: "", order: "", invoice: "", batch: "", trip: "", other: "", route: "" };

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    ids.admin = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shop`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" }, select: { id: true } })).id;
    ids.driver = (await prisma.personnel.create({ data: { name: `${TAG} driver`, role: "DRIVER", createdById: ids.admin }, select: { id: true } })).id;
    ids.assistant = (await prisma.personnel.create({ data: { name: `${TAG} assistant`, role: "DRIVER_ASSISTANT", createdById: ids.admin }, select: { id: true } })).id;
    ids.vehicle = (await prisma.vehicle.create({ data: { registrationNumber: `${TAG}-REG`, createdById: ids.admin }, select: { id: true } })).id;
    const now = new Date();
    const order = await prisma.customerOrder.create({
      data: {
        reference: generateOrderReference(), customerId: ids.customer, createdById: ids.admin, source: "MANUAL", status: "READY_TO_INVOICE", currency: "USD", sentToInvoicingAt: now, comparedAt: now,
        lines: { create: [{ lineNumber: 1, originalProductDescription: "Apples", requestedQuantity: "10", requestedUnitCode: "KG", customerUnitPrice: "2.00" }] },
      },
      select: { id: true, lines: { select: { id: true } } },
    });
    ids.order = order.id;
    ids.batch = (await prisma.sapInvoiceImportBatch.create({ data: { originalFileName: "t", uploadedById: ids.admin, columnMapping: {}, totalRows: 1, importedInvoiceCount: 1, importedLineCount: 1, duplicateRowCount: 0, invalidRowCount: 0 }, select: { id: true } })).id;
    ids.invoice = (await prisma.sapInvoice.create({
      data: {
        importBatchId: ids.batch, sapDocNum: `${TAG}-1`, matchedOrderId: order.id, rawSourceData: {},
        lines: { create: [{ lineNumber: 1, quantityInvoiced: "10", matchedOrderId: order.id, matchedOrderLineId: order.lines[0].id, matchStatus: "MANUALLY_MATCHED", rawSourceData: {} }] },
      },
      select: { id: true },
    })).id;
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const trips = [ids.trip, ids.other].filter(Boolean);
    await prisma.auditEvent.deleteMany({ where: { actorId: ids.admin } });
    await prisma.dispatchLine.deleteMany({ where: { dispatchRecord: { orderId: ids.order } } });
    await prisma.dispatchRecord.deleteMany({ where: { orderId: ids.order } });
    await prisma.tripStop.deleteMany({ where: { tripId: { in: trips } } });
    await prisma.trip.deleteMany({ where: { id: { in: trips } } });
    await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoiceId: ids.invoice } });
    await prisma.sapInvoice.delete({ where: { id: ids.invoice } });
    await prisma.sapInvoiceImportBatch.delete({ where: { id: ids.batch } });
    await prisma.orderLine.deleteMany({ where: { orderId: ids.order } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: ids.order } });
    await prisma.customerOrder.delete({ where: { id: ids.order } });
    if (ids.route) await prisma.tripRoute.delete({ where: { id: ids.route } });
    await prisma.vehicle.delete({ where: { id: ids.vehicle } });
    await prisma.personnel.deleteMany({ where: { id: { in: [ids.driver, ids.assistant] } } });
    await prisma.customer.delete({ where: { id: ids.customer } });
    await prisma.user.delete({ where: { id: ids.admin } });
  });

  const load = async (id = ids.trip) => (await (await import("@/lib/trips/despatch")).loadDespatchSheet(id))!;
  const save = async (id: string, patch: Partial<import("@/lib/trips/despatch-core").DespatchSheetInput>) => {
    const { saveDespatchSheet } = await import("@/lib/trips/despatch");
    const s = await load(id);
    return saveDespatchSheet(id, { version: s.version, loaderChecker: s.loaderChecker, plannedDieselLitres: s.plannedDieselLitres, rows: s.rows, ...patch }, ids.admin);
  };
  const extra = (invoiceNumber: string) => ({ invoiceNumber, customerName: "Walk-in", extra: true, returned: null, binsLoaded: 1, binsReturned: null });

  it("keeps the loader and diesel budget given on Plan trip and lists the invoice", async () => {
    const { planTrip } = await import("@/lib/trips/plan");
    const r = await planTrip({ vehicleId: ids.vehicle, driverId: ids.driver, assistantId: ids.assistant, orderIds: [ids.order], loaderChecker: "Alan", plannedDieselLitres: "200" }, ids.admin);
    expect(r.ok, r.ok ? "" : r.message).toBe(true);
    if (!r.ok) return;
    ids.trip = r.tripId;
    const s = await load();
    expect(s).toMatchObject({ loaderChecker: "Alan", plannedDieselLitres: "200.0", ordersWithoutInvoice: [] });
    expect(s.rows).toEqual([{ invoiceNumber: `${TAG}-1`, customerName: `${TAG} Shop`, extra: false, returned: null, binsLoaded: null, binsReturned: null }]);
  });

  it("saves marks and a hand-typed invoice, without creating a sale", async () => {
    const { prisma } = await import("@/lib/prisma");
    const invoices = await prisma.sapInvoice.count();
    const s = await load();
    const r = await save(ids.trip, { rows: [{ ...s.rows[0], returned: true, binsLoaded: 6, binsReturned: false }, extra(`${TAG}-X`)] });
    expect(r.ok, r.ok ? "" : r.message).toBe(true);
    expect((await load()).rows.map((x) => [x.invoiceNumber, x.extra, x.binsLoaded, x.returned, x.binsReturned])).toEqual([[`${TAG}-1`, false, 6, true, false], [`${TAG}-X`, true, 1, null, null]]);
    expect(await prisma.sapInvoice.count()).toBe(invoices);
    expect(await prisma.auditEvent.count({ where: { entityId: ids.trip, action: "TRIP_DESPATCH_SHEET_SAVED" } })).toBe(1);
  });

  it("refuses a stale page, a row that is not on the trip, and a removed row is deleted", async () => {
    const { saveDespatchSheet } = await import("@/lib/trips/despatch");
    const stale = await saveDespatchSheet(ids.trip, { version: "2000-01-01T00:00:00.000Z", loaderChecker: "", plannedDieselLitres: "", rows: [] }, ids.admin);
    expect(stale).toMatchObject({ ok: false, status: 409 });
    expect(await save(ids.trip, { rows: [{ ...extra("Z-1"), extra: false }] })).toMatchObject({ ok: false, status: 409 });
    const s = await load();
    expect((await save(ids.trip, { rows: [s.rows[0]] })).ok).toBe(true);
    expect((await load()).rows).toHaveLength(1);
  });

  it("will not let one hand-typed invoice ride two trips, or a SalesFlow invoice be typed by hand", async () => {
    const { prisma } = await import("@/lib/prisma");
    const s = await load();
    expect((await save(ids.trip, { rows: [...s.rows, extra(`${TAG}-X`)] })).ok).toBe(true);
    ids.other = (await prisma.trip.create({ data: { reference: `${TAG}-T2`, vehicleId: ids.vehicle, driverId: ids.driver, assistantId: ids.assistant, createdById: ids.admin }, select: { id: true } })).id;
    const twice = await save(ids.other, { rows: [extra(`${TAG}-X`)] });
    expect(twice).toMatchObject({ ok: false, status: 409 });
    expect(twice.ok ? "" : twice.message).toContain(s.reference);
    const known = await save(ids.other, { rows: [extra(`${TAG}-1`)] });
    expect(known.ok ? "" : known.message).toContain("Add invoice");
    await prisma.trip.update({ where: { id: ids.trip }, data: { status: "CANCELLED" } });
    expect((await save(ids.other, { rows: [extra(`${TAG}-X`)] })).ok).toBe(true);
    expect(await save(ids.trip, {})).toMatchObject({ ok: false, status: 409 });
  });

  it("stores, keeps and clears a route's diesel budget", async () => {
    const { saveRoute, listRoutes } = await import("@/lib/trips/rates");
    const actor = { id: ids.admin, role: "ADMINISTRATOR" } as Parameters<typeof saveRoute>[2];
    const made = await saveRoute(null, { name: `${TAG} Route`, matchTerms: "", dieselLitres: "240" }, actor);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    ids.route = made.id;
    const litres = async () => (await listRoutes()).find((r) => r.id === ids.route)?.dieselLitres;
    expect(await litres()).toBe("240.0");
    await saveRoute(ids.route, { name: `${TAG} Route`, matchTerms: "" }, actor);
    expect(await litres()).toBe("240.0");
    await saveRoute(ids.route, { name: `${TAG} Route`, matchTerms: "", dieselLitres: "" }, actor);
    expect(await litres()).toBeNull();
  });
});
