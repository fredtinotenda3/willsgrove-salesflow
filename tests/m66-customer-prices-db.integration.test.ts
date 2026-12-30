import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PortalPrincipal } from "@/lib/portal/session";

/**
 * Milestone 66 -- a price the customer writes is marked, blocks acceptance until staff settle it, and is saved so the
 * next order fetches it. OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production).
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
let poNo = 0; // M82: one order per customer PO
const TAG = `M66T${Date.now().toString(36).toUpperCase()}`;

describe.skipIf(!RUN)("M66 customer-written prices on the database", () => {
  const ids = { admin: "", sales: "", list: "", cust: "", other: "", listed: "", unlisted: "", boxed: "" };
  let P: PortalPrincipal;
  let O: PortalPrincipal;
  const sales = () => ({ id: ids.sales, role: "SALESPERSON" });

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const user = (s: string, role: "ADMINISTRATOR" | "SALESPERSON") => prisma.user.create({ data: { name: `${TAG} ${s}`, email: `${TAG}-${s}@example.test`.toLowerCase(), passwordHash: "x", role }, select: { id: true } }).then((u) => u.id);
    ids.admin = await user("admin", "ADMINISTRATOR");
    ids.sales = await user("sales", "SALESPERSON");
    const product = (code: string) => prisma.product.create({ data: { sapItemCode: `${TAG}${code}`, itemName: `${TAG} ${code} Per Kg`, unitOfMeasure: "KG" }, select: { id: true } }).then((p) => p.id);
    ids.listed = await product("LISTED");
    ids.unlisted = await product("UNLISTED");
    ids.boxed = await product("BOXED");
    ids.list = (await prisma.priceList.create({ data: { code: TAG, name: TAG, currencyCode: "USD", status: "ACTIVE", entries: { create: { productId: ids.listed, sapItemCodeSnapshot: `${TAG}LISTED`, unitPrice: "2.00", validFrom: new Date("2026-01-01T00:00:00Z"), source: "MANUAL" } } }, select: { id: true } })).id;
    const login = async (s: string): Promise<PortalPrincipal> => {
      const c = await prisma.customer.create({ data: { name: `${TAG} ${s}`, sapCustomerCode: `${TAG}-${s}`, currencyCode: "USD", priceListId: ids.list, accountManagerId: ids.sales }, select: { id: true, name: true } });
      const a = await prisma.portalAccount.create({ data: { customerId: c.id, email: `${TAG}-${s}@portal.example.test`.toLowerCase(), name: "Buyer", status: "ACTIVE", invitedById: ids.admin }, select: { id: true, email: true, name: true } });
      return { accountId: a.id, customerId: c.id, customerName: c.name, accountName: a.name, email: a.email, pricesVisible: true } as PortalPrincipal;
    };
    P = await login("A");
    O = await login("B");
    ids.cust = P.customerId;
    ids.other = O.customerId;
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const customers = [ids.cust, ids.other];
    const orders = (await prisma.customerOrder.findMany({ where: { customerId: { in: customers } }, select: { id: true } })).map((o) => o.id);
    const products = [ids.listed, ids.unlisted, ids.boxed];
    await prisma.portalDraft.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.notification.deleteMany({ where: { OR: orders.map((id) => ({ link: { startsWith: `/orders/${id}` } })) } });
    await prisma.auditEvent.deleteMany({ where: { OR: [{ entityId: { in: orders } }, { actorId: { in: [ids.admin, ids.sales] } }] } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orders } } });
    await prisma.customerProductPriceHistory.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.customerProductPrice.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.productAlias.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.portalAccount.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.customer.deleteMany({ where: { id: { in: customers } } });
    await prisma.priceListEntry.deleteMany({ where: { priceListId: ids.list } });
    await prisma.priceList.deleteMany({ where: { id: ids.list } });
    await prisma.product.deleteMany({ where: { id: { in: products } } });
    await prisma.user.deleteMany({ where: { id: { in: [ids.admin, ids.sales] } } });
  });

  async function order(p: PortalPrincipal, lines: { productId: string; customerPrice?: string; unit?: string }[]) {
    const { createDraft, harareToday, saveDraft, submitDraft } = await import("@/lib/portal/ordering");
    const d = await createDraft(p);
    if (!d.ok) throw new Error(d.message);
    const s = await saveDraft(p, d.id, { customerPoReference: `PO-${++poNo}`, requestedDeliveryDate: harareToday(), deliveryAddress: "Somewhere", lines: lines.map((l) => ({ productId: l.productId, quantity: "3", unit: l.unit ?? "KG", customerPrice: l.customerPrice ?? null })) });
    if (!s.ok) throw new Error(s.message);
    const r = await submitDraft(p, d.id);
    if (!r.ok) throw new Error(r.message);
    return r.orderId;
  }

  it("marks written prices, ignores our own, and blocks acceptance until each is settled", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { acceptPortalOrder, portalOrderForAcceptance } = await import("@/lib/portal/acceptance");
    const { confirmCustomerPrice } = await import("@/lib/portal/price-check");
    const { getOrder, searchCatalogue } = await import("@/lib/portal/ordering");
    const { resolveCustomerPriceListPrices } = await import("@/lib/order-price-resolution");

    // Written as 2.0 but our price is 2.00: nothing to confirm.
    const same = await order(P, [{ productId: ids.listed, customerPrice: "2.0" }]);
    expect((await portalOrderForAcceptance(same))!.toConfirm).toEqual([]);
    expect(await acceptPortalOrder(same, sales())).toMatchObject({ ok: true });

    const id = await order(P, [{ productId: ids.listed, customerPrice: "1.80" }, { productId: ids.unlisted, customerPrice: "5" }, { productId: ids.boxed, customerPrice: "9", unit: "BOX" }]);
    const [a, b, c] = (await portalOrderForAcceptance(id))!.toConfirm;
    expect(a).toMatchObject({ written: "1.8000", canSave: true });
    expect(Number(a!.ours)).toBe(2);
    expect(b).toMatchObject({ written: "5.0000", ours: null, canSave: true });
    expect(c).toMatchObject({ canSave: false, unit: "BOX", productUnit: "KG" });
    expect(await acceptPortalOrder(id, sales())).toMatchObject({ ok: false, status: 409, message: expect.stringMatching(/3 price/) });
    expect((await prisma.notification.findFirst({ where: { link: `/orders/${id}#customer-prices`, userId: ids.sales } }))!.message).toMatch(/3 price\(s\) written by the customer/);

    // Another price agreed, saved for this customer only.
    expect(await confirmCustomerPrice(id, a!.lineId, { price: "1.90", save: "CUSTOMER" }, sales())).toMatchObject({ ok: true });
    expect(await confirmCustomerPrice(id, a!.lineId, { price: "1.90", save: "CUSTOMER" }, sales())).toMatchObject({ ok: false, status: 409 });
    expect(await confirmCustomerPrice(id, b!.lineId, { price: "0", save: "CUSTOMER" }, sales())).toMatchObject({ ok: false, status: 400 });
    expect(await confirmCustomerPrice(id, b!.lineId, { price: "5", save: "CUSTOMER" }, sales())).toMatchObject({ ok: true });
    // A price per box is never saved as our price per kg.
    expect(await confirmCustomerPrice(id, c!.lineId, { price: "9", save: "CUSTOMER" }, sales())).toMatchObject({ ok: false, status: 400 });
    expect(await confirmCustomerPrice(id, c!.lineId, { price: "9", save: "ORDER" }, sales())).toMatchObject({ ok: true });
    expect(await acceptPortalOrder(id, sales())).toMatchObject({ ok: true });

    const lines = await prisma.orderLine.findMany({ where: { orderId: id }, orderBy: { lineNumber: "asc" } });
    expect(lines.map((l) => [l.customerWrittenPrice?.toString(), l.customerUnitPrice?.toString(), l.priceCheck])).toEqual([["1.8", "1.9", "CHANGED"], ["5", "5", "CONFIRMED"], ["9", "9", "CONFIRMED"]]);
    const mine = (await resolveCustomerPriceListPrices(prisma, ids.cust, [ids.listed, ids.unlisted, ids.boxed])).priceByProductId;
    expect([mine.get(ids.listed), mine.get(ids.unlisted), mine.get(ids.boxed)].map((v) => (v ? Number(v) : null))).toEqual([1.9, 5, null]);
    const others = (await resolveCustomerPriceListPrices(prisma, ids.other, [ids.listed, ids.unlisted])).priceByProductId;
    expect([others.get(ids.listed), others.get(ids.unlisted)].map((v) => (v ? Number(v) : null))).toEqual([2, null]);
    expect((await getOrder(P, id))!.lines.map((l) => l.written?.state)).toEqual(["CHANGED", "CONFIRMED", "CONFIRMED"]);

    // The next order fetches the agreed price by itself, with nothing to confirm.
    const next = await order(P, [{ productId: ids.unlisted }]);
    expect((await prisma.orderLine.findFirstOrThrow({ where: { orderId: next } })).customerUnitPrice?.toString()).toBe("5");
    expect((await portalOrderForAcceptance(next))!.toConfirm).toEqual([]);
    // What this customer ordered before is offered first.
    const found = (await searchCatalogue(O, TAG)).items;
    expect(found[0]!.id).toBe(ids.listed); // priced first for a customer with no history
    expect((await searchCatalogue(P, TAG)).items.every((i) => i.orderedBefore)).toBe(true);
  });

  it("only people who manage prices can change the price for everyone", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { confirmCustomerPrice, linesToConfirm } = await import("@/lib/portal/price-check");
    const { resolveCustomerPriceListPrices } = await import("@/lib/order-price-resolution");
    const id = await order(O, [{ productId: ids.listed, customerPrice: "2.20" }, { productId: ids.boxed, customerPrice: "4" }]);
    const [a, b] = await linesToConfirm(id);
    expect(await confirmCustomerPrice(id, a!.lineId, { price: "2.20", save: "EVERYONE" }, sales())).toMatchObject({ ok: false, status: 403 });
    expect(await confirmCustomerPrice(id, a!.lineId, { price: "2.20", save: "EVERYONE" }, { id: ids.admin })).toMatchObject({ ok: true });
    expect(await confirmCustomerPrice(id, b!.lineId, { price: "4", save: "EVERYONE" }, { id: ids.admin })).toMatchObject({ ok: true });
    const now = (await resolveCustomerPriceListPrices(prisma, ids.other, [ids.listed, ids.boxed])).priceByProductId;
    expect([Number(now.get(ids.listed)), Number(now.get(ids.boxed))]).toEqual([2.2, 4]);
  });

  it("typing a price in the line editor settles it too", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { linesToConfirm } = await import("@/lib/portal/price-check");
    const { updateOrderLine } = await import("@/lib/order-editing");
    const id = await order(O, [{ productId: ids.unlisted, customerPrice: "7" }]);
    const [a] = await linesToConfirm(id);
    expect(await updateOrderLine(id, a!.lineId, { customerUnitPrice: "6.5" }, ids.sales)).toMatchObject({ ok: true });
    expect(await prisma.orderLine.findUniqueOrThrow({ where: { id: a!.lineId } })).toMatchObject({ priceCheck: "CHANGED" });
    expect(await linesToConfirm(id)).toEqual([]);
  });
});
