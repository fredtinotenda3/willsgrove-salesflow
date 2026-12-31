/**
 * Milestone 91 -- one definition per figure. Pages, exports and (later) the Power BI views take the words and the rules
 * from here, so a figure means the same thing wherever it is shown. docs/reports/KPI-DEFINITIONS.md is the readable copy.
 */

/** A claim is open until it is resolved, rejected or closed. Approved and partly resolved claims still need work. */
export const OPEN_CLAIM_STATUSES = ["OPEN", "UNDER_INVESTIGATION", "AWAITING_CUSTOMER", "AWAITING_INTERNAL_ACTION", "APPROVED", "PARTIALLY_RESOLVED"] as const;
/** The claims list filter that shows exactly the claims counted as open. */
export const OPEN_CLAIMS_FILTER = "UNRESOLVED";
export const OPEN_CLAIMS_HREF = `/invoice-claims?status=${OPEN_CLAIMS_FILTER}`;

export const openClaimCount = (counts: Readonly<Record<string, number | undefined>>) => OPEN_CLAIM_STATUSES.reduce((sum, status) => sum + (counts[status] ?? 0), 0);

export const DEFINITIONS = {
  ordersReceived: "Customer orders we accepted, by the date on the order. Orders copied from an invoice are not counted. An order is not revenue.",
  supplied: "Of what customers asked for on orders already compared with their invoice, the share by value that was supplied.",
  lostSales: "Ordered but not supplied, at the order price, by the date on the order. Only orders already compared with their invoice. An estimate; claims and returned goods are separate.",
  openClaims: "Claims not yet resolved, rejected or closed. Approved and partly resolved claims are still open.",
  thrownAway: "Rejected goods recorded as thrown away, at purchase cost, by delivery date. Goods resold or put back in stock are not a loss.",
  contribution: "Accepted sales less purchase cost, less goods thrown away, less trip cost. It is not full profit: rent, salaries and other overheads are not in it.",
  coverage: "The share of sales value whose purchase cost is known.",
} as const;
