import { describe, expect, it } from "vitest";
import {
  checkSettlementSeparation,
  checkTripAction,
  formatTripReference,
  hasTripCashPermission,
  isSettlementOverdue,
  normaliseAddress,
  odometerDistance,
  parseOdometer,
  stopKeyForOrder,
  unsettledAgeHours,
} from "@/lib/trips/rules";
import { computeTripCost, tripCostCompleteness } from "@/lib/trips/cost-summary";
import { TRIP_STATUSES } from "@/lib/trips/constants";

describe("trip lifecycle", () => {
  it("allows each action only in its statuses", () => {
    const allowed = (action: Parameters<typeof checkTripAction>[1]) => TRIP_STATUSES.filter((s) => checkTripAction(s, action).ok);
    expect(allowed("ADD_DISPATCH")).toEqual(["PLANNED"]);
    expect(allowed("DEPART")).toEqual(["PLANNED"]);
    expect(allowed("RETURN")).toEqual(["DEPARTED"]);
    expect(allowed("SETTLE")).toEqual(["COMPLETED"]);
    expect(allowed("CORRECT_SETTLEMENT")).toEqual(["SETTLED"]);
    expect(allowed("CANCEL")).toEqual(["PLANNED"]);
    expect(allowed("RECORD_ADVANCE")).toEqual(["PLANNED", "DEPARTED"]);
    expect(allowed("VOID_ADVANCE")).toEqual(["PLANNED", "DEPARTED", "COMPLETED"]);
    expect(checkTripAction("SETTLED", "RECORD_ADVANCE")).toMatchObject({ ok: false, message: expect.stringMatching(/settled trip cannot/) });
  });
});

describe("trip cash permission (access control)", () => {
  it("managers and administrators always; salespeople only when flagged", () => {
    expect(hasTripCashPermission({ role: "SALES_MANAGER", canManageTripCash: false })).toBe(true);
    expect(hasTripCashPermission({ role: "ADMINISTRATOR", canManageTripCash: false })).toBe(true);
    expect(hasTripCashPermission({ role: "SALESPERSON", canManageTripCash: false })).toBe(false);
    expect(hasTripCashPermission({ role: "SALESPERSON", canManageTripCash: true })).toBe(true);
  });
  it("the issuer cannot settle; only an administrator may override, with a reason", () => {
    expect(checkSettlementSeparation({ id: "m2", role: "SALES_MANAGER" }, ["m1"], undefined)).toEqual({ ok: true, override: false });
    expect(checkSettlementSeparation({ id: "m1", role: "SALES_MANAGER" }, ["m1"], "a long enough reason")).toMatchObject({ ok: false });
    expect(checkSettlementSeparation({ id: "a1", role: "ADMINISTRATOR" }, ["a1"], "short")).toMatchObject({ ok: false });
    expect(checkSettlementSeparation({ id: "a1", role: "ADMINISTRATOR" }, ["a1"], "No second manager on site today")).toEqual({ ok: true, override: true });
  });
});

describe("odometer", () => {
  it("parses km readings and refuses junk", () => {
    expect(parseOdometer("182345")?.toFixed(1)).toBe("182345.0");
    expect(parseOdometer("182345.5")?.toFixed(1)).toBe("182345.5");
    expect(parseOdometer("")).toBeNull();
    expect(parseOdometer("-5")).toBeNull();
    expect(parseOdometer("12.55")).toBeNull();
    expect(parseOdometer("abc")).toBeNull();
  });
  it("distance needs both readings and refuses a lower end reading", () => {
    expect(odometerDistance("1000", "1250.5")).toEqual({ ok: true, km: "250.5" });
    expect(odometerDistance(null, "1250")).toEqual({ ok: true, km: null });
    expect(odometerDistance("1000", "999")).toMatchObject({ ok: false });
  });
});

describe("drops and references", () => {
  it("one stop per customer location, else per customer + address", () => {
    expect(stopKeyForOrder({ customerId: "c1", customerLocationId: "l1", deliveryAddress: "x" })).toBe("loc:l1");
    expect(stopKeyForOrder({ customerId: "c1", customerLocationId: null, deliveryAddress: " 12 Main St,  KAROI " })).toBe("addr:c1:12 main st karoi");
    expect(stopKeyForOrder({ customerId: "c1", customerLocationId: null, deliveryAddress: "12 main st karoi" })).toBe(stopKeyForOrder({ customerId: "c1", customerLocationId: null, deliveryAddress: "12 Main St, Karoi" }));
    expect(stopKeyForOrder({ customerId: "c1", customerLocationId: null, deliveryAddress: null })).toBe("cust:c1");
    expect(normaliseAddress("A-B  c")).toBe("a b c");
  });
  it("formats the trip reference", () => {
    expect(formatTripReference(new Date("2026-12-02T10:00:00Z"), "a1b2c3d4")).toBe("TRP-20261202-A1B2C3D4");
  });
});

