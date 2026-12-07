import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { listPickingQueue } from "@/lib/picking/queries";
import { PaginationLinks } from "@/app/components/pagination";
import Sidebar from "../components/sidebar";
import {
  getEffectiveOrderStatus,
  formatOrderDate,
  initialsFor,
  avatarColorFor,
} from "@/lib/order-display";
import { ClipboardList, ChevronRight } from "lucide-react";
import { CollapsibleCard, XL } from "@/app/components/excel-table";
import { receivedShort, rowNumber } from "@/lib/order-grouping";

/**
 * Milestone 3B (SAP Invoice Handover Specification -- warehouse
 * picking). Builds out the sidebar's previously-dead "Picking &
 * Fulfilment" nav entry. A deliberately simple Server Component list --
 * no client-side search/filter box yet (unlike app/orders/page.tsx) --
 * since this queue is already narrowly scoped by lib/picking/queries.ts's
 * listPickingQueue() to just the orders that could still need picking
 * attention. Pagination is plain query-string links, same reason: no
 * client interactivity needed for that alone.
 *
 * Reads the session directly (not prerendered), same reason as
 * app/orders/[id]/page.tsx.
 */
export const instant = false;

const PAGE_SIZE = 10;

type RouteParams = { searchParams: Promise<{ page?: string }> };

/**
 * Real-world fix: this used to switch on the raw stored `status` alone,
 * so once an order reached READY_TO_INVOICE it showed "Ready to invoice"
 * forever -- even after the order was actually dispatched/delivered,
 * because CustomerOrder.status is pinned at READY_TO_INVOICE by design
 * (see lib/order-display.ts's getEffectiveOrderStatus module comment --
 * it's the SAP-handover gate, not a tracked terminal state). The
 * adjacent "Status" column in this same table already derives the real,
 * dispatch-aware label via getEffectiveOrderStatus; this "Progress"
 * column just never got the same fix, so the two columns visibly
 * contradicted each other once a dispatch departed/delivered. Picking
 * progress (Not started / Picking in progress) is a real, earlier-stage
 * distinction getEffectiveOrderStatus doesn't make, so those two cases
 * stay as-is; once the order reaches READY_TO_INVOICE or beyond, this
 * now defers to the exact same derived label/style the Status column
 * uses, so the two can never again show two different "current" states
 * for the same order.
 */
function pickingProgressLabel(
  status: string,
  dispatchStatuses: string[],
  invoiceState: "NONE" | "PARTIAL" | "FULL",
  completed: boolean
): { label: string; style: string } {
  if (status === "PICKING") {
    return { label: "Picking in progress", style: "bg-cyan-50 text-cyan-700" };
  }
  if (status !== "READY_TO_INVOICE") {
    return { label: "Not started", style: "bg-gray-100 text-gray-500" };
  }
  const effective = getEffectiveOrderStatus({ status, dispatchStatuses, invoiceState, completed });
  return { label: effective.label, style: effective.style };
}

