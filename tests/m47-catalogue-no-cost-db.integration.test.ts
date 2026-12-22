import { describe, it, expect, beforeAll, afterAll } from "vitest";

/**
 * Milestone 47 -- the catalogue lists every role can open (products, catalogue health) carry no cost or margin,
 * even when the product has a recorded cost. OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M47T${Date.now().toString(36).toUpperCase()}`;

describe.skipIf(!RUN)("M47 catalogue lists carry no cost", () => {
  let adminId = "";
  let productId = "";

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    adminId = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    productId = (await prisma.product.create({ data: { sapItemCode: `${TAG}-P`, itemName: `${TAG} carrots` }, select: { id: true } })).id;
    await prisma.productCost.create({ data: { productId, currency: "USD", unitCost: "0.4321", unitOfMeasure: "KG", effectiveFrom: new Date("2026-01-01"), source: "MANUAL", enteredById: adminId } });
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    await prisma.productCost.deleteMany({ where: { productId } });
    await prisma.product.deleteMany({ where: { id: productId } });
    await prisma.user.deleteMany({ where: { id: adminId } });
  });

  it("product list rows have no cost, price or margin field", async () => {
    const { listProducts, parseProductListQuery } = await import("@/lib/product-queries");
    const parsed = parseProductListQuery(new URLSearchParams({ search: TAG }));
    if (!parsed.ok) throw new Error(parsed.message);
    const result = await listProducts(parsed.query);
    const json = JSON.stringify(result);
    expect(json).toContain(`${TAG}-P`);
    expect(json).not.toMatch(/"[^"]*(cost|margin|price)[^"]*":/i);
    expect(json).not.toContain("0.4321");
  });
});
