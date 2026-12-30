import { describe, expect, it } from "vitest";
import { getEffectiveOrderStatus, getOrderNextActions, getOrderLifecycleSteps, ORDER_STATUS_LABELS } from "@/lib/order-display";

/**
 * Final completion phase, section 7 ("an order must not remain stuck at
 * Ready for Invoice after it has progressed"). Covers
 * getEffectiveOrderStatus -- the pure, DB-free derivation that layers a
 * display-only Dispatched/Delivered label on top of READY_TO_INVOICE,
 * computed from already-recorded DispatchRecord statuses, without ever
 * changing the real stored OrderStatus.
 */
describe("getEffectiveOrderStatus", () => {
  it("passes every non-READY_TO_INVOICE status straight through, ignoring dispatchStatuses entirely", () => {
    for (const status of ["RECEIVED", "APPROVED", "PICKING", "REJECTED", "CANCELLED"] as const) {
      const result = getEffectiveOrderStatus({ status, dispatchStatuses: ["DELIVERED"] });
      expect(result.label).toBe(ORDER_STATUS_LABELS[status]);
    }
  });

  it("stays 'Waiting for SAP invoice' when no dispatch has been created yet", () => {
    const result = getEffectiveOrderStatus({ status: "READY_TO_INVOICE", dispatchStatuses: [] });
    expect(result.label).toBe("Waiting for SAP invoice");
  });

  it("stays 'Waiting for SAP invoice' when every dispatch is still PLANNED (not yet departed)", () => {
    const result = getEffectiveOrderStatus({ status: "READY_TO_INVOICE", dispatchStatuses: ["PLANNED", "PLANNED"] });
    expect(result.label).toBe("Waiting for SAP invoice");
  });

  it("becomes 'Delivered' once every non-cancelled dispatch is DELIVERED", () => {
    const result = getEffectiveOrderStatus({ status: "READY_TO_INVOICE", dispatchStatuses: ["DELIVERED"] });
    expect(result.label).toBe("Delivered");

    const multiDispatch = getEffectiveOrderStatus({ status: "READY_TO_INVOICE", dispatchStatuses: ["DELIVERED", "DELIVERED"] });
    expect(multiDispatch.label).toBe("Delivered");
  });

  it("becomes 'Departed' once at least one dispatch has left but not everything is confirmed delivered", () => {
    const departedOnly = getEffectiveOrderStatus({ status: "READY_TO_INVOICE", dispatchStatuses: ["DEPARTED"] });
    expect(departedOnly.label).toBe("Dispatched");

    // A second, still-planned dispatch batch for the same order -- the
    // exact "must not remain stuck" case: this order has genuinely moved
    // (one batch departed), so it must not still read "Ready to Invoice".
    const mixedPlannedAndDeparted = getEffectiveOrderStatus({ status: "READY_TO_INVOICE", dispatchStatuses: ["PLANNED", "DEPARTED"] });
    expect(mixedPlannedAndDeparted.label).toBe("Dispatched");

    // One batch delivered, another only departed -- not EVERY dispatch is
    // delivered yet, so this is "Dispatched" (in progress), not "Delivered".
    const mixedDepartedAndDelivered = getEffectiveOrderStatus({ status: "READY_TO_INVOICE", dispatchStatuses: ["DEPARTED", "DELIVERED"] });
    expect(mixedDepartedAndDelivered.label).toBe("Dispatched");
  });

  it("never mutates or references the real OrderStatus value for Dispatched/Delivered -- they are presentation-only labels", () => {
    // Confirms "Dispatched"/"Delivered" are not themselves keys this module
    // treats as real OrderStatus values anywhere (ORDER_STATUS_LABELS has
    // no such keys) -- the derivation layers a label on top, it never
    // invents a new status identifier.
    expect(Object.values(ORDER_STATUS_LABELS)).not.toContain("Dispatched");
    expect(Object.values(ORDER_STATUS_LABELS)).not.toContain("Delivered");
  });
});

/**
 * "Complete all that's left and partial" round. getOrderLifecycleSteps
 * (the stepper shown on the order and fulfilment detail pages) shipped
 * with no test coverage at all until now -- unlike
 * getEffectiveOrderStatus just above, which it sits right next to in
 * lib/order-display.ts. Covers: the three terminal statuses that opt out
 * entirely, every one of steps 0-4 reading straight off the stored
 * status, and the three independent after-freeze signals (hasMatchedInvoice,
 * a departed/delivered dispatch, delivered) each being able to push the
 * stage forward past READY_TO_INVOICE on their own -- and never backward.
 */
