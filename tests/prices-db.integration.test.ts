import { describe, it, expect, beforeAll, afterAll } from "vitest";

/**
 * Milestone 20 -- DB-backed checks of the Prices workspace
 * (lib/pricing/price-admin.ts) against a real database.
 *
 * OFF BY DEFAULT, like every other *-db.integration test here:
 *   RUN_DB_INTEGRATION_TESTS=1 npm test   (never set this in production)
 * Precondition: `npm run db:seed` (an administrator and an active product).
 * The test creates one demo price list with a unique code and removes its
 * entries and the list afterwards; audit events are append-only and stay.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";

describe.skipIf(!RUN)("Prices workspace", () => {
  let adminId = "";
  let productId = "";
  let listId = "";
  const code = `M20TEST-${Date.now()}`;

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const admin = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR", status: "ACTIVE" }, select: { id: true } });
    const product = await prisma.product.findFirst({ where: { status: "ACTIVE", isDemo: false }, select: { id: true } });
    if (!admin || !product) throw new Error("Run npm run db:seed first (needs an administrator and an active product).");
    adminId = admin.id;
    productId = product.id;
    const list = await prisma.priceList.create({ data: { code, name: "M20 test list", currencyCode: "USD", isDemo: true }, select: { id: true } });
    listId = list.id;
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    if (listId) {
      await prisma.priceListEntry.deleteMany({ where: { priceListId: listId } });
      await prisma.priceList.delete({ where: { id: listId } });
    }
  });

  it("adds, refuses a second open price, changes with history, fixes, ends and removes", async () => {
    const svc = await import("@/lib/pricing/price-admin");
    const { prisma } = await import("@/lib/prisma");

    const added = await svc.addSellingPrice({ priceListId: listId, productId, unitPrice: "1.50", validFrom: "2026-01-01" }, adminId);
    expect(added.ok).toBe(true);
    if (!added.ok) return;

    const second = await svc.addSellingPrice({ priceListId: listId, productId, unitPrice: "1.60", validFrom: "2026-02-01" }, adminId);
    expect(second.ok).toBe(false);

    const same = await svc.changeSellingPrice(added.id, { unitPrice: "1.5", mode: "fix" }, adminId);
    expect(same.ok).toBe(false);

    const changed = await svc.changeSellingPrice(added.id, { unitPrice: "1.75", mode: "change", from: "2026-03-01" }, adminId);
    expect(changed.ok).toBe(true);
    const rows = await prisma.priceListEntry.findMany({ where: { priceListId: listId }, orderBy: { validFrom: "asc" } });
    expect(rows).toHaveLength(2);
    expect(rows[0].validTo?.toISOString().slice(0, 10)).toBe("2026-02-28");
    expect(rows[1].unitPrice.toString()).toBe("1.75");
    expect(rows[1].validTo).toBeNull();

    if (!changed.ok) return;
    const fixed = await svc.changeSellingPrice(changed.id, { unitPrice: "1.80", mode: "fix" }, adminId);
    expect(fixed.ok).toBe(true);

    const ended = await svc.endSellingPrice(changed.id, "2026-06-30", adminId);
    expect(ended.ok).toBe(true);

    const noReason = await svc.deleteSellingPrice(changed.id, "x", adminId);
    expect(noReason.ok).toBe(false);
    const removed = await svc.deleteSellingPrice(changed.id, "entered by mistake", adminId);
    expect(removed.ok).toBe(true);
    expect(await prisma.priceListEntry.count({ where: { priceListId: listId } })).toBe(1);

    const audits = await prisma.auditEvent.findMany({ where: { actorId: adminId, action: { in: ["PRICE_LIST_ENTRY_ADDED", "PRICE_LIST_ENTRY_PRICE_CHANGED", "PRICE_LIST_ENTRY_PRICE_UPDATED", "PRICE_LIST_ENTRY_ENDED", "PRICE_LIST_ENTRY_DELETED"] }, createdAt: { gte: new Date(Date.now() - 120_000) } }, select: { action: true } });
    expect(new Set(audits.map((a) => a.action)).size).toBeGreaterThanOrEqual(5);
  });

  it("a buying cost is appended, never overwritten, and needs the product's unit", async () => {
    const svc = await import("@/lib/pricing/price-admin");
    const { prisma } = await import("@/lib/prisma");
    const product = await prisma.product.findUnique({ where: { id: productId }, select: { unitOfMeasure: true } });
    const r1 = await svc.addBuyingCost({ productId, unitCost: "0.90", effectiveFrom: "2026-01-01" }, adminId);
    if (!product?.unitOfMeasure?.trim()) {
      expect(r1.ok).toBe(false);
      return;
    }
    expect(r1.ok).toBe(true);
    const r2 = await svc.addBuyingCost({ productId, unitCost: "0.95", effectiveFrom: "2026-02-01" }, adminId);
    expect(r2.ok).toBe(true);
    const history = await svc.getCostHistory(productId);
    expect(history.length).toBeGreaterThanOrEqual(2);
    // clean up the two rows this test added (costs are append-only in the app; direct delete is test-only)
    await prisma.productCost.deleteMany({ where: { id: { in: [r1.ok ? r1.id : "", r2.ok ? r2.id : ""] } } });
  });
});
