
/**
 * Milestone 45 (redesign Stage 3) -- ONE navigation model for the sidebar. Pure data (icons are keys the sidebar maps
 * to components, as in lib/admin/nav.ts), so it is unit-tested and importable from server and client code.
 *
 * Grouped by the order lifecycle: Today -> Sell -> Fulfil -> Deliver -> Money -> Insights -> Admin. Every URL that
 * existed before still exists; only the grouping and labels changed. `roles` hides a link from roles whose page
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
  | "Truck"
  | "Undo2"
  | "Users"
  | "Warehouse";
export type NavItem = { name: string; href: string; icon: NavIconKey; roles?: readonly string[] };
export type NavSection = { title: string; items: NavItem[] };

const MANAGERS = ["SALES_MANAGER", "ADMINISTRATOR"] as const;

export const NAV_SECTIONS: NavSection[] = [
  {
    title: "Today",
    items: [
      { name: "Dashboard", href: "/", icon: "LayoutDashboard" },
      { name: "Director's brief", href: "/reports/director", icon: "Gauge", roles: MANAGERS },
      { name: "Approvals", href: "/approvals", icon: "ShieldCheck" },
    ],
  },
  {
    title: "Sell",
    items: [
      { name: "Orders", href: "/orders", icon: "ShoppingCart" },
      { name: "New order", href: "/orders/new", icon: "Plus" },
      { name: "PO intake", href: "/orders/intake", icon: "Inbox" },
      { name: "Message inbox", href: "/communications/inbox", icon: "MessageSquare" },
      { name: "Quotations", href: "/quotations", icon: "FileText" },
      { name: "Customers", href: "/customers", icon: "Users" },
    ],
  },
  {
    title: "Fulfil",
    items: [
      // M57: orders are sent to invoicing and compared with their SAP invoice; picking stays only for orders
      // that were already being picked before.
      { name: "Invoicing & comparison", href: "/invoicing", icon: "Scale" },
      { name: "Picking (earlier orders)", href: "/fulfilment", icon: "ClipboardList" },
      { name: "Stock in hand", href: "/stock", icon: "Warehouse" },
      { name: "Products", href: "/products", icon: "Package" },
      { name: "Catalogue health", href: "/catalogue/health", icon: "Activity" },
    ],
  },
  {
    title: "Deliver",
    items: [
      { name: "Ready to dispatch", href: "/dispatch-list", icon: "ListChecks" },
      { name: "Dispatch and delivery", href: "/deliveries", icon: "Truck" },
      { name: "Trips and trip cash", href: "/trips", icon: "Route" },
      { name: "Route planner", href: "/trips/planner", icon: "Navigation", roles: MANAGERS },
      { name: "Delivered orders", href: "/deliveries/history", icon: "PackageCheck" },
    ],
  },
  {
    title: "Money",
    items: [
      { name: "Invoice claims", href: "/invoice-claims", icon: "FileWarning" },
      { name: "Invoice reconciliation", href: "/invoice-reconciliation", icon: "Receipt" },
      { name: "Invoice ageing", href: "/invoice-reconciliation/ageing", icon: "Hourglass" },
      { name: "Returns and credits", href: "/returns-credits", icon: "Undo2" },
      { name: "Lost sales", href: "/lost-sales", icon: "TrendingDown" },
      { name: "Prices", href: "/prices", icon: "DollarSign" },
      { name: "Price lists", href: "/price-lists", icon: "BadgeDollarSign" },
    ],
  },
  {
    title: "Insights",
    items: [
      { name: "Reports", href: "/reports", icon: "BarChart3" },
      { name: "Profitability", href: "/reports/profitability", icon: "PieChart", roles: MANAGERS },
      { name: "Routes and costs", href: "/routes-costs", icon: "MapPinned", roles: MANAGERS },
      { name: "Sent messages", href: "/communications", icon: "Send" },
    ],
  },
  {
    title: "Admin",
    items: [
      { name: "Customer master import", href: "/customers/master-import", icon: "Building2", roles: MANAGERS },
      { name: "Item master import", href: "/item-master/import", icon: "Boxes" },
      { name: "Tax codes import", href: "/tax-codes/import", icon: "Percent" },
      { name: "SAP integration", href: "/integrations/sap", icon: "Plug", roles: MANAGERS },
      { name: "Administration", href: "/admin", icon: "ShieldCheck", roles: ["ADMINISTRATOR"] },
    ],
  },
];

/** A route is active for a nav item when it is the item's page or below it ("/" matches only itself). */
export function isActivePath(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** The nav item and section a page belongs to: the item with the longest href that the path falls under. */
export function navLocation(pathname: string): { section: NavSection; item: NavItem } | null {
  let best: { section: NavSection; item: NavItem } | null = null;
  for (const section of NAV_SECTIONS)
    for (const item of section.items)
      if (isActivePath(pathname, item.href) && (!best || item.href.length > best.item.href.length)) best = { section, item };
  return best;
}

/** Only the most specific item is highlighted (so /trips/planner lights "Route planner", not also "Trips"). */
export function activeHref(pathname: string): string | null {
  return navLocation(pathname)?.item.href ?? null;
}

export function visibleItems(section: NavSection, role: string | null): NavItem[] {
  return section.items.filter((i) => !i.roles || (role !== null && i.roles.includes(role)));
}

/**
 * Milestone 47 -- pricing is one place: these four pages share a tab bar, and only "Prices" and "Price lists" stay
 * in the sidebar. Every URL is unchanged; each page still checks its own permission on the server.
 */
export const PRICING_TABS = [
  { label: "Prices", href: "/prices" },
  { label: "Price lists", href: "/price-lists" },
  { label: "Customer pricing", href: "/price-lists/customers" },
  { label: "Import a price list", href: "/price-lists/import" },
] as const;
