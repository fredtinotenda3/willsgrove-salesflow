/**
 * Milestone 97 -- six reports are left. The addresses of the pages they replaced open the report that answers the same
 * question now, so bookmarks, old messages and recorded actions keep working. next.config.ts reads this list; the query
 * of the old link (dates, customer) is carried along. Each report still checks the role itself.
 */
export type OldPage = { source: string; destination: string; has?: { type: "query"; key: string; value: string }[] };

const ACTIONS = "/reports/outlook?tab=actions";
export const OLD_PAGES: OldPage[] = [
  { source: "/reports/pipeline", destination: "/insights" },
  { source: "/reports/sales-performance", destination: "/insights?tab=salespeople" },
  { source: "/reports/customer-intelligence", destination: "/insights?tab=customers" },
  { source: "/reports/product-intelligence", destination: "/insights?tab=products" },
  { source: "/reports/invoiced-revenue", destination: "/insights?tab=invoices" },
  { source: "/reports/financial-exposure", destination: "/lost-sales?tab=claims" },
  { source: "/invoice-claims/dashboard", destination: "/lost-sales?tab=claims" },
  { source: "/reports/decision-intelligence/:path*", destination: ACTIONS },
  { source: "/reports/management", destination: ACTIONS },
  { source: "/reports/management/actions", destination: ACTIONS },
  { source: "/reports/management/pack", has: [{ type: "query", key: "kind", value: "month" }], destination: "/reports/director/month" },
  { source: "/reports/management/pack", destination: "/reports/director" },
  { source: "/reports/management/operational-summary", destination: "/reports/director/month" },
  { source: "/reports/management/outstanding-orders", destination: "/reports/director/waiting" },
  { source: "/reports/management/awaiting-fulfilment", destination: "/reports/director/waiting" },
  { source: "/reports/management/delivery-exceptions", destination: "/reports/fulfilment?tab=deliveries&show=back" },
  { source: "/reports/management/quotations-performance", destination: "/quotations" },
  { source: "/reports/management/picking-shortages", destination: "/lost-sales?tab=lost" },
  { source: "/reports/management/lost-sales", destination: "/lost-sales" },
  { source: "/reports/management/invoice-claims-exposure", destination: "/lost-sales?tab=claims" },
  { source: "/reports/management/communication-failures", destination: "/communications?status=FAILED" },
  { source: "/admin/reports", destination: "/reports" },
];
