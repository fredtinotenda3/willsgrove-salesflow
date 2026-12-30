import { describe, expect, it, vi } from "vitest";
import { coveredQuantity, deliveredOnInstant, dispatchBasis, harareToday, invoiceFirstStage, LOST_SALE_REASONS } from "@/lib/invoice-first/core";
import { compareLine, type LineInput } from "@/lib/invoice-differences/core";
import { getEffectiveOrderStatus, getOrderLifecycleSteps, getOrderNextActions } from "@/lib/order-display";
import { reminderText } from "@/lib/invoice-ageing/core";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

/** Milestone 57 -- the invoice-first flow, pure rules. */
describe("M57 dispatch basis", () => {
  it("is decided per order from what was recorded", () => {
    expect(dispatchBasis({ sentToInvoicingAt: null, comparedAt: null })).toBe("PICKED_AND_INVOICED");
    expect(dispatchBasis({ sentToInvoicingAt: new Date(), comparedAt: null })).toBe("AWAITING_COMPARISON");
    expect(dispatchBasis({ sentToInvoicingAt: new Date(), comparedAt: new Date() })).toBe("COMPARED_INVOICE");
  });
  it("lets nothing leave before the comparison, then the invoiced quantity", () => {
    const B = BigInt;
    expect(coveredQuantity("AWAITING_COMPARISON", B(100), B(80))).toBe(B(0));
    expect(coveredQuantity("COMPARED_INVOICE", B(0), B(80))).toBe(B(80));
    expect(coveredQuantity("PICKED_AND_INVOICED", B(100), B(80))).toBe(B(80));
    expect(coveredQuantity("PICKED_AND_INVOICED", B(60), B(80))).toBe(B(60));
  });
  it("names the stages", () => {
    expect(invoiceFirstStage({ sentToInvoicingAt: null, comparedAt: null, hasInvoice: false })).toBe("NOT_SENT");
    expect(invoiceFirstStage({ sentToInvoicingAt: "x", comparedAt: null, hasInvoice: false })).toBe("AWAITING_INVOICE");
    expect(invoiceFirstStage({ sentToInvoicingAt: "x", comparedAt: null, hasInvoice: true })).toBe("AWAITING_COMPARISON");
    expect(invoiceFirstStage({ sentToInvoicingAt: "x", comparedAt: "y", hasInvoice: true })).toBe("COMPARED");
  });
  it("only a confirmed 'not available' is a lost sale", () => {
    expect([...LOST_SALE_REASONS]).toEqual(["NOT_AVAILABLE_AT_INVOICING"]);
  });
});

describe("M57 comparison of an invoice-first line", () => {
  const line = (over: Partial<LineInput>): LineInput => ({ orderLineId: "l", lineNumber: 1, description: "d", sapItemCode: null, unit: "KG", ordered: "10", picked: null, invoiced: "0", invoiceUnits: [], latest: null, ...over });
  it("compares with the order: a line left off the invoice needs a reason", () => {
    expect(compareLine(line({ invoiceFirst: true }), true).status).toBe("UNEXPLAINED");
    expect(compareLine(line({ invoiceFirst: true }), false).status).toBe("AWAITING_INVOICE");
    expect(compareLine(line({ invoiceFirst: true, invoiced: "10" }), true).status).toBe("FULLY_INVOICED");
    expect(compareLine(line({ invoiceFirst: true, invoiced: "12" }), true).status).toBe("OVER_INVOICED");
    // Older picked orders keep "not picked yet".
    expect(compareLine(line({}), true).status).toBe("NOT_PICKED");
  });
});

