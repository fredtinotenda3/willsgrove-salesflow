"use client";

import { PageHeader } from "@/components/system/page-header";
import { Trail } from "@/components/system/trail";
import { Fragment, useEffect, useState } from "react";
import Link from "next/link";
import Sidebar from "../components/sidebar";
import PortalOrdersAlert from "../components/portal-orders-alert";
import { PaginationButtons } from "../components/pagination";
import { ORDER_TABS, ORDER_VIEW_LABELS, type OrderView } from "@/lib/order-views";
import { receivedDayKey, receivedGroupLabel, receivedTime, rowNumber } from "@/lib/order-grouping";
import { orderRowNextStep, orderStageAge } from "@/lib/order-row-guide";
import {
  getEffectiveOrderStatus,
  type OrderStatusValue,
  orderSourceLabel,
  formatOrderAmountWithEstimate,
  initialsFor,
  avatarColorFor,
} from "@/lib/order-display";

import { Search, Plus, FileText, MessageCircle, Mail, Clock3, Scale, Truck, ListChecks, PackageCheck, ShoppingCart, ArrowUpRight, AlertCircle, Loader2, Globe, Receipt } from "lucide-react";

/** Day and month; the year only when it is not this one. */
function shortDate(value: string | null): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC", ...(d.getUTCFullYear() === new Date().getUTCFullYear() ? {} : { year: "2-digit" }) });
}

function SourceIcon({ source }: { source: string }) {
  if (source === "EMAIL") return <Mail size={14} className="text-blue-500" />;
  if (source === "WHATSAPP") return <MessageCircle size={14} className="text-green-600" />;
  if (source === "CUSTOMER_PORTAL") return <Globe size={14} className="text-emerald-700" />;
  if (source === "SAP_INVOICE") return <Receipt size={14} className="text-amber-700" />;
  return <FileText size={14} className="text-gray-500" />;
}

type ApiOrderSummary = {
  id: string;
  reference: string;
  customerPoReference: string | null;
  status: OrderStatusValue;
  source: string;
  orderDate: string | null;
  requestedDeliveryDate: string | null;
  total: string | null;
  /** Real-world fix ("Pending pricing must populate with price... Amount column"): a
   *  best-effort sum of each line's own customerUnitPrice x requestedQuantity, used
   *  only while `total` itself is still null (see lib/order-queries.ts's estimateOrderTotal). */
  estimatedTotal: string | null;
  estimatedTotalIsPartial: boolean;
  currency: string;
  isDemo: boolean;
  createdAt: string;
  customer: { id: string; name: string } | null;
  lineCount: number;
  /** Final completion phase, section 7 -- non-CANCELLED DispatchRecord.status values, for getEffectiveOrderStatus. */
  dispatchStatuses: string[];
  /** Invoice progress for READY_TO_INVOICE orders (lib/order-progress.ts). */
  invoiceState: "NONE" | "PARTIAL" | "FULL";
  hasInvoice?: boolean;
  completed: boolean;
  /** Milestone 45: when the order entered its current stored status, and when dispatches still on the road left. */
  statusSince: string | null;
  onRoadSince: (string | null)[];
};

type OrderListResponse = {
  success: boolean;
  message?: string;
  orders: ApiOrderSummary[];
  pagination: { page: number; pageSize: number; totalItems: number; totalPages: number };
};

type StageCounts = { total: number; received: number; awaitingComparison: number; readyToDispatch: number; dispatched: number; delivered: number; notAccepted: number; closed: number; awaitingAcceptance: number };

async function fetchStageCounts(): Promise<StageCounts | null> {
  try {
    const response = await fetch("/api/orders/summary", { cache: "no-store" });
    const data = (await response.json()) as { success: boolean; counts?: StageCounts };
    return response.ok && data.success && data.counts ? data.counts : null;
  } catch {
    return null;
  }
}

