import { redirect, notFound } from "next/navigation";
import Link from "next/link";
import { getCurrentUser } from "@/lib/auth/current-user";
import { getOrderById } from "@/lib/order-queries";
import { isValidId } from "@/lib/http";
import Sidebar from "../../components/sidebar";
import OrderLifecycleStepper from "../../components/order-lifecycle-stepper";
import {
  getEffectiveOrderStatus,
  getOrderLifecycleSteps,
  initialsFor,
  avatarColorFor,
} from "@/lib/order-display";
import { INVOICE_RECONCILIATION_STATUS_LABELS, INVOICE_RECONCILIATION_STATUS_STYLES } from "@/lib/invoice-reconciliation/display";
import { UNFULFILLED_DEMAND_STATUS_LABELS, UNFULFILLED_DEMAND_STATUS_STYLES } from "@/lib/lost-sales/display";
import { ArrowLeft, ArrowUpRight, ExternalLink, Receipt, PackageCheck, TrendingDown } from "lucide-react";
import { Scale } from "lucide-react";
import DispatchPanel from "./dispatch-panel";

/** Dispatch and delivery of one order. M67: picking is gone; an order is compared with its SAP invoice instead. */
export const instant = false;

type RouteParams = { params: Promise<{ id: string }> };

const NOT_DISPATCHABLE_STATUSES = new Set(["DRAFT", "CANCELLED", "REJECTED"]);

