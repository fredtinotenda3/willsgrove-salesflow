import { describe, it, expect, beforeAll, afterAll } from "vitest";

/**
 * Milestone 48 (redesign Stage 4) -- Change customer on the database, built like the reference case: an order read
 * from a PO for one branch was confirmed against the wrong, near-identical branch.
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1. Rows are tagged and removed after.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M48T${Date.now().toString(36).toUpperCase()}`;

describe.skipIf(!RUN)("M48 change customer on the database", () => {
  const ids = { admin: "", capturer: "", other: "", wrong: "", right: "", zwg: "", product: "", product2: "", location: "", listUsd: "", listZwg: "" };
  const orderIds: string[] = [];
  const docIds: string[] = [];
  const aliasText = `${TAG} TM Supermarket Borrowdale`;

  async function makeOrder(status: "RECEIVED" | "PICKING" = "RECEIVED", extra: Record<string, unknown> = {}) {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    const o = await prisma.customerOrder.create({
      data: {
        reference: generateOrderReference(),
        customerId: ids.wrong,
        createdById: ids.capturer,
        source: "MANUAL",
        status,
        currency: "USD",
        deliveryAddress: "Avondale shops, Harare",
        lines: {
          create: [
            { lineNumber: 1, originalProductDescription: "Tomatoes", productId: ids.product, requestedQuantity: "10", requestedUnitCode: "KG", customerUnitPrice: "4.00" },
            { lineNumber: 2, originalProductDescription: "Onions", productId: ids.product2, requestedQuantity: "5", requestedUnitCode: "KG", customerUnitPrice: "2.00" },
          ],
        },
        ...extra,
      },
      select: { id: true, updatedAt: true },
    });
    orderIds.push(o.id);
    return o;
  }

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const user = (role: string, n: string) => prisma.user.create({ data: { name: `${TAG} ${n}`, email: `${TAG.toLowerCase()}-${n}@example.test`, passwordHash: "x", role: role as never }, select: { id: true } });
    ids.admin = (await user("ADMINISTRATOR", "admin")).id;
    ids.capturer = (await user("SALESPERSON", "capturer")).id;
    ids.other = (await user("SALESPERSON", "other")).id;
    ids.listUsd = (await prisma.priceList.create({ data: { code: `${TAG}-USD`, name: `${TAG} USD list`, currencyCode: "USD" }, select: { id: true } })).id;
    ids.listZwg = (await prisma.priceList.create({ data: { code: `${TAG}-ZWG`, name: `${TAG} ZWG list`, currencyCode: "ZWG" }, select: { id: true } })).id;
    ids.wrong = (await prisma.customer.create({ data: { name: `${TAG} TM Avondale`, sapCustomerCode: `${TAG}-AV`, currencyCode: "USD", priceListId: ids.listUsd }, select: { id: true } })).id;
    ids.right = (await prisma.customer.create({ data: { name: `${TAG} TM Borrowdale`, sapCustomerCode: `${TAG}-BD`, currencyCode: "USD", priceListId: ids.listUsd, branchCode: "BD" }, select: { id: true } })).id;
    ids.zwg = (await prisma.customer.create({ data: { name: `${TAG} ZWG shop`, sapCustomerCode: `${TAG}-Z`, currencyCode: "ZWG", priceListId: ids.listZwg }, select: { id: true } })).id;
    ids.product = (await prisma.product.create({ data: { sapItemCode: `${TAG}-TOM`, itemName: "Tomatoes" }, select: { id: true } })).id;
    ids.product2 = (await prisma.product.create({ data: { sapItemCode: `${TAG}-ONI`, itemName: "Onions" }, select: { id: true } })).id;
    await prisma.customerProductPrice.create({ data: { customerId: ids.right, productId: ids.product2, currencyCode: "USD", unitPrice: "2.40" } });
    ids.location = (await prisma.customerLocation.create({ data: { customerId: ids.right, label: "Borrowdale store", addressLine1: "1 Borrowdale Rd", city: "Harare", isDefault: true }, select: { id: true } })).id;
    // PO intake had learned the wrong branch for this header text.
    await prisma.customerAlias.create({ data: { rawText: aliasText, normalizedText: (await import("@/lib/matching/normalize")).normalizeMatchText(aliasText), customerId: ids.wrong, createdById: ids.admin } });
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    await prisma.auditEvent.deleteMany({ where: { entityId: { in: orderIds } } });
    await prisma.extractionRun.deleteMany({ where: { documentId: { in: docIds } } });
    await prisma.orderDocument.deleteMany({ where: { id: { in: docIds } } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orderIds } } });
    await prisma.customerAlias.deleteMany({ where: { rawText: aliasText } });
    await prisma.customerLocation.deleteMany({ where: { id: ids.location } });
    await prisma.customerProductPrice.deleteMany({ where: { customerId: ids.right } });
    await prisma.product.deleteMany({ where: { id: { in: [ids.product, ids.product2] } } });
    await prisma.customer.deleteMany({ where: { id: { in: [ids.wrong, ids.right, ids.zwg] } } });
    await prisma.priceList.deleteMany({ where: { id: { in: [ids.listUsd, ids.listZwg] } } });
    await prisma.user.deleteMany({ where: { id: { in: [ids.admin, ids.capturer, ids.other] } } });
  });

  it("previews the move, and enforces who may make it", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { previewCustomerChange } = await import("@/lib/order-customer-change");
    const o = await makeOrder();
    const doc = await prisma.orderDocument.create({ data: { orderId: o.id, uploadedById: ids.admin, originalFileName: "po.pdf", storageKey: `${TAG}/po-${o.id}.pdf`, mimeType: "application/pdf", fileSize: BigInt(10) }, select: { id: true } });
    docIds.push(doc.id);
    await prisma.extractionRun.create({ data: { documentId: doc.id, provider: "MOCK", promptVersion: "t", status: "SUCCEEDED", extractedHeader: { customerNameRaw: `${TAG} TM Supermarket`, storeOrBranchRaw: "Borrowdale", customerPoNumber: null, poDate: null, requestedDeliveryDate: null, deliveryAddressRaw: null, currencyRaw: null, senderInfoRaw: null } } });

    const p = await previewCustomerChange(o.id, ids.right, { id: ids.admin, role: "ADMINISTRATOR" });
    if (!p.ok) throw new Error(p.message);
    expect(p.preview.blocked).toBeNull();
    expect(p.preview.from.sapCustomerCode).toBe(`${TAG}-AV`);
    expect(p.preview.to.branchCode).toBe("BD");
    expect(p.preview.lines.map((l) => [l.kind, l.newPrice])).toEqual([["no-new-price", null], ["different", "2.4"]]);
    expect(p.preview.locations).toEqual([{ id: ids.location, label: "Borrowdale store", address: "1 Borrowdale Rd, Harare", isDefault: true }]);
    expect(p.preview.aliasText).toBe(aliasText);

    const own = await previewCustomerChange(o.id, ids.right, { id: ids.capturer, role: "SALESPERSON" });
    expect(own.ok && own.preview.blocked).toBeNull();
    const notOwn = await previewCustomerChange(o.id, ids.right, { id: ids.other, role: "SALESPERSON" });
    expect(notOwn.ok && notOwn.preview.blocked).toMatch(/salesperson who captured/);
    const zwg = await previewCustomerChange(o.id, ids.zwg, { id: ids.admin, role: "ADMINISTRATOR" });
    expect(zwg.ok && zwg.preview.blocked).toMatch(/never mixed/);
  });

  it("moves the order, keeps prices, re-points location, address and the intake alias, audits it, and is idempotent", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { applyCustomerChange } = await import("@/lib/order-customer-change");
    const o = await prisma.customerOrder.findUniqueOrThrow({ where: { id: orderIds[0] }, select: { id: true, updatedAt: true } });
    const input = { customerId: ids.right, customerLocationId: ids.location, deliveryAddress: null, reprice: false, reason: "PO was for Borrowdale, not Avondale", expectedUpdatedAt: o.updatedAt.toISOString() };

    expect(await applyCustomerChange(o.id, { ...input, reason: "short" }, { id: ids.admin, role: "ADMINISTRATOR" })).toMatchObject({ ok: false, status: 400 });
    expect(await applyCustomerChange(o.id, { ...input, expectedUpdatedAt: new Date(0).toISOString() }, { id: ids.admin, role: "ADMINISTRATOR" })).toMatchObject({ ok: false, status: 409 });
    expect(await applyCustomerChange(o.id, input, { id: ids.other, role: "SALESPERSON" })).toMatchObject({ ok: false, status: 409 });

    const r = await applyCustomerChange(o.id, input, { id: ids.capturer, role: "SALESPERSON" });
    expect(r).toEqual({ ok: true, changed: true, repricedLines: 0, aliasTaught: true });

    const after = await prisma.customerOrder.findUniqueOrThrow({ where: { id: o.id }, select: { customerId: true, customerLocationId: true, deliveryAddress: true, lines: { orderBy: { lineNumber: "asc" }, select: { customerUnitPrice: true } } } });
    expect(after).toMatchObject({ customerId: ids.right, customerLocationId: ids.location, deliveryAddress: "1 Borrowdale Rd, Harare" });
    expect(after.lines.map((l) => l.customerUnitPrice?.toString())).toEqual(["4", "2"]);
    expect((await prisma.customerAlias.findFirstOrThrow({ where: { rawText: aliasText } })).customerId).toBe(ids.right);

    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { entityId: o.id, action: "ORDER_CUSTOMER_CHANGED" } });
    expect(audit.beforeData).toMatchObject({ customerId: ids.wrong, sapCustomerCode: `${TAG}-AV`, deliveryAddress: "Avondale shops, Harare", aliasCustomerId: ids.wrong });
    expect(audit.afterData).toMatchObject({ customerId: ids.right, sapCustomerCode: `${TAG}-BD`, customerLocationId: ids.location, reprice: false, reason: "PO was for Borrowdale, not Avondale", aliasCustomerId: ids.right });
    const note = await prisma.orderStatusHistory.findFirstOrThrow({ where: { orderId: o.id, notes: { startsWith: "Customer changed" } } });
    expect(note.notes).toContain(`${TAG}-AV`);
    expect(note.notes).toContain(`${TAG}-BD`);

    // Same target again (a double submit from the old screen): nothing changes, nothing more is written.
    expect(await applyCustomerChange(o.id, input, { id: ids.admin, role: "ADMINISTRATOR" })).toEqual({ ok: true, changed: false, repricedLines: 0, aliasTaught: false });
    expect(await prisma.auditEvent.count({ where: { entityId: o.id, action: "ORDER_CUSTOMER_CHANGED" } })).toBe(1);
  });

  it("re-prices only when asked, and only lines the new customer prices differently", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { applyCustomerChange } = await import("@/lib/order-customer-change");
    const o = await makeOrder();
    const r = await applyCustomerChange(o.id, { customerId: ids.right, customerLocationId: null, deliveryAddress: "Gate 2, Borrowdale Rd", reprice: true, reason: "Customer asked to bill the Borrowdale branch", expectedUpdatedAt: o.updatedAt.toISOString() }, { id: ids.admin, role: "ADMINISTRATOR" });
    expect(r).toMatchObject({ ok: true, repricedLines: 1, aliasTaught: false });
    const after = await prisma.customerOrder.findUniqueOrThrow({ where: { id: o.id }, select: { customerLocationId: true, deliveryAddress: true, lines: { orderBy: { lineNumber: "asc" }, select: { customerUnitPrice: true } } } });
    expect(after.customerLocationId).toBeNull();
    expect(after.deliveryAddress).toBe("Gate 2, Borrowdale Rd");
    expect(after.lines.map((l) => l.customerUnitPrice?.toString())).toEqual(["4", "2.4"]);
  });

  it("refuses: no address, another customer's location, a different currency, after picking starts, after SAP", async () => {
    const { applyCustomerChange } = await import("@/lib/order-customer-change");
    const admin = { id: ids.admin, role: "ADMINISTRATOR" };
    const base = (o: { id: string; updatedAt: Date }) => ({ customerId: ids.right, customerLocationId: null, deliveryAddress: null, reprice: false, reason: "Testing a refused change here", expectedUpdatedAt: o.updatedAt.toISOString() });

    const a = await makeOrder();
    expect(await applyCustomerChange(a.id, base(a), admin)).toMatchObject({ ok: false, status: 400 });
    const { prisma } = await import("@/lib/prisma");
    const foreign = await prisma.customerLocation.create({ data: { customerId: ids.zwg, label: "Elsewhere", addressLine1: "x" }, select: { id: true } });
    expect(await applyCustomerChange(a.id, { ...base(a), customerLocationId: foreign.id }, admin)).toMatchObject({ ok: false, status: 400 });
    await prisma.customerLocation.delete({ where: { id: foreign.id } });
    expect(await applyCustomerChange(a.id, { ...base(a), customerId: ids.zwg, deliveryAddress: "x" }, admin)).toMatchObject({ ok: false, status: 409 });

    const picking = await makeOrder("PICKING");
    expect(await applyCustomerChange(picking.id, { ...base(picking), deliveryAddress: "x" }, admin)).toMatchObject({ ok: false, status: 409, message: expect.stringMatching(/before picking/) });

    const sap = await makeOrder("RECEIVED", { handedToSapAt: new Date() });
    expect(await applyCustomerChange(sap.id, { ...base(sap), deliveryAddress: "x" }, admin)).toMatchObject({ ok: false, status: 409, message: expect.stringMatching(/SAP/) });
  });

  it("M79: after sending to invoicing a manager may still move it, until an invoice is linked", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { applyCustomerChange, previewCustomerChange } = await import("@/lib/order-customer-change");
    const admin = { id: ids.admin, role: "ADMINISTRATOR" };
    const sent = { status: "READY_TO_INVOICE", sentToInvoicingAt: new Date() };
    const input = (o: { updatedAt: Date }) => ({ customerId: ids.right, customerLocationId: ids.location, deliveryAddress: null, reprice: false, reason: "Taken under a duplicate customer record", expectedUpdatedAt: o.updatedAt.toISOString() });

    const free = await makeOrder("RECEIVED", sent);
    expect(await applyCustomerChange(free.id, input(free), { id: ids.capturer, role: "SALESPERSON" })).toMatchObject({ ok: false, status: 409, message: expect.stringMatching(/sent to invoicing/) });
    const p = await previewCustomerChange(free.id, ids.right, admin);
    expect(p.ok && p.preview.blocked).toBeNull();
    expect(p.ok && p.preview.warnings.at(-1)).toMatch(/tell the invoicing team/);
    expect(await applyCustomerChange(free.id, input(free), admin)).toMatchObject({ ok: true, changed: true });
    expect(await prisma.customerOrder.findUniqueOrThrow({ where: { id: free.id }, select: { customerId: true, status: true, sentToInvoicingAt: true } })).toMatchObject({ customerId: ids.right, status: "READY_TO_INVOICE", sentToInvoicingAt: expect.any(Date) });

    const invoiced = await makeOrder("RECEIVED", sent);
    const batch = await prisma.sapInvoiceImportBatch.create({ data: { originalFileName: TAG, uploadedById: ids.admin, columnMapping: {}, totalRows: 1, importedInvoiceCount: 1, importedLineCount: 0, duplicateRowCount: 0, invalidRowCount: 0 } });
    const inv = await prisma.sapInvoice.create({ data: { importBatchId: batch.id, sapDocNum: TAG, customerSapCode: `${TAG}-AV`, rawSourceData: {}, assignedOrderId: invoiced.id } });
    try {
      expect(await applyCustomerChange(invoiced.id, input(invoiced), admin)).toMatchObject({ ok: false, status: 409, message: expect.stringMatching(/invoice is already linked/) });
    } finally {
      await prisma.sapInvoice.delete({ where: { id: inv.id } });
      await prisma.sapInvoiceImportBatch.delete({ where: { id: batch.id } });
    }
  });

  it("no longer lets Edit details move the customer", async () => {
    const { updateOrderHeader } = await import("@/lib/order-editing");
    const o = await makeOrder();
    expect(await updateOrderHeader(o.id, { customerId: ids.right }, ids.admin)).toMatchObject({ ok: false, status: 409, message: expect.stringMatching(/Change customer/) });
  });
});
