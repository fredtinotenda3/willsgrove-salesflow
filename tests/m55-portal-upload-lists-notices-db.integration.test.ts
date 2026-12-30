import { describe, it, expect, beforeAll, afterAll } from "vitest";

/**
 * Milestone 55 -- customer portal on the database: PO upload through the staff intake and matcher, lines that wait for
 * the customer, the file never becoming staff intake work or a second order, saved lists, frequently ordered products
 * and customer notifications worked out from recorded events. Written to break it, with a second customer trying to
 * reach the first one's things throughout.
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production).
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
let poNo = 0; // M82: one order per customer PO
const TAG = `M55T${Date.now().toString(36).toUpperCase()}`;
const tag = TAG.toLowerCase();
const PASSWORD = "Green butternut basket 2026";
const ORIGIN = "https://salesflow.example.test";
const setEnv = (k: string, v: string | undefined) => {
  const env = process.env as Record<string, string | undefined>;
  if (v === undefined) delete env[k];
  else env[k] = v;
};

type Principal = import("@/lib/portal/session").PortalPrincipal;

describe.skipIf(!RUN)("M55 portal upload, saved lists and notifications on the database", () => {
  const ids = { admin: "", custA: "", custB: "", butternut: "", tomato: "", onion: "", gone: "" };
  const accounts = { a: "", b: "" };
  let A: Principal;
  let B: Principal;
  const admin = () => ({ id: ids.admin, role: "ADMINISTRATOR" });

  async function principalFor(accountId: string): Promise<Principal> {
    const { createPortalSession, resolvePortalSession } = await import("@/lib/portal/session");
    const { cookieValue } = await createPortalSession({ accountId });
    const p = await resolvePortalSession(cookieValue);
    if (!p) throw new Error("no portal session");
    return p;
  }
  async function account(customerId: string, email: string): Promise<string> {
    const { invitePortalAccount, acceptPortalLink } = await import("@/lib/portal/accounts");
    const inv = await invitePortalAccount({ customerId, email, name: "Buyer" }, admin(), ORIGIN);
    if (!inv.ok) throw new Error(inv.message);
    const r = await acceptPortalLink(inv.link.split("/").pop()!, "INVITE", PASSWORD, `ip-${tag}`);
    if (!r.ok) throw new Error(r.message);
    return inv.accountId;
  }
  const csv = (rows: string[][]) => Buffer.from(["Description,Qty,Unit", ...rows.map((r) => r.join(","))].join("\n"), "utf-8");
  async function upload(p: Principal, rows: string[][]) {
    const { uploadPurchaseOrder } = await import("@/lib/portal/upload");
    return uploadPurchaseOrder(p, { bytes: csv(rows), fileName: "our-po.csv", mimeType: "text/csv" });
  }
  /** M56: a submission needs a PO number, a delivery date and a delivery address, as staff orders do. */
  async function completeDraft(p: Principal, draftId: string) {
    const { getDraft, saveDraft } = await import("@/lib/portal/ordering");
    const d = (await getDraft(p, draftId))!;
    const s = await saveDraft(p, draftId, {
      customerPoReference: d.customerPoReference ?? `PO-${TAG}-${++poNo}`,
      requestedDeliveryDate: "2099-01-05",
      deliveryAddress: d.deliveryAddress ?? "12 Test Road, Harare",
      lines: d.lines.map((l) => ({ productId: l.productId, quantity: l.quantity, unit: l.unit, description: l.description, customerPrice: l.customerPrice })),
    });
    if (!s.ok) throw new Error(s.message);
  }
  async function submit(p: Principal, lines: { productId: string; quantity: string }[]) {
    const { createDraft, submitDraft } = await import("@/lib/portal/ordering");
    const d = await createDraft(p, lines);
    if (!d.ok) throw new Error(d.message);
    await completeDraft(p, d.id);
    const r = await submitDraft(p, d.id);
    if (!r.ok) throw new Error(r.message);
    return r.orderId;
  }

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    ids.admin = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${tag}-admin@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    const customer = (s: string) => prisma.customer.create({ data: { name: `${TAG} ${s}`, sapCustomerCode: `${TAG}-${s}`, currencyCode: "USD", accountManagerId: ids.admin }, select: { id: true } }).then((c) => c.id);
    ids.custA = await customer("A");
    ids.custB = await customer("B");
    const product = (name: string, unit: string, extra: object = {}) =>
      prisma.product.create({ data: { sapItemCode: `${TAG}${name.replace(/\W/g, "").toUpperCase()}`, itemName: `${TAG} ${name}`, unitOfMeasure: unit, ...extra }, select: { id: true } }).then((p) => p.id);
    ids.butternut = await product("butternut large", "KG");
    ids.tomato = await product("tomato box", "BOX");
    ids.onion = await product("onion red pocket", "POC");
    ids.gone = await product("lettuce iceberg", "EA");
    // M56: accepting needs every line priced.
    for (const customerId of [ids.custA, ids.custB]) for (const productId of [ids.butternut, ids.tomato, ids.onion, ids.gone]) await prisma.customerProductPrice.create({ data: { customerId, productId, currencyCode: "USD", unitPrice: "1.0000" } });
    accounts.a = await account(ids.custA, `${tag}-a@example.test`);
    accounts.b = await account(ids.custB, `${tag}-b@example.test`);
    A = await principalFor(accounts.a);
    B = await principalFor(accounts.b);
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const orders = (await prisma.customerOrder.findMany({ where: { customerId: { in: [ids.custA, ids.custB] } }, select: { id: true } })).map((o) => o.id);
    const drafts = await prisma.portalDraft.findMany({ where: { customerId: { in: [ids.custA, ids.custB] } }, select: { sourceDocumentId: true } });
    const docIds = drafts.map((d) => d.sourceDocumentId).filter((x): x is string => Boolean(x));
    await prisma.portalDraft.deleteMany({ where: { customerId: { in: [ids.custA, ids.custB] } } });
    await prisma.notification.deleteMany({ where: { OR: orders.map((id) => ({ link: { startsWith: `/orders/${id}` } })) } });
    await prisma.auditEvent.deleteMany({ where: { OR: [{ entityId: { in: [...orders, ...docIds, accounts.a, accounts.b] } }, { actorId: ids.admin }] } });
    await prisma.extractionRun.deleteMany({ where: { documentId: { in: docIds } } });
    await prisma.orderDocument.deleteMany({ where: { id: { in: docIds } } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orders } } }); // notices cascade
    await prisma.portalAccount.deleteMany({ where: { customerId: { in: [ids.custA, ids.custB] } } }); // lists, sessions cascade
    await prisma.portalAuthAttempt.deleteMany({ where: { key: { contains: tag } } });
    await prisma.portalAuthAttempt.deleteMany({ where: { key: { in: [`upload:${accounts.a}`, `upload:${accounts.b}`] } } });
    await prisma.customerProductPrice.deleteMany({ where: { customerId: { in: [ids.custA, ids.custB] } } });
    await prisma.product.deleteMany({ where: { id: { in: [ids.butternut, ids.tomato, ids.onion, ids.gone] } } });
    await prisma.customer.deleteMany({ where: { id: { in: [ids.custA, ids.custB] } } });
    await prisma.user.deleteMany({ where: { id: ids.admin } });
  });

  // ------------------------------------------------------------------------------------------------------------
  describe("PO upload", () => {
    let draftId = "";
    let documentId = "";

    it("reads a CSV PO with the New order reader: confident lines go on the draft, everything else waits with a reason", async () => {
      const r = await upload(A, [
        [`${TAG} butternut large`, "5", "kgs"],
        [`${TAG} tomato box`, "2", "boxes"],
        [`${TAG} zzqv unknown thing`, "3", "kg"],
        [`${TAG} butternut large`, "lots", "kg"],
        [`${TAG} tomato box`, "3", "kg"],
        [`${TAG} butternut large`, "2", "kg"],
      ]);
      // M56: the New order reader skips a row with no readable quantity ("lots"), so five lines are read.
      expect(r).toMatchObject({ ok: true, added: 2, needsChoice: 3 });
      if (!r.ok) return;
      draftId = r.draftId;
      const { getDraft } = await import("@/lib/portal/ordering");
      const d = (await getDraft(A, draftId))!;
      expect(d.lines.map((l) => [l.productId, l.quantity])).toEqual([
        [ids.butternut, "5"],
        [ids.tomato, "2"],
      ]);
      expect(d.upload?.fileName).toBe("our-po.csv");
      documentId = d.upload!.documentId;
      const reasons = Object.fromEntries(d.pending.map((x) => [x.lineNumber, x.reason]));
      expect(["NO_MATCH", "UNSURE_MATCH"]).toContain(reasons[3]);
      expect(reasons[4]).toBe("UNIT"); // 3 kg of a product sold per BOX
      expect(reasons[5]).toBe("DUPLICATE");
      // M56: lines keep the customer's own wording and the unit written on the file.
      expect(d.lines.map((l) => [l.description, l.unit])).toEqual([
        [`${TAG} butternut large`, "KG"],
        [`${TAG} tomato box`, "BOX"],
      ]);
      expect(d.pending.every((x) => x.candidates.every((c) => c.name.startsWith(TAG) || c.name.length > 0))).toBe(true);
    });

    it("the file is not staff intake work and can never be reviewed into a second order", async () => {
      const { listPoIntakeDocuments } = await import("@/lib/po-intake-queries");
      const { getOrBuildReviewSession } = await import("@/lib/review/build-review-session");
      const { confirmReviewSession } = await import("@/lib/review/confirm-review");
      expect((await listPoIntakeDocuments(200)).some((d) => d.id === documentId)).toBe(false);
      expect(await getOrBuildReviewSession(documentId)).toMatchObject({ ok: false, status: 409 });
      expect(await confirmReviewSession(documentId, ids.admin, {} as never)).toMatchObject({ ok: false, status: 409 });
    });

    it("another customer cannot settle its lines or download its file", async () => {
      const { getDraft } = await import("@/lib/portal/ordering");
      const { resolveUploadLine, portalDocumentFor } = await import("@/lib/portal/upload");
      const pending = (await getDraft(A, draftId))!.pending;
      expect(await resolveUploadLine(B, draftId, pending[0]!.id, { drop: true })).toMatchObject({ ok: false, status: 404 });
      expect(await portalDocumentFor(B, documentId)).toBeNull();
      const own = await portalDocumentFor(A, documentId);
      expect(own?.bytes.toString("utf-8")).toContain("butternut large");
    });

    it("cannot be submitted while a line waits; a choice adds to an existing line; then it submits with the file attached", async () => {
      const { prisma } = await import("@/lib/prisma");
      const { getDraft, submitDraft } = await import("@/lib/portal/ordering");
      const { resolveUploadLine } = await import("@/lib/portal/upload");
      expect(await submitDraft(A, draftId)).toMatchObject({ ok: false, status: 409 });
      const pending = (await getDraft(A, draftId))!.pending;
      const byLine = (n: number) => pending.find((x) => x.lineNumber === n)!.id;
      expect(await resolveUploadLine(A, draftId, byLine(3), { productId: ids.onion, quantity: "0" })).toMatchObject({ ok: false, status: 400 });
      expect(await resolveUploadLine(A, draftId, byLine(3), { productId: ids.onion, quantity: "4" })).toMatchObject({ ok: true });
      expect(await resolveUploadLine(A, draftId, byLine(3), { drop: true })).toMatchObject({ ok: false, status: 409 }); // settled once
      expect(await resolveUploadLine(A, draftId, byLine(4), { drop: true })).toMatchObject({ ok: true });
      expect(await resolveUploadLine(A, draftId, byLine(5), { productId: ids.butternut, quantity: "2" })).toMatchObject({ ok: true }); // 5 + 2
      const d = (await getDraft(A, draftId))!;
      expect(d.pending).toEqual([]);
      expect(Object.fromEntries(d.lines.map((l) => [l.productId, l.quantity]))).toEqual({ [ids.butternut]: "7", [ids.tomato]: "2", [ids.onion]: "4" });

      await completeDraft(A, draftId);
      const r = await submitDraft(A, draftId);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const doc = await prisma.orderDocument.findUniqueOrThrow({ where: { id: documentId }, select: { orderId: true, status: true } });
      expect(doc).toEqual({ orderId: r.orderId, status: "CONFIRMED" });
      const order = await prisma.customerOrder.findUniqueOrThrow({ where: { id: r.orderId }, select: { status: true, originalSourceText: true, lines: { select: { productId: true } } } });
      expect(order.status).toBe("AWAITING_ACCEPTANCE");
      expect(order.originalSourceText).toContain("our-po.csv");
      expect(order.lines).toHaveLength(3);
      const { getOrder } = await import("@/lib/portal/ordering");
      expect((await getOrder(A, r.orderId))!.upload?.documentId).toBe(documentId);
    });

    it("refuses files it cannot read as an order; a scan without the vision reader is refused, never filled with sample lines", async () => {
      const { uploadPurchaseOrder } = await import("@/lib/portal/upload");
      expect(await uploadPurchaseOrder(A, { bytes: Buffer.from("hello"), fileName: "x.exe", mimeType: "application/octet-stream" })).toMatchObject({ ok: false });
      expect(await uploadPurchaseOrder(A, { bytes: Buffer.alloc(0), fileName: "e.csv", mimeType: "text/csv" })).toMatchObject({ ok: false, status: 400 });
      expect(await uploadPurchaseOrder(A, { bytes: Buffer.from("Colour,Size\n"), fileName: "x.csv", mimeType: "text/csv" })).toMatchObject({ ok: false, status: 422 });
      const pdf = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");
      const key = process.env.ANTHROPIC_API_KEY;
      setEnv("ANTHROPIC_API_KEY", undefined);
      try {
        const r = await uploadPurchaseOrder(A, { bytes: pdf, fileName: "scan.pdf", mimeType: "application/pdf" });
        expect(r).toMatchObject({ ok: false, status: 422 });
        if (!r.ok) expect(r.message).toMatch(/scanned page/);
      } finally {
        setEnv("ANTHROPIC_API_KEY", key);
      }
    });

    it("limits uploads per login per hour", async () => {
      const { prisma } = await import("@/lib/prisma");
      await prisma.portalAuthAttempt.createMany({ data: Array.from({ length: 10 }, () => ({ key: `upload:${accounts.b}` })) });
      expect(await upload(B, [[`${TAG} tomato box`, "1", "box"]])).toMatchObject({ ok: false, status: 429 });
    });
  });

  // ------------------------------------------------------------------------------------------------------------
  describe("saved lists", () => {
    it("saves a draft as a list, refuses a duplicate name unless replacing, and orders from it without the products that are gone", async () => {
      const { prisma } = await import("@/lib/prisma");
      const { createDraft, getDraft } = await import("@/lib/portal/ordering");
      const { saveDraftAsList, getSavedList, draftFromList, listSavedLists, renameSavedList, deleteSavedList } = await import("@/lib/portal/lists");
      const d = await createDraft(A, [
        { productId: ids.tomato, quantity: "6" },
        { productId: ids.gone, quantity: "12" },
      ]);
      if (!d.ok) throw new Error(d.message);
      const s = await saveDraftAsList(A, d.id, "  Monday   order ", false);
      expect(s.ok).toBe(true);
      if (!s.ok) return;
      expect((await listSavedLists(A)).map((l) => l.name)).toEqual(["Monday order"]);
      expect(await saveDraftAsList(A, d.id, "Monday order", false)).toMatchObject({ ok: false, status: 409 });
      expect(await saveDraftAsList(A, d.id, "", false)).toMatchObject({ ok: false, status: 400 });

      // Other customers never reach it.
      expect(await getSavedList(B, s.id)).toBeNull();
      expect(await draftFromList(B, s.id)).toMatchObject({ ok: false, status: 404 });
      expect(await renameSavedList(B, s.id, "Mine now")).toMatchObject({ ok: false, status: 404 });
      expect(await deleteSavedList(B, s.id)).toMatchObject({ ok: false, status: 404 });
      expect(await saveDraftAsList(B, d.id, "Stolen", false)).toMatchObject({ ok: false, status: 404 });

      await prisma.product.update({ where: { id: ids.gone }, data: { status: "INACTIVE" } });
      const o = await draftFromList(A, s.id);
      expect(o).toMatchObject({ ok: true, copied: 1, skipped: 1 });
      if (!o.ok) return;
      expect((await getDraft(A, o.draftId))!.lines.map((l) => [l.productId, l.quantity])).toEqual([[ids.tomato, "6"]]);
      expect((await getSavedList(A, s.id))!.lines).toHaveLength(2); // the list keeps both

      const d2 = await createDraft(A, [{ productId: ids.onion, quantity: "1.5" }]);
      if (!d2.ok) throw new Error(d2.message);
      expect(await saveDraftAsList(A, d2.id, "Monday order", true)).toMatchObject({ ok: true, id: s.id });
      expect((await getSavedList(A, s.id))!.lines.map((l) => [l.productId, l.quantity])).toEqual([[ids.onion, "1.5"]]);
      await saveDraftAsList(A, d2.id, "Friday", false);
      expect(await renameSavedList(A, s.id, "Friday")).toMatchObject({ ok: false, status: 409 });
      expect(await renameSavedList(A, s.id, "Weekly")).toMatchObject({ ok: true });
      expect(await deleteSavedList(A, s.id)).toMatchObject({ ok: true });
      expect(await getSavedList(A, s.id)).toBeNull();
    });
  });

  // ------------------------------------------------------------------------------------------------------------
  describe("frequent products", () => {
    it("ranks this customer's products by number of orders, with the latest quantity, ignoring rejected orders and other customers", async () => {
      const { prisma } = await import("@/lib/prisma");
      const { rejectPortalOrder } = await import("@/lib/portal/acceptance");
      const { frequentProducts } = await import("@/lib/portal/lists");
      await prisma.product.update({ where: { id: ids.gone }, data: { status: "ACTIVE" } });
      const C = await principalFor(accounts.b);
      await submit(C, [{ productId: ids.tomato, quantity: "9" }]);
      await submit(C, [{ productId: ids.tomato, quantity: "4" }, { productId: ids.onion, quantity: "2" }]);
      const rejected = await submit(C, [{ productId: ids.gone, quantity: "50" }, { productId: ids.gone === ids.onion ? ids.tomato : ids.onion, quantity: "1" }]);
      await rejectPortalOrder(rejected, "Not today, sorry about that.", admin());
      const f = await frequentProducts(C);
      expect(f.map((x) => [x.productId, x.orders, x.lastQuantity])).toEqual([
        [ids.tomato, 2, "4"],
        [ids.onion, 1, "2"],
      ]);
      expect(f.every((x) => x.price === null)).toBe(true); // prices are off for this customer
      expect((await frequentProducts(A)).some((x) => x.productId === ids.tomato && x.orders === 2)).toBe(false);
    });
  });

  // ------------------------------------------------------------------------------------------------------------
  describe("customer notifications", () => {
    it("come only from recorded events, once each, never for orders before the login existed, and only to their own login", async () => {
      const { prisma } = await import("@/lib/prisma");
      const { acceptPortalOrder, rejectPortalOrder } = await import("@/lib/portal/acceptance");
      const { syncPortalNotifications, listNotices, unreadNoticeCount, markNoticesRead } = await import("@/lib/portal/notifications");
      const { generateOrderReference } = await import("@/lib/orders");

      const before = await prisma.customerOrder.create({
        data: { reference: generateOrderReference(), customerId: ids.custA, createdById: ids.admin, source: "MANUAL", status: "CANCELLED", currency: "USD", createdAt: new Date(Date.now() - 30 * 86_400_000) },
        select: { id: true },
      });
      await prisma.orderStatusHistory.create({ data: { orderId: before.id, toStatus: "CANCELLED", changedById: ids.admin } });

      const waiting = await submit(A, [{ productId: ids.tomato, quantity: "1" }]);
      const accepted = await submit(A, [{ productId: ids.tomato, quantity: "2" }]);
      const rejected = await submit(A, [{ productId: ids.tomato, quantity: "3" }]);
      const cancelled = await submit(A, [{ productId: ids.tomato, quantity: "4" }]);
      await acceptPortalOrder(accepted, admin());
      await rejectPortalOrder(rejected, "We cannot deliver to that address.", admin());
      await acceptPortalOrder(cancelled, admin());
      await prisma.customerOrder.update({ where: { id: cancelled }, data: { status: "CANCELLED" } });
      await prisma.orderStatusHistory.create({ data: { orderId: cancelled, fromStatus: "RECEIVED", toStatus: "CANCELLED", changedById: ids.admin } });

      await syncPortalNotifications(A, { force: true });
      const notices = await listNotices(A);
      const got = notices.filter((n) => [waiting, accepted, rejected, cancelled, before.id].includes(n.orderId)).map((n) => `${n.orderId === accepted ? "accepted" : n.orderId === rejected ? "rejected" : n.orderId === cancelled ? "cancelled" : n.orderId === waiting ? "waiting" : "before"}:${n.kind}`).sort();
      expect(got).toEqual(["accepted:ACCEPTED", "cancelled:ACCEPTED", "cancelled:CANCELLED", "rejected:REJECTED"].sort());

      const count = await prisma.portalNotification.count({ where: { accountId: accounts.a } });
      await syncPortalNotifications(A, { force: true });
      expect(await prisma.portalNotification.count({ where: { accountId: accounts.a } })).toBe(count); // never repeated

      expect((await listNotices(B)).some((n) => [accepted, rejected, cancelled].includes(n.orderId))).toBe(false);
      const unread = await unreadNoticeCount(A);
      expect(unread).toBeGreaterThanOrEqual(4);
      const mine = notices.map((n) => n.id);
      expect(await markNoticesRead(B, mine)).toBe(0); // another login cannot mark them
      expect(await markNoticesRead(A, [mine[0]!])).toBe(1);
      expect(await unreadNoticeCount(A)).toBe(unread - 1);
      await markNoticesRead(A);
      expect(await unreadNoticeCount(A)).toBe(0);
    });

    it("runs at most once a minute per login unless forced", async () => {
      const { prisma } = await import("@/lib/prisma");
      const { syncPortalNotifications } = await import("@/lib/portal/notifications");
      const { acceptPortalOrder } = await import("@/lib/portal/acceptance");
      await syncPortalNotifications(A, { force: true });
      const o = await submit(A, [{ productId: ids.onion, quantity: "1" }]);
      await acceptPortalOrder(o, admin());
      expect(await syncPortalNotifications(A)).toBe(0); // throttled
      expect(await prisma.portalNotification.count({ where: { orderId: o } })).toBe(0);
      await prisma.portalAccount.update({ where: { id: accounts.a }, data: { notificationsSyncedAt: new Date(Date.now() - 61_000) } });
      expect(await syncPortalNotifications(A)).toBe(1);
    });
  });
});
