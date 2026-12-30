/**
 * Shared display helpers for the order-related pages (list/detail/new).
 *
 * Single source of truth for mapping the real Prisma enums -- OrderStatus,
 * OrderSource, VerificationStatus, DocumentType, all defined in
 * prisma/schema.prisma -- to UI labels and styles, so the three order
 * pages can't drift out of sync with each other or with the schema.
 *
 * Milestone 3A (SAP Invoice Handover Specification -- warehouse picking):
 * PICKING and READY_TO_INVOICE are now real OrderStatus values (added in
 * prisma/migrations/20261110060000_add_picking_sessions) -- this is the
 * "add a status here only after it exists in the schema" moment this
 * file's comment used to point at.
 *
 * Milestone 10 built what the comment above used to call a deferred
 * future milestone: DispatchRecord/DeliveryRecord now exist, with
 * DispatchStatus's own DELIVERED value. "Dispatched"/"Delivered" still
 * are NOT OrderStatus enum values, and getEffectiveOrderStatus below
 * deliberately keeps it that way -- CustomerOrder.status is never
 * changed once it reaches READY_TO_INVOICE (prisma/schema.prisma's own
 * OrderStatus comment documents why: it is the gate for SAP handover,
 * not a terminal state SalesFlow tracks further, and this app never
 * overwrites SAP's own authoritative invoice/delivery status). What was
 * genuinely missing (Final completion phase, section 7: "an order must
 * not remain stuck at Ready for Invoice after it has progressed") is a
 * derived, DISPLAY-ONLY label layered on top of the real status for the
 * UI, computed purely from this order's own invoice and DispatchRecord rows --
 * never a second stored status column that could drift out of sync with
 * the real one.
 *
 * Client-safe: no server-only imports and no @prisma/client import (only
 * string-literal unions that mirror the schema's enums), so this can be
 * imported from both Client and Server Components without pulling in the
 * Prisma runtime.
 */

export const ORDER_STATUSES = [
  "AWAITING_ACCEPTANCE",
  "RECEIVED",
  "PENDING_VERIFICATION",
  "READY_FOR_APPROVAL",
  "APPROVED",
  "PICKING",
  "READY_TO_INVOICE",
  "REJECTED",
  "CANCELLED",
  "DRAFT",
] as const;
export type OrderStatusValue = (typeof ORDER_STATUSES)[number];

export const ORDER_STATUS_LABELS: Record<OrderStatusValue, string> = {
  AWAITING_ACCEPTANCE: "Awaiting acceptance",
  RECEIVED: "Received",
  PENDING_VERIFICATION: "Pending Verification",
  READY_FOR_APPROVAL: "Ready for Approval",
  APPROVED: "Approved",
  PICKING: "Picking",
  READY_TO_INVOICE: "Waiting for SAP invoice",
  REJECTED: "Rejected",
  CANCELLED: "Cancelled",
  DRAFT: "Draft",
};

export const ORDER_STATUS_STYLES: Record<OrderStatusValue, string> = {
  AWAITING_ACCEPTANCE: "bg-amber-50 text-amber-800",
  RECEIVED: "bg-blue-50 text-blue-700",
  PENDING_VERIFICATION: "bg-amber-50 text-amber-700",
  READY_FOR_APPROVAL: "bg-purple-50 text-purple-700",
  APPROVED: "bg-green-50 text-green-700",
  PICKING: "bg-cyan-50 text-cyan-700",
  READY_TO_INVOICE: "bg-emerald-50 text-emerald-700",
  REJECTED: "bg-red-50 text-red-700",
  CANCELLED: "bg-gray-100 text-gray-500",
  DRAFT: "bg-gray-100 text-gray-500",
};

export type OrderInvoiceState = "NONE" | "PARTIAL" | "FULL";

