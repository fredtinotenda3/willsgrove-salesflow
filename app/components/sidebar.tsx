"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Activity,
  BadgeDollarSign,
  BarChart3,
  BellRing,
  Boxes,
  Building2,
  ClipboardList,
  DollarSign,
  FileText,
  FileWarning,
  Gauge,
  Inbox,
  LayoutDashboard,
  ListChecks,
  MapPinned,
  MessageSquare,
  Navigation,
  Package,
  PackageCheck,
  Percent,
  PieChart,
  Plug,
  Plus,
  Receipt,
  Hourglass,
  Route,
  Scale,
  Send,
  ShieldCheck,
  ShoppingCart,
  TrendingDown,
  TrendingUp,
  Truck,
  Undo2,
  Users,
  Warehouse,
  ChevronDown,
  Leaf,
  KeyRound,
  LogOut,
  Menu,
  X,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import NotificationBell from "./notification-bell";
import { NAV_SECTIONS, type NavIconKey, activeHref, visibleItems as visibleNavItems } from "@/lib/ui/navigation";
import { SidebarSearch } from "./sidebar-search";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SIDEBAR_PREFERENCE_EVENT, readSidebarCollapsed, writeSidebarCollapsed } from "@/lib/ui/sidebar-preference";

// Collapse preference lives in localStorage (per browser) and is read through
// useSyncExternalStore, so server render and first client render agree
// (expanded) and the stored value applies right after hydration without a
// setState-in-effect. The layout itself is driven by an attribute on <html>
// (see the sidebar block in app/globals.css) so the ~50 pages that hard-code
// their own `md:pl-[260px]` content offset follow the sidebar without edits.
function subscribeSidebarPreference(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(SIDEBAR_PREFERENCE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(SIDEBAR_PREFERENCE_EVENT, onChange);
  };
}
const getSidebarCollapsedSnapshot = () => readSidebarCollapsed(window.localStorage);
const getSidebarCollapsedServerSnapshot = () => false;

/**
 * The sidebar renders the shared navigation model (lib/ui/navigation.ts, Milestone 45): sections by lifecycle,
 * role-hidden links, the most specific item highlighted. See that file for the grouping and its notes.
 */
const navigation = NAV_SECTIONS;
const NAV_ICONS: Record<NavIconKey, LucideIcon> = { Activity, BadgeDollarSign, BarChart3, Boxes, Building2, ClipboardList, DollarSign, FileText, FileWarning, Gauge, Hourglass, Inbox, LayoutDashboard, ListChecks, MapPinned, MessageSquare, Navigation, Package, PackageCheck, Percent, PieChart, Plug, Plus, Receipt, Route, Scale, Send, ShieldCheck, ShoppingCart, TrendingDown, TrendingUp, Truck, Undo2, Users, Warehouse };

const ROLE_LABELS: Record<string, string> = {
  SALESPERSON: "Salesperson",
  SALES_MANAGER: "Sales Manager",
  ADMINISTRATOR: "Administrator",
};

type SessionUser = {
  id: string;
  name: string;
  email: string;
  role: string;
};