describe("M57 order display", () => {
  const sent = { status: "READY_TO_INVOICE", dispatchStatuses: [] as string[], sentToInvoicing: true };
  it("labels each stage in words", () => {
    expect(getEffectiveOrderStatus({ ...sent }).label).toBe("Waiting for SAP invoice");
    expect(getEffectiveOrderStatus({ ...sent, invoiceState: "FULL" }).label).toBe("Waiting for comparison");
    expect(getEffectiveOrderStatus({ ...sent, invoiceState: "FULL", compared: true }).label).toBe("Ready to dispatch");
    expect(getEffectiveOrderStatus({ ...sent, invoiceState: "FULL", compared: true, dispatchStatuses: ["DELIVERED"] }).label).toBe("Delivered");
  });
  it("offers one way forward at each stage", () => {
    const keys = (i: Parameters<typeof getOrderNextActions>[0]) => getOrderNextActions(i).map((a) => a.key);
    expect(keys({ status: "RECEIVED", dispatchStatuses: [] })).toEqual(["SEND_TO_INVOICING"]);
    expect(keys({ ...sent })).toEqual(["INVOICE", "REPRINT"]);
    expect(keys({ ...sent, invoiceState: "PARTIAL" })).toEqual(["COMPARE"]);
    expect(keys({ ...sent, invoiceState: "FULL", compared: true })).toEqual(["DISPATCH", "DELIVER_NO_TRIP"]);
    expect(keys({ ...sent, invoiceState: "FULL", compared: true, dispatchStatuses: ["PLANNED"] })).toEqual(["DISPATCH"]);
    expect(keys({ ...sent, invoiceState: "FULL", compared: true, dispatchStatuses: ["DEPARTED"] })).toEqual(["RECORD_DELIVERY"]);
    expect(keys({ ...sent, invoiceState: "FULL", compared: true, dispatchStatuses: ["DELIVERED"] })).toEqual(["MARK_DONE"]);
  });
  it("shows the comparison in the stepper instead of picking", () => {
    const steps = getOrderLifecycleSteps({ status: "READY_TO_INVOICE", dispatchStatuses: [], hasMatchedInvoice: true, delivered: false, sentToInvoicing: true, compared: false })!;
    expect(steps.map((s) => s.label)).toEqual(["Received", "Sent to invoicing", "Invoiced", "Compared", "Dispatched", "Delivered"]);
    expect(steps.map((s) => s.state)).toEqual(["done", "done", "current", "upcoming", "upcoming", "upcoming"]);
    const compared = getOrderLifecycleSteps({ status: "READY_TO_INVOICE", dispatchStatuses: [], hasMatchedInvoice: true, delivered: false, sentToInvoicing: true, compared: true })!;
    expect(compared.find((s) => s.state === "current")?.label).toBe("Compared");
  });
});

describe("M57 editing after sending", async () => {
  const { computeOrderEditPolicy } = await import("@/lib/order-editing");
  const facts = { status: "READY_TO_INVOICE", completed: false, liveDispatchCount: 0, invoiced: false, pickingSessionStatus: null, pickedLineIds: [] };
  it("stays fully editable (not the customer) until an invoice exists", () => {
    expect(computeOrderEditPolicy({ ...facts, sentToInvoicing: true })).toMatchObject({ editable: true, lineMode: "full", canAddLines: true, canChangeCustomer: true });
    expect(computeOrderEditPolicy({ ...facts, sentToInvoicing: true, invoiceTouched: true })).toMatchObject({ lineMode: "full", canChangeCustomer: false });
    expect(computeOrderEditPolicy({ ...facts, sentToInvoicing: true, invoiced: true }).editable).toBe(false);
    // An order picked before M57 keeps its rule.
    expect(computeOrderEditPolicy({ ...facts, pickingSessionStatus: "AUTHORIZED" }).lineMode).toBe("priceAndNotes");
  });
});

describe("M57 delivered-without-trip date", () => {
  const now = new Date("2026-12-27T21:30:00Z"); // 23:30 in Harare, still the 27th
  it("uses Harare's calendar day", () => {
    expect(harareToday(now)).toBe("2026-12-27");
    expect(harareToday(new Date("2026-12-27T22:30:00Z"))).toBe("2026-12-28");
  });
  it("accepts today and the recent past, stored at midday Harare", () => {
    const ok = deliveredOnInstant("2026-12-27", now);
    expect(ok.ok && ok.at.toISOString()).toBe("2026-12-27T10:00:00.000Z");
    expect(deliveredOnInstant("2026-12-28", now).ok).toBe(false);
    expect(deliveredOnInstant("2026-02-30", now).ok).toBe(false);
    expect(deliveredOnInstant("27/12/2026", now).ok).toBe(false);
    expect(deliveredOnInstant("2026-09-01", now).ok).toBe(false);
  });
});

describe("M57 ageing reminder wording", () => {
  it("says what started the clock", () => {
    const order = { reference: "R", customerName: "C", customerPoReference: null, waitingLines: 1, totalLines: 1, partiallyInvoiced: false };
    expect(reminderText({ ...order, clockFrom: "SENT_TO_INVOICING" }, "OVERDUE", 3_600_000, new Date()).message).toMatch(/sent to invoicing/);
    expect(reminderText(order, "OVERDUE", 3_600_000, new Date()).message).toMatch(/picking authorised/);
  });
});
