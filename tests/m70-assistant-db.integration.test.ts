import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PortalPrincipal } from "@/lib/portal/session";

/**
 * Milestone 70 -- the customer assistant on a real database: answers from the customer's own records only, a quotation
 * at approved prices, the customer's answer to it, and replies by a person.
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production).
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M70T${Date.now().toString(36).toUpperCase()}`;
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

describe.skipIf(!RUN)("M70 the customer assistant", () => {
  const ids = { admin: "", list: "", priced: "", unpriced: "" };
  const W = `Zed${TAG.toLowerCase()}`; // a product word nothing else in the database has
  let P: PortalPrincipal;
  let O: PortalPrincipal;
  let k = 0;
  const say = async (p: PortalPrincipal, text: string, person = false, key = `message-${++k}`) => {
    const { sendPortalMessage } = await import("@/lib/assistant/messages");
    const r = await sendPortalMessage(p, { key, text, person });
    if (!r.ok) throw new Error(r.message);
    return { all: r.messages, last: r.messages.at(-1)! };
  };
  const setting = async (values: Record<string, number>) => {
    const store = await import("@/lib/admin/settings-store");
    const now = await store.getSettingValues();
    return vi.spyOn(store, "getSettingValues").mockResolvedValue({ ...now, ...values });
  };

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    ids.admin = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG}@example.test`.toLowerCase(), passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    const product = (c: string, name: string) => prisma.product.create({ data: { sapItemCode: `${TAG}${c}`, itemName: name, unitOfMeasure: "KG" }, select: { id: true } }).then((p) => p.id);
    ids.priced = await product("A", `${W} Marrow Per Kg`);
    ids.unpriced = await product("B", `${W} Parsnip Per Kg`);
    ids.list = (await prisma.priceList.create({ data: { code: TAG, name: TAG, currencyCode: "USD", status: "ACTIVE", entries: { create: { productId: ids.priced, sapItemCodeSnapshot: `${TAG}A`, unitPrice: "2.50", validFrom: new Date("2026-01-01"), source: "MANUAL" } } }, select: { id: true } })).id;
    const login = async (s: string, pricesVisible: boolean): Promise<PortalPrincipal> => {
      const c = await prisma.customer.create({ data: { name: `${TAG} ${s}`, sapCustomerCode: `${TAG}-${s}`, currencyCode: "USD", priceListId: ids.list, email: `${TAG}-${s}@shop.example.test`.toLowerCase(), portalPricesVisible: pricesVisible }, select: { id: true, name: true } });
      const a = await prisma.portalAccount.create({ data: { customerId: c.id, email: `${TAG}-${s}@portal.example.test`.toLowerCase(), name: `Buyer ${s}`, status: "ACTIVE", invitedById: ids.admin }, select: { id: true, email: true, name: true } });
      await prisma.customerOrder.create({ data: { reference: `ORD-${TAG}-${s}`, customerId: c.id, customerPoReference: `PO${TAG}${s}`, createdById: ids.admin, source: "EMAIL", currency: "USD", status: "RECEIVED", requestedDeliveryDate: new Date("2027-01-05"), lines: { create: [{ lineNumber: 1, productId: ids.priced, originalProductDescription: "Marrow", requestedQuantity: "1", requestedUnitCode: "KG" }] } } });
      return { sessionId: "s", accountId: a.id, customerId: c.id, customerName: c.name, accountName: a.name, email: a.email, pricesVisible };
    };
    P = await login("A", true);
    O = await login("B", false);
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const customers = [P.customerId, O.customerId];
    const q = (await prisma.quotation.findMany({ where: { customerId: { in: customers } }, select: { id: true } })).map((x) => x.id);
    await prisma.notification.deleteMany({ where: { userId: ids.admin } });
    const intakes = (await prisma.messageIntake.findMany({ where: { customerId: { in: customers } }, select: { id: true } })).map((x) => x.id);
    await prisma.notification.deleteMany({ where: { OR: [...intakes.map((id) => ({ link: `/communications/inbox/${id}` })), ...q.map((id) => ({ link: `/quotations/${id}` }))] } });
    await prisma.outboundMessage.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.messageIntake.deleteMany({ where: { id: { in: intakes } } });
    await prisma.quotationEvent.deleteMany({ where: { quotationId: { in: q } } });
    await prisma.quotationLine.deleteMany({ where: { quotationId: { in: q } } });
    await prisma.auditEvent.deleteMany({ where: { OR: [{ entityId: { in: [...q, ...intakes] } }, { actorId: ids.admin }] } });
    await prisma.quotation.deleteMany({ where: { id: { in: q } } });
    await prisma.orderLine.deleteMany({ where: { order: { customerId: { in: customers } } } });
    await prisma.customerOrder.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.portalAuthAttempt.deleteMany({ where: { key: { in: [P.accountId, O.accountId].map((a) => `message:${a}`) } } });
    await prisma.portalAccount.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.customer.deleteMany({ where: { id: { in: customers } } });
    await prisma.priceListEntry.deleteMany({ where: { priceListId: ids.list } });
    await prisma.priceList.deleteMany({ where: { id: ids.list } });
    await prisma.product.deleteMany({ where: { id: { in: [ids.priced, ids.unpriced] } } });
    await prisma.user.deleteMany({ where: { id: ids.admin } });
  });

  it("answers about the customer's own order and never finds another customer's", async () => {
    const { prisma } = await import("@/lib/prisma");
    const mine = await say(P, `Where is PO${TAG}A?`);
    expect(mine.last).toMatchObject({ from: "ASSISTANT", text: expect.stringContaining(`ORD-${TAG}-A`) });
    expect(mine.last.text).toContain("5 Jan 2027");
    expect(mine.last.orderId).not.toBeNull();
    expect(await prisma.messageIntake.findFirst({ where: { customerId: P.customerId }, select: { status: true, channel: true } })).toEqual({ status: "ANSWERED", channel: "PORTAL" });

    const theirs = await say(P, `Where is order ORD-${TAG}-B?`);
    expect(theirs.last.text).toContain("cannot find");
    expect(theirs.last.orderId).toBeNull();
    expect(theirs.all.map((m) => m.text).join()).not.toContain(`PO${TAG}B`);
    expect(await prisma.messageIntake.count({ where: { customerId: P.customerId, status: "RECEIVED", needsPersonBecause: { contains: "No order or invoice" } } })).toBe(1);
  });

  it("gives an approved price only where prices are switched on, and says when there is none", async () => {
    expect((await say(P, `How much is ${W} marrow?`)).last.text).toMatch(/2\.50/);
    expect((await say(P, `Price of ${W} parsnip`)).last.text).toMatch(/no price for/);
    const hidden = (await say(O, `How much is ${W} marrow?`)).last.text;
    expect(hidden).toMatch(/not shown online/);
    expect(hidden).not.toMatch(/2\.5/);
  });

  it("prepares one draft quotation at approved prices, leaves out what it cannot price, and a retry makes no second", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { getPortalQuotation, listPortalQuotations, answerQuotation } = await import("@/lib/portal/quotations");
    const { issueQuotation } = await import("@/lib/quotations/issue");
    const { tellPortalQuotationReady, unreadPortalMessages, markPortalMessagesRead } = await import("@/lib/assistant/messages");
    const text = `Please quote:\n20 kg ${W} marrow\n5 kg ${W} parsnip`;
    const r = await say(P, text, false, "quote-key-1");
    await say(P, text, false, "quote-key-1");
    const quotations = await prisma.quotation.findMany({ where: { customerId: P.customerId }, select: { id: true, status: true, subtotal: true, internalNotes: true, lines: { select: { productId: true, unitPrice: true, quantity: true } } } });
    expect(quotations).toHaveLength(1);
    const q = quotations[0]!;
    expect(q).toMatchObject({ status: "DRAFT", lines: [{ productId: ids.priced }] });
    expect([Number(q.subtotal), Number(q.lines[0]!.unitPrice)]).toEqual([50, 2.5]);
    expect(q.internalNotes).toContain("no approved price");
    expect(r.last.text).toContain("Still to be checked");
    // A draft is not the customer's yet.
    expect(await listPortalQuotations(P)).toEqual([]);
    expect(await getPortalQuotation(P, q.id)).toBeNull();

    expect(await issueQuotation(q.id, ids.admin)).toEqual({ ok: true });
    await markPortalMessagesRead(P);
    await tellPortalQuotationReady(q.id, ids.admin);
    await tellPortalQuotationReady(q.id, ids.admin);
    expect(await unreadPortalMessages(P)).toBe(1);
    expect(await getPortalQuotation(O, q.id)).toBeNull();
    expect(await answerQuotation(O, q.id, { accept: true })).toMatchObject({ ok: false, status: 404 });
    expect(await answerQuotation(P, q.id, { accept: true })).toEqual({ ok: true });
    expect(await answerQuotation(P, q.id, { accept: true })).toEqual({ ok: true });
    expect(await answerQuotation(P, q.id, { accept: false })).toMatchObject({ ok: false, status: 409 });
    expect(await prisma.notification.count({ where: { userId: ids.admin, type: "PORTAL_QUOTATION_ANSWERED" } })).toBe(1);
    expect(await getPortalQuotation(P, q.id)).toMatchObject({ state: "ACCEPTED", subtotal: "50.00" });
  });

  it("issues by itself only when that is switched on, every line is priced and the total is within the limit", async () => {
    const { prisma } = await import("@/lib/prisma");
    const status = async (text: string, p = P) => {
      const r = await say(p, text);
      return prisma.quotation.findFirstOrThrow({ where: { customerId: p.customerId }, orderBy: { createdAt: "desc" }, select: { status: true } }).then((q) => [q.status, /is ready/.test(r.last.text)]);
    };
    let spy = await setting({ "assistant.autoIssueQuotations": 1, "assistant.autoQuoteLimitUsd": 100 });
    expect(await status(`quote 10 kg ${W} marrow`)).toEqual(["ISSUED", true]);
    expect(await status(`quote 100 kg ${W} marrow`)).toEqual(["DRAFT", false]); // 250.00
    expect(await status(`quote:\n10 kg ${W} marrow\n1 kg ${W} parsnip`)).toEqual(["DRAFT", false]);
    expect(await status(`quote 10 kg ${W} marrow`, O)).toEqual(["DRAFT", false]); // prices are off for this customer
    spy.mockRestore();
    spy = await setting({ "assistant.portalAnswers": 0 });
    expect((await say(P, `Where is PO${TAG}A?`)).last.text).toMatch(/with the Willsgrove team/);
    spy.mockRestore();
  });

  it("a person answers in the portal; an email is only drafted, and is not reported as sent without a provider", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { sendStaffReply, suggestReply, customerConversation } = await import("@/lib/assistant/messages");
    await say(P, "Please call me", true);
    const m = await prisma.messageIntake.findFirstOrThrow({ where: { customerId: P.customerId, status: "RECEIVED" }, orderBy: { receivedAt: "desc" }, select: { id: true } });
    expect(await sendStaffReply(m.id, { key: "reply-0001", text: "Calling at 10." }, ids.admin)).toEqual({ ok: true, sent: true });
    expect(await sendStaffReply(m.id, { key: "reply-0001", text: "Calling at 10." }, ids.admin)).toEqual({ ok: true, sent: true });
    expect(await prisma.outboundMessage.count({ where: { inReplyToId: m.id, type: "STAFF_REPLY" } })).toBe(1);
    expect((await prisma.messageIntake.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("ANSWERED");

    // An email from an address that is on file, received before anyone linked it.
    const mail = await prisma.messageIntake.create({ data: { channel: "EMAIL", fromAddress: `${TAG}-a@shop.example.test`.toLowerCase(), fromDisplayName: "Rudo Moyo", subject: "Order", bodyText: `Where is PO${TAG}A?`, receivedAt: new Date() }, select: { id: true } });
    const s = await suggestReply(mail.id, ids.admin);
    expect(s).toMatchObject({ ok: true, draft: expect.stringContaining(`ORD-${TAG}-A`) });
    expect(await prisma.outboundMessage.count({ where: { inReplyToId: mail.id } })).toBe(0);
    if (process.env.CHANNEL_EMAIL_PROVIDER !== "live") expect(await sendStaffReply(mail.id, { key: "reply-0002", text: "Hello" }, ids.admin)).toMatchObject({ ok: false, status: 409, message: expect.stringContaining("not connected") });
    expect((await customerConversation(P.customerId)).some((c) => c.channel === "EMAIL")).toBe(true);
    const stranger = await prisma.messageIntake.create({ data: { channel: "EMAIL", fromAddress: `${TAG}@nowhere.example.test`, bodyText: `Where is PO${TAG}A?`, receivedAt: new Date() }, select: { id: true } });
    expect(await suggestReply(stranger.id, ids.admin)).toMatchObject({ ok: false, status: 409 });
    await prisma.messageIntake.delete({ where: { id: stranger.id } });
  });
});
