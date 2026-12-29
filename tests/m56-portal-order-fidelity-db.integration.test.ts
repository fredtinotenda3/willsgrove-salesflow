import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";

/**
 * M56 -- portal orders match staff orders: a real TM purchase order (the PDF the New order page reads, which M55's
 * portal refused) read through the SAME reader; every line keeps the customer's description, quantity, unit and
 * price against a SAP product; the customer's own item codes never pick a product; the same required fields as a
 * staff order; acceptance needs prices and a salesperson; and an accepted order teaches the customer's wording.
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production).
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M56T${Date.now().toString(36).toUpperCase()}`;
const tag = TAG.toLowerCase();
const PASSWORD = "Green butternut basket 2026";
const TM_PDF = readFileSync("tests/fixtures/po/tm-rusape-po.pdf");

type Principal = import("@/lib/portal/session").PortalPrincipal;

describe.skipIf(!RUN)("M56 portal order fidelity on the database", () => {
  const ids = { admin: "", sales: "", custA: "", custB: "", apples: "", lettuceEach: "", decoy: "" };
  let A: Principal;
  let B: Principal;
  const admin = () => ({ id: ids.admin, role: "ADMINISTRATOR" });

  async function login(customerId: string, email: string): Promise<Principal> {
    const { invitePortalAccount, acceptPortalLink } = await import("@/lib/portal/accounts");
    const { createPortalSession, resolvePortalSession } = await import("@/lib/portal/session");
    const inv = await invitePortalAccount({ customerId, email, name: "Buyer" }, admin(), "https://salesflow.example.test");
    if (!inv.ok) throw new Error(inv.message);
    const r = await acceptPortalLink(inv.link.split("/").pop()!, "INVITE", PASSWORD, `ip-${tag}`);
    if (!r.ok) throw new Error(r.message);
    const { cookieValue } = await createPortalSession({ accountId: r.accountId });
    return (await resolvePortalSession(cookieValue))!;
  }
  const upload = async (p: Principal) => {
    const { uploadPurchaseOrder } = await import("@/lib/portal/upload");
    return uploadPurchaseOrder(p, { bytes: TM_PDF, fileName: "TM Rusape PO 162895.pdf", mimeType: "application/pdf" });
  };
  /** Settles every waiting line: line 1 ("APPLES G/D P/KG") becomes the apples product; the rest are left out. */
  async function keepOnlyApples(p: Principal, draftId: string) {
    const { getDraft } = await import("@/lib/portal/ordering");
    const { resolveUploadLine } = await import("@/lib/portal/upload");
    for (const x of (await getDraft(p, draftId))!.pending) {
      const r = x.description === "APPLES G/D P/KG" ? await resolveUploadLine(p, draftId, x.id, { productId: ids.apples, quantity: x.quantity ?? "18" }) : await resolveUploadLine(p, draftId, x.id, { drop: true });
      if (!r.ok) throw new Error(r.message);
    }
    // M76 reads "APPLES G/D P/KG" as SAP's own golden delicious where the database has it: this customer means another item.
    const { saveDraft } = await import("@/lib/portal/ordering");
    const lines = (await getDraft(p, draftId))!.lines.filter((l) => l.description === "APPLES G/D P/KG").map((l) => ({ productId: ids.apples, quantity: l.quantity, unit: l.unit, description: l.description, customerPrice: l.customerPrice }));
    expect(await saveDraft(p, draftId, { lines })).toMatchObject({ ok: true });
  }

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const user = (s: string, role: "ADMINISTRATOR" | "SALESPERSON") => prisma.user.create({ data: { name: `${TAG} ${s}`, email: `${tag}-${s}@example.test`, passwordHash: "x", role }, select: { id: true } }).then((u) => u.id);
    ids.admin = await user("admin", "ADMINISTRATOR");
    ids.sales = await user("sales", "SALESPERSON");
    ids.custA = (await prisma.customer.create({ data: { name: `${TAG} TM Rusape`, sapCustomerCode: `${TAG}-A`, currencyCode: "USD", accountManagerId: ids.sales }, select: { id: true } })).id;
    ids.custB = (await prisma.customer.create({ data: { name: `${TAG} No manager`, sapCustomerCode: `${TAG}-B`, currencyCode: "USD" }, select: { id: true } })).id;
    // A SAP product that the TM wording does NOT name, so only learning can pick it automatically.
    ids.apples = (await prisma.product.create({ data: { sapItemCode: `${TAG}APL`, itemName: `${TAG} Zq Golden Pomes Per Kg`, unitOfMeasure: "KG" }, select: { id: true } })).id;
    // No SAP unit of measure: the unit is the end of its name ("Each" -> EA). M54 hid such products from customers.
    ids.lettuceEach = (await prisma.product.create({ data: { sapItemCode: `${TAG}LET`, itemName: `${TAG} Zq Leafy Head Each`, unitOfMeasure: null }, select: { id: true } })).id;
    // A SAP item whose CODE equals TM's item code for LETTUCE (100043) and whose name shares a word with it, but which
    // is a different product (a box of a decoy) -- exactly the case where trusting the customer's code would mislead.
    ids.decoy = (await prisma.product.create({ data: { sapItemCode: "100043", itemName: `${TAG} Lettuce Zq Decoy Box`, unitOfMeasure: "BOX" }, select: { id: true } }).catch(async () => prisma.product.findFirstOrThrow({ where: { sapItemCode: "100043" }, select: { id: true } }))).id;
    A = await login(ids.custA, `${tag}-a@example.test`);
    B = await login(ids.custB, `${tag}-b@example.test`);
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const customers = [ids.custA, ids.custB];
    const orders = (await prisma.customerOrder.findMany({ where: { customerId: { in: customers } }, select: { id: true } })).map((o) => o.id);
    const docs = (await prisma.portalDraft.findMany({ where: { customerId: { in: customers } }, select: { sourceDocumentId: true } })).map((d) => d.sourceDocumentId).filter((x): x is string => Boolean(x));
    await prisma.portalDraft.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.notification.deleteMany({ where: { OR: orders.map((id) => ({ link: { startsWith: `/orders/${id}` } })) } });
    await prisma.auditEvent.deleteMany({ where: { OR: [{ entityId: { in: [...orders, ...docs, ...customers] } }, { actorId: { in: [ids.admin, ids.sales] } }] } });
    await prisma.orderDocument.deleteMany({ where: { OR: [{ id: { in: docs } }, { orderId: { in: orders } }] } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orders } } });
    await prisma.productAlias.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.portalAccount.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.portalAuthAttempt.deleteMany({ where: { key: { contains: tag } } });
    await prisma.customerProductPrice.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.product.deleteMany({ where: { id: { in: [ids.apples, ids.lettuceEach] } } });
    await prisma.product.deleteMany({ where: { id: ids.decoy, itemName: { startsWith: TAG } } });
    await prisma.customer.deleteMany({ where: { id: { in: customers } } });
    await prisma.user.deleteMany({ where: { id: { in: [ids.admin, ids.sales] } } });
  });

  it("reads the TM purchase order that M55 refused: PO number, address and every line, with its own wording, unit and price", async () => {
    const r = await upload(A);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.added + r.needsChoice).toBe(12);
    const { getDraft } = await import("@/lib/portal/ordering");
    const d = (await getDraft(A, r.draftId))!;
    expect(d.customerPoReference).toBe("162895");
    expect(d.deliveryAddress).toBe("Stand 24, Cnr Manda, Rusape");
    const all = [...d.pending.map((x) => [x.description, x.quantity, x.unit, x.customerPrice]), ...d.lines.map((l) => [l.description, l.quantity, l.unit, l.customerPrice])];
    expect(all).toEqual(expect.arrayContaining([
      ["APPLES G/D P/KG", "18", "KG", "2"],
      ["CARROTS 1KG PAC", "70", "PKT", "1.15"],
      ["CAULIFLOWER 300G PNT", "20", "PNT", "1.35"],
      ["CUCUMBER ENGLISH EACH", "100", "EA", "0.32"],
    ]));
    // TM's own item code 100043 (LETTUCE) never picks our SAP item that happens to have code 100043.
    const lettuce = d.pending.find((x) => x.description === "LETTUCE");
    expect(d.lines.some((l) => l.productId === ids.decoy)).toBe(false);
    expect(lettuce?.suggestedProductId === ids.decoy).toBe(false);
  });

  it("requires a PO number, a future delivery date and a delivery address, then submits lines exactly as the customer wrote them", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { getDraft, saveDraft, submitDraft, harareToday } = await import("@/lib/portal/ordering");
    const r = await upload(A);
    if (!r.ok) throw new Error(r.message);
    await keepOnlyApples(A, r.draftId);
    const d = (await getDraft(A, r.draftId))!;
    // Other TM lines may have matched products already in this database; this test keeps only the apples line.
    const apples = d.lines.filter((l) => l.productId === ids.apples);
    expect(apples.map((l) => [l.description, l.quantity, l.unit, l.customerPrice])).toEqual([["APPLES G/D P/KG", "18", "KG", "2"]]);
    const lines = apples.map((l) => ({ productId: l.productId, quantity: l.quantity, unit: l.unit, description: l.description, customerPrice: l.customerPrice }));
    const save = (patch: object) => saveDraft(A, r.draftId, { customerPoReference: "162895", requestedDeliveryDate: "2099-01-05", deliveryAddress: "Stand 24, Cnr Manda, Rusape", lines, ...patch });

    await save({ customerPoReference: null });
    expect(await submitDraft(A, r.draftId)).toMatchObject({ ok: false, status: 400, message: expect.stringMatching(/PO number/) });
    await save({ requestedDeliveryDate: "2020-01-01" });
    expect(await submitDraft(A, r.draftId)).toMatchObject({ ok: false, status: 400, message: expect.stringMatching(/past/) });
    await save({ deliveryAddress: "  " });
    expect(await submitDraft(A, r.draftId)).toMatchObject({ ok: false, status: 400, message: expect.stringMatching(/address/) });
    expect(await saveDraft(A, r.draftId, { lines: [{ ...lines[0]!, unit: "K9!" }] })).toMatchObject({ ok: false, status: 400 });
    expect(await saveDraft(A, r.draftId, { lines: [{ ...lines[0]!, customerPrice: "two" }] })).toMatchObject({ ok: false, status: 400 });

    await save({});
    const s = await submitDraft(A, r.draftId);
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    const o = await prisma.customerOrder.findUniqueOrThrow({
      where: { id: s.orderId },
      select: { customerPoReference: true, deliveryAddress: true, orderDate: true, requestedDeliveryDate: true, salespersonId: true, lines: { select: { originalProductDescription: true, productId: true, sapItemCodeSnapshot: true, requestedQuantity: true, requestedUnitCode: true, customerUnitPrice: true } } },
    });
    expect(o).toMatchObject({ customerPoReference: "162895", deliveryAddress: "Stand 24, Cnr Manda, Rusape", salespersonId: ids.sales });
    expect(o.orderDate?.toISOString().slice(0, 10)).toBe(harareToday());
    expect(o.requestedDeliveryDate?.toISOString().slice(0, 10)).toBe("2099-01-05");
    expect(o.lines).toHaveLength(1);
    const line = o.lines[0]!;
    expect(line).toMatchObject({ originalProductDescription: "APPLES G/D P/KG", productId: ids.apples, sapItemCodeSnapshot: `${TAG}APL`, requestedUnitCode: "KG" });
    expect(Number(line.requestedQuantity)).toBe(18);
    expect(Number(line.customerUnitPrice)).toBe(2);
  });

  it("an accepted order teaches this customer's wording: the next TM PO fills that line by itself (another customer's same words still mean SAP's own item)", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { acceptPortalOrder } = await import("@/lib/portal/acceptance");
    const { getDraft } = await import("@/lib/portal/ordering");
    const order = await prisma.customerOrder.findFirstOrThrow({ where: { customerId: ids.custA, status: "AWAITING_ACCEPTANCE" }, select: { id: true } });
    expect(await prisma.productAlias.count({ where: { customerId: ids.custA } })).toBe(0); // nothing learned before acceptance
    // M66: the 2.00 on the customer's PO is not one of our prices, so it is confirmed before the order is accepted.
    const { confirmCustomerPrice, linesToConfirm } = await import("@/lib/portal/price-check");
    expect(await acceptPortalOrder(order.id, admin())).toMatchObject({ ok: false, status: 409 });
    for (const l of await linesToConfirm(order.id)) expect(await confirmCustomerPrice(order.id, l.lineId, { price: l.written, save: "ORDER" }, admin())).toMatchObject({ ok: true });
    expect(await acceptPortalOrder(order.id, admin())).toMatchObject({ ok: true });
    expect(await prisma.productAlias.count({ where: { customerId: ids.custA, productId: ids.apples } })).toBe(1);

    const again = await upload(A);
    if (!again.ok) throw new Error(again.message);
    const d = (await getDraft(A, again.draftId))!;
    expect(d.lines.find((l) => l.productId === ids.apples)).toMatchObject({ description: "APPLES G/D P/KG", quantity: "18", unit: "KG", customerPrice: "2" });
    expect(d.pending.some((x) => x.description === "APPLES G/D P/KG")).toBe(false);

    const other = await upload(B);
    if (!other.ok) throw new Error(other.message);
    expect((await getDraft(B, other.draftId))!.lines.some((l) => l.productId === ids.apples)).toBe(false);
  });

  it("acceptance follows staff-order rules: a salesperson is chosen when the customer has none, and unpriced lines block it", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { createDraft, saveDraft, submitDraft } = await import("@/lib/portal/ordering");
    const { acceptPortalOrder, portalOrderForAcceptance } = await import("@/lib/portal/acceptance");
    const d = await createDraft(B, [{ productId: ids.lettuceEach, quantity: "6" }]);
    if (!d.ok) throw new Error(d.message);
    await saveDraft(B, d.id, { customerPoReference: "B-1", requestedDeliveryDate: "2099-02-01", deliveryAddress: "1 Test Lane", lines: [{ productId: ids.lettuceEach, quantity: "6", unit: "EA" }] });
    const s = await submitDraft(B, d.id);
    if (!s.ok) throw new Error(s.message);

    const info = await portalOrderForAcceptance(s.orderId);
    expect(info).toMatchObject({ needsSalesperson: true, unpricedLines: 1 });
    expect(await acceptPortalOrder(s.orderId, admin(), { salespersonId: ids.sales })).toMatchObject({ ok: false, status: 409, message: expect.stringMatching(/unit price/) });
    await prisma.orderLine.updateMany({ where: { orderId: s.orderId }, data: { customerUnitPrice: "0.90" } });
    expect(await acceptPortalOrder(s.orderId, admin())).toMatchObject({ ok: false, status: 400, message: expect.stringMatching(/salesperson/) });
    expect(await acceptPortalOrder(s.orderId, admin(), { salespersonId: "c".padEnd(25, "z") })).toMatchObject({ ok: false, status: 400 });
    expect(await acceptPortalOrder(s.orderId, admin(), { salespersonId: ids.sales })).toMatchObject({ ok: true });
    expect((await prisma.customerOrder.findUniqueOrThrow({ where: { id: s.orderId }, select: { salespersonId: true, status: true } }))).toEqual({ salespersonId: ids.sales, status: "RECEIVED" });
  });

  it("a SAP product with no unit of measure can be ordered; its unit comes from the end of its name", async () => {
    const { searchCatalogue } = await import("@/lib/portal/ordering");
    const r = await searchCatalogue(A, `${TAG} leafy head`);
    expect(r.items[0]).toMatchObject({ id: ids.lettuceEach, unit: "EA" });
  });

  it("standard PO PDF: the customer copy shows only their own prices when prices are off; staff see every price; attached once", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { analysePo } = await import("@/lib/po-parse/analyse");
    const { standardPoForOrder, standardPoForPortalOrder, attachStandardPo } = await import("@/lib/po-pdf/order-pdf");
    const read = async (bytes: Uint8Array) => {
      const r = await analysePo({ file: { buffer: Buffer.from(bytes), name: "po.pdf", claimedMime: "application/pdf" } });
      if (!r.ok) throw new Error(r.message);
      return r.output;
    };
    // B's order: the lettuce line was priced 0.90 by staff, not by the customer (whose prices are hidden).
    const order = await prisma.customerOrder.findFirstOrThrow({ where: { customerId: ids.custB }, orderBy: { createdAt: "desc" }, select: { id: true } });
    const staff = await standardPoForOrder(order.id);
    const customer = await standardPoForPortalOrder(B, order.id);
    expect(await standardPoForPortalOrder(A, order.id)).toBeNull(); // another customer's order
    const staffRead = await read(staff!.bytes);
    const customerRead = await read(customer!.bytes);
    expect(staffRead.header.poNumber).toBe("B-1");
    expect(staffRead.lines.map((l) => [l.quantity, l.unit, l.unitPrice])).toEqual([["6", "EA", "0.9"]]);
    expect(customerRead.lines.map((l) => [l.quantity, l.unit, l.unitPrice])).toEqual([["6", "EA", null]]);

    // A's accepted TM order: the customer wrote 2.00 themselves, so their copy shows it.
    const tm = await prisma.customerOrder.findFirstOrThrow({ where: { customerId: ids.custA, customerPoReference: "162895" }, orderBy: { createdAt: "asc" }, select: { id: true } });
    const own = await read((await standardPoForPortalOrder(A, tm.id))!.bytes);
    expect(own.lines.map((l) => [l.description, l.quantity, l.unit, l.unitPrice])).toEqual([["APPLES G/D P/KG", "18", "KG", "2"]]);
    expect(own.header).toMatchObject({ poNumber: "162895", deliveryAddress: "Stand 24, Cnr Manda, Rusape" });

    await attachStandardPo(tm.id);
    await attachStandardPo(tm.id);
    const docs = await prisma.orderDocument.findMany({ where: { orderId: tm.id, originalFileName: { endsWith: "(standard).pdf" } }, select: { id: true, mimeType: true } });
    expect(docs).toHaveLength(1);
    expect(docs[0]!.mimeType).toBe("application/pdf");
  });
});