describe("getOrderLifecycleSteps", () => {
  // Milestone 43: no "Approval" step -- SalesFlow records no order approval.

  it("returns null for DRAFT, CANCELLED and REJECTED -- these never progress through a linear stepper", () => {
    for (const status of ["DRAFT", "CANCELLED", "REJECTED"]) {
      expect(getOrderLifecycleSteps({ status, dispatchStatuses: [], hasMatchedInvoice: false, delivered: false })).toBeNull();
    }
  });

  it("always returns all 6 stages, in the spec's fixed order, for a progressing order", () => {
    const steps = getOrderLifecycleSteps({ status: "RECEIVED", dispatchStatuses: [], hasMatchedInvoice: false, delivered: false });
    expect(steps).not.toBeNull();
    expect(steps!.map((s) => s.label)).toEqual(["Received", "Sent to invoicing", "Invoiced", "Compared", "Dispatched", "Delivered"]); // M86: picking is only shown for an order that went through it
  });

  it("marks every stage before the current one 'done' and every stage after it 'upcoming', for each of steps 0-3", () => {
    const statusToStageIndex: Record<string, number> = {
      RECEIVED: 0,
      PENDING_VERIFICATION: 0, // deprecated status: shown as Received
      READY_FOR_APPROVAL: 0, // not produced by any workflow; not past Received
      APPROVED: 0,
      PICKING: 1,
      READY_TO_INVOICE: 2,
    };
    for (const [status, stageIndex] of Object.entries(statusToStageIndex)) {
      const steps = getOrderLifecycleSteps({ status, dispatchStatuses: [], hasMatchedInvoice: false, delivered: false })!;
      steps.forEach((step, index) => {
        if (index < stageIndex) expect(step.state).toBe("done");
        else if (index === stageIndex) expect(step.state).toBe("current");
        else expect(step.state).toBe("upcoming");
      });
    }
  });

  it("no step is ever labelled Approval, and picking never ticks an approval that did not happen", () => {
    const picking = getOrderLifecycleSteps({ status: "PICKING", dispatchStatuses: [], hasMatchedInvoice: false, delivered: false })!;
    expect(picking.some((s) => /approv/i.test(s.label))).toBe(false);
    expect(picking.filter((s) => s.state === "done").map((s) => s.label)).toEqual(["Received"]);
  });

  it("an unrecognised status string defaults to stage 0 (Received) rather than throwing", () => {
    const steps = getOrderLifecycleSteps({ status: "SOME_FUTURE_STATUS_NOT_YET_KNOWN", dispatchStatuses: [], hasMatchedInvoice: false, delivered: false })!;
    expect(steps[0]!.state).toBe("current");
  });

  it("hasMatchedInvoice alone pushes the stage to Invoiced (index 3), even while status is still READY_TO_INVOICE", () => {
    const steps = getOrderLifecycleSteps({ status: "READY_TO_INVOICE", dispatchStatuses: [], hasMatchedInvoice: true, delivered: false })!;
    expect(steps[3]!.state).toBe("current");
    expect(steps[2]!.state).toBe("done");
    expect(steps[4]!.state).toBe("upcoming");
  });

  it("a DEPARTED or DELIVERED dispatch status pushes the stage to Dispatched (index 4), independent of hasMatchedInvoice", () => {
    const departed = getOrderLifecycleSteps({ status: "READY_TO_INVOICE", dispatchStatuses: ["DEPARTED"], hasMatchedInvoice: false, delivered: false })!;
    expect(departed[4]!.state).toBe("current");

    // A mix of DEPARTED and DELIVERED dispatches is still in transit overall.
    const mixed = getOrderLifecycleSteps({ status: "READY_TO_INVOICE", dispatchStatuses: ["DEPARTED", "DELIVERED"], hasMatchedInvoice: false, delivered: false })!;
    expect(mixed[4]!.state).toBe("current");
    expect(mixed[5]!.state).toBe("upcoming");
  });

  it("every non-cancelled dispatch DELIVERED completes all 6 steps even with no recorded invoice outcome -- the stepper agrees with the 'Delivered' header badge", () => {
    const steps = getOrderLifecycleSteps({ status: "READY_TO_INVOICE", dispatchStatuses: ["DELIVERED"], hasMatchedInvoice: false, delivered: false })!;
    expect(steps.every((s) => s.state === "done")).toBe(true);
    const twoBatches = getOrderLifecycleSteps({ status: "READY_TO_INVOICE", dispatchStatuses: ["DELIVERED", "DELIVERED"], hasMatchedInvoice: true, delivered: false })!;
    expect(twoBatches.every((s) => s.state === "done")).toBe(true);
  });

  it("a PLANNED-only dispatch does NOT push the stage past Ready for Invoice -- nothing has actually left yet", () => {
    const steps = getOrderLifecycleSteps({ status: "READY_TO_INVOICE", dispatchStatuses: ["PLANNED"], hasMatchedInvoice: false, delivered: false })!;
    expect(steps[2]!.state).toBe("current");
  });

  it("delivered=true pushes the stage all the way to Delivered (index 5), the final stage -- rendered 'done' (ticked), never 'current', since a delivered order has nothing left to progress to", () => {
    const steps = getOrderLifecycleSteps({ status: "READY_TO_INVOICE", dispatchStatuses: ["DELIVERED"], hasMatchedInvoice: true, delivered: true })!;
    expect(steps[5]!.state).toBe("done");
    expect(steps.every((s) => s.state === "done")).toBe(true);
  });

  it("each signal only ever pushes the stage FORWARD, never backward past what the stored status already implies", () => {
    // RECEIVED (stage 0) with every after-freeze signal true: the real
    // workflow could never produce this (you cannot have a matched
    // invoice on a RECEIVED order), but the function's own contract is
    // Math.max at each step, not a reset -- so delivered=true still wins.
    const steps = getOrderLifecycleSteps({ status: "RECEIVED", dispatchStatuses: ["DELIVERED"], hasMatchedInvoice: true, delivered: true })!;
    expect(steps[5]!.state).toBe("done");
  });

  it("the final stage is 'done' only when it is actually the one reached -- an order still mid-transit (Dispatched, not yet Delivered) keeps 'current' on its own last-reached stage, index 4", () => {
    const steps = getOrderLifecycleSteps({ status: "READY_TO_INVOICE", dispatchStatuses: ["DEPARTED"], hasMatchedInvoice: true, delivered: false })!;
    expect(steps[4]!.state).toBe("current");
    expect(steps[5]!.state).toBe("upcoming");
  });
});

