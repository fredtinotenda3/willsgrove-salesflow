import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { computeCashPosition } from "@/lib/trips/cash";
import { computeTripCost } from "@/lib/trips/cost-summary";
import { computeContribution, type ContribTripInput } from "@/lib/contribution/core";
import { pickUnitCost, VERIFIED_LINE_COST_SOURCE } from "@/lib/contribution/line-unit-cost";
import { costGroupOf } from "@/lib/contribution/trip-visual";
import { createOrderSchema } from "@/lib/order-validation";
import { costAbovePrice } from "@/lib/costs/line-cost-math";

/** Milestone 33 -- trip cost of a trip settled without itemised spend, the fix list, order rules and the cost warning. */

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

// TRP-20261217-F2A8583E as recorded: USD 402 fuel + 15 + 15 allowances issued, settled with no spend line and no return.
const advances = [
  { currency: "USD", amount: "402.00", state: "ISSUED" as const },
  { currency: "USD", amount: "15.00", state: "ISSUED" as const },
  { currency: "USD", amount: "15.00", state: "ISSUED" as const },
];

describe("trip cost of a settled trip", () => {
  it("uses the cash given (provisional) when the settlement itemised no spend -- the TRP-20261217-F2A8583E case", () => {
    const cash = computeCashPosition({ advances, spend: [], returns: [] });
    const [usd] = computeTripCost(true, cash, []);
    expect(usd).toMatchObject({ currency: "USD", tripCash: { amount: "432.00", basis: "ADVANCE" }, total: "432.00", provisional: true, settledWithoutSpend: true });
  });
  it("takes off cash returned", () => {
    const cash = computeCashPosition({ advances, spend: [], returns: [{ currency: "USD", amount: "32.00" }] });
    expect(computeTripCost(true, cash, [])[0]).toMatchObject({ tripCash: { amount: "400.00", basis: "ADVANCE" }, settledWithoutSpend: true });
  });
  it("is the actual spend once any spend is recorded (cash or fuel account)", () => {
    const cash = computeCashPosition({ advances, spend: [{ currency: "USD", amount: "390.00", paymentMethod: "CASH" }], returns: [] });
    expect(computeTripCost(true, cash, [])[0]).toMatchObject({ tripCash: { amount: "390.00", basis: "ACTUAL" }, provisional: false, settledWithoutSpend: false });
    const card = computeCashPosition({ advances, spend: [{ currency: "USD", amount: "100.00", paymentMethod: "FUEL_CARD" }], returns: [] });
    expect(computeTripCost(true, card, [])[0].tripCash.basis).toBe("ACTUAL");
  });
  it("has no cost when all the cash came back and nothing was spent", () => {
    const cash = computeCashPosition({ advances, spend: [], returns: [{ currency: "USD", amount: "432.00" }] });
    expect(computeTripCost(true, cash, [])[0]).toMatchObject({ tripCash: { amount: "0.00", basis: "ACTUAL" }, settledWithoutSpend: false });
  });
  it("is unchanged before settlement (the advance, provisional)", () => {
    const cash = computeCashPosition({ advances, spend: [], returns: [] });
    expect(computeTripCost(false, cash, [])[0]).toMatchObject({ tripCash: { amount: "432.00", basis: "ADVANCE" }, settledWithoutSpend: false });
  });
});

const tripInput = (over: Partial<ContribTripInput> = {}): ContribTripInput => ({
  tripId: "t1",
  reference: "TRP-20261217-F2A8583E",
  status: "SETTLED",
  date: "2026-12-17",
  allocationMethod: "SALES_VALUE",
  tripCost: { total: "432.00", basis: "ADVANCE", breakdown: [{ label: "Fuel", amount: "402.00" }, { label: "Driver allowance", amount: "30.00" }], settledWithoutSpend: true },
  excludedCostLinesUsd: null,
  otherCostCurrencies: [],
  orders: [
    {
      orderId: "o1",
      reference: "ORD-1",
      customerId: "c1",
      customerName: "Customer One",
      currency: "USD",
      stopKey: "s1",
      lines: [
        { orderLineId: "ol1", productId: "p1", productName: "Apples Fuji 1.5Kg", unit: "PKT", quantity: "100", unitPrice: "2.75", delivered: true, rejectedQuantity: "0", disposition: { recorded: false, writtenOffQuantity: "0" }, unitCost: { status: "COSTED", unitCost: "2.53", costDate: "2026-12-15" } },
        { orderLineId: "ol2", productId: "p2", productName: "Cabbage Red Head", unit: "HEAD", quantity: "10", unitPrice: "0.50", delivered: true, rejectedQuantity: "0", disposition: { recorded: false, writtenOffQuantity: "0" }, unitCost: { status: "UNIT_MISMATCH", costUnit: "KG", lineUnit: "HEAD", costDate: "2026-12-15" } },
        { orderLineId: "ol3", productId: "p3", productName: "Leeks Bunch", unit: "BUNCH", quantity: "5", unitPrice: null, delivered: true, rejectedQuantity: "0", disposition: { recorded: false, writtenOffQuantity: "0" }, unitCost: { status: "COSTED", unitCost: "0.60", costDate: "2026-12-15" } },
      ],
    },
  ],
  ...over,
});