export type EffectiveOrderStatusInput = {
  status: OrderStatusValue | string;
  /**
   * Every non-CANCELLED DispatchRecord.status ("PLANNED" | "DEPARTED" |
   * "DELIVERED") for this order, in any order. Only consulted when
   * `status` is READY_TO_INVOICE -- ignored for every other OrderStatus,
   * since this derivation exists solely to stop READY_TO_INVOICE orders
   * from looking permanently stuck once invoicing/dispatch/delivery has
   * actually moved on.
   */
  dispatchStatuses: string[];
  /**
   * How much of the picked (authorised) quantity has been invoiced, from
   * lib/order-progress.ts. Omitted by a caller that has not loaded it, in
   * which case the order is treated as not yet invoiced (the previous
   * behaviour), never guessed.
   */
  invoiceState?: OrderInvoiceState;
  /** True once every active invoice of the order has its delivery outcome recorded (the order's "Mark as Done" step). */
  completed?: boolean;
  /** A live SAP invoice is on file for the order. */
  hasInvoice?: boolean;
  /** M57: the order went the invoice-first way (sent to invoicing). Omitted = not known, treated as the older picking flow. */
  sentToInvoicing?: boolean;
  /** M57: the order was compared with its SAP invoice. */
  compared?: boolean;
};

export type EffectiveOrderStatus = { label: string; style: string };
const WAITING_FOR_COMPARISON: EffectiveOrderStatus = { label: "Waiting for comparison", style: "bg-amber-50 text-amber-800" };
const RECEIVED_STAGE: ReadonlySet<string> = new Set(["RECEIVED", "PENDING_VERIFICATION", "READY_FOR_APPROVAL", "APPROVED"]);

/**
 * See this file's own module comment for the full rationale. A
 * READY_TO_INVOICE order's label is derived, highest stage first, purely
 * from recorded facts (never a second stored status):
 *   - every active invoice has its delivery outcome recorded -> "Completed"
 *   - every non-cancelled dispatch is DELIVERED -> "Delivered"
 *   - at least one dispatch DEPARTED (or a DEPARTED/DELIVERED mix) -> "Dispatched"
 *   - everything picked has been invoiced -> "Invoiced"; some of it -> "Partially Invoiced"
 *   - otherwise (nothing invoiced; a dispatch can only be PLANNED if it was
 *     invoiced first) -> "Waiting for SAP invoice".
 * M65: a received order whose SAP invoice is already in shows "Waiting for comparison", the step it is really in.
 * Every other OrderStatus passes straight through unchanged.
 */
export function getEffectiveOrderStatus({ status, dispatchStatuses, invoiceState = "NONE", completed = false, hasInvoice = false, sentToInvoicing = false, compared = false }: EffectiveOrderStatusInput): EffectiveOrderStatus {
  const baseLabel = (ORDER_STATUS_LABELS as Record<string, string>)[status] ?? status;
  const baseStyle = (ORDER_STATUS_STYLES as Record<string, string>)[status] ?? "bg-gray-100 text-gray-500";

  const invoiceIn = hasInvoice || invoiceState !== "NONE";
  if (invoiceIn && !compared && (RECEIVED_STAGE.has(String(status)) || status === "PICKING")) return WAITING_FOR_COMPARISON;
  if (status !== "READY_TO_INVOICE") {
    return { label: baseLabel, style: baseStyle };
  }

  if (completed) {
    return { label: "Completed", style: "bg-gray-100 text-gray-700" };
  }

  const hasDeparted = dispatchStatuses.some((s) => s !== "PLANNED");
  if (hasDeparted) {
    if (dispatchStatuses.every((s) => s === "DELIVERED")) {
      return { label: "Delivered", style: "bg-teal-50 text-teal-700" };
    }
    return { label: "Dispatched", style: "bg-orange-50 text-orange-700" };
  }

  // M57: the invoice-first stages, in words (the badge never relies on colour alone).
  if (sentToInvoicing) {
    if (compared) return { label: "Ready to dispatch", style: "bg-emerald-50 text-emerald-700" };
    if (invoiceIn) return WAITING_FOR_COMPARISON;
    return { label: "Waiting for SAP invoice", style: "bg-sky-50 text-sky-700" };
  }

  if (invoiceState === "FULL") return { label: "Invoiced", style: "bg-indigo-50 text-indigo-700" };
  if (invoiceState === "PARTIAL") return { label: "Partially Invoiced", style: "bg-indigo-50 text-indigo-700" };

  return { label: baseLabel, style: baseStyle };
}

export type OrderNextActionKey = "INVOICE" | "DISPATCH" | "RECORD_DELIVERY" | "MARK_DONE" | "SEND_TO_INVOICING" | "REPRINT" | "COMPARE" | "DELIVER_NO_TRIP";
export type OrderNextAction = { key: OrderNextActionKey; label: string };

