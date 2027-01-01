import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Milestone 96 on the database: which deliveries and trips count, and that a trip costs here what it costs on Profitability. Synthetic data. OFF BY DEFAULT. */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M96T${Date.now().toString(36).toUpperCase()}`;

describe.skipIf(!RUN)("M96 trips and delivery on the database", () => {
  const ids = { user: "", customer: "", driver: "", assistant: "", own: "", hired: "" };
  const trips: string[] = [];
  const now = new Date("2026-07-01T08:00:00Z");
  const filters = (vehicleId: string | null) => ({ from: "2026-06-10", to: "2026-06-16", routeId: null, vehicleId });

  async function trip(vehicleId: string, x: { at: string; status?: "DEPARTED" | "SETTLED"; isDemo?: boolean; given?: string; spent?: [string, string | null][]; returned?: string; hire?: string }) {
    const { prisma } = await import("@/lib/prisma");
    const t = await prisma.trip.create({
      data: {
        reference: `TRP-${TAG}-${trips.length}`, vehicleId, driverId: ids.driver, assistantId: ids.assistant, createdById: ids.user, isDemo: x.isDemo ?? false, status: x.status ?? "SETTLED", departedAt: new Date(x.at), returnedAt: x.status === "DEPARTED" ? null : new Date(x.at),
        ...(x.given ? { cashAdvances: { create: [{ currency: "USD", amount: x.given, purpose: "FUEL", issuedById: ids.user, receivedById: ids.driver }] } } : {}),
        ...(x.hire ? { costLines: { create: [{ category: "VEHICLE_HIRE", basis: "ACTUAL", currency: "USD", amount: x.hire, enteredById: ids.user }] } } : {}),
      },
      select: { id: true },
    });
    trips.push(t.id);
    if (x.status !== "DEPARTED") await prisma.tripSettlement.create({ data: { tripId: t.id, settledById: ids.user, lines: { create: (x.spent ?? []).map(([amount, receiptReference]) => ({ category: "FUEL", currency: "USD", amount, receiptReference, enteredById: ids.user })) }, ...(x.returned ? { cashReturns: { create: [{ currency: "USD", amount: x.returned }] } } : {}) } });
    return t.id;
  }
  async function order(tripId: string | null, x: { at: string; recorded?: string; rejected?: string; asked?: string; isDemo?: boolean }) {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    const o = await prisma.customerOrder.create({
      data: { reference: generateOrderReference(), customerId: ids.customer, createdById: ids.user, source: "MANUAL", status: "READY_TO_INVOICE", currency: "USD", isDemo: x.isDemo ?? false, requestedDeliveryDate: x.asked ? new Date(`${x.asked}T00:00:00Z`) : null, lines: { create: [{ lineNumber: 1, originalProductDescription: "Kale", requestedQuantity: "10", requestedUnitCode: "KG", customerUnitPrice: "3.00", unitCost: "1.00", unitCostSource: "ENTERED" }] } },
      select: { id: true, lines: { select: { id: true } } },
    });
    const d = await prisma.dispatchRecord.create({ data: { orderId: o.id, tripId, status: x.recorded ? "DELIVERED" : "DEPARTED", createdById: ids.user, departedAt: new Date(x.at), lines: { create: [{ orderLineId: o.lines[0]!.id, dispatchedQuantity: "10" }] } }, select: { id: true, lines: { select: { id: true } } } });
    if (x.recorded) await prisma.deliveryRecord.create({ data: { dispatchRecordId: d.id, outcome: x.rejected ? "PARTIALLY_REJECTED" : "ACCEPTED_IN_FULL", recordedById: ids.user, recordedAt: new Date(x.recorded), lines: { create: [{ dispatchLineId: d.lines[0]!.id, acceptedQuantity: String(10 - Number(x.rejected ?? 0)), rejectedQuantity: x.rejected ?? "0" }] } } });
  }

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    ids.user = (await prisma.user.create({ data: { name: TAG, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shops`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" }, select: { id: true } })).id;
    ids.driver = (await prisma.personnel.create({ data: { name: `${TAG} D`, role: "DRIVER", createdById: ids.user }, select: { id: true } })).id;
    ids.assistant = (await prisma.personnel.create({ data: { name: `${TAG} A`, role: "DRIVER_ASSISTANT", createdById: ids.user }, select: { id: true } })).id;
    ids.own = (await prisma.vehicle.create({ data: { registrationNumber: `${TAG}O`, createdById: ids.user, isHired: false }, select: { id: true } })).id;
    ids.hired = (await prisma.vehicle.create({ data: { registrationNumber: `${TAG}H`, createdById: ids.user }, select: { id: true } })).id;
    // 22:30 UTC on 9 June is already 10 June in Harare; 22:30 UTC on 16 June is 17 June.
    const a = await trip(ids.own, { at: "2026-06-09T22:30:00Z", given: "20", spent: [["8", "R1"], ["5", null]], returned: "3" });
    await order(a, { at: "2026-06-09T22:30:00Z", recorded: "2026-06-10T10:00:00Z", asked: "2026-06-10" });
    await order(a, { at: "2026-06-09T22:30:00Z", recorded: "2026-06-12T10:00:00Z", asked: "2026-06-11", rejected: "4" });
    const b = await trip(ids.hired, { at: "2026-06-12T06:00:00Z", status: "DEPARTED", hire: "15" });
    await order(b, { at: "2026-06-12T06:00:00Z" });
    const c = await trip(ids.own, { at: "2026-06-16T22:30:00Z", given: "500" });
    await order(c, { at: "2026-06-16T22:30:00Z", recorded: "2026-06-17T10:00:00Z" });
    const demo = await trip(ids.own, { at: "2026-06-12T06:00:00Z", given: "500", isDemo: true });
    await order(demo, { at: "2026-06-12T06:00:00Z", isDemo: true });
  });
  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const o = { order: { customerId: ids.customer } };
    const t = { tripId: { in: trips } };
    await prisma.deliveryRecord.deleteMany({ where: { dispatchRecord: o } });
    await prisma.dispatchRecord.deleteMany({ where: o });
    await prisma.orderLine.deleteMany({ where: o });
    await prisma.customerOrder.deleteMany({ where: { customerId: ids.customer } });
    await prisma.tripSettlementLine.deleteMany({ where: { settlement: t } });
    await prisma.tripCashReturn.deleteMany({ where: { settlement: t } });
    for (const model of [prisma.tripSettlement, prisma.tripCashAdvance, prisma.tripCostLine] as { deleteMany: (a: { where: typeof t }) => Promise<unknown> }[]) await model.deleteMany({ where: t });
    await prisma.trip.deleteMany({ where: { id: { in: trips } } });
    await prisma.vehicle.deleteMany({ where: { id: { in: [ids.own, ids.hired] } } });
    await prisma.personnel.deleteMany({ where: { id: { in: [ids.driver, ids.assistant] } } });
    await prisma.customer.deleteMany({ where: { id: ids.customer } });
    await prisma.user.deleteMany({ where: { id: ids.user } });
  });

  it("counts real deliveries by the Harare day they left", async () => {
    const { getDeliveryReport } = await import("@/lib/trips/delivery-report");
    const r = await getDeliveryReport(filters(ids.own), now, true);
    expect(r.failed).toEqual([]);
    expect(r.deliveries).toMatchObject({ left: 2, delivered: 2, full: 1, part: 1, out: 0, dated: 2, onTime: 1, onTimePercent: 50, value: 60, rejected: 12 });
    expect(r.deliveries!.speeds.map((s) => s.deliveries)).toEqual([1, 0, 1, 0]);
    expect((await getDeliveryReport(filters(ids.hired), now, true)).deliveries).toMatchObject({ left: 1, delivered: 0, out: 1, overdue: 1, overdueValue: 30, overdueOldest: 19 });
  });
  it("costs a trip what the contribution costs it, and knows a hired truck by its hire", async () => {
    const { getDeliveryReport } = await import("@/lib/trips/delivery-report");
    const { loadContribution } = await import("@/lib/contribution/queries");
    const r = [await getDeliveryReport(filters(ids.own), now, true), await getDeliveryReport(filters(ids.hired), now, true)].flatMap((x) => x.trips!.rows);
    const contribution = new Map((await loadContribution(r.map((t) => t.tripId))).trips.map((t) => [t.tripId, Number(t.tripCost)]));
    expect(r.map((t) => [t.cost, t.hired, t.left])).toEqual([[13, false, "2026-06-10"], [15, true, "2026-06-12"]]);
    for (const t of r) expect(t.cost).toBe(contribution.get(t.tripId));
  });
  it("accounts for the cash of settled trips", async () => {
    const { getDeliveryReport } = await import("@/lib/trips/delivery-report");
    const r = await getDeliveryReport(filters(ids.own), now, true);
    expect(r.cash!.settled).toMatchObject({ trips: 1, given: 20, withReceipt: 8, withoutReceipt: 5, returned: 3, missing: 4, unlisted: 0 });
  });
  it("lets no trip cost out for somebody who may not see it, and reads only the parts asked for", async () => {
    const { getDeliveryReport } = await import("@/lib/trips/delivery-report");
    const r = await getDeliveryReport(filters(ids.own), now, false, ["trips"]);
    expect([r.trips!.costs, r.trips!.all.cost, r.trips!.all.costPerKm]).toEqual([null, null, null]);
    expect(r.trips!.rows.every((t) => t.cost === null)).toBe(true);
    expect([r.deliveries, r.cash, r.open, r.planned]).toEqual([null, null, null, null]);
  });
});