// Milestone 18: orders are listed last in, first shown, and grouped by the
// day they were received (lib/order-grouping.ts). dayDiff stays for the
// delivery-due badge. Dates are compared as calendar days.
function dayDiff(iso: string): number {
  const d = new Date(iso);
  const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((today - day) / 86_400_000);
}

function deliveryDueLabel(iso: string | null, closed: boolean): { label: string; className: string } | null {
  if (!iso || closed) return null;
  const diff = dayDiff(iso);
  if (diff === 0) return { label: "Due today", className: "bg-amber-100 text-amber-800" };
  if (diff > 0) return { label: "Overdue", className: "bg-red-100 text-red-700" };
  if (diff === -1) return { label: "Tomorrow", className: "bg-sky-100 text-sky-800" };
  return null;
}

const ORDERS_PAGE_SIZE = 10;

export default function OrdersPage() {
  const [orders, setOrders] = useState<ApiOrderSummary[]>([]);
  // Milestone 45: the moment this page of orders was loaded -- "in stage" ages are measured to it, not re-read per render.
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);
  const [pagination, setPagination] = useState({ page: 1, pageSize: ORDERS_PAGE_SIZE, totalItems: 0, totalPages: 1 });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [activeView, setActiveView] = useState<OrderView>("OPEN");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);

  const [counts, setCounts] = useState<StageCounts | null>(null);

  // Debounce the search box so every keystroke doesn't fire a request.
  // Resetting to page 1 happens here (and in the status-tab click
  // handlers below) rather than in a separate effect keyed on
  // [activeStatus, debouncedSearch] -- an effect whose whole job is
  // mirroring one piece of state into another, with no real
  // subscription, is exactly the "derived state via effect" anti-pattern
  // react-hooks/set-state-in-effect flags (see CHANGES.md).
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let ignore = false;

    const params = new URLSearchParams({ page: String(page), pageSize: String(ORDERS_PAGE_SIZE), sort: "created", view: activeView });
    if (debouncedSearch) params.set("search", debouncedSearch);

    Promise.resolve()
      .then(() => {
        setLoading(true);
        setLoadError(null);
        return fetch(`/api/orders?${params.toString()}`, { cache: "no-store" });
      })
      .then((response) => response.json().then((data: OrderListResponse) => ({ response, data })))
      .then(({ response, data }) => {
        if (ignore) return;
        if (!response.ok || !data.success) {
          setLoadError(data.message ?? "Unable to load orders.");
          setOrders([]);
          return;
        }
        setOrders(data.orders);
        setLoadedAt(new Date());
        setPagination(data.pagination);
      })
      .catch(() => {
        if (!ignore) {
          setLoadError("Could not reach the server. Check your connection and try again.");
          setOrders([]);
        }
      })
      .finally(() => {
        if (!ignore) setLoading(false);
      });

    return () => {
      ignore = true;
    };
  }, [activeView, debouncedSearch, page]);

  // Summary cards: one request, counted with exactly the same conditions
  // as the pages each card opens (lib/order-stage-where.ts ORDER_STEP_WHERE).
  useEffect(() => {
    let ignore = false;
    fetchStageCounts().then((result) => {
      if (!ignore) setCounts(result);
    });
    return () => {
      ignore = true;
    };
  }, []);

  // M58: the portal alert links to /orders?view=AWAITING_ACCEPTANCE. Read after mount so server and client render alike.
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get("view");
    const view = ORDER_TABS.find((tab) => tab === wanted);
    if (view) void Promise.resolve().then(() => setActiveView(view));
  }, []);

  const selectView = (view: OrderView) => {
    setActiveView(view);
    setPage(1);
  };

  // Each order is in exactly one step, so the five steps plus what is outside them add up to the total.
  const outside = [
    counts?.notAccepted ? `${counts.notAccepted} not accepted yet` : "",
    counts?.closed ? `${counts.closed} cancelled` : "",
  ].filter(Boolean).join(", ") || "Each order is in one step";
  const summaryCards: Array<{
    title: string;
    value: number | null;
    icon: typeof ShoppingCart;
    color: string;
    note: string;
    href?: string;
    view?: OrderView;
  }> = [
    { title: "Total orders", value: counts?.total ?? null, icon: ShoppingCart, color: "bg-blue-50 text-blue-600", note: outside, view: "ALL" },
    { title: "1. Received", value: counts?.received ?? null, icon: Clock3, color: "bg-amber-50 text-amber-600", note: "Correct, print and send", view: "RECEIVED" },
    { title: "2. To compare", value: counts?.awaitingComparison ?? null, icon: Scale, color: "bg-purple-50 text-purple-600", note: "Against the SAP invoice", href: "/invoicing" },
    { title: "3. Ready to dispatch", value: counts?.readyToDispatch ?? null, icon: ListChecks, color: "bg-green-50 text-green-600", note: "Compared, not yet left", href: "/dispatch-list" },
    { title: "4. Out for delivery", value: counts?.dispatched ?? null, icon: Truck, color: "bg-orange-50 text-orange-600", note: "On the road", href: "/deliveries" },
    { title: "5. Delivered", value: counts?.delivered ?? null, icon: PackageCheck, color: "bg-teal-50 text-teal-600", note: "Delivery recorded", href: "/deliveries/history" },
  ];

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />

      <main className="min-h-screen md:pl-[260px]">
        {/* Header */}
        <header className="sticky top-0 z-30 flex h-[76px] items-center justify-between border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Receive", "Orders"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Orders</h2>
          </div>

          <div className="flex items-center gap-5">
            <Link href="/search" aria-label="Search orders, customers, products and trips" title="Search" className="inline-flex h-9 w-9 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 hover:text-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E]">
              <Search size={19} />
            </Link>
          </div>
        </header>

        {/* Page content */}
        <div className="space-y-4 p-4 lg:p-6">
          <PortalOrdersAlert count={counts?.awaitingAcceptance ?? 0} />

          {/* Page heading */}
          <section className="flex items-center justify-between">
            <PageHeader title="Orders" purpose="Every open order, newest first, with how long it has been in its stage and its next step." />

            {/* Real-world bug fix: a plain <a>, not next/link's <Link>,
                so this always forces a full browser navigation -- see
                app/orders/new/page.tsx's comment above its createdOrder
                state for the full root-cause writeup (Next's client
                Router Cache was reusing that page's stale "Order
                Received" screen on soft navigation back to it). */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- deliberate: a full navigation is the fix, see the comment above */}
            <a
              href="/orders/new"
              className="flex items-center gap-2 rounded-lg bg-[#173D2E] px-4 py-3 text-xs font-semibold text-white shadow-sm transition hover:bg-[#24543F]"
            >
              <Plus size={16} />
              New order
            </a>
          </section>

          {/* Summary cards -- each opens the page/tab its orders live on */}
          <section className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {summaryCards.map((card) => {
              const Icon = card.icon;
              const active = card.view !== undefined && card.view === activeView;
              const body = (
                <>
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-medium text-gray-500">{card.title}</p>
                    <div className={`flex h-6 w-6 items-center justify-center rounded-md ${card.color}`}>
                      <Icon size={14} />
                    </div>
                  </div>
                  <h3 className="text-xl font-bold tabular-nums text-[#17251E]">{card.value === null ? "—" : card.value}</h3>
                  <p className="flex items-center gap-1 text-[11px] text-gray-500">
                    {card.note}
                    {card.href && <ArrowUpRight size={12} />}
                  </p>
                </>
              );
              const className = `block rounded-xl border bg-white px-3 py-2 text-left transition hover:border-[#28583F]/40 hover:shadow-sm ${active ? "border-[#28583F]" : "border-[#E8EBE6]"}`;
              return card.href ? (
                <Link key={card.title} href={card.href} className={className}>
                  {body}
                </Link>
              ) : (
                <button key={card.title} type="button" onClick={() => card.view && selectView(card.view)} className={className} aria-pressed={active}>
                  {body}
                </button>
              );
            })}
          </section>

          {/* Orders table */}
          <section className="overflow-hidden rounded-xl border border-[#E8EBE6] bg-white">
            {/* Table heading */}
            <div className="px-4 pt-3">
              <h2 className="text-[15px] font-bold text-[#17251E]">Customer Orders</h2>
              <p className="mt-1 text-xs text-gray-500">
                View and manage incoming customer purchase orders.
              </p>
            </div>

            {/* Step tabs, in sequence. Orders out for delivery and delivered are on their own pages (links at the end). */}
            <div className="flex items-center gap-6 overflow-x-auto border-b border-gray-100 px-4">
              {ORDER_TABS.map((view) => (
                <button
                  key={view}
                  type="button"
                  onClick={() => selectView(view)}
                  className={`shrink-0 border-b-2 py-2.5 text-xs font-medium transition ${
                    activeView === view
                      ? "border-[#28583F] text-[#28583F]"
                      : "border-transparent text-gray-500 hover:text-gray-700"
                  }`}
                >
                  {ORDER_VIEW_LABELS[view]}
                </button>
              ))}
              <span className="h-5 w-px shrink-0 bg-gray-200" aria-hidden />
              <Link href="/deliveries" className="flex shrink-0 items-center gap-1 py-2.5 text-xs font-medium text-gray-500 hover:text-gray-700">
                Out for delivery <ArrowUpRight size={12} />
              </Link>
              <Link href="/deliveries/history" className="flex shrink-0 items-center gap-1 py-2.5 text-xs font-medium text-gray-500 hover:text-gray-700">
                Delivered <ArrowUpRight size={12} />
              </Link>
            </div>

            {/* Search bar */}
            <div className="flex items-center justify-between gap-4 border-b border-gray-100 px-4 py-2">
              <div className="relative w-full max-w-md">
                <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" />
                <input
                  type="text"
                  placeholder="Search by order reference, PO reference or customer..."
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  className="h-10 w-full rounded-lg border border-gray-200 bg-white pl-9 pr-4 text-xs outline-none transition placeholder:text-gray-500 focus:border-[#7C9D87] focus:ring-2 focus:ring-green-50"
                />
              </div>

              <p className="whitespace-nowrap text-[11px] text-gray-500">
                {pagination.totalItems} order{pagination.totalItems === 1 ? "" : "s"} found
              </p>
            </div>

            {loadError && (
              <div className="flex items-center gap-2 border-b border-red-100 bg-red-50 px-6 py-3 text-xs text-red-700">
                <AlertCircle size={14} />
                {loadError}
              </div>
            )}

            {/* Table */}
            <div>
              {/* Fixed column widths: the table always fits its card, and long text wraps instead of widening it. */}
              <table className="w-full table-fixed text-left">
                <thead>
                  <tr className="border-b border-gray-100 bg-gray-50/70 text-[10px] font-semibold uppercase tracking-wide text-gray-600">
                    <th scope="col" className="hidden w-10 px-2 py-3 text-center sm:table-cell">#</th>
                    <th scope="col" className="w-[36%] px-2 py-3 sm:w-[15.5%]">Order</th>
                    <th scope="col" className="px-2 py-3">Customer</th>
                    <th scope="col" className="hidden w-[5%] xl:table-cell px-2 py-3">Time</th>
                    <th scope="col" className="hidden w-[6%] text-center xl:table-cell px-2 py-3">Source</th>
                    <th scope="col" className="hidden w-[6.5%] lg:table-cell px-2 py-3">Ordered</th>
                    <th scope="col" className="hidden w-[12%] md:table-cell px-2 py-3">Delivery</th>
                    <th scope="col" className="hidden w-[9%] text-right sm:table-cell px-2 py-3">Amount</th>
                    <th scope="col" className="w-[32%] px-2 py-3 sm:w-[13%]">Status · in stage</th>
                    <th scope="col" className="hidden w-[13%] px-2 py-3 sm:table-cell">Next step</th>
                  </tr>
                </thead>

                <tbody>

                  {!loading &&
                    orders.map((order, index) => {
                      const customerName = order.customer?.name ?? "Unknown customer";
                      // Milestone 18: last in, first shown -- grouped by the (Harare) day the order was received.
                      const bucket = receivedDayKey(order.createdAt);
                      const previousBucket = index > 0 ? receivedDayKey(orders[index - 1]!.createdAt) : null;
                      const groupCount = orders.filter((o) => receivedDayKey(o.createdAt) === bucket).length;
                      const delivery = deliveryDueLabel(order.requestedDeliveryDate, order.completed || order.status === "CANCELLED" || order.status === "REJECTED" || order.dispatchStatuses.includes("DELIVERED"));
                      return (
                        <Fragment key={order.id}>
                        {bucket !== previousBucket && (
                          <tr className="bg-[#F7F8F6]">
                            <td colSpan={3} className="px-4 py-2 text-[10px] font-semibold uppercase tracking-wide text-gray-500">
                              {receivedGroupLabel(order.createdAt)}
                              <span className="ml-2 rounded-full bg-white px-2 py-0.5 text-[9px] font-semibold normal-case text-gray-500">{groupCount} on this page</span>
                            </td>
                            {/* One empty cell per column that only wider screens show, so the band is full width. */}
                            {["sm", "sm", "sm", "md", "lg", "xl", "xl"].map((at, i) => (
                              <td key={i} className={{ sm: "hidden sm:table-cell", md: "hidden md:table-cell", lg: "hidden lg:table-cell", xl: "hidden xl:table-cell" }[at]} />
                            ))}
                          </tr>
                        )}
                        <tr className="border-b border-gray-50 transition hover:bg-gray-50/70">
                          <td className="hidden px-2 py-3 text-center text-xs font-semibold tabular-nums sm:table-cell text-gray-500">
                            {rowNumber(pagination.page, pagination.pageSize, index)}
                          </td>
                          <td className="px-2 py-3">
                            <Link
                              href={`/orders/${order.id}`}
                              title={`${order.reference}, ${order.lineCount} line${order.lineCount === 1 ? "" : "s"}`}
                              className="break-words text-[11px] font-semibold tracking-tight text-[#28583F] transition sm:whitespace-nowrap hover:text-[#6A8D43] hover:underline"
                            >
                              {order.reference}
                            </Link>
                            {order.isDemo ? <span className="ml-1 text-[10px] text-gray-500">Demo</span> : null}
                          </td>

                          <td className="px-2 py-3">
                            <div className="flex items-center gap-2">
                              <div
                                className={`hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[10px] font-bold 2xl:flex ${avatarColorFor(customerName)}`}
                              >
                                {initialsFor(customerName)}
                              </div>
                              <p className="line-clamp-1 min-w-0 break-all text-xs font-medium text-gray-700" title={customerName}>{customerName}</p>
                            </div>
                          </td>

                          <td className="hidden px-2 py-3 text-xs tabular-nums text-gray-600 xl:table-cell">
                            {receivedTime(order.createdAt)}
                          </td>

                          <td className="hidden px-2 py-3 text-center xl:table-cell">
                            <span className="inline-flex" title={orderSourceLabel(order.source)}>
                              <SourceIcon source={order.source} />
                              <span className="sr-only">{orderSourceLabel(order.source)}</span>
                            </span>
                          </td>

                          <td className="hidden px-2 py-3 text-xs text-gray-600 lg:table-cell">
                            {shortDate(order.orderDate)}
                          </td>

                          <td className="hidden px-2 py-3 text-xs text-gray-600 md:table-cell">
                            {shortDate(order.requestedDeliveryDate)}
                            {delivery && (
                              <span className={`ml-1.5 inline-block w-fit rounded-full px-2 py-0.5 text-[10px] font-semibold ${delivery.className}`}>{delivery.label}</span>
                            )}
                          </td>

                          <td className="hidden px-2 py-3 text-right text-xs font-semibold tabular-nums text-gray-700 sm:table-cell">
                            {(() => {
                              const amount = formatOrderAmountWithEstimate(
                                order.total,
                                order.estimatedTotal,
                                order.estimatedTotalIsPartial,
                                order.currency
                              );
                              return (
                                <span
                                  className={amount.isEstimate ? "font-medium text-amber-700" : undefined}
                                  title={
                                    amount.isEstimate
                                      ? amount.isPartialEstimate
                                        ? "Estimated from the lines that have a price so far -- not every line is priced yet, and not the approved total."
                                        : "Estimated from each line's price at order entry -- not yet the approved total."
                                      : undefined
                                  }
                                >
                                  {amount.text}
                                </span>
                              );
                            })()}
                          </td>

                          <td className="px-2 py-3">
                            {(() => {
                              const effective = getEffectiveOrderStatus({ status: order.status, dispatchStatuses: order.dispatchStatuses, invoiceState: order.invoiceState, completed: order.completed });
                              const age = loadedAt ? orderStageAge(order, loadedAt) : null;
                              return (
                                <div className="flex flex-wrap items-center gap-x-1.5">
                                  <span className={`rounded-lg px-2 py-1 text-[10px] font-semibold leading-tight ${effective.style}`}>
                                    {effective.label}
                                  </span>
                                  {age ? (
                                    <span className="text-[10px] tabular-nums text-[#5E6B63]" title={`In this stage since ${new Date(age.since).toLocaleString("en-GB", { timeZone: "Africa/Harare" })} (Harare)`}>
                                      for {age.text}
                                    </span>
                                  ) : null}
                                </div>
                              );
                            })()}
                          </td>

                          <td className="hidden px-2 py-3 sm:table-cell">
                            <div className="flex items-center gap-2">
                              {(() => {
                                const next = orderRowNextStep(order);
                                return next ? (
                                  <Link
                                    href={next.href}
                                    aria-label={`${next.label} for ${order.reference}`}
                                    className="whitespace-nowrap rounded-md border border-[#D9E2D3] bg-white px-1.5 py-1 text-[11px] leading-tight tracking-tight font-semibold text-[#28583F] transition hover:bg-[#F1F5EE] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E]"
                                  >
                                    {next.label}
                                  </Link>
                                ) : (
                                  <span className="text-[11px] text-[#5E6B63]">None</span>
                                );
                              })()}
                            </div>
                          </td>
                        </tr>
                        </Fragment>
                      );
                    })}

                </tbody>
              </table>
                  {loading && (
                      <div className="px-6 py-16 text-center">
                        <div className="flex flex-col items-center gap-2 text-gray-500">
                          <Loader2 size={22} className="animate-spin" />
                          <p className="text-xs">Loading orders...</p>
                        </div>
                      </div>
                  )}
                  {!loading && !loadError && orders.length === 0 && (
                      <div className="px-6 py-16 text-center">
                        <div className="flex flex-col items-center">
                          <Search size={25} className="text-gray-300" />
                          <p className="mt-3 text-sm font-semibold text-gray-600">No orders found</p>
                          <p className="mt-1 text-xs text-gray-500">
                            Try another tab or search. Orders not yet compared are on{" "}
                            <Link href="/invoicing" className="font-semibold text-[#28583F] hover:underline">To compare</Link>, dispatched ones on{" "}
                            <Link href="/deliveries" className="font-semibold text-[#28583F] hover:underline">Dispatch</Link> and{" "}
                            <Link href="/deliveries/history" className="font-semibold text-[#28583F] hover:underline">Delivered</Link>.
                          </p>
                        </div>
                      </div>
                  )}
            </div>

            <PaginationButtons info={pagination} onPage={setPage} noun="orders" disabled={loading} />
          </section>

          {/* Footer */}
          <footer className="flex items-center justify-between pb-2 text-[10px] text-gray-500">
            <p>Willsgrove SalesFlow © 2026</p>
            <p>Sales Operations Platform · Harare</p>
          </footer>
        </div>
      </main>
    </div>
  );
}
