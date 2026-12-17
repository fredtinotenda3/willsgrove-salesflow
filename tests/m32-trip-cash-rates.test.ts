import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  addDays,
  buildStandardCash,
  checkQuantity,
  parseMatchTerms,
  planApproval,
  rateDateFor,
  rateInputSchema,
  resolveRate,
  standardAmountFor,
  standardVariance,
  suggestRoutes,
  type RateView,
  type RouteView,
} from "@/lib/trips/rates-core";
import { SEED_RATES, SEED_ROUTES } from "@/lib/trips/rate-seed";
import { planTripSchema } from "@/lib/trips/plan-core";
import { advanceLineSchema } from "@/lib/trips/validation";
import { TRIP_EXPENSE_CATEGORIES, TRIP_EXPENSE_LABELS } from "@/lib/trips/constants";

/** Milestone 32 -- standard trip cash rates: pure rules, seed data, schemas and guards. */

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

const routes: RouteView[] = [
  { id: "r-mar", name: "Marondera", matchTerms: ["marondera"], isActive: true },
  { id: "r-hon", name: "Honde", matchTerms: ["honde", "honde valley"], isActive: true },
  { id: "r-mzb", name: "Muzarabani", matchTerms: ["muzarabani"], isActive: true },
  { id: "r-old", name: "Old Road", matchTerms: ["old road"], isActive: false },
];

let n = 0;
const rate = (p: Partial<RateView> & Pick<RateView, "kind" | "amountUsd">): RateView => ({ id: `rate-${++n}`, routeId: null, validFrom: "2026-01-01", validTo: null, status: "APPROVED", ...p });

const rates: RateView[] = [
  rate({ id: "t-mar", kind: "TOLLS", routeId: "r-mar", amountUsd: "20.00" }),
  rate({ id: "t-hon", kind: "TOLLS", routeId: "r-hon", amountUsd: "100.00" }),
  rate({ id: "m-22", kind: "TEAM_MEALS", amountUsd: "22.00", validTo: "2026-03-31" }),
  rate({ id: "m-35", kind: "TEAM_MEALS", amountUsd: "35.00", validFrom: "2026-04-01" }),
  rate({ id: "m-hon", kind: "TEAM_MEALS", routeId: "r-hon", amountUsd: "20.00" }),
  rate({ id: "m-mzb", kind: "TEAM_MEALS", routeId: "r-mzb", amountUsd: "25.00" }),
  rate({ id: "m-draft", kind: "ONE_PERSON_MEALS", amountUsd: "99.00", status: "DRAFT" }),
  rate({ id: "m-retired", kind: "TEAM_MEALS_TRANSPORT", amountUsd: "50.00", status: "RETIRED" }),
  rate({ id: "acc", kind: "ACCOMMODATION", amountUsd: "120.00" }),
];

describe("rate input", () => {
  const base = { kind: "TEAM_MEALS", routeId: null, amountUsd: "35", validFrom: "2026-04-01" };
  it("accepts a valid any-route rate and normalises empty optional text", () => {
    const r = rateInputSchema.parse({ ...base, note: "", evidence: "  " });
    expect(r).toMatchObject({ validTo: null, note: null, evidence: null });
  });
  it("refuses tolls without a route, reversed dates, impossible dates and non-positive amounts", () => {
    expect(rateInputSchema.safeParse({ ...base, kind: "TOLLS" }).success).toBe(false);
    expect(rateInputSchema.safeParse({ ...base, validTo: "2026-03-01" }).success).toBe(false);
    expect(rateInputSchema.safeParse({ ...base, validFrom: "2026-02-30" }).success).toBe(false);
    expect(rateInputSchema.safeParse({ ...base, amountUsd: "0" }).success).toBe(false);
    expect(rateInputSchema.safeParse({ ...base, amountUsd: "12.345" }).success).toBe(false);
    expect(rateInputSchema.safeParse({ ...base, kind: "FUEL" }).success).toBe(false);
  });
});

describe("dates", () => {
  it("dates by the Harare calendar day, not UTC", () => {
    expect(rateDateFor(new Date("2026-03-31T22:30:00Z"))).toBe("2026-04-01");
    expect(rateDateFor(new Date("2026-03-31T21:30:00Z"))).toBe("2026-03-31");
  });
  it("adds days across month and year ends", () => {
    expect(addDays("2026-04-01", -1)).toBe("2026-03-31");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
  });
});

