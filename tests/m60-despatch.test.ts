import { describe, it, expect } from "vitest";
import { buildSheetRows, checkDiesel, despatchSheetSchema, suggestDieselLitres } from "@/lib/trips/despatch-core";
import { SEED_RATES, SEED_ROUTES } from "@/lib/trips/rate-seed";
import { planTripSchema } from "@/lib/trips/plan-core";
import { routeInputSchema } from "@/lib/trips/rates-core";

const row = { invoiceNumber: "664448", customerName: "TM Chipinge", extra: false, returned: null, binsLoaded: null, binsReturned: null };
const sheet = (rows: unknown[]) => ({ version: "v", rows });

describe("M60 despatch sheet rules", () => {
  it("lists each invoice once, keeps its marks, then the hand-typed ones", () => {
    const rows = buildSheetRows(
      [{ invoiceNumber: " 664448", customerName: "TM Chipinge" }, { invoiceNumber: "664448", customerName: "TM Chipinge" }],
      [{ ...row, binsLoaded: 4, returned: true }, { ...row, invoiceNumber: "664999", extra: true }, { ...row, invoiceNumber: "111", binsLoaded: 2 }]
    );
    expect(rows.map((r) => [r.invoiceNumber, r.extra, r.binsLoaded, r.returned])).toEqual([["664448", false, 4, true], ["664999", true, null, null]]);
  });

  it("refuses the same invoice twice and a hand-typed row without a customer", () => {
    expect(despatchSheetSchema.safeParse(sheet([{ ...row, invoiceNumber: "ab 1" }, { ...row, invoiceNumber: " AB  1 " }])).success).toBe(false);
    expect(despatchSheetSchema.safeParse(sheet([{ ...row, extra: true, customerName: "" }])).success).toBe(false);
    expect(despatchSheetSchema.safeParse(sheet([{ ...row, binsLoaded: -1 }])).success).toBe(false);
    expect(despatchSheetSchema.safeParse(sheet([row])).success).toBe(true);
  });

  it("never presents the diesel budget as litres used", () => {
    expect(checkDiesel("200.0", null)).toMatchObject({ recorded: null, difference: null });
    expect(checkDiesel("200.0", [])).toMatchObject({ recorded: null, difference: null });
    expect(checkDiesel("200.0", [{ litres: null }])).toMatchObject({ recorded: null, difference: null });
    expect(checkDiesel("200.0", [{ litres: "150.000" }, { litres: null }])).toMatchObject({ recorded: "150.0", difference: null });
    expect(checkDiesel("200.0", [{ litres: "150.000" }, { litres: "65.500" }])).toMatchObject({ recorded: "215.5", difference: "15.5", note: null });
    expect(checkDiesel(null, [{ litres: "10" }])).toMatchObject({ recorded: "10.0", difference: null });
  });

  it("takes the largest route budget, not the sum", () => {
    const routes = [{ id: "a", name: "Mutare", dieselLitres: "200.0" }, { id: "b", name: "Kariba", dieselLitres: "240.0" }, { id: "c", name: "Chipinge", dieselLitres: null }];
    expect(suggestDieselLitres(routes, ["a", "b", "c"])).toEqual({ litres: "240.0", route: "Kariba" });
    expect(suggestDieselLitres(routes, ["c"])).toBeNull();
  });

  it("checks litres typed on Plan trip and on a route", () => {
    const plan = { vehicleId: "v", driverId: "d", assistantId: "a", orderIds: ["o"] };
    expect(planTripSchema.safeParse({ ...plan, plannedDieselLitres: "200", loaderChecker: "Alan" }).success).toBe(true);
    for (const bad of ["0", "-5", "200.55", "lots"]) expect(planTripSchema.safeParse({ ...plan, plannedDieselLitres: bad }).success).toBe(false);
    expect(routeInputSchema.safeParse({ name: "Gweru", dieselLitres: "" }).success).toBe(true);
  });

  it("loads the Trip Cost sheet as written, leaving the doubtful Chipinge litres empty", () => {
    const litres = Object.fromEntries(SEED_ROUTES.map((r) => [r.name, r.dieselLitres ?? null]));
    expect(litres).toMatchObject({ Masvingo: "200", Zvishavane: "240", Gweru: "200", Shurugwi: "200", Mutare: "200", Chipinge: null, Kariba: "240", "Kariba + Barracks": "290", "Mount Darwin": "150", Muzarabani: "150" });
    const toll = (route: string) => SEED_RATES.find((r) => r.kind === "TOLLS" && r.route === route)?.amountUsd;
    expect(["Masvingo", "Zvishavane", "Gweru", "Shurugwi", "Mutare", "Chipinge", "Kariba", "Kariba + Barracks", "Mount Darwin", "Muzarabani"].map(toll)).toEqual(["80", "100", "80", "100", "60", "80", "40", "40", "40", "20"]);
  });
});