/**
 * The button(s) that move a READY_TO_INVOICE order to its next stage, in the
 * required sequence -- Invoiced BEFORE Dispatched, never skipped:
 *
 *   nothing invoiced               -> Mark as Invoiced
 *   some invoiced                  -> Dispatch (and Mark remaining as Invoiced)
 *   everything picked invoiced     -> Dispatch
 *   a dispatch has left            -> Record delivery
 *   every dispatch delivered       -> Mark as Done
 *   completed / earlier status     -> nothing
 *
 * Pure and client-safe, so the rule is unit-tested without a database. The
 * server independently enforces every one of these gates (dispatch requires
 * invoiced quantity; completion requires delivered dispatches), so this only
 * decides which button to SHOW.
 */
export function getOrderNextActions({ status, dispatchStatuses, invoiceState = "NONE", completed = false, hasInvoice = false, sentToInvoicing = false, compared = false }: EffectiveOrderStatusInput): OrderNextAction[] {
  const invoiceIn = hasInvoice || invoiceState !== "NONE";
  // M65: the invoice of a received order is already in: it goes straight to comparison.
  if (RECEIVED_STAGE.has(String(status)) && invoiceIn && !compared) return [{ key: "COMPARE", label: "Compare with invoice" }];
  // M57: a received order goes to invoicing (warehouse form + SAP handover printed together). Picking is no longer offered.
  if (RECEIVED_STAGE.has(String(status))) return [{ key: "SEND_TO_INVOICING", label: "Send to invoicing" }];
  // M58: an order left in picking is finished by comparing it with its SAP invoice.
  if (status === "PICKING") return [{ key: "COMPARE", label: "Compare with invoice" }];
  if (status !== "READY_TO_INVOICE" || completed) return [];

  // A cancelled dispatch is not part of the order's delivery any more: ignoring it stops an order whose only live
  // dispatch was delivered from offering "Dispatch" again just because an earlier, cancelled attempt exists.
  const live = dispatchStatuses.filter((s) => s !== "CANCELLED");
  const departedNotDelivered = live.some((s) => s === "DEPARTED");
  const hasPlanned = live.some((s) => s === "PLANNED");
  const allDelivered = live.length > 0 && live.every((s) => s === "DELIVERED");
  const actions: OrderNextAction[] = [];

  // A delivered order is finished with: no invoicing/dispatch buttons, only "Mark as Done". (Orders delivered before
  // the invoice step existed have no invoice on file; completing them records it -- see lib/order-completion.ts.)
  if (allDelivered) {
    actions.push({ key: "MARK_DONE", label: "Mark as Done" });
    return actions;
  }
  if (sentToInvoicing) {
    if (departedNotDelivered) return [{ key: "RECORD_DELIVERY", label: "Record delivery" }];
    if (!compared) {
      if (!invoiceIn) return [{ key: "INVOICE", label: "Upload SAP invoice" }, { key: "REPRINT", label: "Send again" }];
      return [{ key: "COMPARE", label: "Compare with invoice" }];
    }
    return [
      { key: "DISPATCH", label: hasPlanned ? "Open dispatch" : "Plan on a trip" },
      ...(hasPlanned ? [] : [{ key: "DELIVER_NO_TRIP" as const, label: "Delivered without a trip" }]),
    ];
  }
  if (invoiceState === "NONE") actions.push({ key: "INVOICE", label: "Upload SAP invoice" });
  else if (invoiceState === "PARTIAL") actions.push({ key: "INVOICE", label: "Mark remaining as Invoiced" });

  if (departedNotDelivered) actions.push({ key: "RECORD_DELIVERY", label: "Record delivery" });
  else if (invoiceState !== "NONE") actions.push({ key: "DISPATCH", label: hasPlanned ? "Open dispatch" : "Dispatch" });
  // M58: an order picked before comparison existed is still waiting to be compared.
  if (invoiceState !== "NONE" && !compared && !departedNotDelivered) actions.push({ key: "COMPARE", label: "Compare with invoice" });
  return actions;
}

