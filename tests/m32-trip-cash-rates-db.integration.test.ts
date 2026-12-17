import { describe, it, expect, beforeAll, afterAll } from "vitest";

/**
 * Milestone 32 -- standard trip cash rates against a real database: drafts,
 * administrator-only approval, the predecessor closed the day before, overlap
 * refusal (also under concurrent approvals), and advance lines whose standard
 * the server works out and checks.
 *
 * OFF BY DEFAULT, like every other *-db.integration test here:
 *   RUN_DB_INTEGRATION_TESTS=1 npm test   (never against production)
 * Self-contained and isolated: every rate is on a route made for this run
 * (approvals are per cost type AND route, so real rates are never touched),
 * the crew, vehicle and trip are demo rows, and everything is removed after.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M32T${Date.now().toString(36).toUpperCase()}`;

type Actor = { id: string; name: string; email: string; role: "SALESPERSON" | "SALES_MANAGER" | "ADMINISTRATOR"; status: "ACTIVE"; mustChangePassword: boolean };

describe.skipIf(!RUN)("M32 trip cash rates against the database", () => {
  let admin: Actor;
  let manager: Actor;
  let routeId = "";
  let otherRouteId = "";
  let tripId = "";
  let driverId = "";
  let assistantId = "";
  const users: string[] = [];
  const personnel: string[] = [];
  let vehicleId = "";

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const mk = async (role: Actor["role"], key: string): Promise<Actor> => {
      const u = await prisma.user.create({ data: { name: `${TAG} ${key}`, email: `${TAG.toLowerCase()}-${key}@example.test`, passwordHash: "x", role }, select: { id: true, name: true, email: true } });
      users.push(u.id);
      return { ...u, role, status: "ACTIVE", mustChangePassword: false };
    };
    admin = await mk("ADMINISTRATOR", "admin");
    manager = await mk("SALES_MANAGER", "manager");
    const driver = await prisma.personnel.create({ data: { name: `${TAG} driver`, role: "DRIVER", createdById: admin.id, isDemo: true }, select: { id: true } });
    const assistant = await prisma.personnel.create({ data: { name: `${TAG} assistant`, role: "DRIVER_ASSISTANT", createdById: admin.id, isDemo: true }, select: { id: true } });
    personnel.push(driver.id, assistant.id);
    driverId = driver.id;
    assistantId = assistant.id;
    vehicleId = (await prisma.vehicle.create({ data: { registrationNumber: TAG, createdById: admin.id, isDemo: true }, select: { id: true } })).id;
    tripId = (await prisma.trip.create({ data: { reference: `TRP-${TAG}`, vehicleId, driverId, assistantId, createdById: admin.id, isDemo: true }, select: { id: true } })).id;
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    await prisma.tripCashAdvance.deleteMany({ where: { tripId } });
    await prisma.trip.deleteMany({ where: { id: tripId } });
    await prisma.tripCashRate.deleteMany({ where: { routeId: { in: [routeId, otherRouteId].filter(Boolean) } } });
    await prisma.tripRoute.deleteMany({ where: { id: { in: [routeId, otherRouteId].filter(Boolean) } } });
    await prisma.vehicle.deleteMany({ where: { id: vehicleId } });
    await prisma.personnel.deleteMany({ where: { id: { in: personnel } } });
    await prisma.auditEvent.deleteMany({ where: { actorId: { in: users } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
  });

  it("adds routes, refusing a second route with the same name in another case", async () => {
    const { saveRoute } = await import("@/lib/trips/rates");
    const a = await saveRoute(null, { name: `${TAG} Road`, matchTerms: "zylotown, Zylo Town" }, manager);
    expect(a.ok).toBe(true);
    if (a.ok) routeId = a.id;
    const b = await saveRoute(null, { name: `${TAG} Other`, matchTerms: "" }, manager);
    if (b.ok) otherRouteId = b.id;
    const dup = await saveRoute(null, { name: `${TAG} road`.toLowerCase(), matchTerms: "" }, manager);
    expect(dup).toMatchObject({ ok: false, status: 409 });
    const { prisma } = await import("@/lib/prisma");
    expect((await prisma.tripRoute.findUnique({ where: { id: routeId } }))?.matchTerms).toEqual([`${TAG} road`.toLowerCase(), "zylotown", "zylo town"]);
  });

  it("a manager proposes a draft; only an administrator approves it", async () => {
    const { createRate, approveRate, updateRate } = await import("@/lib/trips/rates");
    const { prisma } = await import("@/lib/prisma");
    const created = await createRate({ kind: "TOLLS", routeId, amountUsd: "18", validFrom: "2020-01-01", validTo: null, note: null, evidence: "test" }, manager);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect((await prisma.tripCashRate.findUnique({ where: { id: created.id } }))?.status).toBe("DRAFT");
    expect(await updateRate(created.id, { kind: "TOLLS", routeId, amountUsd: "20", validFrom: "2020-01-01", validTo: null, note: null, evidence: "test" }, manager)).toEqual({ ok: true });
    expect(await approveRate(created.id, manager)).toMatchObject({ ok: false, status: 403 });
    expect(await approveRate(created.id, admin)).toEqual({ ok: true, closedRateId: null });
    const after = await prisma.tripCashRate.findUnique({ where: { id: created.id } });
    expect(after).toMatchObject({ status: "APPROVED", approvedById: admin.id });
    expect(after?.amountUsd.toFixed(2)).toBe("20.00");
    expect(await updateRate(created.id, { kind: "TOLLS", routeId, amountUsd: "99", validFrom: "2020-01-01", validTo: null, note: null, evidence: null }, admin)).toMatchObject({ ok: false, status: 409 });
    const audit = await prisma.auditEvent.findMany({ where: { entityId: created.id }, orderBy: { createdAt: "asc" }, select: { action: true } });
    expect(audit.map((a) => a.action)).toEqual(["TRIP_CASH_RATE_CREATED", "TRIP_CASH_RATE_UPDATED", "TRIP_CASH_RATE_APPROVED"]);
  });

  it("approving a later rate closes the earlier one the day before; overlaps are refused", async () => {
    const { createRate, approveRate } = await import("@/lib/trips/rates");
    const { prisma } = await import("@/lib/prisma");
    const later = await createRate({ kind: "TOLLS", routeId, amountUsd: "25", validFrom: "2021-03-01", validTo: null, note: null, evidence: null }, manager);
    if (!later.ok) throw new Error("create failed");
    const r = await approveRate(later.id, admin);
    expect(r.ok).toBe(true);
    const old = await prisma.tripCashRate.findFirst({ where: { routeId, kind: "TOLLS", amountUsd: 20 } });
    expect(old?.validTo?.toISOString().slice(0, 10)).toBe("2021-02-28");
    if (r.ok) expect(r.closedRateId).toBe(old?.id);

    const inside = await createRate({ kind: "TOLLS", routeId, amountUsd: "30", validFrom: "2020-06-01", validTo: "2020-06-30", note: null, evidence: null }, manager);
    if (!inside.ok) throw new Error("create failed");
    const refused = await approveRate(inside.id, admin);
    expect(refused).toMatchObject({ ok: false, status: 409 });
    expect((await prisma.tripCashRate.findUnique({ where: { id: inside.id } }))?.status).toBe("DRAFT");
  });

  it("an approval waits for one in progress and then sees it: overlapping rates cannot both be approved", async () => {
    const { createRate, approveRate } = await import("@/lib/trips/rates");
    const { prisma } = await import("@/lib/prisma");
    const a = await createRate({ kind: "TEAM_MEALS", routeId: otherRouteId, amountUsd: "30", validFrom: "2020-01-01", validTo: null, note: null, evidence: null }, manager);
    const b = await createRate({ kind: "TEAM_MEALS", routeId: otherRouteId, amountUsd: "31", validFrom: "2020-01-01", validTo: null, note: null, evidence: null }, manager);
    if (!a.ok || !b.ok) throw new Error("create failed");
    // An approval of A is in progress: it holds the approval lock and has not committed yet.
    let locked!: () => void;
    const hasLock = new Promise<void>((r) => (locked = r));
    const inProgress = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(832001)`;
      await tx.tripCashRate.update({ where: { id: a.id }, data: { status: "APPROVED", approvedById: admin.id, approvedAt: new Date() } });
      locked();
      await tx.$executeRaw`SELECT pg_sleep(0.4)`;
    }, { timeout: 10_000 });
    await hasLock;
    const started = Date.now();
    const second = await approveRate(b.id, admin);
    await inProgress;
    expect(Date.now() - started).toBeGreaterThanOrEqual(300); // it waited for the lock
    expect(second).toMatchObject({ ok: false, status: 409 }); // and then saw A approved
    expect(await prisma.tripCashRate.count({ where: { routeId: otherRouteId, kind: "TEAM_MEALS", status: "APPROVED" } })).toBe(1);
  });

  it("an advance line filled from a standard keeps the server's standard beside the amount given", async () => {
    const { recordTripAdvances } = await import("@/lib/trips/service");
    const { prisma } = await import("@/lib/prisma");
    const current = await prisma.tripCashRate.findFirst({ where: { routeId, kind: "TOLLS", status: "APPROVED", validTo: null } });
    const result = await recordTripAdvances(tripId, { lines: [{ currency: "USD", amount: "40", purpose: "TOLLS", receivedById: driverId, standardRateId: current!.id, standardQuantity: "1", varianceReason: "Two tollgates this time" }] }, admin.id);
    expect(result.ok).toBe(true);
    const line = await prisma.tripCashAdvance.findFirst({ where: { tripId }, orderBy: { createdAt: "desc" } });
    expect(line?.amount.toFixed(2)).toBe("40.00");
    expect(line?.standardRateId).toBe(current!.id);
    expect(line?.standardAmount?.toFixed(2)).toBe("25.00");
    expect(line?.standardQuantity?.toFixed(0)).toBe("1");
    expect(line?.varianceReason).toBe("Two tollgates this time");
  });

  it("works accommodation out per night, on the server", async () => {
    const { createRate, approveRate } = await import("@/lib/trips/rates");
    const { recordTripAdvances } = await import("@/lib/trips/service");
    const { prisma } = await import("@/lib/prisma");
    const acc = await createRate({ kind: "ACCOMMODATION", routeId, amountUsd: "60.50", validFrom: "2020-01-01", validTo: null, note: null, evidence: null }, manager);
    if (!acc.ok) throw new Error("create failed");
    await approveRate(acc.id, admin);
    const r = await recordTripAdvances(tripId, { lines: [{ currency: "USD", amount: "121", purpose: "ACCOMMODATION", receivedById: assistantId, standardRateId: acc.id, standardQuantity: "2" }] }, admin.id);
    expect(r.ok).toBe(true);
    const line = await prisma.tripCashAdvance.findFirst({ where: { tripId, standardRateId: acc.id } });
    expect(line?.standardAmount?.toFixed(2)).toBe("121.00");
    expect(line?.varianceReason).toBeNull();
  });

  it("refuses a draft, out-of-date, retired or mismatched standard, and saves nothing", async () => {
    const { retireRate, approveRate } = await import("@/lib/trips/rates");
    const { recordTripAdvances } = await import("@/lib/trips/service");
    const { prisma } = await import("@/lib/prisma");
    const before = await prisma.tripCashAdvance.count({ where: { tripId } });
    const line = (standardRateId: string, extra: Record<string, string> = {}) => ({ lines: [{ currency: "USD", amount: "10", purpose: "TOLLS" as const, receivedById: driverId, standardRateId, standardQuantity: "1", ...extra }] });

    const draft = await prisma.tripCashRate.findFirst({ where: { routeId, status: "DRAFT" } });
    expect(await recordTripAdvances(tripId, line(draft!.id), admin.id)).toMatchObject({ ok: false, status: 409 });

    const closed = await prisma.tripCashRate.findFirst({ where: { routeId, kind: "TOLLS", status: "APPROVED", validTo: { not: null } } });
    expect(await recordTripAdvances(tripId, line(closed!.id), admin.id)).toMatchObject({ ok: false, status: 409 });

    const current = await prisma.tripCashRate.findFirst({ where: { routeId, kind: "TOLLS", status: "APPROVED", validTo: null } });
    expect(await recordTripAdvances(tripId, { lines: [{ ...line(current!.id).lines[0], purpose: "MEALS" }] }, admin.id)).toMatchObject({ ok: false, status: 400 });
    expect(await recordTripAdvances(tripId, { lines: [{ ...line(current!.id).lines[0], currency: "ZWG" }] }, admin.id)).toMatchObject({ ok: false, status: 400 });
    expect(await recordTripAdvances(tripId, line(current!.id, { standardQuantity: "2" }), admin.id)).toMatchObject({ ok: false, status: 400 });
    expect(await recordTripAdvances(tripId, line("no-such-rate"), admin.id)).toMatchObject({ ok: false, status: 409 });

    expect(await retireRate(current!.id, "test retire", manager)).toMatchObject({ ok: false, status: 403 });
    expect(await retireRate(current!.id, "test retire", admin)).toEqual({ ok: true });
    expect(await recordTripAdvances(tripId, line(current!.id), admin.id)).toMatchObject({ ok: false, status: 409 });
    // The line filled before retirement keeps its standard.
    expect(await prisma.tripCashAdvance.count({ where: { tripId, standardRateId: current!.id } })).toBe(1);
    expect(await prisma.tripCashAdvance.count({ where: { tripId } })).toBe(before);
    expect(await approveRate(current!.id, admin)).toMatchObject({ ok: false, status: 409 });
  });

  it("the database itself refuses tolls without a route, reversed dates and half a standard", async () => {
    const { prisma } = await import("@/lib/prisma");
    await expect(prisma.tripCashRate.create({ data: { kind: "TOLLS", routeId: null, amountUsd: 5, validFrom: new Date("2020-01-01"), createdById: admin.id, updatedById: admin.id } })).rejects.toThrow();
    await expect(prisma.tripCashRate.create({ data: { kind: "TEAM_MEALS", routeId, amountUsd: 5, validFrom: new Date("2020-02-01"), validTo: new Date("2020-01-01"), createdById: admin.id, updatedById: admin.id } })).rejects.toThrow();
    await expect(prisma.tripCashRate.create({ data: { kind: "TEAM_MEALS", routeId, amountUsd: 0, validFrom: new Date("2020-02-01"), createdById: admin.id, updatedById: admin.id } })).rejects.toThrow();
    await expect(prisma.tripCashAdvance.create({ data: { tripId, currency: "USD", amount: 1, purpose: "TOLLS", issuedById: admin.id, receivedById: driverId, standardAmount: 1, isDemo: true } })).rejects.toThrow();
  });
});
