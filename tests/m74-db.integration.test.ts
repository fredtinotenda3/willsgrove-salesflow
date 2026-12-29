import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Milestone 74 on the database: the portal and the staff form find the same products, a portal result never carries a
 * SAP code, the total check says which line it can correct, and the Director's customers count unpriced lines apart.
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production).
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M74T${Date.now().toString(36).toUpperCase()}`;

describe.skipIf(!RUN)("M74 on the database", () => {
  const ids = { user: "", customer: "", active: "", inactive: "", order: "" };
  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    ids.user = (await prisma.user.create({ data: { name: TAG, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "SALES_MANAGER" } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shop` } })).id;
    ids.active = (await prisma.product.create({ data: { sapItemCode: `${TAG}A`, itemName: `Zqstrawberries ${TAG} 250G`, unitOfMeasure: "PNT", status: "ACTIVE" } })).id;
    ids.inactive = (await prisma.product.create({ data: { sapItemCode: `${TAG}B`, itemName: `Zqstrawberries ${TAG} Tray`, unitOfMeasure: "EA", status: "INACTIVE" } })).id;
    const line = (lineNumber: number, price: string | null) => ({ lineNumber, originalProductDescription: "berries", productId: ids.active, sapItemCodeSnapshot: `${TAG}A`, requestedQuantity: "4", requestedUnitCode: "PNT", customerUnitPrice: price });
    ids.order = (await prisma.customerOrder.create({ data: { reference: TAG, customerId: ids.customer, createdById: ids.user, source: "EMAIL", status: "RECEIVED", customerPoReference: TAG, receivedAt: new Date("2001-02-06T08:00:00Z"), createdAt: new Date("2001-02-06T08:00:00Z"), lines: { create: [line(1, "2.50"), line(2, null)] } } })).id;
  });
  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    await prisma.orderLine.deleteMany({ where: { orderId: ids.order } });
    await prisma.customerOrder.deleteMany({ where: { id: ids.order } });
    await prisma.product.deleteMany({ where: { id: { in: [ids.active, ids.inactive] } } });
    await prisma.customer.deleteMany({ where: { id: ids.customer } });
    await prisma.user.deleteMany({ where: { id: ids.user } });
  });

  it("the portal finds a plural name from the singular word, as the Products page does, without inactive products or codes", async () => {
    const { searchCatalogue } = await import("@/lib/portal/ordering");
    const { listProducts } = await import("@/lib/product-queries");
    const term = `zqstrawberry ${TAG}`;
    const principal = { sessionId: "s", accountId: "a", accountName: "A", email: "a@example.test", customerId: ids.customer, customerName: TAG, pricesVisible: false };
    const portal = await searchCatalogue(principal, term);
    const staff = await listProducts({ search: term, category: "", status: "ACTIVE", page: 1, pageSize: 20, view: "lookup" } as never);
    expect(portal.items.map((i) => i.id)).toEqual([ids.active]);
    expect(staff.products.map((p) => p.id)).toEqual([ids.active]);
    expect(JSON.stringify(portal)).not.toContain(`${TAG}A`);
    expect((await searchCatalogue(principal, `${TAG}A`)).items).toEqual([]);
  });
  it("the total check carries what a correction needs", async () => {
    const { invoicingPreview } = await import("@/lib/invoice-first/send");
    const r = await invoicingPreview(ids.order);
    if (!r.ok) throw new Error(r.message);
    expect(r.preview.customerId).toBe(ids.customer);
    expect(r.preview.lines[0]).toMatchObject({ productId: ids.active, edit: "full", priceLocked: false, lineNumber: 1 });
    expect(r.preview.orderTotal).toBeNull();
  });
  it("ranks customers of the Harare day only", async () => {
    const { topCustomers } = await import("@/lib/director/graphs");
    expect(await topCustomers("2001-02-06", "2001-02-06")).toEqual([{ id: ids.customer, name: `${TAG} Shop`, orders: 1, value: 10, unpriced: 1 }]);
    expect(await topCustomers("2001-02-07", "2001-02-07")).toEqual([]);
  });
});
