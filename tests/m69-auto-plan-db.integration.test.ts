import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Milestone 69 -- ready-made trips on a real database: the board, one press creates the trip with its costs, a compared
 * order joins it, the drops are ordered, and hired/ours corrects the money.
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production).
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M69T${Date.now().toString(36).toUpperCase()}`;
const TOWN = `Town${TAG}`;
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

describe.skipIf(!RUN)("M69 ready-made trips", () => {
  const ids = { admin: "", sales: "", product: "", vehicle: "", driver: "", assistant: "", route: "", batch: "", customer: "", near: "", far: "" };
  const day = new Date(Date.now() + 26 * 3_600_000).toISOString().slice(0, 10); // tomorrow in Harare
  let n = 0;

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const user = (s: string, role: "ADMINISTRATOR" | "SALESPERSON") => prisma.user.create({ data: { name: `${TAG} ${s}`, email: `${TAG}-${s}@example.test`.toLowerCase(), passwordHash: "x", role }, select: { id: true } }).then((u) => u.id);
    ids.admin = await user("admin", "ADMINISTRATOR");
    ids.sales = await user("sales", "SALESPERSON");
    ids.product = (await prisma.product.create({ data: { sapItemCode: TAG, itemName: `${TAG} Apples`, unitOfMeasure: "KG" }, select: { id: true } })).id;
    ids.vehicle = (await prisma.vehicle.create({ data: { registrationNumber: TAG, createdById: ids.admin }, select: { id: true } })).id;
    ids.driver = (await prisma.personnel.create({ data: { name: `${TAG} D`, role: "DRIVER", createdById: ids.admin }, select: { id: true } })).id;
    ids.assistant = (await prisma.personnel.create({ data: { name: `${TAG} A`, role: "DRIVER_ASSISTANT", createdById: ids.admin }, select: { id: true } })).id;
    ids.route = (await prisma.tripRoute.create({ data: { name: TOWN, matchTerms: [TOWN.toLowerCase()], dieselLitres: "50", createdById: ids.admin, updatedById: ids.admin } as never, select: { id: true } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shop`, sapCustomerCode: TAG, currencyCode: "USD" }, select: { id: true } })).id;
    const place = async (label: string, km: string) => {
      const l = await prisma.customerLocation.create({ data: { customerId: ids.customer, label, addressLine1: "1 Road", city: TOWN }, select: { id: true } });
      await prisma.locationTripDefault.create({ data: { customerLocationId: l.id, distanceFromDepotKm: km, updatedById: ids.admin } });
      return l.id;
    };
    ids.far = await place("Far", "90");
    ids.near = await place("Near", "10");
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const orders = (await prisma.customerOrder.findMany({ where: { customerId: ids.customer }, select: { id: true } })).map((o) => o.id);
    const trips = (await prisma.trip.findMany({ where: { vehicleId: ids.vehicle }, select: { id: true } })).map((t) => t.id);
    await prisma.dispatchLine.deleteMany({ where: { dispatchRecord: { orderId: { in: orders } } } });
    await prisma.dispatchRecord.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.tripStop.deleteMany({ where: { tripId: { in: trips } } });
    await prisma.tripCashAdvance.deleteMany({ where: { tripId: { in: trips } } });
    await prisma.tripCostLine.deleteMany({ where: { tripId: { in: trips } } });
    await prisma.trip.deleteMany({ where: { id: { in: trips } } });
    await prisma.sapInvoice.findMany({ where: { importBatchId: ids.batch }, select: { id: true } }).then((l) => prisma.sapInvoiceLine.deleteMany({ where: { sapInvoiceId: { in: l.map((i) => i.id) } } }));
    await prisma.sapInvoice.deleteMany({ where: { importBatchId: ids.batch } });
    await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: ids.batch } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orders } } });
    await prisma.locationTripDefault.deleteMany({ where: { customerLocationId: { in: [ids.near, ids.far] } } });
    await prisma.customerLocation.deleteMany({ where: { customerId: ids.customer } });
    await prisma.customer.deleteMany({ where: { id: ids.customer } });
    await prisma.tripRoute.deleteMany({ where: { id: ids.route } });
    await prisma.auditEvent.deleteMany({ where: { actorId: { in: [ids.admin, ids.sales] } } });
    await prisma.vehicle.deleteMany({ where: { id: ids.vehicle } });
    await prisma.personnel.deleteMany({ where: { id: { in: [ids.driver, ids.assistant] } } });
    await prisma.product.deleteMany({ where: { id: ids.product } });
    await prisma.user.deleteMany({ where: { id: { in: [ids.admin, ids.sales] } } });
  });

  async function compared(customerLocationId: string, date: string | null = day) {
    const { prisma } = await import("@/lib/prisma");
    if (!ids.batch) ids.batch = (await prisma.sapInvoiceImportBatch.create({ data: { originalFileName: TAG, uploadedById: ids.admin, columnMapping: {}, totalRows: 0, importedInvoiceCount: 0, importedLineCount: 0, duplicateRowCount: 0, invalidRowCount: 0 }, select: { id: true } })).id;
    const o = await prisma.customerOrder.create({ data: { reference: `ORD-${TAG}-${++n}`, customerId: ids.customer, customerLocationId, createdById: ids.admin, source: "EMAIL", currency: "USD", status: "READY_TO_INVOICE", comparedAt: new Date(), sentToInvoicingAt: new Date(), requestedDeliveryDate: date ? new Date(date) : null, lines: { create: [{ lineNumber: 1, productId: ids.product, originalProductDescription: "Apples", requestedQuantity: "10", requestedUnitCode: "KG", customerUnitPrice: "2" }] } }, select: { id: true, lines: { select: { id: true } } } });
    await prisma.sapInvoice.create({ data: { importBatchId: ids.batch, sapDocNum: `${TAG}-${n}`, matchedCustomerId: ids.customer, currencyCode: "USD", invoiceDate: new Date(), rawSourceData: {}, lines: { create: [{ lineNumber: 1, quantityInvoiced: "10", unitOfMeasure: "KG", unitPrice: "2", lineTotal: "20", rawSourceData: {}, matchedOrderId: o.id, matchedOrderLineId: o.lines[0]!.id, matchStatus: "AUTO_MATCHED" }] } } });
    return o.id;
  }

  it("makes the run ready, creates it hired, orders the drops, and takes in the next compared order", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { loadDispatchBoard, autoRouteTrip, joinOpenTrip } = await import("@/lib/trips/auto-plan");
    const { planTrip } = await import("@/lib/trips/plan");
    const far = await compared(ids.far);
    const near = await compared(ids.near);
    const mine = async () => (await loadDispatchBoard()).runs.find((r) => r.routeIds.includes(ids.route));
    expect((await mine())).toMatchObject({ date: day, crew: null, openTrips: [], routeNames: [TOWN] });
    expect((await mine())!.orders.map((o) => o.orderId).sort()).toEqual([far, near].sort());

    const input = { vehicleId: ids.vehicle, driverId: ids.driver, assistantId: ids.assistant, orderIds: [far, near], plannedDepartureAt: `${day}T04:00:00.000Z`, truckIsHired: true, vehicleHire: { amount: "200", hiredFrom: "Owner" }, advances: [{ currency: "USD", amount: "100.50", purpose: "FUEL" as const, receivedById: ids.driver }] };
    // A salesperson may plan a trip but not record its money.
    expect(await planTrip(input, ids.sales)).toMatchObject({ ok: false, status: 403 });
    const r = await planTrip(input, ids.admin);
    if (!r.ok) throw new Error(r.message);
    await autoRouteTrip(r.tripId, ids.admin);
    const stops = () => prisma.tripStop.findMany({ where: { tripId: r.tripId }, orderBy: { sequence: "asc" }, select: { customerLocationId: true } }).then((s) => s.map((x) => x.customerLocationId));
    expect(await stops()).toEqual([ids.near, ids.far]);
    expect(await prisma.vehicle.findUnique({ where: { id: ids.vehicle }, select: { isHired: true, hiredFrom: true } })).toEqual({ isHired: true, hiredFrom: "Owner" });

    // A person's own order of the drops is kept from then on.
    const { applyTripStopOrder } = await import("@/lib/maps/trip-route");
    const rows = await prisma.tripStop.findMany({ where: { tripId: r.tripId }, orderBy: { sequence: "desc" }, select: { id: true } });
    await applyTripStopOrder(r.tripId, rows.map((s) => s.id), "Far shop closes early", ids.admin);
    const next = await compared(ids.near);
    expect(await joinOpenTrip(next, ids.sales)).toMatchObject({ tripId: r.tripId });
    expect(await stops()).toEqual([ids.far, ids.near]);
    expect(await prisma.dispatchRecord.count({ where: { tripId: r.tripId } })).toBe(3);
    // Another day, or no date: left for a person, who is offered nothing that does not go that day.
    expect(await joinOpenTrip(await compared(ids.near, "2027-06-01"), ids.sales)).toBeNull();
    const undated = await compared(ids.near, null);
    expect(await joinOpenTrip(undated, ids.sales)).toBeNull();
  });

  it("corrects the money when the truck is ours, and back, only while the cash is not in use", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { setTripOwnership } = await import("@/lib/trips/auto-plan");
    const { recordTripAdvances } = await import("@/lib/trips/service");
    const trip = await prisma.trip.findFirstOrThrow({ where: { vehicleId: ids.vehicle }, select: { id: true } });
    const hire = () => prisma.tripCostLine.findMany({ where: { tripId: trip.id, category: "VEHICLE_HIRE", voidedAt: null }, select: { amount: true } }).then((l) => l.map((x) => Number(x.amount)));
    const cash = () => prisma.tripCashAdvance.findMany({ where: { tripId: trip.id, voidedAt: null }, select: { purpose: true } }).then((l) => l.map((x) => x.purpose));
    expect(await setTripOwnership(trip.id, { hired: false }, ids.sales)).toMatchObject({ ok: false, status: 403 });
    // The driver's usual allowance comes back with our own truck.
    const usual = await prisma.tripCashDefault.findUnique({ where: { purpose: "DRIVER_ALLOWANCE" } });
    if (!usual) await prisma.tripCashDefault.create({ data: { purpose: "DRIVER_ALLOWANCE", amountUsd: "15", updatedById: ids.admin } });
    const ours = await setTripOwnership(trip.id, { hired: false }, ids.admin);
    if (!usual) await prisma.tripCashDefault.delete({ where: { purpose: "DRIVER_ALLOWANCE" } });
    expect(ours).toMatchObject({ ok: true, changes: expect.arrayContaining(["Hire taken off", expect.stringMatching(/^Driver allowance USD .* added$/)]) });
    expect(await cash()).toContain("DRIVER_ALLOWANCE");
    expect(await hire()).toEqual([]);
    expect((await prisma.vehicle.findUniqueOrThrow({ where: { id: ids.vehicle } })).isHired).toBe(false);

    expect(await setTripOwnership(trip.id, { hired: true, hireAmount: "250" }, ids.admin)).toMatchObject({ ok: true });
    expect(await hire()).toEqual([250]);
    expect(await cash()).toEqual(["FUEL"]);
    // The same answer twice changes nothing; another amount replaces the hire, never adds a second one.
    expect(await setTripOwnership(trip.id, { hired: true, hireAmount: "250" }, ids.admin)).toMatchObject({ ok: true, changes: [] });
    await setTripOwnership(trip.id, { hired: true, hireAmount: "220" }, ids.admin);
    expect(await hire()).toEqual([220]);

    // On the road with a driver's allowance in hand: refused, and nothing is changed.
    await setTripOwnership(trip.id, { hired: false }, ids.admin);
    if (!(await cash()).includes("DRIVER_ALLOWANCE")) await recordTripAdvances(trip.id, { lines: [{ currency: "USD", amount: "15", purpose: "DRIVER_ALLOWANCE", receivedById: ids.driver }] }, ids.admin);
    await prisma.trip.update({ where: { id: trip.id }, data: { status: "DEPARTED", departedAt: new Date() } });
    expect(await setTripOwnership(trip.id, { hired: true, hireAmount: "200" }, ids.admin)).toMatchObject({ ok: false, status: 409 });
    expect(await hire()).toEqual([]);
  });

  it("offers the same truck and crew next time", async () => {
    const { loadDispatchBoard } = await import("@/lib/trips/auto-plan");
    const runs = (await loadDispatchBoard()).runs.filter((r) => r.routeIds.includes(ids.route));
    expect(runs.length).toBe(2); // the undated order today, and the one for June
    expect(runs[0]!.crew).toMatchObject({ vehicleId: ids.vehicle, driverId: ids.driver, assistantId: ids.assistant });
  });
});
