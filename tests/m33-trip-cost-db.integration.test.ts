import { describe, it, expect, beforeAll, afterAll } from "vitest";

/**
 * Milestone 33 -- a trip settled with cash given and no spend recorded (TRP-20261217-F2A8583E) against a real
 * database: its trip cost is the cash given (provisional) on the trip page and in the trip result; a settlement
 * correction that records the spend makes it actual; and a new settlement that records nothing against the cash is
 * refused.
 *
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 npm test (never against production). Self-contained demo rows, removed after.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M33T${Date.now().toString(36).toUpperCase()}`;

describe.skipIf(!RUN)("M33 trip cost of a trip settled without itemised spend", () => {
  let adminId = "";
  let driverId = "";
  let assistantId = "";
  let vehicleId = "";
  const tripIds: string[] = [];

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    adminId = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    driverId = (await prisma.personnel.create({ data: { name: `${TAG} Nelson`, role: "DRIVER", createdById: adminId, isDemo: true }, select: { id: true } })).id;
    assistantId = (await prisma.personnel.create({ data: { name: `${TAG} Ngoni`, role: "DRIVER_ASSISTANT", createdById: adminId, isDemo: true }, select: { id: true } })).id;
    vehicleId = (await prisma.vehicle.create({ data: { registrationNumber: TAG, createdById: adminId, isDemo: true }, select: { id: true } })).id;
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const settlements = await prisma.tripSettlement.findMany({ where: { tripId: { in: tripIds } }, select: { id: true } });
    await prisma.tripSettlementLine.deleteMany({ where: { settlementId: { in: settlements.map((s) => s.id) } } });
    await prisma.tripCashReturn.deleteMany({ where: { settlementId: { in: settlements.map((s) => s.id) } } });
    await prisma.tripSettlement.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.tripCashAdvance.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.trip.deleteMany({ where: { id: { in: tripIds } } });
    await prisma.vehicle.deleteMany({ where: { id: vehicleId } });
    await prisma.personnel.deleteMany({ where: { id: { in: [driverId, assistantId] } } });
    await prisma.auditEvent.deleteMany({ where: { actorId: adminId } });
    await prisma.user.deleteMany({ where: { id: adminId } });
  });

  async function tripWithCash(status: "COMPLETED") {
    const { prisma } = await import("@/lib/prisma");
    const { recordTripAdvances } = await import("@/lib/trips/service");
    const trip = await prisma.trip.create({ data: { reference: `TRP-${TAG}-${tripIds.length}`, vehicleId, driverId, assistantId, createdById: adminId, isDemo: true, status: "PLANNED" }, select: { id: true } });
    tripIds.push(trip.id);
    const r = await recordTripAdvances(trip.id, { lines: [
      { currency: "USD", amount: "402.00", purpose: "FUEL", receivedById: driverId },
      { currency: "USD", amount: "15.00", purpose: "DRIVER_ALLOWANCE", receivedById: assistantId },
      { currency: "USD", amount: "15.00", purpose: "DRIVER_ALLOWANCE", receivedById: driverId },
    ] }, adminId);
    expect(r.ok).toBe(true);
    await prisma.trip.update({ where: { id: trip.id }, data: { status, departedAt: new Date("2026-12-17T06:00:00Z") } });
    return trip.id;
  }

  it("a trip already settled with nothing recorded now costs the cash given, provisionally, on the trip page and in the trip result", async () => {
    const { prisma } = await import("@/lib/prisma");
    const tripId = await tripWithCash("COMPLETED");
    // As it happened in production, before this milestone: a settlement with no lines and no return.
    await prisma.tripSettlement.create({ data: { tripId, settledById: adminId, isDemo: true } });
    await prisma.trip.update({ where: { id: tripId }, data: { status: "SETTLED" } });

    const { getTripDetail } = await import("@/lib/trips/queries");
    const detail = await getTripDetail(tripId);
    expect(detail?.cost.find((c) => c.currency === "USD")).toMatchObject({ total: "432.00", provisional: true, settledWithoutSpend: true, tripCash: { basis: "ADVANCE", amount: "432.00" } });

    const { loadContribution } = await import("@/lib/contribution/queries");
    const [trip] = (await loadContribution([tripId])).trips;
    expect(trip).toMatchObject({ tripCost: "432.00", basis: "PROVISIONAL", settledWithoutSpend: true });
    expect(trip.costBreakdown).toEqual([{ label: "Fuel", amount: "402.00" }, { label: "Driver allowance", amount: "30.00" }]);

    // Recording the actual spend (a settlement correction) makes it actual.
    const { addSettlementCorrection } = await import("@/lib/trips/service");
    expect(await addSettlementCorrection(tripId, { kind: "line", category: "FUEL", paymentMethod: "CASH", currency: "USD", amount: "402.00", reason: "Spend not recorded at settlement" }, adminId)).toEqual({ ok: true });
    const after = (await loadContribution([tripId])).trips[0];
    expect(after).toMatchObject({ tripCost: "402.00", basis: "SETTLED", settledWithoutSpend: false });
  });

  it("refuses a new settlement that records nothing against the cash given, and accepts one that does", async () => {
    const { settleTrip } = await import("@/lib/trips/service");
    const tripId = await tripWithCash("COMPLETED");
    const empty = await settleTrip(tripId, { lines: [], cashReturns: [], sameUserOverrideReason: "Settled in the M33 test" }, adminId);
    expect(empty).toMatchObject({ ok: false, status: 400 });
    if (!empty.ok) expect(empty.message).toContain("Cash was given in USD but no spend and no cash returned are entered for it.");
    const { prisma } = await import("@/lib/prisma");
    expect((await prisma.trip.findUnique({ where: { id: tripId } }))?.status).toBe("COMPLETED");
    const ok = await settleTrip(tripId, { lines: [{ category: "FUEL", paymentMethod: "CASH", currency: "USD", amount: "400.00" }, { category: "DRIVER_ALLOWANCE", paymentMethod: "CASH", currency: "USD", amount: "30.00" }], cashReturns: [{ currency: "USD", amount: "2.00" }], sameUserOverrideReason: "Settled in the M33 test" }, adminId);
    expect(ok).toEqual({ ok: true, settlementId: expect.any(String) });
    const { loadContribution } = await import("@/lib/contribution/queries");
    expect((await loadContribution([tripId])).trips[0]).toMatchObject({ tripCost: "430.00", basis: "SETTLED", settledWithoutSpend: false });
  });

  it("a trip whose crew brought every dollar back has no cost (nothing invented)", async () => {
    const { settleTrip } = await import("@/lib/trips/service");
    const tripId = await tripWithCash("COMPLETED");
    expect((await settleTrip(tripId, { lines: [], cashReturns: [{ currency: "USD", amount: "432.00" }], sameUserOverrideReason: "Settled in the M33 test" }, adminId)).ok).toBe(true);
    const { loadContribution } = await import("@/lib/contribution/queries");
    expect((await loadContribution([tripId])).trips[0]).toMatchObject({ tripCost: null, settledWithoutSpend: false });
  });
});
