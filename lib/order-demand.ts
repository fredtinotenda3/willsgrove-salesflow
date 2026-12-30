/**
 * Milestone 85 -- an order created from a SAP invoice says what was invoiced, not what the customer asked for: ordered
 * always equals invoiced. Every report of demand, supply or shortfall adds this to its order filter; dispatch, trips,
 * claims, invoiced revenue and contribution do not.
 */
export const REAL_DEMAND = { source: { not: "SAP_INVOICE" as const } };

/** A copied order that was undone or replaced is our correction, not a cancellation the customer should see. */
export const NOT_A_REMOVED_COPY = { NOT: { source: "SAP_INVOICE" as const, status: "CANCELLED" as const } };