export default async function FulfilmentQueuePage({ searchParams }: RouteParams) {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  const resolvedSearchParams = await searchParams;
  const requestedPage = Number(resolvedSearchParams.page);
  const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;

  const { orders, pagination } = await listPickingQueue({ page, pageSize: PAGE_SIZE });

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />

      <main className="min-h-screen md:pl-65">
        <header className="sticky top-0 z-30 flex h-19 items-center justify-between border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <p className="text-xs text-gray-400">Workspace / Operations / Picking &amp; Fulfilment</p>
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Picking &amp; Fulfilment</h2>
          </div>
        </header>

        <div className="space-y-6 p-8">
          <section className="flex items-center justify-between">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-[#17251E]">Picking Queue</h1>
              <p className="mt-1 text-sm text-gray-500">
                Orders in Picking status only. Approved orders start picking from the order itself; once
                picking is authorised the order moves back to Orders under Ready to Invoice.
              </p>
            </div>
            <div className="flex items-center gap-2 rounded-xl border border-[#E8EBE6] bg-white px-4 py-2.5">
              <ClipboardList size={16} className="text-[#173D2E]" />
              <span className="text-sm font-semibold text-[#17251E]">{pagination.totalItems}</span>
              <span className="text-xs text-gray-400">order{pagination.totalItems === 1 ? "" : "s"}</span>
            </div>
          </section>

          {/* Milestone 18: spreadsheet-style grid, newest first, numbered, centred, collapsible. */}
          <CollapsibleCard id="picking-queue" title="Orders in picking" count={pagination.totalItems} subtitle="Newest first. Open an order to record what was found.">
            {orders.length === 0 ? (
              <div className="px-6 py-14 text-center">
                <ClipboardList size={28} className="mx-auto text-gray-300" />
                <p className="mt-3 text-sm font-semibold text-gray-600">Nothing waiting on picking</p>
                <p className="mt-1 text-xs text-gray-400">No order is in Picking status right now.</p>
              </div>
            ) : (
              <div className={`${XL.wrap} px-5`}>
                <table className={`${XL.table} table-fixed`} style={{ minWidth: 900 }}>
                  <colgroup>
                    <col style={{ width: 44 }} />
                    <col style={{ width: 200 }} />
                    <col />
                    <col style={{ width: 130 }} />
                    <col style={{ width: 150 }} />
                    <col style={{ width: 150 }} />
                    <col style={{ width: 120 }} />
                    <col style={{ width: 64 }} />
                    <col style={{ width: 70 }} />
                  </colgroup>
                  <thead>
                    <tr>
                      <th scope="col" className={XL.th}>#</th>
                      <th scope="col" className={XL.th}>Order</th>
                      <th scope="col" className={XL.th}>Customer</th>
                      <th scope="col" className={XL.th}>Received</th>
                      <th scope="col" className={XL.th}>Order Status</th>
                      <th scope="col" className={XL.th}>Picking</th>
                      <th scope="col" className={XL.th}>Requested Delivery</th>
                      <th scope="col" className={XL.th}>Lines</th>
                      <th scope="col" className={XL.th}><span className="sr-only">Open</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {orders.map((order, index) => {
                      const customerName = order.customer?.name ?? "Unknown customer";
                      const { label: statusLabel, style: statusStyle } = getEffectiveOrderStatus({
                        status: order.status,
                        dispatchStatuses: order.dispatchStatuses,
                        invoiceState: order.invoiceState,
                        completed: order.completed,
                      });
                      const progress = pickingProgressLabel(order.status, order.dispatchStatuses, order.invoiceState, order.completed);
                      return (
                        <tr key={order.id} className={XL.row}>
                          <td className={XL.num}>{rowNumber(pagination.page, pagination.pageSize, index)}</td>
                          <td className={XL.td}>
                            <Link href={`/fulfilment/${order.id}`} className="font-semibold text-[#173D2E] hover:underline">{order.reference}</Link>
                            {order.isDemo && <span className="ml-1 rounded-full bg-gray-100 px-1.5 text-[9px] font-semibold text-gray-500">Demo</span>}
                          </td>
                          <td className={XL.td}>
                            <span className="inline-flex items-center gap-2">
                              <span className={`flex h-6 w-6 items-center justify-center rounded-md text-[9px] font-bold ${avatarColorFor(customerName)}`}>{initialsFor(customerName)}</span>
                              <span className="truncate font-medium">{customerName}</span>
                            </span>
                          </td>
                          <td className={XL.td}>{receivedShort(order.createdAt)}</td>
                          <td className={XL.td}><span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${statusStyle}`}>{statusLabel}</span></td>
                          <td className={XL.td}><span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${progress.style}`}>{progress.label}</span></td>
                          <td className={XL.td}>{formatOrderDate(order.requestedDeliveryDate)}</td>
                          <td className={XL.td}>{order.lineCount}</td>
                          <td className={XL.td}>
                            <Link href={`/fulfilment/${order.id}`} aria-label={`Open ${order.reference}`} className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-gray-500 hover:text-[#173D2E]">
                              Open
                              <ChevronRight size={13} aria-hidden />
                            </Link>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <PaginationLinks info={pagination} hrefFor={(p) => `/fulfilment?page=${p}`} noun="orders" />
          </CollapsibleCard>

          <footer className="flex items-center justify-between pb-2 text-[10px] text-gray-400">
            <p>Willsgrove SalesFlow © 2026</p>
            <p>Sales Operations Platform · Harare</p>
          </footer>
        </div>
      </main>
    </div>
  );
}
