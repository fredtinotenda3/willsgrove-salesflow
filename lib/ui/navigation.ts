
/**
 * Milestone 45 (redesign Stage 3) -- ONE navigation model for the sidebar. Pure data (icons are keys the sidebar maps
 * to components, as in lib/admin/nav.ts), so it is unit-tested and importable from server and client code.
 *
 * Grouped by the order lifecycle. Every URL that existed before still exists; only the grouping and labels changed. `roles` hides a link from roles whose page
 * refuses them anyway -- link visibility only; every page and API still checks the role on the server.
 *
 * Notes kept from the previous sidebar:
 * - "Delivered orders" is /deliveries/history (orders whose own dispatches reached DELIVERED). /delivered-orders is
 *   the SAP-invoice view, reached from Invoice reconciliation; it is empty unless SAP invoices are imported.
 * - New order is a plain <a> in the sidebar (a full navigation), so the form never reopens on a previous order's
 *   success screen (Next's client router cache).
 */
export type NavIconKey =
  | "Activity"
  | "BadgeDollarSign"
  | "BarChart3"
  | "Boxes"
  | "Building2"
  | "ClipboardList"
  | "DollarSign"
  | "FileText"
  | "FileWarning"
  | "Gauge"
  | "Hourglass"
  | "Inbox"
  | "LayoutDashboard"
  | "ListChecks"
  | "MapPinned"
  | "MessageSquare"
  | "Navigation"
  | "Package"
  | "PackageCheck"
  | "Percent"
  | "PieChart"
  | "Plug"
  | "Plus"
  | "Receipt"
  | "Route"
  | "Scale"
  | "Send"
  | "ShieldCheck"
  | "ShoppingCart"
  | "TrendingDown"
  | "TrendingUp"
  | "Truck"
  | "Undo2"
  | "Users"
  | "Warehouse";
export type NavItem = { name: string; href: string; icon: NavIconKey; roles?: readonly string[] };
export type NavSection = { title: string; items: NavItem[] };

const MANAGERS = ["SALES_MANAGER", "ADMINISTRATOR"] as const;

/**
 * Milestone 67: the menu follows an order from start to finish, one link per job. A page that repeats another, or is
 * opened only now and then, is not on it: those are listed on /more (OTHER_PAGES), so none is lost.
 */
export const NAV_SECTIONS: NavSection[] = [
  {
    title: "Overview",
    items: [
      { name: "Dashboard", href: "/", icon: "LayoutDashboard" },
      { name: "Director's page", href: "/reports/director", icon: "Gauge", roles: MANAGERS },
    ],
  },
  {
    title: "1. Receive",
    items: [
      { name: "New order", href: "/orders/new", icon: "Plus" },
      { name: "PO intake", href: "/orders/intake", icon: "Inbox" },
      { name: "Message inbox", href: "/communications/inbox", icon: "MessageSquare" },
      { name: "Quotations", href: "/quotations", icon: "FileText" },
      { name: "Orders", href: "/orders", icon: "ShoppingCart" },
    ],
  },
  {
    title: "2. Invoice and compare",
    items: [
      { name: "Upload SAP invoices", href: "/invoice-reconciliation/uploads", icon: "Receipt" },
      { name: "To compare", href: "/invoicing", icon: "Scale" },
    ],
  },
  {
    title: "3. Deliver",
    items: [
      { name: "Ready to dispatch", href: "/dispatch-list", icon: "ListChecks" },
      { name: "Trips and trip cash", href: "/trips", icon: "Route" },
      { name: "Out for delivery", href: "/deliveries", icon: "Truck" },
      { name: "Delivered orders", href: "/deliveries/history", icon: "PackageCheck" },
    ],
  },
  {
    title: "4. After delivery",
    items: [
      { name: "Invoice claims", href: "/invoice-claims", icon: "FileWarning" },
      { name: "Returns and credits", href: "/returns-credits", icon: "Undo2" },
    ],
  },
  {
    title: "Results", // M97: the six reports, with the Director's page on top. No other page repeats them.
    items: [
      { name: "Order against invoice", href: "/insights", icon: "PieChart" },
      { name: "Profitability", href: "/reports/profitability", icon: "DollarSign", roles: MANAGERS },
      { name: "Lost sales and claims", href: "/lost-sales", icon: "TrendingDown" },
      { name: "Trips and delivery", href: "/reports/fulfilment", icon: "MapPinned" },
      { name: "Forecast and advice", href: "/reports/outlook", icon: "TrendingUp", roles: MANAGERS },
    ],
  },
  {
    title: "Set up",
    items: [
      { name: "Customers", href: "/customers", icon: "Users" },
      { name: "Products", href: "/products", icon: "Package" },
      { name: "Prices", href: "/prices", icon: "DollarSign" },
      { name: "Administration", href: "/admin", icon: "ShieldCheck", roles: ["ADMINISTRATOR"] },
      { name: "Other pages", href: "/more", icon: "Boxes" },
    ],
  },
];