/**
 * Workflow/Navigation/Performance round, Part 3: "a consistent
 * lifecycle/progress indicator on relevant detail pages."
 *
 * Returns the ordered stage list for the one real order lifecycle this
 * codebase actually implements: Received -> Approval ->
 * Picking -> Ready for Invoice -> Invoiced -> Dispatched -> Delivered.
 * (Lost Sales is a branch off Picking, not a stage every order passes
 * through, so it is surfaced separately as a related record rather than
 * as a step here -- same reason Claims/Returns/Credit Notes are related
 * records on the invoice/delivered-order side, not lifecycle steps:
 * neither happens to every order, and both can recur.)
 *
 * This NEVER introduces a second stored status. Steps 0-3 read straight
 * off the real, already-stored `status` (the only thing CustomerOrder.
 * status can express, since it freezes at READY_TO_INVOICE -- see this
 * file's own module comment and prisma/schema.prisma's OrderStatus
 * comment). Steps 4-6 read the three independent signals that are the
 * only way to know what happened AFTER that freeze: whether an SAP
 * invoice has been matched, whether any dispatch has left (or
 * delivered), and whether that invoice's own delivery outcome has been
 * recorded -- exactly the same signals getEffectiveOrderStatus above and
 * lib/delivered-orders/queries.ts already use, never a new definition.
 *
 * Returns null for DRAFT/CANCELLED/REJECTED: these don't progress
 * through the lifecycle at all (DRAFT is never actually produced by
 * lib/orders.ts; CANCELLED/REJECTED are terminal exits), so a linear
 * stepper would misrepresent them -- the existing status badge already
 * communicates these clearly on its own.
 */
export type OrderLifecycleStepState = "done" | "current" | "upcoming";
export type OrderLifecycleStep = { key: string; label: string; state: OrderLifecycleStepState };

export type OrderLifecycleInput = {
  status: OrderStatusValue | string;
  dispatchStatuses: string[];
  hasMatchedInvoice: boolean;
  delivered: boolean;
  /** M57: invoice-first order -- the stepper shows the comparison instead of picking. */
  sentToInvoicing?: boolean;
  compared?: boolean;
};

const INVOICE_FIRST_STAGE_LABELS = ["Received", "Sent to invoicing", "Invoiced", "Compared", "Dispatched", "Delivered"] as const;

// Milestone 43: no "Approval" step. SalesFlow records no order approval (orders go from received straight to
// picking), so a step that was ticked "done" the moment picking started claimed something that never happened.
const LIFECYCLE_STAGE_LABELS = [
  "Received",
  "Picking",
  "Ready for Invoice",
  "Invoiced",
  "Dispatched",
  "Delivered",
] as const;

export function getOrderLifecycleSteps(input: OrderLifecycleInput): OrderLifecycleStep[] | null {
  const { status, dispatchStatuses, hasMatchedInvoice, delivered } = input;

  if (status === "DRAFT" || status === "CANCELLED" || status === "REJECTED") {
    return null;
  }

  const statusStageIndex: Record<string, number> = {
    RECEIVED: 0,
    // Deprecated status: the Pricing & Verification step no longer exists, so any
    // order still sitting in it simply shows as Received.
    PENDING_VERIFICATION: 0,
    // Not produced by any workflow today; an order carrying them has not reached picking, so it is still Received.
    READY_FOR_APPROVAL: 0,
    APPROVED: 0,
    PICKING: 1,
    READY_TO_INVOICE: 2,
  };

  let stageIndex = statusStageIndex[status] ?? 0;
  // M86: picking is only shown for an order that went through it (before M57). Every other order follows the invoice-first steps from the start.
  const picked = !input.sentToInvoicing && !input.compared && stageIndex > 0;
  if (!picked && !input.sentToInvoicing) stageIndex = input.compared ? 3 : hasMatchedInvoice ? 2 : 0;
  else if (input.sentToInvoicing) {
    // Received(0) -> Sent to invoicing(1) -> Invoiced(2) -> Compared(3); Dispatched/Delivered share the indexes below.
    stageIndex = input.compared ? 3 : hasMatchedInvoice ? 2 : 1;
  } else if (hasMatchedInvoice) stageIndex = Math.max(stageIndex, 3);
  if (dispatchStatuses.some((s) => s === "DEPARTED" || s === "DELIVERED")) stageIndex = Math.max(stageIndex, 4);
  // An order is Delivered once EITHER the matched invoice's delivery outcome
  // has been recorded (`delivered`) OR every non-cancelled dispatch has been
  // physically delivered. The second signal matters for the native flow: the
  // header badge (getEffectiveOrderStatus above) already says "Delivered" when
  // every dispatch is DELIVERED, so the stepper must agree with it -- before
  // this, a physically delivered order with no recorded invoice outcome showed
  // a "Delivered" badge beside a stepper whose last step was still pending.
  const allDispatchesDelivered = dispatchStatuses.length > 0 && dispatchStatuses.every((s) => s === "DELIVERED");
  if (delivered || allDispatchesDelivered) stageIndex = Math.max(stageIndex, 5);

  // Real-world fix ("7 Dispatched, 8 Delivered -- not ticking even when
  // marked Delivered"): every stage before `stageIndex` has always been
  // "done" (a tick), and `stageIndex` itself was always "current" (a
  // highlighted number, no tick) -- correct for every stage EXCEPT the
  // last one. "current" means "in progress, something still to reach" --
  // true for Dispatched while still mid-transit, but once `delivered` is
  // true there is nothing further to progress to: Delivered is a
  // completed, terminal fact, not a step still underway, so it must
  // render as "done" (ticked) exactly like every earlier stage, not as
  // the same "current" highlight a merely-in-progress stage gets.
  const labels: readonly string[] = picked ? LIFECYCLE_STAGE_LABELS : INVOICE_FIRST_STAGE_LABELS;
  const lastIndex = labels.length - 1;

  return labels.map((label, index) => ({
    key: label,
    label,
    state:
      index < stageIndex || (index === stageIndex && stageIndex === lastIndex)
        ? "done"
        : index === stageIndex
          ? "current"
          : "upcoming",
  }));
}

