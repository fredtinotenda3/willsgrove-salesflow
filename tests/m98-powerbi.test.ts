import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ageing = vi.hoisted(() => vi.fn());
const store = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/invoice-ageing/service", () => ({ runAgeingCheck: ageing }));
vi.mock("@/lib/powerbi/store", () => ({ storeContribution: store }));
import { GET } from "@/app/api/cron/invoice-ageing/route";
import { ROLES, VIEWS, buildStatements, grantStatements } from "@/lib/powerbi/views";

/** Milestone 98 -- what may leave through Power BI, and the morning renewal. The figures are tested on the database. */
describe("the views", () => {
  it("never read a personal, credit, free-text or price-book column", () => {
    for (const v of VIEWS) expect(v.sql, v.name).not.toMatch(/"(email|phone|tin|vatNumber|creditLimit|creditHold|notes|internalNotes|salesNotes|passwordHash|deliveryAddress|customerAddressRaw|originalSourceText|recipientName|unitCost|priceListId|fiscalVerificationCode)"|"ProductCost"|"PortalAccount"/);
  });
  it("give staff no cost, no contribution and no salesperson", () => {
    for (const v of VIEWS.filter((x) => x.audience === "staff")) expect(v.sql, v.name).not.toMatch(/reporting_store|purchase_cost|trip_cost|"amount" AS cost|"salespersonId"|contribution/i);
    const granted = grantStatements("staff").join("\n");
    for (const v of VIEWS) expect(granted.includes(`reporting.${v.name} TO ${ROLES.staff}`), v.name).toBe(v.audience === "staff");
  });
  it("leave demonstration data out", () => {
    for (const v of VIEWS.filter((x) => x.name !== "calendar" && !x.sql.includes("reporting_store"))) expect(v.sql, v.name).toMatch(/"isDemo" = false/);
  });
  it("only ever give the right to read, and never touch a table of the app", () => {
    for (const a of ["staff", "managers"] as const) for (const s of grantStatements(a)) expect(s).toMatch(/^GRANT (USAGE ON SCHEMA reporting|SELECT ON reporting\.\w+) TO \w+$/);
    for (const s of buildStatements()) expect(s).not.toMatch(/^(ALTER|DELETE|UPDATE|INSERT|TRUNCATE|DROP TABLE)|^DROP SCHEMA (?!IF EXISTS reporting CASCADE$)/);
  });
});

describe("the morning call", () => {
  const SECRET = "a-test-secret-of-enough-length";
  const call = (token = SECRET) => GET(new NextRequest("http://x/api/cron/invoice-ageing", { headers: { authorization: `Bearer ${token}` } }));
  beforeEach(() => { vi.stubEnv("CRON_SECRET", SECRET); ageing.mockReset().mockResolvedValue({ created: 0 }); store.mockReset().mockResolvedValue({ trips: 1, lines: 2, at: new Date() }); vi.spyOn(console, "error").mockImplementation(() => undefined); });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it("renews the contribution after the reminders", async () => {
    const r = await call();
    expect(r.status).toBe(200);
    expect((await r.json()).powerBi).toBe("renewed");
  });
  it("one failing does not stop the other", async () => {
    store.mockRejectedValue(new Error("x"));
    const r = await call();
    expect([r.status, (await r.json()).powerBi]).toEqual([200, "failed"]);
    ageing.mockRejectedValue(new Error("x"));
    store.mockClear();
    expect((await call()).status).toBe(500);
    expect(store).toHaveBeenCalledTimes(1);
  });
  it("does nothing for a stranger", async () => {
    expect((await call("wrong")).status).toBe(401);
    expect(ageing).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
  });
  it("says so where Power BI is not set up", async () => {
    store.mockResolvedValue(null);
    expect((await (await call()).json()).powerBi).toBe("not set up");
  });
});
