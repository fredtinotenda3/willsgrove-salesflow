import { describe, expect, it } from "vitest";
import { compositionInsight, earnedVsLostInsight, lossReasonInsight, rejectedReturnedInsight, shortageRateInsight } from "@/lib/lost-sales/insights";
import type { LostSalesAnalyticsResult } from "@/lib/lost-sales/analytics-queries";

const composition = (c: Partial<LostSalesAnalyticsResult["composition"]>) =>
  ({ composition: { outstandingQuantity: "0", cancelledNotConfirmedLostQuantity: "0", confirmedLostQuantity: "0", substitutedQuantity: "0", undecidedQuantity: "0", totalUnavailableQuantity: "0", ...c } }) as unknown as LostSalesAnalyticsResult;

describe("chart insights", () => {
  it("flags pending unavailable quantity as the action", () => {
    const i = compositionInsight(composition({ outstandingQuantity: "30", confirmedLostQuantity: "70", totalUnavailableQuantity: "100" }));
    expect(i.tone).toBe("action");
    expect(i.text).toContain("30%");
  });

  it("is calm when every unit has an outcome", () => {
    expect(compositionInsight(composition({ confirmedLostQuantity: "10", totalUnavailableQuantity: "10" })).tone).toBe("watch");
    expect(compositionInsight(composition({})).tone).toBe("ok");
  });

  it("never mixes currencies in the earned-vs-lost message", () => {
    const i = earnedVsLostInsight([
      { currency: "USD", invoiced: 900, estimatedLost: 100, confirmedLost: 40 },
      { currency: "ZWG", invoiced: 50, estimatedLost: 0, confirmedLost: 0 },
    ]);
    expect(i.text).toContain("USD");
    expect(i.text).not.toContain("ZWG");
    expect(i.text).toContain("10% of potential sales");
    expect(i.tone).toBe("action");
  });

  it("ranks loss reasons by record count", () => {
    const i = lossReasonInsight([
      { reason: "PRODUCT_UNAVAILABLE", recordCount: 3, totalQuantity: "5", totalConfirmedValue: "10" },
      { reason: "INSUFFICIENT_QUANTITY", recordCount: 1, totalQuantity: "1", totalConfirmedValue: "2" },
    ]);
    expect(i.text).toContain('"PRODUCT_UNAVAILABLE" explains 75%');
  });

  it("only calls a shortage chronic at 50%+", () => {
    const row = (rate: number) => ({ customerId: "c", customerName: "TM Bindura", shortageRatePercent: rate } as never);
    expect(shortageRateInsight([row(60)], "customer").tone).toBe("action");
    expect(shortageRateInsight([row(20)], "customer").tone).toBe("watch");
    expect(shortageRateInsight([], "customer").tone).toBe("ok");
  });

  it("reports the rejected-not-returned gap per unit, never summed across units", () => {
    const i = rejectedReturnedInsight([
      { label: "Quality", claimCount: 1, openClaimCount: 0, exposureByCurrency: [], topCustomers: [], quantityByUnit: [{ unit: "KG", rejected: "10", returned: "4" }, { unit: "PNT", rejected: "3", returned: "3" }] },
    ]);
    expect(i.text).toContain("6 KG");
    expect(i.text).not.toContain("PNT");
  });
});