export const ORDER_SOURCES = ["EMAIL", "WHATSAPP", "MANUAL"] as const;
export type OrderSourceValue = (typeof ORDER_SOURCES)[number];

export const ORDER_SOURCE_LABELS: Record<OrderSourceValue, string> = {
  EMAIL: "Email",
  WHATSAPP: "WhatsApp",
  MANUAL: "Manual",
};

/** Safe lookup for a value that is typed/validated as OrderSourceValue server-side but arrives over the wire as a plain string. */
export function orderSourceLabel(source: string): string {
  // Milestone 54: portal orders are not a manual-entry source, so they are not in ORDER_SOURCES.
  if (source === "CUSTOMER_PORTAL") return "Customer portal";
  if (source === "SAP_INVOICE") return "Created from invoice";
  return (ORDER_SOURCE_LABELS as Record<string, string>)[source] ?? source;
}

export const VERIFICATION_STATUSES = ["NOT_STARTED", "IN_PROGRESS", "VERIFIED", "FLAGGED"] as const;
export type VerificationStatusValue = (typeof VERIFICATION_STATUSES)[number];

export const VERIFICATION_STATUS_LABELS: Record<VerificationStatusValue, string> = {
  NOT_STARTED: "Not Started",
  IN_PROGRESS: "In Progress",
  VERIFIED: "Verified",
  FLAGGED: "Flagged",
};

export const VERIFICATION_STATUS_STYLES: Record<VerificationStatusValue, string> = {
  NOT_STARTED: "bg-gray-100 text-gray-500",
  IN_PROGRESS: "bg-amber-50 text-amber-700",
  VERIFIED: "bg-green-50 text-green-700",
  FLAGGED: "bg-red-50 text-red-700",
};

export const DOCUMENT_TYPES = ["CUSTOMER_PO", "SUPPORTING_DOCUMENT", "OTHER"] as const;
export type DocumentTypeValue = (typeof DOCUMENT_TYPES)[number];

export const DOCUMENT_TYPE_LABELS: Record<DocumentTypeValue, string> = {
  CUSTOMER_PO: "Customer PO",
  SUPPORTING_DOCUMENT: "Supporting Document",
  OTHER: "Other",
};

/**
 * For orderDate/requestedDeliveryDate ONLY -- both are stored as UTC
 * midnight (see lib/dates.ts) and arrive here as that instant's full ISO
 * string (lib/order-queries.ts's `.toISOString()`). Milestone 0 fix
 * (round 5): formatting without an explicit `timeZone` uses the VIEWER'S
 * LOCAL timezone, which can roll UTC midnight back onto the previous
 * calendar day for anyone west of UTC (e.g. 2026-11-09T00:00:00.000Z
 * displays as "8 Nov" in a UTC-5 browser) -- the exact "a date never
 * shifts by timezone" bug asked to be fixed. `timeZone: "UTC"` pins the
 * display to the same calendar day that was actually stored, for every
 * viewer, regardless of where they are. Deliberately NOT applied to
 * formatOrderDateTime below: that one formats real timestamps
 * (receivedAt, createdAt, a document's upload time, ...), where showing
 * the viewer's own local time is correct, expected behaviour, not a bug.
 */
