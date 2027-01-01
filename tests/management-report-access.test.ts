import { describe, it, expect, vi, beforeEach } from "vitest";

/** Milestones 15 and 97 -- who may read the management reports and change an action: managers and administrators. Only the session is mocked. */

let mockUser: { id: string; role: string } | null = null;

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: () => (mockUser ? { value: "fake-session-cookie" } : undefined),
  }),
}));

vi.mock("@/lib/auth/session", () => ({
  SESSION_COOKIE_NAME: "sf_session",
  resolveSession: async (cookieValue: string | undefined) => {
    if (!cookieValue || !mockUser) return null;
    return { user: mockUser };
  },
}));

describe("Milestone 15: management-only report routes (requireManagementReportAccess)", () => {
  beforeEach(() => {
    mockUser = null;
  });

  it("rejects an unauthenticated request with 401", async () => {
    const { requireManagementReportAccess } = await import("@/lib/reporting/access");
    const auth = await requireManagementReportAccess();
    expect(auth.ok).toBe(false);
    if (!auth.ok) expect(auth.response.status).toBe(401);
  });

  it("rejects SALESPERSON with 403 -- decision intelligence is management-only, unlike Product 360/Customer 360 which are open to all roles", async () => {
    mockUser = { id: "user-sales-1", role: "SALESPERSON" };
    const { requireManagementReportAccess } = await import("@/lib/reporting/access");
    const auth = await requireManagementReportAccess();
    expect(auth.ok).toBe(false);
    if (!auth.ok) expect(auth.response.status).toBe(403);
  });

  it("allows SALES_MANAGER", async () => {
    mockUser = { id: "user-mgr-1", role: "SALES_MANAGER" };
    const { requireManagementReportAccess } = await import("@/lib/reporting/access");
    expect((await requireManagementReportAccess()).ok).toBe(true);
  });

  it("allows ADMINISTRATOR", async () => {
    mockUser = { id: "user-admin-1", role: "ADMINISTRATOR" };
    const { requireManagementReportAccess } = await import("@/lib/reporting/access");
    expect((await requireManagementReportAccess()).ok).toBe(true);
  });
});

describe("Milestone 15: status mutation route (requireUserOrResponse([\"SALES_MANAGER\", \"ADMINISTRATOR\"]))", () => {
  beforeEach(() => {
    mockUser = null;
  });

  it("rejects an unauthenticated request with 401", async () => {
    const { requireUserOrResponse } = await import("@/lib/auth/current-user");
    const auth = await requireUserOrResponse(["SALES_MANAGER", "ADMINISTRATOR"]);
    expect(auth.ok).toBe(false);
    if (!auth.ok) expect(auth.response.status).toBe(401);
  });

  it("rejects SALESPERSON with 403 -- there is no SALESPERSON-level mutation on this surface", async () => {
    mockUser = { id: "user-sales-1", role: "SALESPERSON" };
    const { requireUserOrResponse } = await import("@/lib/auth/current-user");
    const auth = await requireUserOrResponse(["SALES_MANAGER", "ADMINISTRATOR"]);
    expect(auth.ok).toBe(false);
    if (!auth.ok) expect(auth.response.status).toBe(403);
  });

  it("allows SALES_MANAGER and ADMINISTRATOR", async () => {
    const { requireUserOrResponse } = await import("@/lib/auth/current-user");
    mockUser = { id: "user-mgr-1", role: "SALES_MANAGER" };
    expect((await requireUserOrResponse(["SALES_MANAGER", "ADMINISTRATOR"])).ok).toBe(true);
    mockUser = { id: "user-admin-1", role: "ADMINISTRATOR" };
    expect((await requireUserOrResponse(["SALES_MANAGER", "ADMINISTRATOR"])).ok).toBe(true);
  });
});

describe("Milestone 15: invalid recommendation id handling (shared guard on every [id] route)", () => {
  it("isValidId rejects malformed ids -- the exact guard every [id] route under app/api/reports/decision-intelligence/recommendations/[id]/ calls before doing anything else", async () => {
    const { isValidId } = await import("@/lib/http");
    expect(isValidId("")).toBe(false);
    expect(isValidId("not a valid id!")).toBe(false);
    expect(isValidId("' OR 1=1")).toBe(false);
  });
});