describe("resolveRate", () => {
  it("uses the route's own rate first, then the any-route rate", () => {
    expect(resolveRate(rates, "TEAM_MEALS", "r-hon", "2026-05-01")?.id).toBe("m-hon");
    expect(resolveRate(rates, "TEAM_MEALS", "r-mar", "2026-05-01")?.id).toBe("m-35");
    expect(resolveRate(rates, "TEAM_MEALS", null, "2026-05-01")?.id).toBe("m-35");
  });
  it("respects the start and end days inclusively", () => {
    expect(resolveRate(rates, "TEAM_MEALS", null, "2026-03-31")?.id).toBe("m-22");
    expect(resolveRate(rates, "TEAM_MEALS", null, "2026-04-01")?.id).toBe("m-35");
    expect(resolveRate(rates, "TEAM_MEALS", null, "2025-12-31")).toBeNull();
  });
  it("never uses a draft or retired rate, and never an any-route rate for tolls", () => {
    expect(resolveRate(rates, "ONE_PERSON_MEALS", null, "2026-05-01")).toBeNull();
    expect(resolveRate(rates, "TEAM_MEALS_TRANSPORT", null, "2026-05-01")).toBeNull();
    expect(resolveRate([rate({ kind: "TOLLS", amountUsd: "5", routeId: null })], "TOLLS", "r-mar", "2026-05-01")).toBeNull();
    expect(resolveRate(rates, "TOLLS", "r-mzb", "2026-05-01")).toBeNull();
  });
});

describe("suggestRoutes", () => {
  it("finds routes by whole words in the delivery places, once each", () => {
    const s = suggestRoutes(routes, ["Spar, Main St, Marondera", "Spar, Main St, Marondera", "Clinic, Honde Valley", "Maronderaville Store", "Harare depot"]);
    expect(s.routeIds).toEqual(["r-mar", "r-hon"]);
    expect(s.matches.find((m) => m.routeId === "r-mar")?.places).toEqual(["Spar, Main St, Marondera"]);
    expect(s.unmatched).toEqual(["Maronderaville Store", "Harare depot"]);
  });
  it("ignores switched-off routes", () => {
    expect(suggestRoutes(routes, ["12 Old Road"]).routeIds).toEqual([]);
  });
  it("keeps the route name as a match term, normalised and de-duplicated", () => {
    expect(parseMatchTerms("Mount Darwin", "Mt Darwin, mt  darwin, MtDarwin, ab")).toEqual(["mount darwin", "mt darwin", "mtdarwin"]);
  });
});

describe("buildStandardCash", () => {
  const base = { routes, rates, day: "2026-05-10", meals: "TEAM_MEALS" as const, nights: 0 };
  it("adds tolls once per route and the general meals rate", () => {
    const s = buildStandardCash({ ...base, routeIds: ["r-mar"] });
    expect(s.lines.map((l) => [l.category, l.rateId, l.amount])).toEqual([["TOLLS", "t-mar", "20.00"], ["MEALS", "m-35", "35.00"]]);
    expect(s.lines[1].source).toBe("Standard: Team meals $35.00 (from 1 Apr 2026)");
    expect(s.missing).toEqual([]);
  });
  it("uses a route's own meals rate, the highest across several routes, and flags shared tolls", () => {
    const s = buildStandardCash({ ...base, routeIds: ["r-hon", "r-mzb"] });
    expect(s.lines.find((l) => l.category === "MEALS")).toMatchObject({ rateId: "m-mzb", amount: "25.00", routeId: "r-mzb" });
    expect(s.lines.filter((l) => l.category === "TOLLS").map((l) => l.rateId)).toEqual(["t-hon"]);
    expect(s.missing).toEqual(["No approved toll rate for Muzarabani on 10 May 2026."]);
    expect(s.notes.length).toBe(1);
  });
  it("prices accommodation per night and never zero-fills a missing rate", () => {
    const withNights = buildStandardCash({ ...base, routeIds: [], nights: 2 });
    expect(withNights.lines.find((l) => l.category === "ACCOMMODATION")).toMatchObject({ quantity: 2, unitAmount: "120.00", amount: "240.00" });
    const none = buildStandardCash({ ...base, rates: rates.filter((r) => r.kind !== "ACCOMMODATION"), routeIds: [], nights: 1 });
    expect(none.lines.some((l) => l.category === "ACCOMMODATION")).toBe(false);
    expect(none.missing[0]).toMatch(/No approved accommodation rate/);
  });
  it("adds no meals line when meals are switched off, and ignores unknown route ids", () => {
    const s = buildStandardCash({ ...base, meals: null, routeIds: ["nope"] });
    expect(s.lines).toEqual([]);
    expect(s.missing).toEqual([]);
  });
});