describe("invoice-aware effective status and next actions", () => {
  const base = { status: "READY_TO_INVOICE" as const, dispatchStatuses: [] as string[] };

  it("walks Ready to Invoice > Partially Invoiced > Invoiced > Dispatched > Delivered > Completed", () => {
    expect(getEffectiveOrderStatus({ ...base, invoiceState: "NONE" }).label).toBe("Waiting for SAP invoice");
    expect(getEffectiveOrderStatus({ ...base, invoiceState: "PARTIAL" }).label).toBe("Partially Invoiced");
    expect(getEffectiveOrderStatus({ ...base, invoiceState: "FULL" }).label).toBe("Invoiced");
    expect(getEffectiveOrderStatus({ ...base, invoiceState: "FULL", dispatchStatuses: ["DEPARTED"] }).label).toBe("Dispatched");
    expect(getEffectiveOrderStatus({ ...base, invoiceState: "FULL", dispatchStatuses: ["DELIVERED"] }).label).toBe("Delivered");
    expect(getEffectiveOrderStatus({ ...base, invoiceState: "FULL", dispatchStatuses: ["DELIVERED"], completed: true }).label).toBe("Completed");
  });

  it("offers exactly the next button at each stage, invoice before dispatch", () => {
    const keys = (input: Parameters<typeof getOrderNextActions>[0]) => getOrderNextActions(input).map((a) => a.key);
    expect(keys({ ...base, invoiceState: "NONE" })).toEqual(["INVOICE"]);
    expect(keys({ ...base, invoiceState: "PARTIAL" })).toEqual(["INVOICE", "DISPATCH", "COMPARE"]);
    expect(keys({ ...base, invoiceState: "FULL" })).toEqual(["DISPATCH", "COMPARE"]);
    expect(keys({ ...base, invoiceState: "FULL", compared: true })).toEqual(["DISPATCH"]);
    expect(keys({ ...base, invoiceState: "FULL", dispatchStatuses: ["DEPARTED"] })).toEqual(["RECORD_DELIVERY"]);
    expect(keys({ ...base, invoiceState: "FULL", dispatchStatuses: ["DELIVERED"] })).toEqual(["MARK_DONE"]);
    expect(keys({ ...base, invoiceState: "FULL", dispatchStatuses: ["DELIVERED"], completed: true })).toEqual([]);
    // M57: a received order is sent to invoicing; M58: an order left in picking is compared with its invoice.
    expect(keys({ status: "APPROVED", dispatchStatuses: [] })).toEqual(["SEND_TO_INVOICING"]);
    expect(keys({ status: "PICKING", dispatchStatuses: [] })).toEqual(["COMPARE"]);
    // Delivered orders are read-only: no invoice/dispatch buttons, even a legacy one that was never invoiced.
    expect(keys({ ...base, invoiceState: "NONE", dispatchStatuses: ["DELIVERED"] })).toEqual(["MARK_DONE"]);
    expect(keys({ ...base, invoiceState: "NONE", dispatchStatuses: ["DEPARTED"] })).toEqual(["INVOICE", "RECORD_DELIVERY"]);
  });
});

describe("next actions ignore cancelled dispatches", () => {
  it("offers Mark as Done, not Dispatch, when the only live dispatch was delivered", () => {
    const keys = getOrderNextActions({ status: "READY_TO_INVOICE", dispatchStatuses: ["CANCELLED", "DELIVERED"], invoiceState: "FULL" }).map((a) => a.key);
    expect(keys).toEqual(["MARK_DONE"]);
  });
});
