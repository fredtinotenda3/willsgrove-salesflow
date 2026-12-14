import { describe, expect, it } from "vitest";
import { planTripSchema } from "@/lib/trips/plan-core";
import { changeTripCrewSchema } from "@/lib/trips/validation";
import { sameAssistant, tripCrewIds } from "@/lib/trips/service";

const base = { vehicleId: "v", driverId: "d", assistantId: "a1", orderIds: ["o1"] };

describe("a trip carries one or two assistants", () => {
  it("plans with one assistant (second is optional)", () => {
    expect(planTripSchema.safeParse(base).success).toBe(true);
  });
  it("plans with two different assistants", () => {
    expect(planTripSchema.safeParse({ ...base, secondAssistantId: "a2" }).success).toBe(true);
  });
  it("refuses the same person twice", () => {
    const r = planTripSchema.safeParse({ ...base, secondAssistantId: "a1" });
    expect(r.success).toBe(false);
  });
  it("crew change: set, remove and leave the second assistant", () => {
    expect(changeTripCrewSchema.safeParse({ secondAssistantId: "a2", reason: "Extra hands for a big load" }).success).toBe(true);
    expect(changeTripCrewSchema.safeParse({ secondAssistantId: null, reason: "Only one assistant came" }).success).toBe(true);
    expect(changeTripCrewSchema.safeParse({ reason: "Nothing chosen here" }).success).toBe(false);
  });
  it("cash can go to the driver and to either assistant", () => {
    expect(tripCrewIds({ driverId: "d", assistantId: "a1", secondAssistantId: "a2" })).toEqual(["d", "a1", "a2"]);
    expect(tripCrewIds({ driverId: "d", assistantId: "a1", secondAssistantId: null })).toEqual(["d", "a1"]);
  });
  it("treats no second assistant (null, undefined, empty) as the same", () => {
    expect(sameAssistant(null, undefined)).toBe(true);
    expect(sameAssistant("", null)).toBe(true);
    expect(sameAssistant("a2", null)).toBe(false);
  });
});
