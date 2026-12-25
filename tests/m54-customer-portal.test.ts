import { describe, it, expect, vi } from "vitest";

// proxy.ts only needs the staff cookie's name; the real module also opens the database.
vi.mock("@/lib/auth/session", () => ({ SESSION_COOKIE_NAME: "sf_session" }));
import { NextRequest } from "next/server";
import { hashPortalToken, looksLikePortalToken, newPortalToken, parsePortalQuantity, trackingFor, type TrackingFacts } from "@/lib/portal/core";
import { portalMoney, portalDate } from "@/lib/portal/format";
import { proxy } from "@/proxy";

/** Milestone 54 -- the portal's pure rules: links, quantities, tracking, money display and the proxy's routing. */

const base: TrackingFacts = { status: "RECEIVED", fromPortal: true, receivedAt: null, acceptedAt: null, pickingStartedAt: null, pickedAt: null, invoicedAt: null, dispatchedAt: null, deliveredAt: null };
const t = (h: number) => new Date(Date.UTC(2026, 11, 20, h));

describe("portal links", () => {
  it("are 256-bit random, URL-safe, and stored only as their SHA-256", () => {
    const a = newPortalToken();
    const b = newPortalToken();
    expect(a.token).not.toBe(b.token);
    expect(looksLikePortalToken(a.token)).toBe(true);
    expect(a.hash).toBe(hashPortalToken(a.token));
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.hash).not.toContain(a.token);
    for (const bad of ["", "short", `${a.token}x`, `${a.token.slice(0, 42)}/`, "../../etc/passwd"]) expect(looksLikePortalToken(bad)).toBe(false);
  });
});

describe("portal quantities", () => {
  it("accept positive numbers with up to 4 decimals", () => {
    expect(parsePortalQuantity("12")).toBe("12");
    expect(parsePortalQuantity(" 2.5 ")).toBe("2.5");
    expect(parsePortalQuantity("0.0001")).toBe("0.0001");
    expect(parsePortalQuantity("007")).toBe("7");
    expect(parsePortalQuantity(999999.9999)).toBe("999999.9999");
  });
  it("refuse zero, negatives, too many decimals, exponents, huge values and commas", () => {
    for (const bad of ["0", "0.0", "-1", "1.23456", "1e3", "1234567", "abc", "", "1,000", "1,5", "Infinity", "NaN"]) expect(parsePortalQuantity(bad)).toBeNull();
  });
});

describe("tracking", () => {
  it("a portal order waits for acceptance and says so in words", () => {
    const r = trackingFor({ ...base, status: "AWAITING_ACCEPTANCE", receivedAt: t(8) });
    expect(r.current).toMatch(/waiting for Willsgrove to accept/);
    expect(r.steps.map((s) => [s.key, s.done])).toEqual([
      ["SUBMITTED", true],
      ["ACCEPTED", false],
      ["PICKING", false],
      ["AWAITING_INVOICE", false],
      ["INVOICED", false],
      ["DISPATCHED", false],
      ["DELIVERED", false],
    ]);
  });
  it("a step is done only when its event happened, whatever the status claims", () => {
    const r = trackingFor({ ...base, status: "READY_TO_INVOICE", receivedAt: t(8), acceptedAt: t(9), pickingStartedAt: t(10) });
    expect(r.current).toBe("Being picked");
    expect(r.steps.find((s) => s.key === "AWAITING_INVOICE")!.done).toBe(false);
  });
  it("a delivered order reads Delivered", () => {
    const r = trackingFor({ ...base, receivedAt: t(8), acceptedAt: t(9), pickingStartedAt: t(10), pickedAt: t(11), invoicedAt: t(12), dispatchedAt: t(13), deliveredAt: t(15) });
    expect(r.current).toBe("Delivered");
    expect(r.steps.every((s) => s.done)).toBe(true);
  });
  it("a rejected or cancelled order stops and lists only what happened", () => {
    const rej = trackingFor({ ...base, status: "REJECTED", receivedAt: t(8) });
    expect(rej).toMatchObject({ stopped: "REJECTED", current: "Not accepted" });
    expect(rej.steps.map((s) => s.key)).toEqual(["SUBMITTED"]);
    const can = trackingFor({ ...base, status: "CANCELLED", receivedAt: t(8), acceptedAt: t(9), pickingStartedAt: t(10) });
    expect(can).toMatchObject({ stopped: "CANCELLED", current: "Cancelled" });
    expect(can.steps.every((s) => s.done)).toBe(true);
  });
  it("a staff-taken order has no separate acceptance step and starts as Received", () => {
    const r = trackingFor({ ...base, fromPortal: false, receivedAt: t(8) });
    expect(r.steps.map((s) => s.key)).not.toContain("ACCEPTED");
    expect(r.steps[0]!.label).toBe("Received");
    expect(r.current).toBe("Received");
  });
});

describe("portal money and dates", () => {
  it("a missing amount is shown as missing, never as zero, and always carries its currency", () => {
    expect(portalMoney(null, "USD")).toBe("—");
    expect(portalMoney("", "USD")).toBe("—");
    expect(portalMoney("abc", "USD")).toBe("—");
    expect(portalMoney("0", "USD")).toBe("USD 0.00");
    expect(portalMoney("1234.5", "ZWG")).toBe("ZWG 1,234.50");
    expect(portalMoney("2.125", "USD", 4)).toBe("USD 2.125");
  });
  it("dates are Harare dates", () => {
    expect(portalDate("2026-12-31T22:30:00Z")).toBe("1 Jan 2027"); // 00:30 in Harare
    expect(portalDate("2026-12-25")).toBe("25 Dec 2026");
    expect(portalDate(null)).toBe("—");
  });
});

describe("proxy routing for the portal", () => {
  const req = (path: string, cookies: Record<string, string> = {}) => {
    const r = new NextRequest(`https://app.example.test${path}`);
    for (const [k, v] of Object.entries(cookies)) r.cookies.set(k, v);
    return r;
  };
  const location = (res: Response) => res.headers.get("location");

  it("portal pages never send a customer to the staff sign-in", () => {
    expect(location(proxy(req("/portal")))).toBe("https://app.example.test/portal/login");
    expect(location(proxy(req("/portal/orders/abc")))).toBe("https://app.example.test/portal/login");
    expect(location(proxy(req("/portal/orders", { sf_session: "staff" })))).toBe("https://app.example.test/portal/login"); // a staff cookie is not a portal cookie
  });
  it("the public portal pages open signed out, and signed-in pages open with a portal cookie, privately", () => {
    for (const p of ["/portal/login", "/portal/invite/abc", "/portal/reset/abc", "/portal/forgot"]) expect(location(proxy(req(p)))).toBeNull();
    expect(location(proxy(req("/portal/loginx")))).toBe("https://app.example.test/portal/login");
    const res = proxy(req("/portal/orders", { sf_portal: "x" }));
    expect(location(res)).toBeNull();
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });
  it("a portal cookie does not open staff pages", () => {
    expect(location(proxy(req("/orders", { sf_portal: "x" })))).toMatch(/\/login/);
  });
});
