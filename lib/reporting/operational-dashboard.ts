import "server-only";
import { OPEN_CLAIM_STATUSES, OPEN_CLAIMS_HREF } from "@/lib/metrics/definitions";
import { countAwaitingComparison } from "@/lib/invoice-first/compare";
import { prisma } from "@/lib/prisma";
import { getQuotationDashboardCounts } from "@/lib/quotations/queries";
import { getApprovalDashboard } from "@/lib/approvals/queries";
import type { ReportFilters, DrillDownLink } from "@/lib/reporting/types";

/**
 * Milestone 11 (Operational BI), spec section 3: "the current state of
 * the business" -- deliberately a RIGHT-NOW snapshot, not date-range
 * filtered (the date-range-filtered, over-time view is
 * lib/reporting/sales-pipeline.ts). Composes the already-existing
 * per-module dashboard functions directly (spec section 2: reuse, don't
 * re-derive) and adds exactly two new pieces this schema didn't have an
 * aggregate for yet: the corrected fulfilment-stage order counts (now
 * that real M10 DispatchRecord/DeliveryRecord data exists -- see this
 * file's own comment on `awaitingFulfilment`/`dispatched`/`delivered`
 * below, which replace app/page.tsx's old APPROVED-and-not-yet-handed-
 * to-SAP / invoicedAt-is-set proxies), and the curated action-queue list
 * itself.
 *
 * Spec section 3: "Do not display every metric merely because it is
 * available. Prioritise what management needs to act on." --
 * `actionQueues` is that curated, prioritized list (each a real count
 * with a drill-down link into an EXISTING filtered list page, never a
 * number invented for this dashboard); `snapshot` is the smaller set of
 * broader headline totals for context around it, not an attempt to
 * surface literally every number section 3 mentions.
 *
 * Real Business Data Onboarding round (spec PART A): the "Lost sales
 * awaiting decision" action-queue item and its lostSalesPendingDecision
 * snapshot field are removed outright -- there is no longer a decision
 * step for a shortage to await (every shortage is automatically
 * cancelled and confirmed lost the moment it's recorded; see
 * lib/lost-sales/create-unfulfilled-demand.ts). A permanently-zero queue
 * item would misrepresent the business as having a backlog it no longer
 * can have, so it is deleted rather than left in place showing zero.
 */

export type ActionQueueSeverity = "info" | "attention" | "urgent";

export type ActionQueueItem = {
  label: string;
  count: number;
  severity: ActionQueueSeverity;
  drillDown: DrillDownLink;
};

export type OperationalDashboard = {
  /** ISO timestamp this snapshot was computed at -- this is a live "right now" view, not a cached report. */
  asOf: string;
  actionQueues: ActionQueueItem[];
  snapshot: {
    quotationsAwaitingPreparation: number;
    quotationsIssuedAwaitingResponse: number;
    ordersReceived: number;
    ordersAwaitingApproval: number;
    ordersApproved: number;
    ordersAwaitingComparison: number;
    /** Since the start, not waiting now: every order that ever left, and every order ever delivered. */
    ordersDispatched: number;
    ordersDelivered: number;
    openInvoiceClaims: number;
    outboundMessagesFailedBacklog: number;
    intakeAwaitingReview: number;
  };
};

export async function getOperationalDashboard(viewerId: string, viewerRole: string, filters: ReportFilters): Promise<OperationalDashboard> {
  const demoWhere = filters.includeDemo ? {} : { isDemo: false };

  const [
    quotationCounts,
    approvalDashboard,
    ordersReceived,
    ordersAwaitingApproval,
    ordersApproved,
    // M58: comparison replaced picking, so the live backlog is orders not yet compared with their SAP invoice.
    ordersAwaitingComparison,
    ordersDispatched,
    ordersDelivered,
    openInvoiceClaims,
    outboundMessagesFailedBacklog,
    intakeAwaitingReview,
  ] = await Promise.all([
    getQuotationDashboardCounts(),
    getApprovalDashboard(viewerId, viewerRole, { includeDemo: filters.includeDemo }),
    prisma.customerOrder.count({ where: { ...demoWhere, status: "RECEIVED" } }),
    prisma.customerOrder.count({ where: { ...demoWhere, status: "READY_FOR_APPROVAL" } }),
    prisma.customerOrder.count({ where: { ...demoWhere, status: "APPROVED" } }),
    countAwaitingComparison(filters.includeDemo),
    prisma.customerOrder.count({ where: { ...demoWhere, dispatchRecords: { some: { status: { in: ["DEPARTED", "DELIVERED"] } } } } }),
    prisma.customerOrder.count({ where: { ...demoWhere, dispatchRecords: { some: { deliveryRecord: { isNot: null } } } } }),
    prisma.invoiceClaim.count({ where: { ...demoWhere, status: { in: [...OPEN_CLAIM_STATUSES] } } }),
    prisma.outboundMessage.count({ where: { ...demoWhere, status: "FAILED" } }),
    prisma.messageIntake.count({ where: { ...demoWhere, status: "RECEIVED" } }),
  ]);

  const quotationsAwaitingPreparation = quotationCounts.draft;
  const quotationsIssuedAwaitingResponse = quotationCounts.issuedAwaitingResponse;

  const actionQueues: ActionQueueItem[] = [
    {
      label: "Quotations awaiting preparation",
      count: quotationsAwaitingPreparation,
      severity: quotationsAwaitingPreparation > 0 ? "attention" : "info",
      drillDown: { label: "View draft quotations", href: "/quotations?status=DRAFT" },
    },
    {
      label: "Orders awaiting approval",
      count: ordersAwaitingApproval,
      severity: ordersAwaitingApproval > 0 ? "attention" : "info",
      drillDown: { label: "View orders awaiting approval", href: "/orders?status=READY_FOR_APPROVAL" },
    },
    {
      label: "Message intake awaiting review",
      count: intakeAwaitingReview,
      severity: intakeAwaitingReview > 5 ? "urgent" : intakeAwaitingReview > 0 ? "attention" : "info",
      drillDown: { label: "Review inbox", href: "/communications/inbox" },
    },
    {
      label: "Orders waiting for comparison",
      count: ordersAwaitingComparison,
      severity: ordersAwaitingComparison > 0 ? "attention" : "info",
      drillDown: { label: "Compare orders with their invoices", href: "/invoicing" },
    },
    {
      label: "Open invoice claims",
      count: openInvoiceClaims,
      severity: openInvoiceClaims > 0 ? "attention" : "info",
      drillDown: { label: "View open claims", href: OPEN_CLAIMS_HREF },
    },
    {
      label: "Failed outbound messages",
      count: outboundMessagesFailedBacklog,
      severity: outboundMessagesFailedBacklog > 0 ? "urgent" : "info",
      drillDown: { label: "View outbound message log", href: "/communications?status=FAILED" },
    },
    {
      label: "Approvals pending my decision",
      count: approvalDashboard.pendingMyDecisionCount,
      severity: approvalDashboard.pendingMyDecisionCount > 0 ? "attention" : "info",
      drillDown: { label: "View my pending approvals", href: "/approvals" },
    },
  ];

  return {
    asOf: new Date().toISOString(),
    actionQueues,
    snapshot: {
      quotationsAwaitingPreparation,
      quotationsIssuedAwaitingResponse,
      ordersReceived,
      ordersAwaitingApproval,
      ordersApproved,
      ordersAwaitingComparison,
      ordersDispatched,
      ordersDelivered,
      openInvoiceClaims,
      outboundMessagesFailedBacklog,
      intakeAwaitingReview,
    },
  };
}
