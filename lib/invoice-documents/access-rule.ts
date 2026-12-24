/** Milestone 50 -- the pure rule behind lib/invoice-documents/access.ts (client-safe, unit-tested). */
export function mayVerifyInvoicesRule(u: { role: string; status: string; canReconcileInvoices: boolean }): boolean {
  if (u.status !== "ACTIVE") return false;
  return u.role === "SALES_MANAGER" || u.role === "ADMINISTRATOR" || u.canReconcileInvoices;
}
