import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Milestone 76 on the database: an order's words find the SAP product, what one order teaches fills the next, for other
 * wordings and other customers too, and a choice that contradicts the words is not repeated.
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production).
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M76T${Date.now().toString(36).toUpperCase()}`;
// A made-up fruit, so nothing already in the database can answer for it.
const FRUIT = `Zqfruit${Date.now().toString(36).replace(/[0-9]/g, (d) => "abcdefghij"[Number(d)]!)}lon`;

describe.skipIf(!RUN)("M76 on the database", () => {
  const ids = { user: "", a: "", b: "", c: "", kg: "", kgTwin: "", p500: "", red500: "", batch: "", invoice: "", order: "", line: "" };
  const line = (description: string, more: object = {}) => ({ lineNumber: 1, rawText: description, description, quantity: "5", unit: null, packSize: null, measureOnly: false, unitPrice: null, customerItemCode: null, confidence: 1, warnings: [], ...more });
  const resolve = async (text: string, customer: string | null, more: object = {}) => (await (await import("@/lib/po-parse/resolve")).resolveLines([line(text, more) as never], customer))[0]!;
  const learn = async (text: string, productId: string, customerId: string) => {
    const { prisma } = await import("@/lib/prisma");
    const { recordProductAlias } = await import("@/lib/matching/aliases");
    await prisma.$transaction((tx) => recordProductAlias(tx, { rawText: text, productId, customerId, createdById: ids.user }));
  };

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    ids.user = (await prisma.user.create({ data: { name: TAG, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "SALES_MANAGER" } })).id;
    const customer = async (s: string) => (await prisma.customer.create({ data: { name: `${TAG} ${s}`, sapCustomerCode: `${TAG}${s}` } })).id;
    [ids.a, ids.b, ids.c] = [await customer("A"), await customer("B"), await customer("C")];
    const product = async (code: string, itemName: string, unitOfMeasure: string) => (await prisma.product.create({ data: { sapItemCode: `${TAG}${code}`, itemName, unitOfMeasure, category: "Fruits" } })).id;
    ids.kg = await product("1", `${FRUIT} Per Kg`, "KG");
    ids.kgTwin = await product("2", `${FRUIT}s Kg`, "KG");
    ids.p500 = await product("3", `${FRUIT}s 500G Pnt`, "PNT");
    ids.red500 = await product("4", `${FRUIT}s Red 750G Pnt`, "PNT");
    ids.batch = (await prisma.sapInvoiceImportBatch.create({ data: { originalFileName: TAG, uploadedById: ids.user, columnMapping: {}, totalRows: 1, importedInvoiceCount: 1, importedLineCount: 1, duplicateRowCount: 0, invalidRowCount: 0 } })).id;
    ids.invoice = (await prisma.sapInvoice.create({ data: { importBatchId: ids.batch, sapDocNum: TAG, customerSapCode: `${TAG}B`, rawSourceData: {}, lines: { create: [{ lineNumber: 1, sapItemCode: `${TAG}2`, quantityInvoiced: "1", rawSourceData: {} }] } } })).id;
  });
  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const customers = [ids.a, ids.b, ids.c];
    await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoiceId: ids.invoice } });
    await prisma.sapInvoice.deleteMany({ where: { id: ids.invoice } });
    await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: ids.batch } });
    await prisma.auditEvent.deleteMany({ where: { actorId: ids.user } });
    await prisma.orderStatusHistory.deleteMany({ where: { order: { customerId: { in: customers } } } });
    await prisma.orderLine.deleteMany({ where: { order: { customerId: { in: customers } } } });
    await prisma.customerOrder.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.productAlias.deleteMany({ where: { createdById: ids.user } });
    await prisma.product.deleteMany({ where: { sapItemCode: { startsWith: TAG } } });
    await prisma.customer.deleteMany({ where: { id: { in: customers } } });
    await prisma.user.deleteMany({ where: { id: ids.user } });
  });

  it("matches other words for one product, and picks the SAP code the invoices use", async () => {
    expect((await resolve(`${FRUIT.toUpperCase()}S 500G PNT`, ids.a)).matched?.id).toBe(ids.p500);
    expect((await resolve(`500g ${FRUIT} punnet`, ids.a)).matched?.id).toBe(ids.p500);
    for (const text of [`${FRUIT} /KG`, `${FRUIT}s p/kg`, `${FRUIT}s per kilo`]) expect((await resolve(text, ids.b)).matched?.id, text).toBe(ids.kgTwin);
    // "2.5kg" of an item SAP sells loose is 2.5 KG of it, not an unknown pack.
    expect(await resolve(`${FRUIT}s 2.5kg`, ids.b, { quantity: "2.5", unit: "KG", measureOnly: true })).toMatchObject({ matched: { id: ids.kgTwin }, finalQuantity: "2.5", finalUnit: "KG" });
  });
  it("asks, with the reason, when the size is another one", async () => {
    const r = await resolve(`${FRUIT}s 250G PNT`, ids.a);
    expect(r.matched).toBeNull();
    expect(r.suggestions.find((s) => s.id === ids.p500)?.why).toBe("500 g, not 250 g");
  });
  it("what one customer's order confirms fills like wordings, theirs and then everyone's, while customers agree", async () => {
    expect((await resolve(`${FRUIT} special pnt`, ids.a)).matched).toBeNull();
    await learn(`${FRUIT} special pnt`, ids.p500, ids.a);
    expect(await resolve(`SPECIAL ${FRUIT}s punnet`, ids.a)).toMatchObject({ matched: { id: ids.p500 }, matchSource: "ALIAS" });
    expect(await resolve(`${FRUIT} special pnt`, ids.c)).toMatchObject({ matched: { id: ids.p500 }, matchNote: "confirmed for these words on other orders" });
    await learn(`${FRUIT} special pnt`, ids.red500, ids.b);
    expect((await resolve(`${FRUIT} special pnt`, ids.c)).matched).toBeNull();
    expect((await resolve(`${FRUIT} special pnt`, ids.b)).matched?.id).toBe(ids.red500);
  });
  it("one choice against the words is offered, not repeated; the second time it counts", async () => {
    await learn(`${FRUIT}s 250G PNT`, ids.p500, ids.a);
    const once = await resolve(`${FRUIT}s 250G PNT`, ids.a);
    expect(once.matched).toBeNull();
    expect(once.suggestions[0]).toMatchObject({ id: ids.p500, why: "chosen before, but it is 500 g, not 250 g" });
    await learn(`${FRUIT}s 250G PNT`, ids.p500, ids.a);
    expect((await resolve(`${FRUIT}s 250G PNT`, ids.a)).matched?.id).toBe(ids.p500);
  });
  it("the product search understands an order's words", async () => {
    const { listProducts } = await import("@/lib/product-queries");
    const r = await listProducts({ search: `500 grams ${FRUIT} punnet`, category: null, status: null, page: 1, pageSize: 20, view: "lookup" });
    expect(r.products[0]?.id).toBe(ids.p500);
  });
  it("correcting a wrong product on an order teaches the words; swapping a good one does not", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { updateOrderLine } = await import("@/lib/order-editing");
    const make = async (wording: string, productId: string, code: string) => prisma.customerOrder.create({ data: { reference: `${TAG}-${code}`, customerId: ids.c, createdById: ids.user, source: "EMAIL", status: "RECEIVED", customerPoReference: `${TAG}-${code}`, receivedAt: new Date(), lines: { create: [{ lineNumber: 1, originalProductDescription: wording, productId, sapItemCodeSnapshot: `${TAG}${code}`, requestedQuantity: "4", requestedUnitCode: "PNT" }] } }, select: { id: true, lines: { select: { id: true } } } });
    const wrong = await make(`${FRUIT} 500g`, ids.red500, "4");
    expect(await updateOrderLine(wrong.id, wrong.lines[0]!.id, { productId: ids.p500, sapItemCodeSnapshot: `${TAG}3` } as never, ids.user)).toMatchObject({ ok: true });
    expect(await prisma.productAlias.count({ where: { customerId: ids.c, productId: ids.p500 } })).toBe(1);
    const good = await make(`${FRUIT}s 500g pnt`, ids.p500, "3");
    expect(await updateOrderLine(good.id, good.lines[0]!.id, { productId: ids.red500, sapItemCodeSnapshot: `${TAG}4` } as never, ids.user)).toMatchObject({ ok: true });
    expect(await prisma.productAlias.count({ where: { customerId: ids.c, productId: ids.red500 } })).toBe(0);
  });
});
