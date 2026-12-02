import { describe, expect, it } from "vitest";
import { checkFuelLine, computeCashPosition, deriveAdvanceState, normaliseCurrency, selectAdvanceApprovalPolicy, sumByCurrency } from "@/lib/trips/cash";

describe("deriveAdvanceState", () => {
  it("voided wins over everything", () => {
    expect(deriveAdvanceState({ voidedAt: new Date(), approvalRequestId: "r" }, "APPROVED")).toBe("VOIDED");
  });
  it("no approval needed = issued", () => {
    expect(deriveAdvanceState({ voidedAt: null, approvalRequestId: null }, null)).toBe("ISSUED");
  });
  it("follows the approval request", () => {
    const line = { voidedAt: null, approvalRequestId: "r1" };
    expect(deriveAdvanceState(line, "PENDING")).toBe("PENDING_APPROVAL");
    expect(deriveAdvanceState(line, null)).toBe("PENDING_APPROVAL");
    expect(deriveAdvanceState(line, "APPROVED")).toBe("ISSUED");
    for (const s of ["REJECTED", "CANCELLED", "WITHDRAWN"]) expect(deriveAdvanceState(line, s)).toBe("NOT_ISSUED");
  });
});

describe("computeCashPosition", () => {
  it("keeps every currency apart and never sums across them", () => {
    const rows = computeCashPosition({
      advances: [
        { currency: "USD", amount: "200", state: "ISSUED" },
        { currency: "ZWG", amount: "1500", state: "ISSUED" },
      ],
      spend: [{ currency: "USD", amount: "150", paymentMethod: "CASH" }],
      returns: [{ currency: "USD", amount: "50" }],
    });
    expect(rows.map((r) => r.currency)).toEqual(["USD", "ZWG"]);
    expect(rows[0]).toMatchObject({ advanceIssued: "200.00", cashSpent: "150.00", cashReturned: "50.00", unaccounted: "0.00", outcome: "BALANCED" });
    expect(rows[1]).toMatchObject({ advanceIssued: "1500.00", unaccounted: "1500.00", outcome: "SHORTFALL" });
  });

  it("shortfall = cash not accounted for; overage = crew spent own money", () => {
    const short = computeCashPosition({ advances: [{ currency: "USD", amount: "100", state: "ISSUED" }], spend: [{ currency: "USD", amount: "60", paymentMethod: "CASH" }], returns: [{ currency: "USD", amount: "30" }] });
    expect(short[0]).toMatchObject({ unaccounted: "10.00", outcome: "SHORTFALL" });
    const over = computeCashPosition({ advances: [{ currency: "USD", amount: "100", state: "ISSUED" }], spend: [{ currency: "USD", amount: "112.50", paymentMethod: "CASH" }], returns: [] });
    expect(over[0]).toMatchObject({ unaccounted: "-12.50", outcome: "OVERAGE" });
  });

  it("fuel-card spend is cost but never drawn from the cash advance", () => {
    const rows = computeCashPosition({ advances: [{ currency: "USD", amount: "50", state: "ISSUED" }], spend: [{ currency: "USD", amount: "300", paymentMethod: "FUEL_CARD" }, { currency: "USD", amount: "50", paymentMethod: "CASH" }], returns: [] });
    expect(rows[0]).toMatchObject({ fuelCardSpent: "300.00", cashSpent: "50.00", outcome: "BALANCED" });
  });

  it("pending, not-issued and voided advances are not cash out", () => {
    const rows = computeCashPosition({
      advances: [
        { currency: "USD", amount: "100", state: "PENDING_APPROVAL" },
        { currency: "USD", amount: "40", state: "NOT_ISSUED" },
        { currency: "USD", amount: "70", state: "VOIDED" },
        { currency: "USD", amount: "10", state: "ISSUED" },
      ],
      spend: [],
      returns: [],
    });
    expect(rows[0]).toMatchObject({ advanceIssued: "10.00", advancePending: "100.00", unaccounted: "10.00" });
  });

  it("is exact with decimals (no float drift)", () => {
    const rows = computeCashPosition({ advances: [{ currency: "USD", amount: "0.1", state: "ISSUED" }, { currency: "USD", amount: "0.2", state: "ISSUED" }], spend: [{ currency: "USD", amount: "0.3", paymentMethod: "CASH" }], returns: [] });
    expect(rows[0].outcome).toBe("BALANCED");
  });
});

describe("helpers", () => {
  it("normaliseCurrency", () => {
    expect(normaliseCurrency(" usd ")).toBe("USD");
    expect(normaliseCurrency("US")).toBeNull();
    expect(normaliseCurrency("US1")).toBeNull();
  });
  it("sumByCurrency", () => {
    const m = sumByCurrency([{ currency: "USD", amount: "1.25" }, { currency: "USD", amount: "2" }, { currency: "ZWG", amount: "5" }]);
    expect(m.get("USD")?.toFixed(2)).toBe("3.25");
    expect(m.get("ZWG")?.toFixed(2)).toBe("5.00");
  });
  it("checkFuelLine tolerates one cent, refuses more", () => {
    expect(checkFuelLine({ amount: "150.00", litres: "100", pricePerLitre: "1.50" })).toBeNull();
    expect(checkFuelLine({ amount: "150.01", litres: "100", pricePerLitre: "1.50" })).toBeNull();
    expect(checkFuelLine({ amount: "151.00", litres: "100", pricePerLitre: "1.50" })).toMatch(/does not match/);
    expect(checkFuelLine({ amount: "151.00", litres: null, pricePerLitre: "1.50" })).toBeNull();
  });
});

describe("selectAdvanceApprovalPolicy", () => {
  const policies = [
    { id: "p-usd-500", currency: "USD", thresholdAmount: "500" },
    { id: "p-usd-200", currency: "USD", thresholdAmount: "200" },
    { id: "p-zwg", currency: "ZWG", thresholdAmount: "5000" },
    { id: "p-none", currency: "USD", thresholdAmount: null },
  ];
  it("fires only when the running total EXCEEDS the line, per currency", () => {
    expect(selectAdvanceApprovalPolicy(policies, "USD", "200")).toBeNull();
    expect(selectAdvanceApprovalPolicy(policies, "USD", "200.01")?.id).toBe("p-usd-200");
    expect(selectAdvanceApprovalPolicy(policies, "ZWG", "4000")).toBeNull();
    expect(selectAdvanceApprovalPolicy(policies, "EUR", "999999")).toBeNull();
  });
  it("picks the lowest threshold exceeded", () => {
    expect(selectAdvanceApprovalPolicy(policies, "USD", "900")?.id).toBe("p-usd-200");
  });
});
