import Link from "next/link";
import { redirect } from "next/navigation";
import { AlertTriangle, CheckCircle2, Clock } from "lucide-react";
import { getCurrentUser } from "@/lib/auth/current-user";
import { Trail } from "@/components/system/trail";
import { PageHeader } from "@/components/system/page-header";
import { listInvoicingQueue, type QueueRow } from "@/lib/invoice-first/compare";
import Sidebar from "../components/sidebar";

/**
 * Milestone 57 -- invoicing & comparison. The two waiting lists of the invoice-first flow, earliest delivery first:
 *   Waiting for the SAP invoice   sent to invoicing (forms printed); the invoice is found by the customer's PO
 *   Waiting for comparison        an invoice is on file; compare it with the order and confirm
 * A confirmed order moves to Ready to dispatch.
 */
export const instant = false;

const harare = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Harare" });
const day = (d: string | null) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "Not given");

function QueueTable({ id, title, rows, empty, comparison }: { id: string; title: string; rows: QueueRow[]; empty: string; comparison: boolean }) {
  return (
    <section aria-labelledby={id} className="rounded-xl border border-[#E8EBE6] bg-white">
      <h3 id={id} className="border-b border-[#E8EBE6] px-4 py-2.5 text-sm font-semibold text-[#17251E]">
        {title} ({rows.length})
      </h3>
      {rows.length === 0 ? (
        <p className="px-4 py-4 text-sm text-[#5E6B63]">{empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead className="bg-[#F7F8F6] text-[10px] uppercase tracking-wide text-[#5E6B63]">
              <tr>
                <th className="px-4 py-2">Order</th>
                <th className="px-3 py-2">Customer PO</th>
                <th className="px-3 py-2">Delivery date</th>
                <th className="px-3 py-2">Sent to invoicing</th>
                <th className="px-3 py-2">{comparison ? "SAP invoice" : "Status"}</th>
                <th className="px-4 py-2"><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.orderId} className="border-t border-[#F0F2EE] align-top">
                  <td className="px-4 py-2">
                    <Link href={`/orders/${r.orderId}`} className="font-semibold text-[#173D2E] hover:underline">{r.reference}</Link>
                    {r.isDemo ? <span className="ml-1 rounded-full bg-gray-100 px-1.5 text-[9px] font-semibold text-gray-500">Demo</span> : null}
                    <span className="block text-[11px] text-[#5E6B63]">{r.customerName}</span>
                  </td>
                  <td className="px-3 py-2 font-mono">{r.customerPoReference ?? "—"}</td>
                  <td className="px-3 py-2">{day(r.requestedDeliveryDate)}</td>
                  <td className="px-3 py-2">
                    {harare(r.sentToInvoicingAt)}
                    {r.sentByName ? <span className="block text-[11px] text-[#5E6B63]">by {r.sentByName}</span> : null}
                  </td>
                  <td className="px-3 py-2">
                    {comparison ? (
                      <>
                        <span className="font-mono">{r.invoiceNumbers.join(", ")}</span>
                        {r.needsAttention === null ? (
                          <span className="block text-[11px] text-[#5E6B63]">Open to see the differences</span>
                        ) : r.needsAttention > 0 ? (
                          <span className="mt-0.5 flex items-center gap-1 text-[11px] font-semibold text-amber-900"><AlertTriangle size={12} aria-hidden /> {r.needsAttention} to explain or match</span>
                        ) : (
                          <span className="mt-0.5 flex items-center gap-1 text-[11px] font-semibold text-emerald-800"><CheckCircle2 size={12} aria-hidden /> Ready to confirm</span>
                        )}
                      </>
                    ) : (
                      <span className="flex items-center gap-1 text-[#5E6B63]"><Clock size={12} aria-hidden /> Waiting for the SAP invoice</span>
                    )}
                  </td>
                  <td className="px-4 py-2 text-right">
                    {comparison ? (
                      <Link href={`/invoicing/${r.orderId}`} className="inline-flex rounded-lg bg-[#173D2E] px-3 py-1.5 text-[11px] font-semibold text-white hover:brightness-110">Compare</Link>
                    ) : (
                      <Link href={`/invoice-reconciliation/uploads?orderId=${r.orderId}`} className="inline-flex rounded-lg border border-[#D9E2D3] px-3 py-1.5 text-[11px] font-semibold text-[#173D2E] hover:bg-[#F7FAF4]">Upload SAP invoice</Link>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default async function InvoicingPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  let data: Awaited<ReturnType<typeof listInvoicingQueue>> | null = null;
  try {
    data = await listInvoicingQueue();
  } catch (error) {
    console.error("Invoicing queue failed:", error);
  }
  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-[260px]">
        <header className="sticky top-0 z-30 flex h-[76px] items-center border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Fulfil", "Invoicing & comparison"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Invoicing &amp; comparison</h2>
          </div>
        </header>
        <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
          <PageHeader
            title="Orders waiting for invoicing"
            purpose="Orders sent to invoicing, earliest delivery date first. Once the SAP invoice is on file (found by the customer's PO), compare it with the order, give a reason for every difference and confirm. Confirmed orders move to Ready to dispatch."
          />
          {!data ? (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">This list could not be loaded. Try again.</p>
          ) : (
            <>
              <QueueTable id="cmp-h" title="Waiting for comparison" rows={data.awaitingComparison} empty="No order has an invoice waiting to be compared." comparison />
              <QueueTable id="inv-h" title="Waiting for the SAP invoice" rows={data.awaitingInvoice} empty="No order is waiting for its SAP invoice." comparison={false} />
              {data.truncated ? <p className="text-xs text-[#5E6B63]">Only the first 200 orders are listed.</p> : null}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