describe("trip result", () => {
  it("computes with the cash given as a provisional cost, and says so", () => {
    const one = tripInput({ orders: [{ ...tripInput().orders[0], lines: [tripInput().orders[0].lines[0]] }] });
    const [trip] = computeContribution([one]).trips;
    expect(trip).toMatchObject({ status: "COMPLETE", basis: "PROVISIONAL", tripCost: "432.00", settledWithoutSpend: true, contribution: (275 - 253 - 432).toFixed(2) });
  });
  it("lists every line that blocks a complete result, with what is missing and why", () => {
    const { trips, orders } = computeContribution([tripInput()]);
    expect(trips[0].status).not.toBe("COMPLETE");
    expect(trips[0].fixes).toEqual([
      { orderId: "o1", reference: "ORD-1", customerName: "Customer One", orderLineId: "ol2", productId: "p2", productName: "Cabbage Red Head", unit: "HEAD", missingPrice: false, missingCost: true, costReason: expect.stringContaining("per KG") },
      { orderId: "o1", reference: "ORD-1", customerName: "Customer One", orderLineId: "ol3", productId: "p3", productName: "Leeks Bunch", unit: "BUNCH", missingPrice: true, missingCost: false, costReason: null },
    ]);
    expect(orders[0].fixes).toHaveLength(2);
  });
  it("still reports no trip cost when there is none, with the lines to fix", () => {
    const [trip] = computeContribution([tripInput({ tripCost: null })]).trips;
    expect(trip).toMatchObject({ status: "NOT_COMPUTED", tripCost: null, settledWithoutSpend: false });
    expect(trip.fixes).toHaveLength(2);
  });
  it("puts crew meals under allowance in the trip cost graph", () => {
    expect(costGroupOf("Meals")).toBe("allowance");
    expect(costGroupOf("Driver allowance")).toBe("allowance");
    expect(costGroupOf("Accommodation")).toBe("other");
  });
});

describe("line cost rule", () => {
  const row = { unitCost: "3.00", unitOfMeasure: "EA", effectiveFrom: "2026-12-01" };
  it("uses a cost corrected from the Buying Costs book ahead of the catalogue cost", () => {
    expect(pickUnitCost({ row, lineUnit: "PKT", frozen: { unitCost: "2.53", enteredOn: "2026-12-15", source: VERIFIED_LINE_COST_SOURCE } })).toMatchObject({ status: "COSTED", unitCost: "2.5300", source: "ORDER_LINE" });
  });
  it("keeps the locked rule for every other line cost (typed or looked up)", () => {
    expect(pickUnitCost({ row, lineUnit: "PKT", frozen: { unitCost: "9.99", enteredOn: "2026-12-15", source: "ENTERED" } })).toMatchObject({ unitCost: "3.0000" });
    expect(pickUnitCost({ row: { ...row, unitOfMeasure: "KG" }, lineUnit: "PKT", frozen: { unitCost: "9.99", enteredOn: "2026-12-15", source: "ENTERED" } })).toMatchObject({ unitCost: "9.9900", source: "ORDER_LINE" });
  });
});