function initialsFor(name: string): string {
  return name
    .split(" ")
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

export default function Sidebar() {
  const pathname = usePathname();
  const currentHref = activeHref(pathname);
  const router = useRouter();

  const [user, setUser] = useState<SessionUser | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  // Part 4: mobile behavior. `mobileNavOpen` is the off-canvas drawer's
  // open/closed state (<md viewports only -- at md and above the aside
  // is always visible via the "md:translate-x-0" class below, regardless
  // of this state). `isDesktop` mirrors the same "md" breakpoint in JS
  // (not just CSS) so the drawer can be made properly inert -- not just
  // visually hidden -- for keyboard/screen-reader users on narrow
  // viewports when it's closed; without this, a closed drawer would
  // still be in the tab order, a real accessibility gap, not merely a
  // cosmetic one.
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [isDesktop, setIsDesktop] = useState(false);

  useEffect(() => {
    const mediaQuery = window.matchMedia("(min-width: 768px)");
    const updateIsDesktop = () => setIsDesktop(mediaQuery.matches);
    updateIsDesktop();
    mediaQuery.addEventListener("change", updateIsDesktop);
    return () => mediaQuery.removeEventListener("change", updateIsDesktop);
  }, []);

  // Close the mobile drawer on every navigation -- without this, following
  // a link would leave the drawer open (and, on narrow viewports, covering
  // the whole page) on the destination route. Adjusted during render
  // (React's documented pattern for resetting state when a value changes)
  // rather than in an effect, which would call setState synchronously on
  // mount/update and trigger an extra render pass for no benefit here.
  const [lastPathname, setLastPathname] = useState(pathname);
  if (pathname !== lastPathname) {
    setLastPathname(pathname);
    setMobileNavOpen(false);
  }

  useEffect(() => {
    let cancelled = false;

    fetch("/api/auth/session", { cache: "no-store" })
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled && data.user) {
          setUser(data.user);
        }
      })
      .catch(() => {
        // Sidebar renders fine without a resolved user (e.g. briefly during
        // a redirect); the real enforcement is server-side per route, not
        // this display.
      });

    return () => {
      cancelled = true;
    };
  }, [pathname]);

  // M58: how many portal orders wait to be accepted; checked on arrival and every minute.
  const [portalWaiting, setPortalWaiting] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const check = () =>
      fetch("/api/orders/summary", { cache: "no-store" })
        .then((r) => r.json())
        .then((data) => {
          if (!cancelled && typeof data.counts?.awaitingAcceptance === "number") setPortalWaiting(data.counts.awaitingAcceptance);
        })
        .catch(() => {});
    check();
    const interval = setInterval(check, 60_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [pathname]);

  const drawerVisible = isDesktop || mobileNavOpen;

  // The whole menu is one scroll column: bring the current page's link into view on arrival (it may sit low down).
  // "nearest" leaves the scroll alone when the link is already visible.
  useEffect(() => {
    const active = scrollRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    active?.scrollIntoView({ block: "nearest" });
  }, [currentHref, user]);

  const collapsed = useSyncExternalStore(subscribeSidebarPreference, getSidebarCollapsedSnapshot, getSidebarCollapsedServerSnapshot);
  // Collapsed only ever applies at md and above (the mobile drawer always shows labels).
  const showCollapsed = collapsed && isDesktop;

  useEffect(() => {
    document.documentElement.dataset.sidebar = collapsed ? "collapsed" : "expanded";
  }, [collapsed]);

  function toggleCollapsed() {
    let storage: Storage | null = null;
    try {
      storage = window.localStorage;
    } catch {
      storage = null;
    }
    writeSidebarCollapsed(storage, !collapsed);
    window.dispatchEvent(new Event(SIDEBAR_PREFERENCE_EVENT));
  }

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      router.replace("/login");
      router.refresh();
    }
  }

  return (
    <>

      {/* Part 4: mobile nav toggle. A floating, always-reachable button
          rather than a second fixed header bar -- a header bar would need
          every page's own top padding adjusted too (the same inconsistency
          already fixed for the sidebar's left offset above), while a
          floating button needs no changes outside this component. Hidden
          at md and above, where the sidebar itself is always visible. */}
      <button
        type="button"
        onClick={() => setMobileNavOpen((open) => !open)}
        aria-label={mobileNavOpen ? "Close navigation menu" : "Open navigation menu"}
        aria-expanded={mobileNavOpen}
        aria-controls="app-sidebar"
        className="fixed left-4 top-4 z-50 flex h-11 w-11 items-center justify-center rounded-xl bg-[#10271F] text-white shadow-lg ring-1 ring-white/10 transition hover:bg-[#15362A] md:hidden"
      >
        {mobileNavOpen ? <X size={20} /> : <Menu size={20} />}
      </button>

      {/* Backdrop, mobile only, closes the drawer on outside click. */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 md:hidden"
          onClick={() => setMobileNavOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside
        id="app-sidebar"
        aria-hidden={!drawerVisible}
        inert={!drawerVisible}
        className={`fixed left-0 top-0 z-40 flex h-screen w-65 flex-col border-r border-white/10 bg-[#10271F] text-white transition-transform duration-200 md:translate-x-0 ${
          mobileNavOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >

      {/* Brand: the only pinned part, kept short so the menu gets the height. */}
      <div className="sf-collapse-center flex h-16 shrink-0 items-center gap-3 border-b border-white/10 px-5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#D7F36B] text-[#10271F]">
          <Leaf size={21} strokeWidth={2.5} aria-hidden />
        </div>
        <div className="sf-label min-w-0">
          <p className="text-[15px] font-bold leading-tight tracking-tight">Willsgrove</p>
          <p className="text-[10px] font-medium tracking-[0.13em] text-white/50">SALESFLOW</p>
        </div>
        {/* M58: the bell sits in the pinned row, where it is always on screen. */}
        {!showCollapsed && (
          <div className="ml-auto">
            <NotificationBell placement="down" />
          </div>
        )}
      </div>

      {/* M57: ONE scrollable column -- search, every section and the account controls scroll together, so the menu
          is never squeezed into a small inner box between a tall header and a tall footer. The decorative
          "Sales Department / Harare Branch" button (it did nothing) is gone. */}
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-color:rgba(255,255,255,0.2)_transparent] [scrollbar-width:thin]"
      >
        {!showCollapsed && (
          <div className="px-4 pt-4">
            <SidebarSearch />
          </div>
        )}

        {portalWaiting > 0 && (
          <div className="px-3 pt-3">
            {/* A full navigation, so the Orders page reads the view from the address even when it is already open. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- deliberate, see above */}
            <a
              href="/orders?view=AWAITING_ACCEPTANCE"
              aria-label={`${portalWaiting} portal orders awaiting acceptance`}
              className="sf-collapse-center flex items-center gap-2 rounded-lg bg-orange-500 px-3 py-2.5 text-[13px] font-bold text-[#10271F] hover:bg-orange-400"
            >
              <BellRing size={17} className="shrink-0" aria-hidden />
              <span className="sf-label flex-1">Portal orders to accept</span>
              <span className="rounded-full bg-[#10271F] px-2 text-[11px] text-white">{portalWaiting}</span>
            </a>
          </div>
        )}

        <nav aria-label="Main" className="space-y-5 px-3 py-4">
        {navigation.map((section) => {
          // An item with a `roles` allowlist (see this file's module
          // comment) is hidden from anyone not in it -- and, while the
          // session is still loading (user === null), hidden by default
          // rather than shown-then-possibly-retracted, consistent with
          // least-privilege: a restricted link should never flash into
          // view before the role that would hide it is actually known.
          const visibleItems = visibleNavItems(section, user?.role ?? null);
          if (visibleItems.length === 0) return null;

          return (
          <div key={section.title}>

            <p className="sf-label mb-1.5 px-3 text-[10px] font-bold uppercase tracking-[0.14em] text-white/45">
              {section.title}
            </p>

            <div className="space-y-0.5">

              {visibleItems.map((item) => {
                const Icon = NAV_ICONS[item.icon];
                const active = currentHref === item.href;
                const linkClassName = `sf-collapse-center group flex items-center justify-between rounded-lg px-3 py-2 text-[13px] font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D7F36B] ${
                  active
                    ? "bg-[#D7F36B] text-[#10271F] shadow-sm"
                    : "text-white/65 hover:bg-white/[0.07] hover:text-white"
                }`;
                const linkContent = (
                  <span className="flex items-center gap-3">
                    <Icon size={17} strokeWidth={1.9} className="shrink-0" />
                    <span className="sf-label">{item.name}</span>
                  </span>
                );
                // A collapsed link has no visible text, so it keeps its
                // accessible name via aria-label and gets a tooltip on
                // hover AND keyboard focus (Radix tooltips open on focus).
                const withTooltip = (node: React.ReactElement) =>
                  showCollapsed ? (
                    <Tooltip key={item.name}>
                      <TooltipTrigger asChild>{node}</TooltipTrigger>
                      <TooltipContent side="right">{item.name}</TooltipContent>
                    </Tooltip>
                  ) : (
                    node
                  );

                // Real-world bug fix: "New Order and Repeat Order are
                // navigating to created order id instead" of opening a
                // blank form. Root cause: Next's client Router Cache
                // (this app runs with cacheComponents: true, see
                // next.config.ts) can reuse the PREVIOUSLY rendered
                // /orders/new component instance -- including its
                // createdOrder "success screen" state -- on a soft
                // client-side <Link> navigation back to it, so a staff
                // member who had just submitted an order saw THAT old
                // order's "Order Received" confirmation again instead of
                // a blank form, every time they came back to start
                // another one. A plain <a> forces a full browser
                // navigation, which always discards all client state --
                // the one guaranteed-correct fix regardless of exactly
                // which Next.js caching layer was reusing the instance.
                // Full writeup + the three other entry points this same
                // fix had to be applied to: app/orders/new/page.tsx's own
                // comment above its `createdOrder` state.
                if (item.href === "/orders/new") {
                  return withTooltip(
                    <a key={item.name} href={item.href} className={linkClassName} aria-label={item.name} aria-current={active ? "page" : undefined}>
                      {linkContent}
                    </a>,
                  );
                }

                return withTooltip(
                  <Link key={item.name} href={item.href} className={linkClassName} aria-label={item.name} aria-current={active ? "page" : undefined}>
                    {linkContent}
                  </Link>,
                );
              })}

            </div>

          </div>
          );
        })}

        </nav>

        <div className="relative border-t border-white/10 px-3 pb-4 pt-3">
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-pressed={collapsed}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="sf-collapse-center mb-1 hidden w-full items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-medium text-white/60 transition hover:bg-white/[0.07] hover:text-white md:flex"
          >
            {collapsed ? <PanelLeftOpen size={17} className="shrink-0" /> : <PanelLeftClose size={17} className="shrink-0" />}
            <span className="sf-label">Collapse</span>
          </button>

        {showCollapsed && (
          <div className="flex justify-center">
            <NotificationBell />
          </div>
        )}

        {menuOpen && (
          <div className="absolute bottom-[72px] left-4 right-4 z-10 overflow-hidden rounded-xl border border-white/10 bg-[#152E24] shadow-lg">
            <Link
              href="/change-password"
              onClick={() => setMenuOpen(false)}
              className="flex items-center gap-2 px-4 py-3 text-xs font-medium text-white/75 transition hover:bg-white/[0.07] hover:text-white"
            >
              <KeyRound size={14} />
              Change password
            </Link>
            <button
              onClick={handleLogout}
              disabled={loggingOut}
              className="flex w-full items-center gap-2 border-t border-white/10 px-4 py-3 text-xs font-medium text-white/75 transition hover:bg-white/[0.07] hover:text-white disabled:opacity-50"
            >
              <LogOut size={14} />
              {loggingOut ? "Signing out…" : "Log out"}
            </button>
          </div>
        )}

        <button
          onClick={() => setMenuOpen((open) => !open)}
          aria-label={user ? `Account menu for ${user.name}` : "Account menu"}
          className="sf-collapse-center mt-3 flex w-full items-center gap-3 rounded-xl bg-white/6 p-3 text-left transition hover:bg-white/10"
        >

          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#D7F36B] text-xs font-bold text-[#10271F]">
            {user ? initialsFor(user.name) : "…"}
          </div>

          <div className="sf-label min-w-0 flex-1">

            <p className="truncate text-xs font-semibold">
              {user ? user.name : "Loading…"}
            </p>

            <p className="mt-0.5 truncate text-[10px] text-white/40">
              {user ? (ROLE_LABELS[user.role] ?? user.role) : ""}
            </p>

          </div>

          <ChevronDown size={15} className={`sf-label shrink-0 text-white/40 transition-transform ${menuOpen ? "rotate-180" : ""}`} />

        </button>

        </div>
      </div>

      </aside>

    </>
  );
}