describe("planApproval", () => {
  const open = { id: "old", validFrom: "2026-01-01", validTo: null, amountUsd: "22.00" };
  it("closes the open-ended earlier rate the day before the new one starts", () => {
    expect(planApproval({ validFrom: "2026-04-01", validTo: null }, [open])).toEqual({ ok: true, close: { id: "old", validTo: "2026-03-31" } });
  });
  it("allows a rate that does not overlap", () => {
    expect(planApproval({ validFrom: "2026-04-01", validTo: null }, [{ ...open, validTo: "2026-03-31" }])).toEqual({ ok: true, close: null });
  });
  it("refuses a rate that overlaps a closed period, starts on the same day, or runs into a later rate", () => {
    expect(planApproval({ validFrom: "2026-02-01", validTo: "2026-02-28" }, [{ ...open, validTo: "2026-03-31" }]).ok).toBe(false);
    expect(planApproval({ validFrom: "2026-01-01", validTo: null }, [open]).ok).toBe(false);
    const later = { id: "later", validFrom: "2026-06-01", validTo: null, amountUsd: "40.00" };
    const r = planApproval({ validFrom: "2026-04-01", validTo: null }, [later]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("$40.00");
  });
});

describe("quantities and amounts", () => {
  it("counts whole nights for accommodation and once per trip otherwise", () => {
    expect(checkQuantity("ACCOMMODATION", "3")).toBeNull();
    expect(checkQuantity("ACCOMMODATION", "0")).not.toBeNull();
    expect(checkQuantity("ACCOMMODATION", "1.5")).not.toBeNull();
    expect(checkQuantity("ACCOMMODATION", "61")).not.toBeNull();
    expect(checkQuantity("TOLLS", "1")).toBeNull();
    expect(checkQuantity("TOLLS", "2")).not.toBeNull();
  });
  it("works the standard out in decimals", () => {
    expect(standardAmountFor("120.10", "3").toFixed(4)).toBe("360.3000");
  });
});

describe("standardVariance", () => {
  const adv = (p: Partial<Parameters<typeof standardVariance>[0][number]>) => ({ purpose: "TOLLS" as const, currency: "USD", amount: "20", state: "ISSUED", standardAmount: null, varianceReason: null, ...p });
  it("shows standard, given (hand-typed extra included) and spent once settled", () => {
    const rows = standardVariance(
      [adv({ standardAmount: "20" }), adv({ amount: "10" }), adv({ purpose: "MEALS", amount: "40", standardAmount: "35", varianceReason: "Long day" }), adv({ purpose: "FUEL", amount: "80" })],
      [{ category: "TOLLS", currency: "USD", amount: "26" }, { category: "MEALS", currency: "USD", amount: "35" }]
    );
    expect(rows).toEqual([
      { category: "TOLLS", standard: "20.00", given: "30.00", actual: "26.00", givenVsStandard: "10.00", actualVsStandard: "6.00", reasons: [] },
      { category: "MEALS", standard: "35.00", given: "40.00", actual: "35.00", givenVsStandard: "5.00", actualVsStandard: "0.00", reasons: ["Long day"] },
    ]);
  });
  it("leaves out voided, pending and non-USD lines, and shows no spend before settlement", () => {
    const rows = standardVariance([adv({ standardAmount: "20" }), adv({ standardAmount: "20", state: "VOIDED" }), adv({ standardAmount: "20", state: "PENDING_APPROVAL" }), adv({ currency: "ZWG", amount: "500" })], null);
    expect(rows).toEqual([{ category: "TOLLS", standard: "20.00", given: "20.00", actual: null, givenVsStandard: "0.00", actualVsStandard: null, reasons: [] }]);
  });
});

describe("seed data from the cash book", () => {
  it("is valid, names only seeded routes, and would approve without overlaps", () => {
    const names = new Set(SEED_ROUTES.map((r) => r.name));
    const approved = new Map<string, RateView[]>();
    for (const r of SEED_RATES) {
      expect(rateInputSchema.safeParse({ kind: r.kind, routeId: r.route ? "x" : null, amountUsd: r.amountUsd, validFrom: r.validFrom, validTo: r.validTo, note: r.note, evidence: r.evidence }).success).toBe(true);
      if (r.route) expect(names.has(r.route)).toBe(true);
      expect(r.evidence.length).toBeGreaterThan(10);
      const key = `${r.kind}|${r.route ?? ""}`;
      const existing = approved.get(key) ?? [];
      const plan = planApproval({ validFrom: r.validFrom, validTo: r.validTo }, existing);
      expect(plan.ok, `${key} ${r.validFrom}`).toBe(true);
      existing.push(rate({ kind: r.kind, amountUsd: r.amountUsd, validFrom: r.validFrom, validTo: r.validTo }));
      approved.set(key, existing);
    }
  });
});

describe("advance lines and Plan trip input", () => {
  const line = { currency: "USD", amount: "100", purpose: "ACCOMMODATION", receivedById: "p1" };
  const plan = { vehicleId: "v", driverId: "d", assistantId: "a", orderIds: ["o1"] };
  it("accepts a standard on a line but never a standard amount from the browser", () => {
    const parsed = advanceLineSchema.parse({ ...line, standardRateId: "rate", standardQuantity: "2", standardAmount: "1" });
    expect(parsed).not.toHaveProperty("standardAmount");
    expect(advanceLineSchema.safeParse({ ...line, standardQuantity: "1.5" }).success).toBe(false);
  });
  it("ties the accommodation standard to the nights away, and keeps reasons only on standard lines", () => {
    expect(planTripSchema.safeParse({ ...plan, nightsAway: 2, advances: [{ ...line, standardRateId: "rate", standardQuantity: "2" }] }).success).toBe(true);
    expect(planTripSchema.safeParse({ ...plan, nightsAway: 1, advances: [{ ...line, standardRateId: "rate", standardQuantity: "2" }] }).success).toBe(false);
    expect(planTripSchema.safeParse({ ...plan, advances: [{ ...line, purpose: "TOLLS", varianceReason: "x" }] }).success).toBe(false);
    expect(planTripSchema.safeParse({ ...plan, nightsAway: 61 }).success).toBe(false);
  });
  it("has labels for the new purposes", () => {
    for (const c of TRIP_EXPENSE_CATEGORIES) expect(TRIP_EXPENSE_LABELS[c]).toBeTruthy();
    expect(TRIP_EXPENSE_CATEGORIES).toContain("MEALS");
    expect(TRIP_EXPENSE_CATEGORIES).toContain("ACCOMMODATION");
  });
});

describe("guards in the source", () => {
  it("only an administrator approves or retires, and approvals are serialised", () => {
    const src = read("lib/trips/rates.ts");
    expect(src).toMatch(/export async function approveRate[\s\S]*?if \(!isAdmin\(actor\)\) return \{ ok: false, status: 403/);
    expect(src).toMatch(/export async function retireRate[\s\S]*?if \(!isAdmin\(actor\)\) return \{ ok: false, status: 403/);
    expect(src).toContain("pg_advisory_xact_lock");
    expect(src).toMatch(/status: "DRAFT", createdById/);
  });
  it("every rate and route handler goes through the management guard", () => {
    const dirs = ["app/api/trip-routes", "app/api/trip-cash-rates"];
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(join(root, d), { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else if (e.name === "route.ts") files.push(join(d, e.name));
      }
    };
    dirs.forEach(walk);
    expect(files.length).toBe(7);
    for (const f of files) expect(read(f)).toContain("managementMutation(");
  });
  it("the standard amount is worked out on the server from the stored rate", () => {
    const service = read("lib/trips/service.ts");
    expect(service).toContain("resolveLineStandards(tx, input.lines");
    expect(read("lib/trips/rates.ts")).toContain("standardAmountFor(rate.amountUsd, quantity)");
  });
  it("the migration only adds", () => {
    const sql = read("prisma/migrations/20261218090000_m32_trip_cash_rates/migration.sql").replace(/--.*$/gm, "");
    expect(sql).not.toMatch(/\bDROP\b|DELETE FROM|^\s*UPDATE\b|ALTER COLUMN|RENAME/im);
  });
});