export function formatOrderDate(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function formatOrderDateTime(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Africa/Harare",
  });
}

/** "$" for USD (every USD amount carries the sign); any other currency keeps its code, e.g. "ZWG 1,200.00". */
export function moneyPrefix(currency: string | null | undefined): string {
  const code = (currency ?? "USD").trim().toUpperCase();
  return code === "USD" || code === "" ? "$" : `${code} `;
}

/** `total` is a nullable Decimal-as-string; null means "not priced yet" (see lib/orders.ts), never zero. */
export function formatOrderAmount(total: string | null, currency: string): string {
  if (total === null) return "Pending pricing";
  const value = Number(total);
  if (!Number.isFinite(value)) return "Pending pricing";
  return `${value < 0 ? "-" : ""}${moneyPrefix(currency)}${Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Real-world fix ("all places with Pending pricing must populate with
 * price... ie Amount column on Workspace / Sales Management / Orders
 * page"): the Orders list's Amount column specifically -- shows the
 * APPROVED total when there is one (unchanged), and otherwise falls back
 * to the order's own estimateOrderTotal (lib/order-queries.ts, summed
 * from each line's customerUnitPrice x requestedQuantity), clearly
 * marked `isEstimate` so the caller can style/label it differently from a
 * real approved amount -- never silently presented as the same thing.
 * Left as a sibling of formatOrderAmount, not a signature change to it,
 * since that function has several OTHER callers (subtotal/taxTotal,
 * quotations, unrelated reporting amounts) this fallback doesn't apply
 * to.
 */
export function formatOrderAmountWithEstimate(
  total: string | null,
  estimatedTotal: string | null,
  estimatedTotalIsPartial: boolean,
  currency: string
): { text: string; isEstimate: boolean; isPartialEstimate: boolean } {
  if (total !== null) {
    return { text: formatOrderAmount(total, currency), isEstimate: false, isPartialEstimate: false };
  }
  if (estimatedTotal === null) {
    return { text: "Pending pricing", isEstimate: false, isPartialEstimate: false };
  }
  const value = Number(estimatedTotal);
  if (!Number.isFinite(value)) {
    return { text: "Pending pricing", isEstimate: false, isPartialEstimate: false };
  }
  const formatted = `${value < 0 ? "-" : ""}${moneyPrefix(currency)}${Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
  return {
    text: estimatedTotalIsPartial ? `~${formatted}` : formatted,
    isEstimate: true,
    isPartialEstimate: estimatedTotalIsPartial,
  };
}

/**
 * Real-world fix ("Line Total column... should derive from unit price
 * used when creating order, not keep saying Pending"): the per-LINE
 * equivalent of formatOrderAmountWithEstimate above -- same "real value
 * first, clearly-marked estimate second, 'Pending' only when truly
 * nothing is known" shape, simplified since a single line has no
 * partial-estimate concept (it is either priced or it isn't).
 */
export function formatLineAmountWithEstimate(
  lineTotal: string | null,
  estimatedLineTotal: string | null,
  currency: string
): { text: string; isEstimate: boolean } {
  if (lineTotal !== null) {
    return { text: formatOrderAmount(lineTotal, currency), isEstimate: false };
  }
  if (estimatedLineTotal === null) {
    return { text: "Pending", isEstimate: false };
  }
  const value = Number(estimatedLineTotal);
  if (!Number.isFinite(value)) {
    return { text: "Pending", isEstimate: false };
  }
  const formatted = `${value < 0 ? "-" : ""}${moneyPrefix(currency)}${Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
  return { text: `~${formatted}`, isEstimate: true };
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const AVATAR_PALETTE = [
  "bg-orange-100 text-orange-700",
  "bg-blue-100 text-blue-700",
  "bg-purple-100 text-purple-700",
  "bg-teal-100 text-teal-700",
  "bg-green-100 text-green-700",
  "bg-yellow-100 text-yellow-700",
  "bg-pink-100 text-pink-700",
];

export function initialsFor(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function avatarColorFor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}
