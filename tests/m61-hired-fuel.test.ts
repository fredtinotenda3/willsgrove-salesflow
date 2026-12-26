import { describe, expect, it } from "vitest";
import { planTripSchema } from "@/lib/trips/plan-core";
import { SETTING_DEFINITIONS } from "@/lib/admin/settings-registry";

const base = { vehicleId: "v1", driverId: "d1", assistantId: "a1", orderIds: ["o1"] };
const hire = { amount: "200", hiredFrom: "Moyo Transport" };
const cash = (purpose: string) => ({ currency: "USD", amount: "20", purpose, receivedById: "d1" });

describe("M61 hired truck", () => {
  it("refuses a driver allowance on a hired truck", () => {
    const r = planTripSchema.safeParse({ ...base, vehicleHire: hire, advances: [cash("DRIVER_ALLOWANCE")] });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0].message).toMatch(/no allowance/);
  });
  it("accepts fuel and assistant allowance on a hired truck", () => {
    expect(planTripSchema.safeParse({ ...base, vehicleHire: hire, advances: [cash("FUEL"), cash("ASSISTANT_ALLOWANCE")] }).success).toBe(true);
  });
  it("keeps every allowance on our own truck", () => {
    expect(planTripSchema.safeParse({ ...base, advances: [cash("FUEL"), cash("DRIVER_ALLOWANCE"), cash("ASSISTANT_ALLOWANCE")] }).success).toBe(true);
  });
  it("has a USD 200 usual hire cost", () => {
    expect(SETTING_DEFINITIONS.find((d) => d.key === "trips.hiredTruckRateUsd")?.defaultValue).toBe(200);
  });
});
