import { offerOrderFromInvoice } from "@/lib/invoice-first/order-from-invoice";
import { CreateOrderFromInvoice, UndoOrderFromInvoice } from "./order-from-invoice";
import Link from "next/link";
import { redirect, notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { isValidId } from "@/lib/http";
import { getSapInvoiceDetail } from "@/lib/invoice-reconciliation/queries";
import {
  INVOICE_RECONCILIATION_STATUS_LABELS,
  INVOICE_RECONCILIATION_STATUS_STYLES,
  INVOICE_LINE_MATCH_STATUS_LABELS,
  INVOICE_LINE_MATCH_STATUS_STYLES,
  ORDER_LINE_INVOICE_STATUS_LABELS,
  ORDER_LINE_INVOICE_STATUS_STYLES,
} from "@/lib/invoice-reconciliation/display";
import Sidebar from "../../components/sidebar";
import { ArrowLeft, Ban } from "lucide-react";
import ReconciliationPanel from "./reconciliation-panel";
import ReconciliationNoteForm from "./reconciliation-note-form";
import { Trail } from "@/components/system/trail";
import { prisma } from "@/lib/prisma";
import { mayVerifyInvoices } from "@/lib/invoice-documents/access";
import { COMPARABLE_STATUSES } from "@/lib/invoice-first/core";
import { ChangeOrder } from "./change-order";
import { CancelInSap } from "./cancel-in-sap";
import { formatCurrencyAmount } from "@/lib/format/currency";
import DeliveryOutcomePanel from "./delivery-outcome-panel";

/**
 * Milestone 5 (SAP Invoice Reconciliation). One SAP invoice's full detail
 * (spec section 10.C): header + lines, linked SalesFlow order + authorized
 * handover, and per-matched-line SAP item code / description / authorized
 * quantity / actual invoiced quantity / remaining quantity / difference.
 * ReconciliationPanel is the one client-rendered island (manual match /
 * cannot-link / reopen / rerun-match / note actions).
 */
export const instant = false;

type RouteParams = { params: Promise<{ id: string }> };

export default async function InvoiceDetailPage({ params }: RouteParams) {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  const { id } = await params;
  if (!isValidId(id)) {
    notFound();
  }

  const invoice = await getSapInvoiceDetail(id);
  if (!invoice) {
    notFound();
  }

  const canReconcile = user.role === "SALES_MANAGER" || user.role === "ADMINISTRATOR";
  const [canVerify, meta] = await Promise.all([
    mayVerifyInvoices(user),
    prisma.sapInvoice.findUnique({ where: { id: invoice.id }, select: { source: true, assignedOrder: { select: { id: true, reference: true, customerPoReference: true, comparedAt: true, source: true, _count: { select: { dispatchRecords: { where: { status: { not: "CANCELLED" } } } } } } }, cancelledAt: true, cancelledBy: { select: { name: true } } } }),
  ]);

  // M85: an invoice on no order may get one made from it.
  const free = canVerify && meta !== null && !meta.assignedOrder && meta.source !== "SALESFLOW_RECORD" && !invoice.isCancelledOrReversed && invoice.lines.every((l) => l.matchedOrderId === null);
  const offer = free ? await offerOrderFromInvoice(invoice.id) : null;
  const copy = canVerify && meta?.assignedOrder?.source === "SAP_INVOICE" && meta.assignedOrder._count.dispatchRecords === 0 ? meta.assignedOrder : null;

  const canMove = canVerify && meta !== null && !invoice.isCancelledOrReversed && meta.source !== "SALESFLOW_RECORD" && !meta.assignedOrder?.comparedAt && invoice.matchedCustomerId !== null;
  const orders = canMove
    ? await prisma.customerOrder.findMany({
        where: { customerId: invoice.matchedCustomerId!, comparedAt: null, status: { in: [...COMPARABLE_STATUSES] }, ...(invoice.currencyCode ? { currency: invoice.currencyCode } : {}) },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: { id: true, reference: true, customerPoReference: true },
      })
    : [];
  if (canMove && meta?.assignedOrder && !orders.some((o) => o.id === meta.assignedOrder!.id)) orders.unshift(meta.assignedOrder);

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />

      <main className="min-h-screen md:pl-[260px]">
        <header className="sticky top-0 z-30 flex h-[76px] items-center justify-between border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Other pages", "Invoice reconciliation", invoice.sapDocNum]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">SAP Invoice {invoice.sapDocNum}</h2>
          </div>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11px] font-semibold ${
              INVOICE_RECONCILIATION_STATUS_STYLES[invoice.reconciliationStatus] ?? "bg-gray-100 text-gray-500"
            }`}
          >
            {invoice.isCancelledOrReversed && <Ban size={12} />}
            {INVOICE_RECONCILIATION_STATUS_LABELS[invoice.reconciliationStatus] ?? invoice.reconciliationStatus}
          </span>
        </header>

        <div className="space-y-6 p-8">
          <Link href="/invoice-reconciliation" className="inline-flex items-center gap-2 text-sm text-gray-500 hover:text-[#173D2E]">
            <ArrowLeft size={15} />
            Back to reconciliation queue
          </Link>

          <section className="grid grid-cols-1 gap-4 rounded-xl border border-[#E8EBE6] bg-white p-5 sm:grid-cols-4">
            <Field label="Customer" value={invoice.matchedCustomerName ?? invoice.customerName ?? "Unknown"} sub={invoice.customerSapCode} />
            <Field label="Invoice date" value={invoice.invoiceDate ? new Date(invoice.invoiceDate).toLocaleDateString("en-GB", { timeZone: "Africa/Harare" }) : "-"} />
            <Field label="SalesFlow order" value={invoice.matchedOrderReference ?? "Not fully resolved"} link={invoice.matchedOrderId ? `/orders/${invoice.matchedOrderId}` : undefined} />
            <Field label="Total" value={invoice.total ? formatCurrencyAmount(invoice.currencyCode, invoice.total) : "-"} />
            <Field label="PO number (Reference / Vendor Inv#)" value={invoice.sapOrderReference ?? "-"} />
            <Field label="Document status (raw)" value={invoice.documentStatusRaw ?? "-"} />
            <Field label="Import batch" value={invoice.importBatchFileName} />
            <Field label="Imported" value={new Date(invoice.createdAt).toLocaleString("en-GB", { timeZone: "Africa/Harare" })} />
          </section>

          {offer && <CreateOrderFromInvoice invoiceId={invoice.id} offer={offer} />}
          {copy && <UndoOrderFromInvoice invoiceId={invoice.id} orderId={copy.id} reference={copy.reference} />}

          {canMove && <ChangeOrder key={meta?.assignedOrder?.id ?? "none"} invoiceId={invoice.id} current={meta?.assignedOrder?.id ?? null} choices={orders.map((o) => ({ id: o.id, label: `PO ${o.customerPoReference ?? "none"} · ${o.reference}` }))} />}

          <section className="overflow-hidden rounded-xl border border-[#E8EBE6] bg-white">
            <div className="border-b border-gray-100 px-6 py-4">
              <h2 className="text-sm font-bold text-[#17251E]">Invoice Lines</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="border-y border-gray-100 bg-gray-50/70">
                    <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">SAP item</th>
                    <th className="px-6 py-3 text-right text-[10px] font-semibold uppercase tracking-wider text-gray-500">Invoiced qty</th>
                    <th className="px-6 py-3 text-right text-[10px] font-semibold uppercase tracking-wider text-gray-500">Authorized</th>
                    <th className="px-6 py-3 text-right text-[10px] font-semibold uppercase tracking-wider text-gray-500">Remaining</th>
                    <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">Order line status</th>
                    <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">Match status</th>
                    <th className="px-6 py-3" />
                  </tr>
                </thead>
                <tbody>
                  {invoice.lines.map((line) => (
                    <tr key={line.id} className="border-b border-gray-50">
                      <td className="px-6 py-4 text-xs text-gray-600">
                        <p className="font-mono font-medium text-gray-700">{line.sapItemCode ?? "-"}</p>
                        {line.sapItemDescription && <p className="text-[10px] text-gray-500">{line.sapItemDescription}</p>}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-right text-xs text-gray-600">{line.quantityInvoiced}</td>
                      <td className="whitespace-nowrap px-6 py-4 text-right text-xs text-gray-600">{line.authorizedQuantity ?? "-"}</td>
                      <td className="whitespace-nowrap px-6 py-4 text-right text-xs text-gray-600">{line.remainingQuantity ?? "-"}</td>
                      <td className="whitespace-nowrap px-6 py-4">
                        {line.orderLineStatus && (
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${ORDER_LINE_INVOICE_STATUS_STYLES[line.orderLineStatus]}`}>
                            {ORDER_LINE_INVOICE_STATUS_LABELS[line.orderLineStatus]}
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4">
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${INVOICE_LINE_MATCH_STATUS_STYLES[line.matchStatus] ?? "bg-gray-100 text-gray-500"}`}>
                          {INVOICE_LINE_MATCH_STATUS_LABELS[line.matchStatus] ?? line.matchStatus}
                        </span>
                        {line.matchedOrderReference && (
                          <p className="mt-1 text-[10px] text-gray-500">
                            <Link href={`/orders/${line.matchedOrderId}`} className="hover:underline">
                              {line.matchedOrderReference}
                            </Link>
                          </p>
                        )}
                        {line.matchNote && <p className="mt-1 text-[10px] text-gray-500">{line.matchNote}</p>}
                        {line.matchedByName && line.matchedAt && (
                          <p className="text-[10px] text-gray-300">
                            {line.matchedByName} · {new Date(line.matchedAt).toLocaleString("en-GB", { timeZone: "Africa/Harare" })}
                          </p>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-right">
                        {canReconcile && (
                          <ReconciliationPanel
                            invoiceId={invoice.id}
                            lineId={line.id}
                            matchStatus={line.matchStatus}
                            matchedCustomerId={invoice.matchedCustomerId}
                          />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Milestone 51: SAP cancellations (a corrected invoice is uploaded as a new one). */}
          {meta?.cancelledAt ? (
            <p className="rounded-xl border border-[#E8EBE6] bg-white px-5 py-3 text-xs text-[#5E6B63]">
              Recorded as cancelled in SAP by {meta.cancelledBy?.name ?? "—"} on {meta.cancelledAt.toLocaleString("en-GB", { timeZone: "Africa/Harare" })}: {invoice.documentStatusRaw}
            </p>
          ) : canVerify && meta && !invoice.isCancelledOrReversed && meta.source !== "SALESFLOW_RECORD" ? (
            <CancelInSap invoiceId={invoice.id} sapDocNum={invoice.sapDocNum} />
          ) : null}

          <DeliveryOutcomePanel invoiceId={invoice.id} matchedCustomerId={invoice.matchedCustomerId} lines={invoice.lines} />

          <section className="rounded-xl border border-[#E8EBE6] bg-white p-5">
            <h2 className="text-sm font-bold text-[#17251E]">Reconciliation Notes</h2>
            {canReconcile ? (
              <ReconciliationNoteForm invoiceId={invoice.id} initialNote={invoice.reconciliationNotes} />
            ) : (
              <p className="mt-2 text-xs text-gray-500">{invoice.reconciliationNotes ?? "No notes recorded."}</p>
            )}
          </section>

          <footer className="flex items-center justify-between pb-2 text-[10px] text-gray-500">
            <p>Willsgrove SalesFlow © 2026</p>
            <p>Sales Operations Platform · Harare</p>
          </footer>
        </div>
      </main>
    </div>
  );
}

function Field({ label, value, sub, link }: { label: string; value: string; sub?: string | null; link?: string }) {
  return (
    <div>
      <p className="text-[10px] uppercase tracking-wider text-gray-500">{label}</p>
      {link ? (
        <Link href={link} className="mt-0.5 block text-sm font-semibold text-[#173D2E] hover:underline">
          {value}
        </Link>
      ) : (
        <p className="mt-0.5 text-sm font-semibold text-gray-700">{value}</p>
      )}
      {sub && <p className="text-[10px] text-gray-500">{sub}</p>}
    </div>
  );
}
