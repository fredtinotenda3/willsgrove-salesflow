import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";

/**
 * Milestone 54 -- the customer portal on the database, written to break it: invitations and single-use links,
 * sign-in and its limits, the wall between staff and portal sessions, one customer never reaching another's drafts
 * or orders, submission into the workflow behind staff acceptance, picking blocked until then, rejection reasons,
 * prices hidden unless switched on, and "order again".
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production).
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
let poNo = 0; // M82: one order per customer PO
const TAG = `M54T${Date.now().toString(36).toUpperCase()}`;
const tag = TAG.toLowerCase();
const GOOD_PASSWORD = "Green butternut basket 2026";
const ORIGIN = "https://salesflow.example.test";

type Principal = import("@/lib/portal/session").PortalPrincipal;

describe.skipIf(!RUN)("M54 customer portal on the database", () => {
  const ids = { admin: "", manager: "", sales: "", accountManager: "", custA: "", custB: "", prodApple: "", prodPear: "", prodGone: "", prodDemo: "" };
  const accounts = { a: "", b: "" };
  const emails = { a: `${tag}-a@example.test`, b: `${tag}-b@example.test` };
  const orderIds: string[] = [];
  const admin = () => ({ id: ids.admin, role: "ADMINISTRATOR" });

  async function principalFor(accountId: string): Promise<{ principal: Principal; cookie: string }> {
    const { createPortalSession, resolvePortalSession } = await import("@/lib/portal/session");
    const { cookieValue } = await createPortalSession({ accountId, ipAddress: "10.0.0.1" });
    const principal = await resolvePortalSession(cookieValue);
    if (!principal) throw new Error("portal session did not resolve");
    return { principal, cookie: cookieValue };
  }

  async function inviteAndActivate(customerId: string, email: string, name: string): Promise<string> {
    const { invitePortalAccount, acceptPortalLink } = await import("@/lib/portal/accounts");
    const inv = await invitePortalAccount({ customerId, email, name }, admin(), ORIGIN);
    if (!inv.ok) throw new Error(inv.message);
    const token = inv.link.split("/").pop()!;
    const ok = await acceptPortalLink(token, "INVITE", GOOD_PASSWORD, `ip-${tag}-setup`);
    if (!ok.ok) throw new Error(ok.message);
    return inv.accountId;
  }

  async function submittedOrder(p: Principal, lines: { productId: string; quantity: string }[]) {
    const { createDraft, saveDraft, submitDraft } = await import("@/lib/portal/ordering");
    const d = await createDraft(p);
    if (!d.ok) throw new Error(d.message);
    const s = await saveDraft(p, d.id, { customerPoReference: `PO-${TAG}-${++poNo}`, deliveryInstructions: "Back gate, before 10am", requestedDeliveryDate: "2099-01-05", deliveryAddress: "Stand 24, Cnr Manda, Rusape", lines });
    if (!s.ok) throw new Error(s.message);
    const r = await submitDraft(p, d.id);
    if (!r.ok) throw new Error(r.message);
    orderIds.push(r.orderId);
    return { draftId: d.id, ...r };
  }

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const user = (suffix: string, role: "ADMINISTRATOR" | "SALES_MANAGER" | "SALESPERSON") =>
      prisma.user.create({ data: { name: `${TAG} ${suffix}`, email: `${tag}-${suffix}@example.test`, passwordHash: "x", role }, select: { id: true } }).then((u) => u.id);
    ids.admin = await user("admin", "ADMINISTRATOR");
    ids.manager = await user("manager", "SALES_MANAGER");
    ids.sales = await user("sales", "SALESPERSON");
    ids.accountManager = await user("am", "SALESPERSON");
    const customer = (suffix: string) =>
      prisma.customer.create({ data: { name: `${TAG} ${suffix}`, sapCustomerCode: `${TAG}-${suffix}`, currencyCode: "USD", accountManagerId: ids.accountManager }, select: { id: true } }).then((c) => c.id);
    ids.custA = await customer("A");
    ids.custB = await customer("B");
    const product = (code: string, extra: object = {}) =>
      prisma.product.create({ data: { sapItemCode: `${TAG}${code}`, itemName: `${TAG} ${code.toLowerCase()} fresh`, unitOfMeasure: "KG", ...extra }, select: { id: true } }).then((p) => p.id);
    ids.prodApple = await product("APPLE");
    ids.prodPear = await product("PEAR");
    ids.prodGone = await product("GONE");
    ids.prodDemo = await product("DEMO", { isDemo: true });
    await prisma.customerProductPrice.create({ data: { customerId: ids.custA, productId: ids.prodApple, currencyCode: "USD", unitPrice: "2.5000" } });
    // M56: accepting needs every line priced, as a staff order does.
    for (const productId of [ids.prodPear, ids.prodGone]) await prisma.customerProductPrice.create({ data: { customerId: ids.custA, productId, currencyCode: "USD", unitPrice: "1.0000" } });
    accounts.a = await inviteAndActivate(ids.custA, emails.a, "Ana Buyer");
    accounts.b = await inviteAndActivate(ids.custB, emails.b, "Ben Buyer");
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const allOrders = await prisma.customerOrder.findMany({ where: { customerId: { in: [ids.custA, ids.custB] } }, select: { id: true } });
    const oIds = allOrders.map((o) => o.id);
    await prisma.portalDraft.deleteMany({ where: { customerId: { in: [ids.custA, ids.custB] } } }); // lines cascade
    await prisma.notification.deleteMany({ where: { OR: oIds.map((id) => ({ link: { startsWith: `/orders/${id}` } })) } });
    const sessions = await prisma.pickingSession.findMany({ where: { orderId: { in: oIds } }, select: { id: true } });
    await prisma.pickingLine.deleteMany({ where: { pickingSessionId: { in: sessions.map((s) => s.id) } } });
    await prisma.pickingSession.deleteMany({ where: { orderId: { in: oIds } } });
    await prisma.auditEvent.deleteMany({ where: { OR: [{ entityId: { in: [...oIds, accounts.a, accounts.b, ids.custA, ids.custB] } }, { actorId: { in: [ids.admin, ids.manager, ids.sales] } }] } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: oIds } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: oIds } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: oIds } } });
    await prisma.portalAccount.deleteMany({ where: { customerId: { in: [ids.custA, ids.custB] } } }); // sessions and tokens cascade
    await prisma.portalAuthAttempt.deleteMany({ where: { key: { contains: tag } } });
    await prisma.customerProductPrice.deleteMany({ where: { customerId: { in: [ids.custA, ids.custB] } } });
    await prisma.customerProductPriceHistory.deleteMany({ where: { customerId: { in: [ids.custA, ids.custB] } } });
    await prisma.product.deleteMany({ where: { id: { in: [ids.prodApple, ids.prodPear, ids.prodGone, ids.prodDemo] } } });
    await prisma.customer.deleteMany({ where: { id: { in: [ids.custA, ids.custB] } } });
    await prisma.user.deleteMany({ where: { id: { in: [ids.admin, ids.manager, ids.sales, ids.accountManager] } } });
  });

  // ------------------------------------------------------------------------------------------------------------
  describe("accounts and links", () => {
    it("only managers and administrators manage logins; one login per customer; one email per login", async () => {
      const { invitePortalAccount } = await import("@/lib/portal/accounts");
      const bySales = await invitePortalAccount({ customerId: ids.custA, email: `${tag}-x@example.test`, name: "X" }, { id: ids.sales, role: "SALESPERSON" }, ORIGIN);
      expect(bySales).toMatchObject({ ok: false, status: 403 });
      const second = await invitePortalAccount({ customerId: ids.custA, email: `${tag}-y@example.test`, name: "Y" }, admin(), ORIGIN);
      expect(second.ok).toBe(false);
      const { prisma } = await import("@/lib/prisma");
      const c = await prisma.customer.create({ data: { name: `${TAG} C`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" }, select: { id: true } });
      try {
        const sameEmail = await invitePortalAccount({ customerId: c.id, email: emails.a.toUpperCase(), name: "Ana again" }, admin(), ORIGIN);
        expect(sameEmail).toMatchObject({ ok: false });
        if (!sameEmail.ok) expect(sameEmail.message).toMatch(/own email/i);
      } finally {
        await prisma.customer.delete({ where: { id: c.id } });
      }
    });

    it("a link works once, is stored only as a hash, and an expired link is refused", async () => {
      const { prisma } = await import("@/lib/prisma");
      const { issuePortalLink, acceptPortalLink, checkPortalLink } = await import("@/lib/portal/accounts");
      const r = await issuePortalLink(accounts.a, admin(), ORIGIN);
      expect(r).toMatchObject({ ok: true, kind: "RESET" }); // A already has a password
      if (!r.ok) return;
      const token = r.link.split("/").pop()!;
      expect(r.link.startsWith(`${ORIGIN}/portal/reset/`)).toBe(true);
      expect(await prisma.portalToken.count({ where: { tokenHash: token } })).toBe(0);
      expect(await checkPortalLink(token, "INVITE")).toMatchObject({ ok: false }); // wrong kind
      expect(await acceptPortalLink(token, "RESET", "short", `ip-${tag}-1`)).toMatchObject({ ok: false, status: 400 });
      expect(await acceptPortalLink(token, "RESET", GOOD_PASSWORD, `ip-${tag}-1`)).toMatchObject({ ok: true });
      expect(await acceptPortalLink(token, "RESET", GOOD_PASSWORD, `ip-${tag}-1`)).toMatchObject({ ok: false });

      const r2 = await issuePortalLink(accounts.a, admin(), ORIGIN);
      if (!r2.ok) throw new Error(r2.message);
      const token2 = r2.link.split("/").pop()!;
      const r3 = await issuePortalLink(accounts.a, admin(), ORIGIN); // a new link replaces the old one
      if (!r3.ok) throw new Error(r3.message);
      expect(await checkPortalLink(token2, "RESET")).toMatchObject({ ok: false });
      await prisma.portalToken.updateMany({ where: { accountId: accounts.a, usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
      expect(await acceptPortalLink(r3.link.split("/").pop()!, "RESET", GOOD_PASSWORD, `ip-${tag}-1`)).toMatchObject({ ok: false });
    });

    it("signs in with the right password only, the same answer for an unknown email, and locks after repeated failures", async () => {
      const { verifyPortalLogin } = await import("@/lib/portal/accounts");
      expect(await verifyPortalLogin(` ${emails.b.toUpperCase()} `, GOOD_PASSWORD, `ip-${tag}-2`)).toMatchObject({ ok: true, accountId: accounts.b });
      const wrong = await verifyPortalLogin(emails.b, "not the password at all", `ip-${tag}-2`);
      const unknown = await verifyPortalLogin(`${tag}-nobody@example.test`, "not the password at all", `ip-${tag}-2`);
      expect(wrong).toEqual(unknown);
      for (let i = 0; i < 8; i++) await verifyPortalLogin(`${tag}-lock@example.test`, "wrong", `ip-${tag}-3-${i}`);
      expect(await verifyPortalLogin(`${tag}-lock@example.test`, "wrong", `ip-${tag}-3-x`)).toMatchObject({ ok: false, status: 429 });
    });

    it("the login route sets an httpOnly portal cookie and refuses a foreign origin", async () => {
      process.env.APP_BASE_URL = ORIGIN;
      const { POST } = await import("@/app/api/portal/login/route");
      const req = (origin: string) =>
        new NextRequest(`${ORIGIN}/api/portal/login`, { method: "POST", headers: { "content-type": "application/json", origin, "x-forwarded-for": `ip-${tag}-4` }, body: JSON.stringify({ email: emails.b, password: GOOD_PASSWORD }) });
      expect((await POST(req("https://evil.example"))).status).toBe(403);
      const res = await POST(req(ORIGIN));
      expect(res.status).toBe(200);
      const setCookie = res.headers.get("set-cookie") ?? "";
      expect(setCookie).toMatch(/^sf_portal=/);
      expect(setCookie.toLowerCase()).toContain("httponly");
      expect(setCookie.toLowerCase()).toContain("samesite=lax");
    });
  });

  // ------------------------------------------------------------------------------------------------------------
  describe("sessions", () => {
    it("a portal cookie is not a staff session, and a staff cookie is not a portal session", async () => {
      const { createSession, resolveSession } = await import("@/lib/auth/session");
      const { resolvePortalSession } = await import("@/lib/portal/session");
      const { cookie } = await principalFor(accounts.b);
      expect(await resolveSession(cookie)).toBeNull();
      const staff = await createSession({ userId: ids.sales });
      expect(await resolvePortalSession(staff.cookieValue)).toBeNull();
      expect(await resolvePortalSession("garbage")).toBeNull();
    });

    it("disabling a login signs it out at once and blocks sign-in; enabling allows sign-in again", async () => {
      const { resolvePortalSession } = await import("@/lib/portal/session");
      const { setPortalAccountEnabled, verifyPortalLogin } = await import("@/lib/portal/accounts");
      const { cookie } = await principalFor(accounts.b);
      expect(await setPortalAccountEnabled(accounts.b, false, { id: ids.sales, role: "SALESPERSON" })).toMatchObject({ ok: false, status: 403 });
      expect(await setPortalAccountEnabled(accounts.b, false, admin())).toMatchObject({ ok: true });
      expect(await resolvePortalSession(cookie)).toBeNull();
      expect(await verifyPortalLogin(emails.b, GOOD_PASSWORD, `ip-${tag}-5`)).toMatchObject({ ok: false, status: 403 });
      expect(await setPortalAccountEnabled(accounts.b, true, admin())).toMatchObject({ ok: true });
      expect(await resolvePortalSession(cookie)).toBeNull(); // the old session stays revoked
      expect(await verifyPortalLogin(emails.b, GOOD_PASSWORD, `ip-${tag}-5`)).toMatchObject({ ok: true });
    });

    it("an inactive customer's portal session stops working", async () => {
      const { prisma } = await import("@/lib/prisma");
      const { resolvePortalSession } = await import("@/lib/portal/session");
      const { cookie } = await principalFor(accounts.b);
      await prisma.customer.update({ where: { id: ids.custB }, data: { status: "INACTIVE" } });
      try {
        expect(await resolvePortalSession(cookie)).toBeNull();
      } finally {
        await prisma.customer.update({ where: { id: ids.custB }, data: { status: "ACTIVE" } });
      }
    });
  });

  // ------------------------------------------------------------------------------------------------------------
  describe("catalogue and prices", () => {
    it("lists orderable products only; prices are hidden until switched on for that customer", async () => {
      const { searchCatalogue } = await import("@/lib/portal/ordering");
      const { setPortalPricesVisible } = await import("@/lib/portal/accounts");
      const { principal } = await principalFor(accounts.a);
      const hidden = await searchCatalogue(principal, `${TAG} fresh`);
      // Names holding every word come first (then names holding some words); never the demo product.
      expect(hidden.items.slice(0, 3).map((i) => i.id).sort()).toEqual([ids.prodApple, ids.prodPear, ids.prodGone].sort());
      expect(hidden.items.some((i) => i.id === ids.prodDemo)).toBe(false);
      expect((await searchCatalogue(principal, `${TAG} demo`)).items.some((i) => i.id === ids.prodDemo)).toBe(false);
      expect((await searchCatalogue(principal, "a")).items).toEqual([]);
      expect(hidden.items.every((i) => i.price === null)).toBe(true);
      expect(JSON.stringify(hidden)).not.toContain(`${TAG}APPLE`); // SAP codes are not shown

      expect(await setPortalPricesVisible(ids.custA, true, { id: ids.sales, role: "SALESPERSON" })).toMatchObject({ ok: false, status: 403 });
      await setPortalPricesVisible(ids.custA, true, admin());
      try {
        const { principal: p2 } = await principalFor(accounts.a);
        expect(p2.pricesVisible).toBe(true);
        const shown = await searchCatalogue(p2, `${TAG} apple`);
        expect(shown.items[0]!.id).toBe(ids.prodApple);
        expect(Number(shown.items[0]!.price)).toBe(2.5);
        expect(shown.currency).toBe("USD");
        const { principal: pb } = await principalFor(accounts.b);
        expect((await searchCatalogue(pb, `${TAG} apple`)).items[0]!.price).toBeNull(); // B never sees A's switch or A's price
      } finally {
        await setPortalPricesVisible(ids.custA, false, admin());
      }
    });
  });

  // ------------------------------------------------------------------------------------------------------------
  describe("drafts, submission and acceptance", () => {
    it("refuses bad lines: unknown, demo or unusable products and bad quantities", async () => {
      const { createDraft, saveDraft } = await import("@/lib/portal/ordering");
      const { principal } = await principalFor(accounts.a);
      const d = await createDraft(principal);
      if (!d.ok) throw new Error(d.message);
      expect(await saveDraft(principal, d.id, { lines: [{ productId: ids.prodDemo, quantity: "1" }] })).toMatchObject({ ok: false });
      expect(await saveDraft(principal, d.id, { lines: [{ productId: "c".padEnd(25, "x"), quantity: "1" }] })).toMatchObject({ ok: false });
      for (const q of ["0", "-1", "1.23456", "abc", "1e3", "1234567"]) expect(await saveDraft(principal, d.id, { lines: [{ productId: ids.prodApple, quantity: q }] })).toMatchObject({ ok: false, status: 400 });
      expect(await saveDraft(principal, d.id, { lines: [{ productId: ids.prodApple, quantity: "12.5" }] })).toMatchObject({ ok: true });
    });

    it("one customer cannot read, change, submit or delete another customer's draft, nor read or copy their order", async () => {
      const { createDraft, saveDraft, getDraft, submitDraft, deleteDraft, getOrder, reorder, listOrders } = await import("@/lib/portal/ordering");
      const { principal: a } = await principalFor(accounts.a);
      const { principal: b } = await principalFor(accounts.b);
      const d = await createDraft(a);
      if (!d.ok) throw new Error(d.message);
      await saveDraft(a, d.id, { lines: [{ productId: ids.prodApple, quantity: "3" }] });
      expect(await getDraft(b, d.id)).toBeNull();
      expect(await saveDraft(b, d.id, { lines: [{ productId: ids.prodPear, quantity: "99" }] })).toMatchObject({ ok: false, status: 404 });
      expect(await submitDraft(b, d.id)).toMatchObject({ ok: false, status: 404 });
      expect(await deleteDraft(b, d.id)).toMatchObject({ ok: false, status: 404 });
      expect((await getDraft(a, d.id))!.lines).toEqual([expect.objectContaining({ productId: ids.prodApple, quantity: "3" })]);

      const order = await submittedOrder(a, [{ productId: ids.prodApple, quantity: "4" }]);
      expect(await getOrder(b, order.orderId)).toBeNull();
      expect(await reorder(b, order.orderId)).toMatchObject({ ok: false, status: 404 });
      expect((await listOrders(b, {})).rows.some((r) => r.id === order.orderId)).toBe(false);
      expect((await listOrders(a, {})).rows.some((r) => r.id === order.orderId)).toBe(true);
    });

    it("submitting creates one order awaiting acceptance, notifies staff, and blocks picking until accepted", async () => {
      const { prisma } = await import("@/lib/prisma");
      const { submitDraft, getOrder } = await import("@/lib/portal/ordering");
      const { startPickingSession } = await import("@/lib/picking/start-picking");
      const { acceptPortalOrder } = await import("@/lib/portal/acceptance");
      const { principal } = await principalFor(accounts.a);
      const r = await submittedOrder(principal, [
        { productId: ids.prodApple, quantity: "10" },
        { productId: ids.prodPear, quantity: "2.5" },
      ]);
      const again = await submitDraft(principal, r.draftId);
      expect(again).toMatchObject({ ok: true, orderId: r.orderId });
      expect(await prisma.customerOrder.count({ where: { idempotencyKey: `portal-draft:${r.draftId}` } })).toBe(1);

      const o = await prisma.customerOrder.findUniqueOrThrow({ where: { id: r.orderId }, select: { status: true, source: true, portalAccountId: true, customerId: true, customerPoReference: true, originalSourceText: true, lines: { select: { requestedQuantity: true } } } });
      expect(o).toMatchObject({ status: "AWAITING_ACCEPTANCE", source: "CUSTOMER_PORTAL", portalAccountId: accounts.a, customerId: ids.custA, customerPoReference: expect.stringContaining(`PO-${TAG}`) });
      expect(o.originalSourceText).toContain("Back gate");
      expect(o.lines).toHaveLength(2);

      const notified = await prisma.notification.findMany({ where: { link: `/orders/${r.orderId}#accept-order`, type: "PORTAL_ORDER_SUBMITTED" }, select: { userId: true } });
      const who = new Set(notified.map((n) => n.userId));
      expect(who.has(ids.admin) && who.has(ids.manager) && who.has(ids.accountManager)).toBe(true);
      expect(who.has(ids.sales)).toBe(false);

      expect((await getOrder(principal, r.orderId))!.tracking.current).toMatch(/waiting for Willsgrove/);
      const blocked = await startPickingSession(r.orderId, ids.sales);
      expect(blocked).toMatchObject({ ok: false });

      expect(await acceptPortalOrder(r.orderId, { id: ids.sales, role: "SALESPERSON" })).toMatchObject({ ok: true });
      expect(await acceptPortalOrder(r.orderId, { id: ids.sales, role: "SALESPERSON" })).toMatchObject({ ok: false, status: 409 });
      const accepted = await prisma.customerOrder.findUniqueOrThrow({ where: { id: r.orderId }, select: { status: true, acceptedById: true, acceptedAt: true } });
      expect(accepted).toMatchObject({ status: "RECEIVED", acceptedById: ids.sales });
      const view = await getOrder(principal, r.orderId);
      expect(view!.tracking.steps.find((s) => s.key === "ACCEPTED")!.done).toBe(true);
      const started = await startPickingSession(r.orderId, ids.sales);
      expect(started.ok).toBe(true);
    });

    it("a rejected order shows the customer the reason and stops; rejection needs a real reason", async () => {
      const { getOrder } = await import("@/lib/portal/ordering");
      const { rejectPortalOrder } = await import("@/lib/portal/acceptance");
      const { principal } = await principalFor(accounts.a);
      const r = await submittedOrder(principal, [{ productId: ids.prodApple, quantity: "1" }]);
      expect(await rejectPortalOrder(r.orderId, "no", admin())).toMatchObject({ ok: false, status: 400 });
      expect(await rejectPortalOrder(r.orderId, "We have no apples until Monday — please order again then.", admin())).toMatchObject({ ok: true });
      const view = await getOrder(principal, r.orderId);
      expect(view!.tracking).toMatchObject({ stopped: "REJECTED", current: "Not accepted" });
      expect(view!.rejectionReason).toContain("no apples until Monday");
      expect(view!.tracking.steps.every((s) => s.done)).toBe(true);
    });

    it("M67: an order sent back opens as a correction with its details and the marked lines, once", async () => {
      const { getDraft, getOrder, reorder, saveDraft } = await import("@/lib/portal/ordering");
      const { rejectPortalOrder } = await import("@/lib/portal/acceptance");
      const { listNotices } = await import("@/lib/portal/notifications");
      const { prisma } = await import("@/lib/prisma");
      const { principal } = await principalFor(accounts.a);
      const r = await submittedOrder(principal, [{ productId: ids.prodApple, quantity: "7" }]);
      const reason = "Please check the apples quantity.";
      expect(await rejectPortalOrder(r.orderId, reason, admin(), [9])).toMatchObject({ ok: false, status: 400 });
      expect(await rejectPortalOrder(r.orderId, reason, admin(), [1])).toMatchObject({ ok: true });
      expect(await getOrder(principal, r.orderId)).toMatchObject({ rejectionReason: reason, returnedLines: [1] });
      await prisma.portalAccount.update({ where: { id: principal.accountId }, data: { notificationsSyncedAt: null } });
      expect((await listNotices(principal)).find((n) => n.orderId === r.orderId)).toMatchObject({ kind: "REJECTED", reason });
      const c = await reorder(principal, r.orderId);
      if (!c.ok) throw new Error(c.message);
      const original = await prisma.customerOrder.findUniqueOrThrow({ where: { id: r.orderId }, select: { reference: true, customerPoReference: true, deliveryAddress: true } });
      const d = await getDraft(principal, c.draftId);
      expect(d).toMatchObject({ customerPoReference: original.customerPoReference, deliveryAddress: original.deliveryAddress, corrects: { reference: original.reference, reason } });
      expect(d!.lines.map((l) => [l.quantity, l.toFix])).toEqual([["7", true]]);
      // The mark stays while the customer works on it, and pressing the button again opens the same correction.
      await saveDraft(principal, c.draftId, { lines: [{ productId: ids.prodApple, quantity: "5" }] });
      expect((await getDraft(principal, c.draftId))!.lines[0]).toMatchObject({ quantity: "5", toFix: true });
      expect(await reorder(principal, r.orderId)).toMatchObject({ ok: true, draftId: c.draftId });
    });

    it("prices on an order are hidden from the customer unless switched on", async () => {
      const { getOrder } = await import("@/lib/portal/ordering");
      const { setPortalPricesVisible } = await import("@/lib/portal/accounts");
      const { principal } = await principalFor(accounts.a);
      const r = await submittedOrder(principal, [{ productId: ids.prodApple, quantity: "2" }]);
      const hidden = await getOrder(principal, r.orderId);
      expect(hidden!.value).toBeNull();
      expect(hidden!.lines.every((l) => l.unitPrice === null && l.value === null)).toBe(true);
      await setPortalPricesVisible(ids.custA, true, admin());
      try {
        const { principal: p2 } = await principalFor(accounts.a);
        const shown = await getOrder(p2, r.orderId);
        expect(shown!.lines[0]).toMatchObject({ unitPrice: "2.50", value: "5.00" });
      } finally {
        await setPortalPricesVisible(ids.custA, false, admin());
      }
    });

    it("order again copies what can still be ordered, says what it left out, and leaves the old order alone", async () => {
      const { prisma } = await import("@/lib/prisma");
      const { reorder, getDraft } = await import("@/lib/portal/ordering");
      const { principal } = await principalFor(accounts.a);
      const r = await submittedOrder(principal, [
        { productId: ids.prodApple, quantity: "7" },
        { productId: ids.prodGone, quantity: "1" },
      ]);
      await prisma.product.update({ where: { id: ids.prodGone }, data: { status: "INACTIVE" } });
      const before = await prisma.orderLine.findMany({ where: { orderId: r.orderId }, orderBy: { lineNumber: "asc" }, select: { requestedQuantity: true, productId: true } });
      const c = await reorder(principal, r.orderId);
      expect(c).toMatchObject({ ok: true, copied: 1, skipped: 1 });
      if (!c.ok) return;
      expect((await getDraft(principal, c.draftId))!.lines).toEqual([expect.objectContaining({ productId: ids.prodApple, quantity: "7" })]);
      const after = await prisma.orderLine.findMany({ where: { orderId: r.orderId }, orderBy: { lineNumber: "asc" }, select: { requestedQuantity: true, productId: true } });
      expect(after).toEqual(before);
    });
  });
});