describe("New Order page rules", () => {
  const base = {
    customerId: "c1",
    customerPoReference: "PO-219246",
    salespersonId: "u1",
    source: "MANUAL",
    orderDate: "2026-12-18",
    requestedDeliveryDate: "2026-12-19",
    deliveryAddress: "12 Main St, Masvingo",
    lines: [{ originalProductDescription: "APPLE FUJI 1.5KG", requestedQuantity: "10", requestedUnitCode: "PKT", customerUnitPrice: "2.75" }],
  };
  it("accepts a complete order", () => {
    expect(createOrderSchema.safeParse(base).success).toBe(true);
  });
  it.each([["customerPoReference"], ["salespersonId"], ["orderDate"], ["requestedDeliveryDate"], ["deliveryAddress"]])("requires %s", (field) => {
    const without = { ...base, [field]: undefined };
    const blank = { ...base, [field]: "  " };
    const r1 = createOrderSchema.safeParse(without);
    const r2 = createOrderSchema.safeParse(blank);
    expect(r1.success).toBe(false);
    expect(r2.success).toBe(false);
    if (!r1.success) expect(r1.error.issues.some((i) => i.path[0] === field)).toBe(true);
  });
  it("refuses a requested delivery before the order date", () => {
    const r = createOrderSchema.safeParse({ ...base, requestedDeliveryDate: "2026-12-17" });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0].path).toEqual(["requestedDeliveryDate"]);
  });
  it("the route checks the salesperson is an active salesperson or sales manager", () => {
    expect(read("app/api/orders/route.ts")).toMatch(/salesperson\.role !== "SALESPERSON" && salesperson\.role !== "SALES_MANAGER"/);
  });
  it("the page marks the fields required and checks them before sending", () => {
    const page = read("app/orders/new/page.tsx");
    // M74: the star is the Required mark, in the one Order details section.
    for (const label of ["Customer", "PO number", "Order date", "Delivery date", "Salesperson", "Delivery address"]) expect(page).toContain(`${label} <Required />`);
    expect(page).toContain(`if (!salespersonId) return { error: "Choose the salesperson this order belongs to."`);
  });
});

describe("cost above price warning", () => {
  it("is true only when both are numbers and cost is higher", () => {
    expect(costAbovePrice("2.75", "2.76")).toBe(true);
    expect(costAbovePrice("2.75", "2.75")).toBe(false);
    expect(costAbovePrice("2.75", "")).toBe(false);
    expect(costAbovePrice("", "1")).toBe(false);
    expect(costAbovePrice("0.321", "2.09")).toBe(true);
  });
  it("warns on the line, in a banner and by toast, without blocking the save", () => {
    const page = read("app/orders/new/page.tsx");
    expect(page).toContain("Cost is above the unit price.");
    expect(page).toContain(`toast.warning("Buying cost is above the selling price"`);
    expect(page).not.toMatch(/lossCount > 0\) return \{ error/);
    // M36: the browser's own required-field check is off, so only the page's checks (with a toast) can stop a submit.
    expect(page).toMatch(/<form onSubmit=\{handleSubmit\} noValidate/);
  });
  it("M36: Update Buying cost saves straight away through the guarded route, in the product's unit", () => {
    const page = read("app/orders/new/page.tsx");
    expect(page).toContain(`fetch("/api/orders/buying-cost"`);
    const route = read("app/api/orders/buying-cost/route.ts");
    expect(route).toContain("priceMutation(");
    expect(route).toContain("saveTypedCostsToBook(");
  });
});

describe("settlement guard", () => {
  it("refuses a settlement that records nothing against cash given, and the form offers to fill from the cash given", () => {
    expect(read("lib/trips/service.ts")).toContain("Cash was given in ${currency} but no spend and no cash returned are entered for it.");
    expect(read("app/trips/[id]/trip-actions.tsx")).toContain("Fill spend from the cash given");
  });
});

describe("line cost source constraint", () => {
  it("the migration allows the PRICE_BOOK source and keeps the existing ones", () => {
    const sql = read("prisma/migrations/20261218120000_m33_line_cost_from_price_book/migration.sql");
    expect(sql).toContain(`"unitCostSource" IN ('BUYING_COST', 'ENTERED', 'PRICE_BOOK')`);
    expect(VERIFIED_LINE_COST_SOURCE).toBe("PRICE_BOOK");
  });
});

describe("plan trip: only listed ticks are sent", () => {
  it("sends the ticked orders that are still in the list, and counts the same set", () => {
    const form = read("app/trips/plan/plan-trip-form.tsx");
    expect(form).toContain("orderIds: chosen.map((o) => o.orderId)");
    expect(form).not.toContain("orderIds: [...selected]");
    expect(form).toContain("<OrderPicker orders={orders} selected={chosenIds}");
  });
});

describe("add invoice: only listed ticks are sent", () => {
  it("sends the ticked orders that are still in the list", () => {
    const panel = read("app/trips/[id]/add-invoice.tsx");
    expect(panel).toContain("orderIds: chosen.map((o) => o.orderId)");
    expect(panel).not.toContain("orderIds: [...selected]");
  });
});
