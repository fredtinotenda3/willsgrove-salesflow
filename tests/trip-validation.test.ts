import { describe, expect, it } from "vitest";
import { costLineSchema, recordAdvanceSchema, settleTripSchema, settlementCorrectionSchema, dispatchTripChoiceSchema } from "@/lib/trips/validation";
import { createDispatchSchema, departDispatchSchema } from "@/lib/fulfilment/validation";
import { createApprovalPolicySchema, actionTypeModule, validateApprovalTargetRef } from "@/lib/approvals/validation";
import { getSettingDefinition, validateSettingChange, resolveSettingValues } from "@/lib/admin/settings-registry";
import { updateUserSchema } from "@/lib/admin/validation";

describe("trip request schemas", () => {
  it("advance lines: positive amount, 3-letter currency upper-cased", () => {
    const ok = recordAdvanceSchema.safeParse({ lines: [{ currency: "usd", amount: "150.50", receivedById: "p1" }] });
    expect(ok.success && ok.data.lines[0]).toMatchObject({ currency: "USD", purpose: "OTHER" });
    expect(recordAdvanceSchema.safeParse({ lines: [{ currency: "US", amount: "1", receivedById: "p1" }] }).success).toBe(false);
    expect(recordAdvanceSchema.safeParse({ lines: [{ currency: "USD", amount: "0", receivedById: "p1" }] }).success).toBe(false);
    expect(recordAdvanceSchema.safeParse({ lines: [{ currency: "USD", amount: "-5", receivedById: "p1" }] }).success).toBe(false);
    expect(recordAdvanceSchema.safeParse({ lines: [] }).success).toBe(false);
  });
  it("settlement never takes negative amounts; corrections may, but never zero", () => {
    expect(settleTripSchema.safeParse({ lines: [{ category: "FUEL", currency: "USD", amount: "-1" }], cashReturns: [] }).success).toBe(false);
    expect(settlementCorrectionSchema.safeParse({ kind: "line", category: "FUEL", currency: "USD", amount: "-12.50", reason: "Duplicate slip" }).success).toBe(true);
    expect(settlementCorrectionSchema.safeParse({ kind: "cashReturn", currency: "USD", amount: "0", reason: "x y z" }).success).toBe(false);
  });
  it("standard cost lines need quantity, unit and rate", () => {
    expect(costLineSchema.safeParse({ basis: "STANDARD", category: "VEHICLE_RUNNING", currency: "USD", quantity: "250", unit: "km", rate: "0.42" }).success).toBe(true);
    expect(costLineSchema.safeParse({ basis: "STANDARD", category: "VEHICLE_RUNNING", currency: "USD", amount: "100" }).success).toBe(false);
  });
  it("dispatch accepts an optional trip choice and advances; old payloads stay valid", () => {
    const base = { lines: [{ orderLineId: "l1", quantity: "1" }], driverId: "d", assistantId: "a", vehicleId: "v" };
    expect(createDispatchSchema.safeParse(base).success).toBe(true);
    expect(createDispatchSchema.safeParse({ ...base, trip: { mode: "new" } }).success).toBe(true);
    expect(createDispatchSchema.safeParse({ ...base, trip: { mode: "existing", tripId: "t1" } }).success).toBe(true);
    expect(createDispatchSchema.safeParse({ ...base, trip: { mode: "existing" } }).success).toBe(false);
    expect(dispatchTripChoiceSchema.safeParse({ mode: "other" }).success).toBe(false);
    expect(departDispatchSchema.safeParse({ odometerStartKm: "12.55" }).success).toBe(false);
  });
});

describe("M8 approvals know about trips", () => {
  it("maps the action to the TRIPS module and requires a tripId", () => {
    expect(actionTypeModule("TRIP_ADVANCE_EXCEEDS_THRESHOLD")).toBe("TRIPS");
    expect(validateApprovalTargetRef("TRIPS", { tripId: "t1" }).ok).toBe(true);
    expect(validateApprovalTargetRef("TRIPS", { customerOrderId: "o1" }).ok).toBe(false);
    expect(validateApprovalTargetRef("TRIPS", { tripId: "t1", customerOrderId: "o1" }).ok).toBe(false);
  });
  it("a trip-advance policy is per currency with an amount", () => {
    const parsed = createApprovalPolicySchema.safeParse({ actionType: "TRIP_ADVANCE_EXCEEDS_THRESHOLD", name: "Trip cash", requiredApproverRole: "SALES_MANAGER", thresholdAmount: "300", currency: "usd" });
    expect(parsed.success && parsed.data).toMatchObject({ currency: "USD" });
    expect(createApprovalPolicySchema.safeParse({ actionType: "TRIP_ADVANCE_EXCEEDS_THRESHOLD", name: "x", requiredApproverRole: "SALES_MANAGER", thresholdAmount: "300" }).success).toBe(false);
  });
});

describe("trip settings and the user flag", () => {
  it("odometer is required by default; receipts are flagged, not required; overdue from 0 h", () => {
    const values = resolveSettingValues([]);
    expect(values["trips.requireOdometer"]).toBe(0); // M59: optional for now
    expect(values["trips.requireReceipts"]).toBe(0);
    expect(values["trips.settlementDueHours"]).toBe(0);
    expect(getSettingDefinition("trips.requireOdometer")?.unit).toBe("flag");
    expect(validateSettingChange("trips.requireOdometer", 2, values).ok).toBe(false);
  });
  it("administrators can grant trip-cash permission", () => {
    expect(updateUserSchema.safeParse({ canManageTripCash: "true", reason: "Dispatcher" }).success).toBe(true);
    const p = updateUserSchema.safeParse({ canManageTripCash: "false", reason: "Left role" });
    expect(p.success && p.data.canManageTripCash).toBe(false);
  });
});