export default async function FulfilmentOrderPage({ params }: RouteParams) {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  const { id } = await params;
  if (!isValidId(id)) {
    notFound();
  }

  const order = await getOrderById(id);
  if (!order) {
    notFound();
  }

  const customerName = order.customer?.name ?? "Unknown customer";
  // Final completion phase, section 7: derived label, not the raw
  // status -- see lib/order-display.ts's getEffectiveOrderStatus.
  const { label: statusLabel, style: statusStyle } = getEffectiveOrderStatus({ status: order.status, dispatchStatuses: order.dispatchStatuses, invoiceState: order.invoiceState, completed: order.completed, sentToInvoicing: order.sentToInvoicing, compared: order.compared });
  const notDispatchable = NOT_DISPATCHABLE_STATUSES.has(order.status);

  // Part 3: same lifecycle indicator + real related-record links as the
  // order detail page, reusing the same getOrderById data -- never a
  // second definition.
  const lifecycleSteps = getOrderLifecycleSteps({
    status: order.status,
    dispatchStatuses: order.dispatchStatuses,
    hasMatchedInvoice: order.matchedSapInvoices.length > 0,
    delivered: order.matchedSapInvoices.some((invoice: { delivered: boolean }) => invoice.delivered),
    sentToInvoicing: order.sentToInvoicing,
    compared: order.compared,
  });

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />

      <main className="min-h-screen md:pl-[260px]">
        <header className="sticky top-0 z-30 flex h-[76px] items-center justify-between border-b border-[#E8EBE6] bg-white px-8">
          <div>
            {/* Part 3: breadcrumbs as real navigation, not plain text. */}
            <nav aria-label="Breadcrumb" className="text-xs text-gray-500">
              <Link href="/" className="hover:text-[#173D2E] hover:underline">Workspace</Link>
              {" / "}
              <Link href="/dispatch-list" className="hover:text-[#173D2E] hover:underline">Ready to dispatch</Link>
              {" / "}
              <span className="text-gray-500">{order.reference}</span>
            </nav>
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">{order.reference}</h2>
          </div>
          <Link
            href="/dispatch-list"
            className="flex items-center gap-2 rounded-lg border border-gray-200 px-4 py-2.5 text-xs font-semibold text-gray-600 transition hover:bg-gray-50"
          >
            <ArrowLeft size={15} />
            Back to Queue
          </Link>
        </header>

        <div className="space-y-3 p-4 lg:p-6">
          <section className="flex items-start justify-between">
            <div>
              <div className="flex items-center gap-3">
                <div
                  className={`flex h-9 w-9 items-center justify-center rounded-lg text-xs font-bold ${avatarColorFor(customerName)}`}
                >
                  {initialsFor(customerName)}
                </div>
                <div>
                  <h1 className="text-xl font-bold tracking-tight text-[#17251E]">{customerName}</h1>
                  <p className="text-xs text-gray-500">
                    {order.customerPoReference ? `PO ${order.customerPoReference}` : "No customer PO reference"}
                  </p>
                </div>
                <span className={`rounded-full px-3 py-1.5 text-[11px] font-semibold ${statusStyle}`}>
                  {statusLabel}
                </span>
              </div>
            </div>

            <Link
              href={`/orders/${order.id}`}
              className="flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-4 py-2.5 text-xs font-semibold text-gray-600 transition hover:bg-gray-50"
            >
              <ExternalLink size={14} />
              View full order
            </Link>
          </section>

          {/* Part 3: lifecycle/progress indicator -- same derivation as
              the order detail page, see getOrderLifecycleSteps's comment. */}
          {lifecycleSteps && (
            <section className="rounded-xl border border-[#E8EBE6] bg-white p-5">
              <OrderLifecycleStepper steps={lifecycleSteps} />
            </section>
          )}

          {/* Part 3: forward links into whatever later stages this order
              has actually reached -- real ids from getOrderById, same
              data the order detail page's Related Records panel uses. */}
          {(order.matchedSapInvoices.length > 0 || order.unfulfilledDemands.length > 0) && (
            <section className="flex flex-wrap items-center gap-3">
              {order.matchedSapInvoices.map((invoice: { id: string; sapDocNum: string; reconciliationStatus: string; delivered: boolean }) => (
                <div key={invoice.id} className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/invoice-reconciliation/${invoice.id}`}
                    className="flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-600 transition hover:bg-gray-50"
                  >
                    <Receipt size={13} />
                    Invoice {invoice.sapDocNum}
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${INVOICE_RECONCILIATION_STATUS_STYLES[invoice.reconciliationStatus] ?? "bg-gray-100 text-gray-500"}`}>
                      {INVOICE_RECONCILIATION_STATUS_LABELS[invoice.reconciliationStatus] ?? invoice.reconciliationStatus}
                    </span>
                    <ArrowUpRight size={12} />
                  </Link>
                  {invoice.delivered && (
                    <Link
                      href={`/delivered-orders/${invoice.id}`}
                      className="flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-600 transition hover:bg-gray-50"
                    >
                      <PackageCheck size={13} />
                      Delivered Orders record
                      <ArrowUpRight size={12} />
                    </Link>
                  )}
                </div>
              ))}

              {order.unfulfilledDemands.map((demand: { id: string; status: string }) => (
                <Link
                  key={demand.id}
                  href={`/lost-sales/${demand.id}`}
                  className="flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-600 transition hover:bg-gray-50"
                >
                  <TrendingDown size={13} />
                  Lost Sale record
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${UNFULFILLED_DEMAND_STATUS_STYLES[demand.status] ?? "bg-gray-100 text-gray-500"}`}>
                    {UNFULFILLED_DEMAND_STATUS_LABELS[demand.status] ?? demand.status}
                  </span>
                  <ArrowUpRight size={12} />
                </Link>
              ))}
            </section>
          )}

          {!notDispatchable && !order.compared && order.dispatchStatuses.length === 0 ? (
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#D9E2D3] bg-[#F7FAF4] px-4 py-2">
              <p className="flex items-center gap-2 text-sm text-[#17251E]">
                <Scale size={16} className="shrink-0 text-[#173D2E]" aria-hidden />
                {order.sentToInvoicing || order.status === "READY_TO_INVOICE" ? "Compare this order with its SAP invoice before it leaves." : "Send this order to invoicing first."}
              </p>
              <Link href={order.sentToInvoicing || order.status === "READY_TO_INVOICE" ? `/invoicing/${order.id}` : `/orders/${order.id}#next-step`} className="rounded-lg bg-[#173D2E] px-3 py-1.5 text-xs font-semibold text-white hover:brightness-110">
                {order.sentToInvoicing || order.status === "READY_TO_INVOICE" ? "Open the comparison" : "Open the order"}
              </Link>
            </section>
          ) : null}

          {/* Milestone 10: dispatch and delivery. The panel's own empty state covers "nothing outstanding yet." */}
          <DispatchPanel
            orderId={order.id}
            locked={order.completed || (order.dispatchStatuses.length > 0 && order.dispatchStatuses.every((status) => status === "DELIVERED" || status === "CANCELLED") && order.dispatchStatuses.some((status) => status === "DELIVERED"))}
          />

          <footer className="flex items-center justify-between pb-2 text-[10px] text-gray-500">
            <p>Willsgrove SalesFlow © 2026</p>
            <p>Sales Operations Platform · Harare</p>
          </footer>
        </div>
      </main>
    </div>
  );
}