/** Pages taken off the menu in Milestone 67, with what each is for. Links in the app still open them. */
export const OTHER_PAGES: { title: string; items: (NavItem & { note: string })[] }[] = [
  {
    title: "Orders and delivery",
    items: [
      { name: "Approvals", href: "/approvals", icon: "ShieldCheck", note: "Requests waiting for a manager" },
      { name: "Route planner", href: "/trips/planner", icon: "Navigation", roles: MANAGERS, note: "Suggests how to group orders into trips" },
      { name: "Sent messages", href: "/communications", icon: "Send", note: "Messages sent to customers" },
      { name: "Message health", href: "/reports/communications", icon: "Activity", note: "Messages received and sent, and those that failed" },
    ],
  },
  {
    title: "Invoices and costs",
    items: [
      { name: "Invoice reconciliation", href: "/invoice-reconciliation", icon: "Receipt", note: "Every SAP invoice and what it is matched to" },
      { name: "Invoice ageing", href: "/invoice-reconciliation/ageing", icon: "Hourglass", note: "Orders waiting too long for an invoice" },
      { name: "Routes and costs", href: "/routes-costs", icon: "MapPinned", roles: MANAGERS, note: "Distances and standard trip costs" },
    ],
  },
  {
    title: "Products and prices",
    items: [
      { name: "Price lists", href: "/price-lists", icon: "BadgeDollarSign", note: "Lists and the customers on them" },
      { name: "Stock in hand", href: "/stock", icon: "Warehouse", note: "Stock levels, where they are recorded" },
      { name: "Catalogue health", href: "/catalogue/health", icon: "Activity", note: "Duplicate or incomplete products" },
      { name: "Item master import", href: "/item-master/import", icon: "Boxes", roles: MANAGERS, note: "Load item details from SAP" },
      { name: "Tax codes import", href: "/tax-codes/import", icon: "Percent", roles: MANAGERS, note: "Load VAT codes from SAP" },
      { name: "Customer master import", href: "/customers/master-import", icon: "Building2", roles: MANAGERS, note: "Load customers from SAP" },
      { name: "SAP integration", href: "/integrations/sap", icon: "Plug", roles: MANAGERS, note: "Connection settings" },
    ],
  },
];

/** A route is active for a nav item when it is the item's page or below it ("/" matches only itself). */
export function isActivePath(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** The nav item and section a page belongs to: the item with the longest href that the path falls under. */
const OTHER_SECTION: NavSection = { title: "Other pages", items: OTHER_PAGES.flatMap((g) => g.items) };

export function navLocation(pathname: string): { section: NavSection; item: NavItem } | null {
  let best: { section: NavSection; item: NavItem } | null = null;
  for (const section of [...NAV_SECTIONS, OTHER_SECTION])
    for (const item of section.items)
      if (isActivePath(pathname, item.href) && (!best || item.href.length > best.item.href.length)) best = { section, item };
  return best;
}

/** Only the most specific item is highlighted (so /deliveries/history does not also light "Out for delivery"); a page off the menu lights "Other pages". */
export function activeHref(pathname: string): string | null {
  const at = navLocation(pathname);
  return at === null ? null : at.section === OTHER_SECTION ? "/more" : at.item.href;
}

export function visibleItems<T extends NavItem>(section: { items: T[] }, role: string | null): T[] {
  return section.items.filter((i) => !i.roles || (role !== null && i.roles.includes(role)));
}

/**
 * Milestone 47 -- pricing is one place: these four pages share a tab bar, and only "Prices" stays
 * in the sidebar. Every URL is unchanged; each page still checks its own permission on the server.
 */
export const PRICING_TABS = [
  { label: "Prices", href: "/prices" },
  { label: "Price lists", href: "/price-lists" },
  { label: "Customer pricing", href: "/price-lists/customers" },
  { label: "Import a price list", href: "/price-lists/import" },
] as const;
