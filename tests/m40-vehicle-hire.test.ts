import { describe, it, expect } from "vitest";
import { estimatePlanContribution, planTripSchema, type PlanCandidate } from "@/lib/trips/plan-core";
import { costGroupOf, COST_GROUP_LABEL } from "@/lib/contribution/trip-visual";
import { TRIP_COST_CATEGORIES, TRIP_COST_CATEGORY_LABELS } from "@/lib/trips/constants";
import { readFileSync } from "node:fs";

const cand = (over: Partial<PlanCandidate> = {}): PlanCandidate => ({ orderId: "o", customerId: "c", customerLocationId: null, deliveryAddress: null, currency: "USD", value: "1000.00", goodsCost: "600.00", costMissingLines: 0, ...over });
const base = { vehicleId: "v", driverId: "d", assistantId: "a", orderIds: ["o"] };

describe("M40 vehicle hire", () => {
  it("the estimate takes the hire off the contribution, and shows it only when there is one", () => {
    expect(estimatePlanContribution([cand()], "200.00", "250")).toEqual({ status: "ESTIMATE", sales: "1000.00", goodsCost: "600.00", cash: "200.00", vehicleHire: "250.00", contribution: "-50.00" });
    expect(estimatePlanContribution([cand()], "200.00")).toEqual({ status: "ESTIMATE", sales: "1000.00", goodsCost: "600.00", cash: "200.00", contribution: "200.00" });
    expect(estimatePlanContribution([cand()], "200.00", "abc")).toMatchObject({ contribution: "200.00" });
  });

  it("a hired truck needs a hire cost above zero and who it is hired from", () => {
    expect(planTripSchema.safeParse({ ...base, vehicleHire: { amount: "250.50", hiredFrom: "Moyo Transport" } }).success).toBe(true);
    expect(planTripSchema.safeParse(base).success).toBe(true);
    for (const bad of [{ amount: "0", hiredFrom: "Moyo" }, { amount: "-5", hiredFrom: "Moyo" }, { amount: "1,200", hiredFrom: "Moyo" }, { amount: "250", hiredFrom: " " }, { amount: "250" }]) {
      expect(planTripSchema.safeParse({ ...base, vehicleHire: bad }).success).toBe(false);
    }
  });

  it("vehicle hire is a trip cost category with its own label and graph group", () => {
    expect(TRIP_COST_CATEGORIES).toContain("VEHICLE_HIRE");
    expect(TRIP_COST_CATEGORY_LABELS.VEHICLE_HIRE).toBe("Vehicle hire");
    expect(costGroupOf("Vehicle hire")).toBe("hire");
    expect(COST_GROUP_LABEL.hire).toBe("Vehicle hire");
    expect(costGroupOf("Fuel")).toBe("fuel");
  });

  it("Plan trip asks whose truck it is and sends the hire only for a hired truck", () => {
    const form = readFileSync("app/trips/plan/plan-trip-form.tsx", "utf8");
    expect(form).toContain("Whose truck is it?");
    expect(form).toContain("Hire cost (USD) *");
    expect(form).toContain("Hired from (owner or company) *");
    expect(form).toContain("vehicleHire: hired && canRecordCash ?");
    const migration = readFileSync("prisma/migrations/20261221120000_m40_vehicle_hire/migration.sql", "utf8");
    expect(migration).toContain(`ADD VALUE IF NOT EXISTS 'VEHICLE_HIRE'`);
  });
});
