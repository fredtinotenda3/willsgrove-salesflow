/**
 * Milestone 46 (redesign Stage 3, part 2) -- breadcrumb trails. Pages name their trail as plain parts
 * (["Deliver", "Trips", "Plan trip"]); the first part is the sidebar section (not a page, so never a link), the last
 * is the page itself, and every part between links to its list page when one exists. Pure, client-safe, unit-tested.
 */
export type TrailCrumb = { label: string; href?: string };

/** Intermediate crumbs that are real list pages. A label missing here simply renders as text. */
export const CRUMB_LINKS: Record<string, string> = {
  Dashboard: "/",
  Approvals: "/approvals",
  Orders: "/orders",
  Quotations: "/quotations",
  "PO intake": "/orders/intake",
  "Message inbox": "/communications/inbox",
  Customers: "/customers",
  Products: "/products",
  Picking: "/fulfilment",
  "Waiting for comparison": "/invoicing",
  "Dispatch and delivery": "/deliveries",
  Trips: "/trips",
  "Order vs invoice": "/insights",
  "Invoice claims": "/invoice-claims",
  "Invoice reconciliation": "/invoice-reconciliation",
  "Uploaded SAP invoices": "/invoice-reconciliation/uploads",
  "Ordered vs invoiced": "/invoice-reconciliation/differences",
  "Invoice ageing": "/invoice-reconciliation/ageing",
  "Returns and credits": "/returns-credits",
  "Lost sales": "/lost-sales",
  "Price lists": "/price-lists",
  Reports: "/reports",
  "Customer Intelligence": "/reports/customer-intelligence",
  "Product Intelligence": "/reports/product-intelligence",
  "SAP invoice deliveries": "/delivered-orders",
  "Management Reports": "/reports/management",
  "Decision Intelligence": "/reports/decision-intelligence",
  "SAP integration": "/integrations/sap",
};

export const SECTIONS = new Set(["Today", "Sell", "Fulfil", "Deliver", "Money", "Insights", "Admin"]);

export function trailCrumbs(parts: string[]): TrailCrumb[] {
  const clean = parts.map((p) => p.trim()).filter(Boolean);
  return clean.map((label, i) => {
    const last = i === clean.length - 1;
    const section = i === 0 && SECTIONS.has(label);
    const href = !last && !section ? CRUMB_LINKS[label] : undefined;
    return href ? { label, href } : { label };
  });
}

/** "Money / Invoice claims / New" -> parts. */
export function splitTrail(trail: string): string[] {
  return trail.split(" / ");
}
