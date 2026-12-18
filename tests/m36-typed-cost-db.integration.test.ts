import { describe, it, expect, beforeAll, afterAll } from "vitest";

/**
 * Milestone 36 -- a unit cost corrected on a new order line, with "Also save as the Buying cost" ticked, becomes the
 * product's Buying cost from today; it is saved only in the product's own unit, never twice, and every save is audited.
 *
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 npm test (never against production). Self-contained demo rows, removed after.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M36T${Date.now().toString(36).toUpperCase()}`;

describe.skipIf(!RUN)("M36 typed order cost saved to Buying costs", () => {
  let adminId = "";
  let perKgId = "";
  let boxId = "";

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    adminId = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    perKgId = (await prisma.product.create({ data: { sapItemCode: `${TAG}1`, itemName: "Test Apple Top Red Per Kg", unitOfMeasure: "KG", isDemo: true }, select: { id: true } })).id;
    boxId = (await prisma.product.create({ data: { sapItemCode: `${TAG}2`, itemName: "Test Apples Top Red Mk4 18Kg Box", unitOfMeasure: "BOX", isDemo: true }, select: { id: true } })).id;
    await prisma.productCost.create({ data: { productId: perKgId, currency: "USD", unitCost: "1.6100", unitOfMeasure: "KG", effectiveFrom: new Date("2026-01-01T00:00:00Z"), source: "MANUAL", enteredById: adminId } });
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    await prisma.productCost.deleteMany({ where: { productId: { in: [perKgId, boxId] } } });
    await prisma.auditEvent.deleteMany({ where: { actorId: adminId } });
    await prisma.product.deleteMany({ where: { id: { in: [perKgId, boxId] } } });
    await prisma.user.deleteMany({ where: { id: adminId } });
  });

  it("saves a corrected per-KG cost on a per-KG product, audited, and the cost in force becomes the corrected one", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { saveTypedCostsToBook } = await import("@/lib/costs/save-typed-cost");
    const { resolveProductCosts } = await import("@/lib/order-cost-resolution");
    const out = await saveTypedCostsToBook(
      [{ productId: perKgId, unitCost: "1.50", requestedUnitCode: "KG", saveCostToBook: true }],
      { orderReference: `ORD-${TAG}`, actorId: adminId }
    );
    expect(out).toEqual([expect.objectContaining({ lineNumber: 1, saved: true })]);
    const inForce = await resolveProductCosts(prisma, [perKgId], "USD", new Date());
    expect(Number(inForce.get(perKgId)?.unitCost)).toBe(1.5);
    expect(inForce.get(perKgId)?.unitOfMeasure).toBe("KG");
    const audit = await prisma.auditEvent.findFirst({ where: { actorId: adminId, action: "PRODUCT_COST_ADDED", entityId: perKgId } });
    expect(audit).not.toBeNull();
    const row = await prisma.productCost.findFirst({ where: { productId: perKgId }, orderBy: { enteredAt: "desc" }, select: { note: true } });
    expect(row?.note).toContain(`ORD-${TAG}, line 1`);
  });

  it("does not save the same cost again, a per-KG cost on a box product, an unticked line, or a second figure for one product", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { saveTypedCostsToBook } = await import("@/lib/costs/save-typed-cost");
    const before = await prisma.productCost.count({ where: { productId: { in: [perKgId, boxId] } } });
    const out = await saveTypedCostsToBook(
      [
        { productId: perKgId, unitCost: "1.5000", requestedUnitCode: "KG", saveCostToBook: true },
        { productId: boxId, unitCost: "1.50", requestedUnitCode: "KG", saveCostToBook: true },
        { productId: boxId, unitCost: "25.93", requestedUnitCode: "BOX", saveCostToBook: false },
        { productId: boxId, unitCost: "abc", requestedUnitCode: "BOX", saveCostToBook: true },
      ],
      { orderReference: `ORD-${TAG}`, actorId: adminId }
    );
    expect(out.map((u) => [u.lineNumber, u.saved])).toEqual([[1, false], [2, false], [4, false]]);
    expect(out[0].message).toContain("already the Buying cost");
    expect(out[1].message).toContain("bought per BOX, the line is per KG");
    expect(await prisma.productCost.count({ where: { productId: { in: [perKgId, boxId] } } })).toBe(before);

    const two = await saveTypedCostsToBook(
      [
        { productId: boxId, unitCost: "25.93", requestedUnitCode: "BOX", saveCostToBook: true },
        { productId: boxId, unitCost: "26.00", requestedUnitCode: "BOX", saveCostToBook: true },
      ],
      { orderReference: `ORD-${TAG}`, actorId: adminId }
    );
    expect(two.map((u) => u.saved)).toEqual([true, false]);
    expect(two[1].message).toContain("another line on this order already saved 25.93");
    expect(await prisma.productCost.count({ where: { productId: boxId } })).toBe(1);
  });
});
