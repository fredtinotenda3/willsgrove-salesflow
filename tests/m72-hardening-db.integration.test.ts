import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Milestone 72 -- on a real database: the sign-in limit under simultaneous requests, who may import products, and the
 * switch for automatic customer messages. OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production).
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `m72t${Date.now().toString(36)}`;
const session = vi.hoisted(() => ({ role: "SALES_REP" as string | null }));
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
vi.mock("@/lib/auth/current-user", () => ({
  requireUserOrResponse: async (roles?: string[]) =>
    !session.role ? { ok: false, response: Response.json({}, { status: 401 }) } : roles && !roles.includes(session.role) ? { ok: false, response: Response.json({}, { status: 403 }) } : { ok: true, user: { id: "x", role: session.role } },
}));
vi.mock("@/lib/auth/csrf", () => ({ verifyCsrfOrigin: () => ({ ok: true }) }));

describe.skipIf(!RUN)("M72 hardening", () => {
  const email = `${TAG}@example.test`;
  const ids = { user: "", customer: "", order: "", dispatch: "" };
  let oldSetting: { value: unknown } | null = null;
  const KEY = "messages.autoCustomerMessages";

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { hashPassword } = await import("@/lib/auth/password");
    ids.user = (await prisma.user.create({ data: { name: TAG, email, passwordHash: await hashPassword("Right-password-72"), role: "SALES_MANAGER" }, select: { id: true } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: TAG, sapCustomerCode: TAG, email: `buyer-${email}`, isDemo: true }, select: { id: true } })).id;
    ids.order = (await prisma.customerOrder.create({ data: { reference: `ORD-${TAG}`, customerId: ids.customer, createdById: ids.user, source: "MANUAL", isDemo: true }, select: { id: true } })).id;
    oldSetting = await prisma.systemSetting.findUnique({ where: { key: KEY }, select: { value: true } });
    await prisma.systemSetting.deleteMany({ where: { key: KEY } });
  });
  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    await prisma.systemSetting.deleteMany({ where: { key: KEY } });
    if (oldSetting) await prisma.systemSetting.create({ data: { key: KEY, value: oldSetting.value as never } });
    await prisma.portalAuthAttempt.deleteMany({ where: { key: { contains: TAG } } });
    await prisma.portalAuthAttempt.deleteMany({ where: { key: { startsWith: "staff-login-ip:10.72." } } });
    await prisma.notification.deleteMany({ where: { message: { contains: TAG } } });
    await prisma.outboundMessage.deleteMany({ where: { customerId: ids.customer } });
    await prisma.customerOrder.deleteMany({ where: { id: ids.order } });
    await prisma.customer.deleteMany({ where: { id: ids.customer } });
    await prisma.session.deleteMany({ where: { userId: ids.user } });
    await prisma.user.deleteMany({ where: { id: ids.user } });
  });

  const login = async (password: string, ip: string) => {
    const { POST } = await import("@/app/api/auth/login/route");
    return POST(new NextRequest("http://localhost/api/auth/login", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ email, password }) }));
  };

  it("lets exactly the limit through when many attempts arrive at once", async () => {
    const { takeAttempt } = await import("@/lib/auth/rate-limit");
    const all = await Promise.all(Array.from({ length: 24 }, () => takeAttempt(`${TAG}:burst`, 8, 60_000)));
    expect(all.filter((r) => r.allowed)).toHaveLength(8);
  });

  it("refuses the ninth wrong password with 429, even with the right one, and a correct sign-in clears the count", async () => {
    for (let i = 0; i < 7; i++) expect((await login("wrong", "10.72.0.1")).status).toBe(401);
    expect((await login("Right-password-72", "10.72.0.1")).status).toBe(200);
    for (let i = 0; i < 8; i++) expect((await login("wrong", "10.72.0.1")).status).toBe(401);
    const blocked = await login("Right-password-72", "10.72.0.1");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect((await login("Right-password-72", "10.72.0.2")).status).toBe(200);
  });

  it("imports products for managers only", async () => {
    const routes = [await import("@/app/api/products/import/route"), await import("@/app/api/products/import/preview/route"), await import("@/app/api/item-master/import/route"), await import("@/app/api/item-master/import/preview/route")];
    const call = (r: (typeof routes)[number]) => r.POST(new NextRequest("http://localhost/x", { method: "POST", body: new FormData() }));
    for (const r of routes) {
      session.role = "SALES_REP";
      expect((await call(r)).status).toBe(403);
      session.role = null;
      expect((await call(r)).status).toBe(401);
      session.role = "SALES_MANAGER";
      expect((await call(r)).status).toBe(400); // allowed in; there is no file
    }
  });

  it("sends and stores no automatic customer message until the setting is on", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { queueOrderConfirmationMessage } = await import("@/lib/communications/send");
    const count = () => prisma.outboundMessage.count({ where: { customerId: ids.customer } });
    await queueOrderConfirmationMessage(ids.order, ids.user);
    expect(await count()).toBe(0);
    await prisma.systemSetting.create({ data: { key: KEY, value: 1 } });
    await queueOrderConfirmationMessage(ids.order, ids.user);
    expect(await count()).toBe(1);
  });
});
