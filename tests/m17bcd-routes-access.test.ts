import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Milestone 17B/C/D access control, unconditional (no DB): every cost,
 * routing, trip-route and Director export route is SALES_MANAGER /
 * ADMINISTRATOR only, refuses a cross-site request (mutations), and touches
 * nothing before those checks pass.
 */

vi.mock("server-only", () => ({}));

const { state, csrf, dbTouched } = vi.hoisted(() => ({ state: { user: null as null | { id: string; role: string } }, csrf: vi.fn(), dbTouched: vi.fn() }));

vi.mock("@/lib/auth/csrf", () => ({ verifyCsrfOrigin: () => csrf() }));
vi.mock("@/lib/auth/current-user", () => ({
  requireUserOrResponse: async (roles?: string[]) => {
    if (!state.user) return { ok: false, response: Response.json({ success: false }, { status: 401 }) };
    if (roles && !roles.includes(state.user.role)) return { ok: false, response: Response.json({ success: false }, { status: 403 }) };
    return { ok: true, user: state.user };
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: () => { dbTouched(); throw new Error("database touched before access was checked"); } }) }));
vi.mock("@/lib/admin/settings-store", () => ({ getSettingValues: async () => { dbTouched(); return {}; } }));

import { POST as productCost } from "@/app/api/costs/products/route";
import { POST as costImport } from "@/app/api/costs/import/route";
import { POST as fuel } from "@/app/api/costs/fuel-prices/route";
import { POST as vehicleRate } from "@/app/api/costs/vehicle-rates/route";
import { POST as depotCreate } from "@/app/api/routing/depots/route";
import { PATCH as depotUpdate } from "@/app/api/routing/depots/[id]/route";
import { POST as corridorCreate } from "@/app/api/routing/corridors/route";
import { PATCH as corridorUpdate } from "@/app/api/routing/corridors/[id]/route";
import { POST as pin } from "@/app/api/routing/locations/[id]/pin/route";
import { POST as geocode } from "@/app/api/routing/geocode/route";
import { POST as tripRoute } from "@/app/api/trips/[id]/route/route";
import { POST as suggestion } from "@/app/api/trips/[id]/route-suggestion/route";
import { POST as stopOrder } from "@/app/api/trips/[id]/stop-order/route";
import { POST as tripCorridor } from "@/app/api/trips/[id]/corridor/route";
import { POST as standardCost } from "@/app/api/trips/[id]/standard-cost/route";
import { POST as consolidation } from "@/app/api/trips/[id]/consolidation/route";
import { GET as directorExport } from "@/app/api/reports/director/[view]/export/route";

const ID = "ckz1abc000000000000000000000";
const req = (body: unknown) => new Request("http://localhost/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) as never;
const ctx = () => ({ params: Promise.resolve({ id: ID }) });
const formReq = () => {
  const form = new FormData();
  form.set("file", new File(["Item Code,Cost\n0001,1.00\n"], "costs.csv", { type: "text/csv" }));
  return new Request("http://localhost/x", { method: "POST", body: form }) as never;
};

const MUTATIONS: [string, () => Promise<Response>][] = [
  ["product cost", () => productCost(req({ productId: "p", unitCost: "1", effectiveFrom: "2026-12-01" }))],
  ["cost import", () => costImport(formReq())],
  ["fuel price", () => fuel(req({ pricePerLitre: "1.5", effectiveFrom: "2026-12-01" }))],
  ["vehicle rate", () => vehicleRate(req({ vehicleId: "v", runningCostPerKm: "0.3", effectiveFrom: "2026-12-01" }))],
  ["depot create", () => depotCreate(req({ name: "Yard", latitude: -17.8, longitude: 31 }))],
  ["depot update", () => depotUpdate(req({ name: "Yard", latitude: -17.8, longitude: 31 }), ctx())],
  ["corridor create", () => corridorCreate(req({ name: "North" }))],
  ["corridor update", () => corridorUpdate(req({ name: "North" }), ctx())],
  ["pin", () => pin(req({ action: "pin", latitude: -17.8, longitude: 31, basis: "ACTUAL_PIN" }), ctx())],
  ["geocode", () => geocode(req({ text: "Main Street Harare" }))],
  ["trip route", () => tripRoute(req({}), ctx())],
  ["route suggestion", () => suggestion(req({}), ctx())],
  ["stop order", () => stopOrder(req({ stopIds: ["a"] }), ctx())],
  ["trip corridor", () => tripCorridor(req({ corridorId: null }), ctx())],
  ["standard cost", () => standardCost(req({ distanceBasis: "ACTUAL" }), ctx())],
  ["consolidation", () => consolidation(req({}), ctx())],
];

describe("M17B/C/D routes -- access control", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    csrf.mockReturnValue({ ok: true });
    state.user = { id: "u1", role: "SALESPERSON" };
  });

  it("401 when not signed in", async () => {
    state.user = null;
    for (const [name, call] of MUTATIONS) expect((await call()).status, name).toBe(401);
    expect((await directorExport(new Request("http://localhost/x") as never, { params: Promise.resolve({ view: "daily" }) })).status).toBe(401);
    expect(dbTouched).not.toHaveBeenCalled();
  });

  it("403 for a salesperson (cost, margin and route data are management-only)", async () => {
    for (const [name, call] of MUTATIONS) expect((await call()).status, name).toBe(403);
    expect((await directorExport(new Request("http://localhost/x") as never, { params: Promise.resolve({ view: "daily" }) })).status).toBe(403);
    expect(dbTouched).not.toHaveBeenCalled();
  });

  it("403 on a cross-site request even for a manager", async () => {
    state.user = { id: "u2", role: "SALES_MANAGER" };
    csrf.mockReturnValue({ ok: false, message: "Cross-site request refused." });
    for (const [name, call] of MUTATIONS) expect((await call()).status, name).toBe(403);
    expect(dbTouched).not.toHaveBeenCalled();
  });

  it("a manager gets past the gate to validation (bad input is a 400, not a write)", async () => {
    state.user = { id: "u2", role: "SALES_MANAGER" };
    expect((await productCost(req({ productId: "p", unitCost: "0", effectiveFrom: "2026-12-01" }))).status).toBe(400);
    expect((await pin(req({ action: "pin", latitude: 200, longitude: 31, basis: "ACTUAL_PIN" }), ctx())).status).toBe(400);
    expect((await stopOrder(req({ stopIds: [] }), ctx())).status).toBe(400);
    expect((await tripRoute(req({}), { params: Promise.resolve({ id: "../etc" }) })).status).toBe(400);
    expect(dbTouched).not.toHaveBeenCalled();
  });

  it("the Director export rejects an unknown view before building anything", async () => {
    state.user = { id: "u3", role: "ADMINISTRATOR" };
    expect((await directorExport(new Request("http://localhost/x") as never, { params: Promise.resolve({ view: "monthly" }) })).status).toBe(404);
    expect(dbTouched).not.toHaveBeenCalled();
  });
});
