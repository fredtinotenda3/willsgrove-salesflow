import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Milestone 17A access control on the trip routes, unconditional (no DB):
 *   - every mutation route checks the CSRF origin and a signed-in user;
 *   - cash routes (advances, void, settle, corrections, costs, allocation,
 *     receipts) refuse a salesperson who is not flagged canManageTripCash,
 *     before any transaction is opened;
 *   - the open-trips feed requires a signed-in user.
 */

vi.mock("server-only", () => ({}));

const { auth, csrf, userFindUnique, transaction } = vi.hoisted(() => ({
  auth: vi.fn(),
  csrf: vi.fn(),
  userFindUnique: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@/lib/auth/csrf", () => ({ verifyCsrfOrigin: () => csrf() }));
vi.mock("@/lib/auth/current-user", () => ({ requireUserOrResponse: () => auth() }));
vi.mock("@/lib/prisma", () => ({ prisma: { user: { findUnique: userFindUnique }, $transaction: transaction } }));
vi.mock("@/lib/admin/settings-store", () => ({ getSettingValues: async () => ({ "trips.requireOdometer": 1, "trips.requireReceipts": 0, "trips.settlementDueHours": 0 }) }));

import { POST as advances } from "@/app/api/trips/[id]/advances/route";
import { POST as voidAdvance } from "@/app/api/trips/[id]/advances/[advanceId]/void/route";
import { POST as settle } from "@/app/api/trips/[id]/settle/route";
import { POST as corrections } from "@/app/api/trips/[id]/settlement-corrections/route";
import { POST as costs } from "@/app/api/trips/[id]/costs/route";
import { PATCH as allocation } from "@/app/api/trips/[id]/allocation/route";
import { POST as depart } from "@/app/api/trips/[id]/depart/route";
import { POST as attachments } from "@/app/api/trips/[id]/attachments/route";
import { GET as openTrips } from "@/app/api/trips/open/route";

const TRIP = "ckz1trip000000000000000000";
const req = (body: unknown) => new Request("http://localhost/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) as never;
const ctx = (extra: Record<string, string> = {}) => ({ params: Promise.resolve({ id: TRIP, ...extra }) });

const CASH_CALLS: [string, () => Promise<Response>][] = [
  ["advances", () => advances(req({ lines: [{ currency: "USD", amount: "100", receivedById: "p1" }] }), ctx())],
  ["void advance", () => voidAdvance(req({ reason: "never left" }), { params: Promise.resolve({ id: TRIP, advanceId: "ckz1adv0000000000000000000" }) })],
  ["settle", () => settle(req({ lines: [], cashReturns: [] }), ctx())],
  ["correction", () => corrections(req({ kind: "cashReturn", currency: "USD", amount: "5", reason: "found slip" }), ctx())],
  ["cost line", () => costs(req({ basis: "ACTUAL", category: "OTHER", currency: "USD", amount: "5" }), ctx())],
  ["allocation", () => allocation(req({ method: "SALES_VALUE", reason: "director asked" }), ctx())],
];

describe("trip routes -- access control", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    csrf.mockReturnValue({ ok: true });
    auth.mockResolvedValue({ ok: true, user: { id: "u1", role: "SALESPERSON" } });
    userFindUnique.mockResolvedValue({ id: "u1", role: "SALESPERSON", canManageTripCash: false, status: "ACTIVE" });
  });

  it("401 when not signed in, on every route", async () => {
    auth.mockResolvedValue({ ok: false, response: Response.json({ success: false }, { status: 401 }) });
    for (const [, call] of CASH_CALLS) expect((await call()).status).toBe(401);
    expect((await depart(req({}), ctx())).status).toBe(401);
    expect((await openTrips()).status).toBe(401);
    expect(transaction).not.toHaveBeenCalled();
  });

  it("403 on a cross-site request (CSRF origin check)", async () => {
    csrf.mockReturnValue({ ok: false, message: "Cross-site request refused." });
    for (const [, call] of CASH_CALLS) expect((await call()).status).toBe(403);
    expect(transaction).not.toHaveBeenCalled();
  });

  it("403 for a salesperson without the trip-cash flag, before any write", async () => {
    for (const [name, call] of CASH_CALLS) {
      const res = await call();
      expect(res.status, name).toBe(403);
    }
    expect(transaction).not.toHaveBeenCalled();
  });

  it("an inactive flagged user is still refused", async () => {
    userFindUnique.mockResolvedValue({ id: "u1", role: "SALESPERSON", canManageTripCash: true, status: "INACTIVE" });
    expect((await CASH_CALLS[0][1]()).status).toBe(403);
  });

  it("a flagged salesperson or a manager passes the permission gate (reaches the transaction)", async () => {
    transaction.mockRejectedValue(new Error("stop here"));
    userFindUnique.mockResolvedValue({ id: "u1", role: "SALESPERSON", canManageTripCash: true, status: "ACTIVE" });
    expect((await CASH_CALLS[0][1]()).status).toBe(500);
    userFindUnique.mockResolvedValue({ id: "u1", role: "SALES_MANAGER", canManageTripCash: false, status: "ACTIVE" });
    expect((await CASH_CALLS[4][1]()).status).toBe(500);
    expect(transaction).toHaveBeenCalledTimes(2);
  });

  it("depart is open to any signed-in user but enforces the odometer setting", async () => {
    const res = await depart(req({}), ctx());
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message: string }).message).toMatch(/odometer/i);
    expect(transaction).not.toHaveBeenCalled();
  });

  it("rejects malformed ids and bodies with 400", async () => {
    expect((await advances(req({ lines: [] }), ctx())).status).toBe(400);
    expect((await advances(req({ lines: [{ currency: "USD", amount: "1", receivedById: "p" }] }), { params: Promise.resolve({ id: "../etc" }) })).status).toBe(400);
  });

  it("receipt upload refuses a salesperson without the flag", async () => {
    const form = new FormData();
    form.set("file", new File([Buffer.from("%PDF-1.4\n")], "r.pdf", { type: "application/pdf" }));
    const request = new Request("http://localhost/x", { method: "POST", body: form }) as never;
    expect((await attachments(request, ctx())).status).toBe(403);
  });
});
