import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AlertTriangle, CheckCircle2, Clock } from "lucide-react";
import { getCurrentUser } from "@/lib/auth/current-user";
import { isValidId } from "@/lib/http";
import { prisma } from "@/lib/prisma";
import { Trail } from "@/components/system/trail";
import { PageHeader } from "@/components/system/page-header";
import { loadOrderComparison } from "@/lib/invoice-differences/service";
import { scaled } from "@/lib/invoice-differences/core";
import { mayVerifyInvoices } from "@/lib/invoice-documents/access";
import { confirmBlockers } from "@/lib/invoice-first/compare";
import { LOST_SALE_REASONS } from "@/lib/invoice-first/core";
import { InvoiceComparisonPanel } from "@/components/invoice-differences/comparison-panel";
import { SendToInvoicingButton } from "@/components/invoice-first/send-to-invoicing-button";
import Sidebar from "../../components/sidebar";
import { ConfirmComparison } from "./confirm-comparison";

/**
 * Milestone 57 -- compare one order with its SAP invoice: the step that replaced recording found quantities.
 * Ordered vs invoiced per line (the M51 engine); every difference needs a reason; then Confirm. Lines whose reason is
 * "not available when invoicing" become lost sales on confirming, before anything is delivered.
 */
export const instant = false;

type RouteParams = { params: Promise<{ id: string }> };

export default async function CompareOrderPage({ params }: RouteParams) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { id } = await params;
  if (!isValidId(id)) notFound();
  const [order, comparison, canExplain] = await Promise.all([
    prisma.customerOrder.findUnique({
      where: { id },
      select: { id: true, reference: true, status: true, customerPoReference: true, requestedDeliveryDate: true, customer: { select: { name: true } }, comparedBy: { select: { name: true } } },
    }),
    loadOrderComparison(id),
    mayVerifyInvoices(user),
  ]);
  if (!order || !comparison) notFound();
  const blockers = confirmBlockers(comparison);
  const sent = comparison.sentToInvoicingAt !== null;
  const lostSaleLines = comparison.lines
    .filter((l) => l.status === "EXPLAINED" && l.latest && LOST_SALE_REASONS.has(l.latest.reason) && scaled(l.invoiceGap) > BigInt(0))
    .map((l) => `#${l.lineNumber} ${l.description}: ${Number(l.invoiceGap).toLocaleString("en-GB", { maximumFractionDigits: 4 })} ${l.unit ?? ""}`.trim());

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-[260px]">
        <header className="sticky top-0 z-30 flex h-[76px] items-center border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Fulfil", "Invoicing & comparison", order.reference]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Compare {order.reference} with its SAP invoice</h2>
          </div>
        </header>
        <div className="mx-auto max-w-6xl space-y-5 p-4 sm:p-8">
          <PageHeader
            title={`${order.customer.name}${order.customerPoReference ? ` · PO ${order.customerPoReference}` : ""}`}
            purpose="Check each line against the SAP invoice. Where the invoice differs from the order, record why. A difference is never assumed to be a stock shortage: only lines you mark 'not available when invoicing' become lost sales."
          />
          <p className="flex flex-wrap gap-3 text-xs">
            <Link href={`/orders/${order.id}`} className="font-semibold text-[#173D2E] hover:underline">Open the order</Link>
            <Link href={`/invoice-reconciliation/uploads?orderId=${order.id}`} className="font-semibold text-[#173D2E] hover:underline">Upload another SAP invoice</Link>
            <Link href="/invoicing" className="font-semibold text-[#173D2E] hover:underline">Back to the list</Link>
          </p>

          {!sent ? (
            <section className="flex items-start gap-2 rounded-xl border border-[#E8EBE6] bg-white p-5 text-sm text-[#17251E]">
              <Clock size={16} className="mt-0.5 text-[#5E6B63]" aria-hidden />
              <p>This order has not been sent to invoicing{order.status === "READY_TO_INVOICE" ? " (it was picked before the invoice comparison existed; its invoice is checked on the order page)" : ""}.</p>
            </section>
          ) : comparison.comparedAt ? (
            <section className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-5 text-sm text-emerald-900">
              <CheckCircle2 size={16} className="mt-0.5" aria-hidden />
              <p>
                Compared on {new Date(comparison.comparedAt).toLocaleString("en-GB", { timeZone: "Africa/Harare" })}
                {order.comparedBy ? ` by ${order.comparedBy.name}` : ""}. The order is on <Link href="/dispatch-list" className="font-semibold underline">Ready to dispatch</Link>.
              </p>
            </section>
          ) : blockers.length > 0 ? (
            <section className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-5">
              <div className="flex items-start gap-2 text-sm text-amber-900">
                <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
                <ul className="space-y-0.5">{blockers.map((b) => <li key={b}>{b}</li>)}</ul>
              </div>
              {!comparison.hasInvoice ? <SendToInvoicingButton orderId={order.id} mode="reprint" className="inline-flex items-center gap-1.5 rounded-lg border border-[#D9E2D3] bg-white px-4 py-2 text-xs font-semibold text-[#173D2E]" /> : null}
            </section>
          ) : (
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#D9E2D3] bg-[#F7FAF4] p-5">
              <p className="flex items-center gap-2 text-sm text-[#17251E]"><CheckCircle2 size={16} className="text-emerald-800" aria-hidden /> Every line matches or has a reason.</p>
              {canExplain ? <ConfirmComparison orderId={order.id} lostSaleLines={lostSaleLines} /> : <p className="text-xs text-[#5E6B63]">A manager, an administrator or a user allowed to verify invoices confirms the comparison.</p>}
            </section>
          )}

          <InvoiceComparisonPanel comparison={comparison} canExplain={canExplain} />
        </div>
      </main>
    </div>
  );
}