describe("unsettled advances", () => {
  const now = new Date("2026-12-02T12:00:00Z");
  it("age counts from return, else departure, else first issue; none when settled", () => {
    expect(unsettledAgeHours({ status: "COMPLETED", returnedAt: new Date("2026-12-01T12:00:00Z"), departedAt: new Date("2026-11-30T12:00:00Z"), firstIssuedAt: null }, now)).toBe(24);
    expect(unsettledAgeHours({ status: "DEPARTED", returnedAt: null, departedAt: new Date("2026-12-02T09:00:00Z"), firstIssuedAt: null }, now)).toBe(3);
    expect(unsettledAgeHours({ status: "PLANNED", returnedAt: null, departedAt: null, firstIssuedAt: new Date("2026-12-02T11:00:00Z") }, now)).toBe(1);
    expect(unsettledAgeHours({ status: "SETTLED", returnedAt: new Date(), departedAt: null, firstIssuedAt: null }, now)).toBeNull();
  });
  it("overdue only after return, beyond the configured hours", () => {
    const returned = { status: "COMPLETED" as const, returnedAt: new Date("2026-12-02T10:00:00Z"), departedAt: null };
    expect(isSettlementOverdue(returned, 0, now)).toBe(true);
    expect(isSettlementOverdue(returned, 2, now)).toBe(false);
    expect(isSettlementOverdue(returned, 1, now)).toBe(true);
    expect(isSettlementOverdue({ status: "DEPARTED", returnedAt: null, departedAt: new Date("2026-11-01") }, 0, now)).toBe(false);
  });
});

describe("trip cost basis", () => {
  const cash = (over: Partial<{ currency: string; advanceIssued: string; cashSpent: string; fuelCardSpent: string }>) => ({
    currency: "USD",
    advanceIssued: "0.00",
    advancePending: "0.00",
    cashSpent: "0.00",
    fuelCardSpent: "0.00",
    cashReturned: "0.00",
    unaccounted: "0.00",
    outcome: "BALANCED" as const,
    ...over,
  });
  it("unsettled = ADVANCE, provisional", () => {
    const [row] = computeTripCost(false, [cash({ advanceIssued: "200.00" })], []);
    expect(row).toMatchObject({ tripCash: { amount: "200.00", basis: "ADVANCE" }, provisional: true, total: "200.00", bases: ["ADVANCE"] });
  });
  it("settled = ACTUAL cash + fuel card; other lines kept by basis", () => {
    const [row] = computeTripCost(true, [cash({ advanceIssued: "200.00", cashSpent: "180.00", fuelCardSpent: "70.00" })], [
      { currency: "USD", amount: "25", basis: "ACTUAL", category: "LOADING_LABOUR", voided: false },
      { currency: "USD", amount: "100", basis: "STANDARD", category: "VEHICLE_RUNNING", voided: false },
      { currency: "USD", amount: "999", basis: "ACTUAL", category: "OTHER", voided: true },
    ]);
    expect(row).toMatchObject({ tripCash: { amount: "250.00", basis: "ACTUAL" }, costLinesActual: "25.00", costLinesStandard: "100.00", total: "375.00", provisional: false });
    expect(row.bases).toEqual(["ACTUAL", "STANDARD"]);
  });
  it("no cash and no lines = MISSING, never zero-as-actual", () => {
    const [row] = computeTripCost(false, [cash({})], []);
    expect(row.tripCash.basis).toBe("MISSING");
    expect(row.bases).toEqual(["MISSING"]);
  });
  it("currencies never merge", () => {
    const rows = computeTripCost(false, [cash({ advanceIssued: "10.00" }), cash({ currency: "ZWG", advanceIssued: "300.00" })], [{ currency: "ZWG", amount: "5", basis: "ACTUAL", category: "OTHER", voided: false }]);
    expect(rows.map((r) => [r.currency, r.total])).toEqual([
      ["USD", "10.00"],
      ["ZWG", "305.00"],
    ]);
  });
  it("completeness counts settled / provisional / missing and ignores cancelled", () => {
    expect(
      tripCostCompleteness([
        { status: "SETTLED", hasIssuedAdvance: true, hasCostLines: false },
        { status: "DEPARTED", hasIssuedAdvance: true, hasCostLines: false },
        { status: "PLANNED", hasIssuedAdvance: false, hasCostLines: false },
        { status: "CANCELLED", hasIssuedAdvance: false, hasCostLines: false },
      ])
    ).toEqual({ total: 3, settled: 1, provisional: 1, missing: 1, complete: false });
  });
});
