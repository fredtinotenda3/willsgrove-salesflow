import Link from "next/link";
import { redirect } from "next/navigation";
import { AlertTriangle, CheckCircle2, Clock, Send } from "lucide-react";
import { getCurrentUser } from "@/lib/auth/current-user";
import { Trail } from "@/components/system/trail";
import { XL } from "@/app/components/excel-table";
import { listComparisonQueue, type QueueRow } from "@/lib/invoice-first/compare";
import { formatCurrencyAmount } from "@/lib/format/currency";
import { listComparedOrders, type ComparedOrder } from "@/lib/invoice-first/reopen";
import { mayVerifyInvoices } from "@/lib/invoice-documents/access";
import Sidebar from "../components/sidebar";
import { ComparedOrders, ConfirmReady } from "./bulk-actions";

/**
 * M57/M58 -- every order not yet compared with its SAP invoice, in one sheet: ready to compare first, then waiting
 * for the invoice, then not yet sent to invoicing; earliest delivery date first inside each. A confirmed order moves
 * to Ready to dispatch.
 */
export const instant = false;

const day = (d: string | null) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "Not given");

const cell = "border border-[#D9DED9] px-3 py-2 align-middle text-[#17251E]";
const head = `${XL.th} py-2.5`;
const primary = "inline-flex whitespace-nowrap rounded-lg bg-[#173D2E] px-3 py-1.5 text-[11px] font-semibold text-white hover:brightness-110";
const secondary = "inline-flex whitespace-nowrap rounded-lg border border-[#C9D5C3] px-3 py-1.5 text-[11px] font-semibold text-[#173D2E] hover:bg-[#F7FAF4]";

function Stage({ r }: { r: QueueRow }) {
  if (r.stage === "NOT_SENT") return <span className="inline-flex items-center gap-1 font-semibold text-gray-700"><Send size={12} aria-hidden /> Not sent to invoicing</span>;
  if (r.stage === "WAITING_FOR_INVOICE") return <span className="inline-flex items-center gap-1 font-semibold text-sky-800"><Clock size={12} aria-hidden /> Waiting for SAP invoice</span>;
  return (
    <>
      <span className="font-mono font-semibold">Invoice {r.invoiceNumbers.join(", ")}</span>
      {r.needsAttention === null ? null : r.needsAttention > 0 ? (
        <span className="mt-0.5 flex items-center gap-1 font-semibold text-amber-900"><AlertTriangle size={12} aria-hidden /> {r.needsAttention} to explain or match</span>
      ) : (
        <span className="mt-0.5 flex items-center gap-1 font-semibold text-emerald-800"><CheckCircle2 size={12} aria-hidden /> Ready to confirm</span>
      )}
    </>
  );
}

export default async function InvoicingPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  let data: Awaited<ReturnType<typeof listComparisonQueue>> | null = null;
  try {
    data = await listComparisonQueue();
  } catch (error) {
    console.error("Comparison queue failed:", error);
  }
  let compared: ComparedOrder[] = [];
  let canConfirm = false;
  try {
    [compared, canConfirm] = await Promise.all([listComparedOrders(), mayVerifyInvoices(user)]);
  } catch (error) {
    console.error("Compared orders failed:", error);
  }
  const ready = (data?.rows ?? []).filter((r) => r.stage === "READY_TO_COMPARE" && r.needsAttention === 0).map((r) => ({ orderId: r.orderId, reference: r.reference }));
  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-[260px]">
        <header className="sticky top-0 z-30 flex h-[76px] items-center justify-between border-b border-[#E8EBE6] bg-white px-4 pl-20 sm:px-8 md:pl-8">
          <div>
            <Trail parts={["Fulfil", "Waiting for comparison"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Waiting for comparison</h2>
          </div>
          {data ? <p className="text-sm font-bold text-[#17251E]">{data.total} order{data.total === 1 ? "" : "s"}</p> : null}
        </header>
        <div className="space-y-3 p-4 sm:p-6">
          <p className="text-xs"><Link href="/invoice-reconciliation/uploads" className="font-semibold text-[#173D2E] underline">Upload SAP invoices (one or many)</Link></p>
          {canConfirm ? <ConfirmReady orders={ready} /> : null}
          {!data ? (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">This list could not be loaded. Try again.</p>
          ) : data.rows.length === 0 ? (
            <p className="rounded-xl border border-[#E8EBE6] bg-white px-4 py-6 text-sm text-[#5E6B63]">No order is waiting to be compared.</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-[#D9DED9] bg-white">
              <table className="w-full min-w-[980px] border-collapse text-xs tabular-nums">
                <thead>
                  <tr>
                    <th scope="col" className={head}>#</th>
                    <th scope="col" className={head}>Order</th>
                    <th scope="col" className={head}>Customer</th>
                    <th scope="col" className={head}>Customer PO</th>
                    <th scope="col" className={head}>Delivery date</th>
                    <th scope="col" className={head}>Lines</th>
                    <th scope="col" className={head}>Order value</th>
                    <th scope="col" className={head}>Stage</th>
                    <th scope="col" className={head}>Next step</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r, i) => (
                    <tr key={r.orderId} className={XL.row}>
                      <td className={XL.num}>{i + 1}</td>
                      <td className={`${cell} whitespace-nowrap`}>
                        <Link href={`/orders/${r.orderId}`} className="font-semibold text-[#173D2E] underline underline-offset-2">{r.reference}</Link>
                        {r.isDemo ? <span className="ml-1 rounded-full bg-gray-100 px-1.5 text-[9px] font-semibold text-gray-500">Demo</span> : null}
                      </td>
                      <td className={`${cell} font-medium`}>{r.customerName}</td>
                      <td className={`${cell} font-mono`}>{r.customerPoReference ?? <span className="font-sans font-semibold text-red-700">Missing</span>}</td>
                      <td className={`${cell} whitespace-nowrap`}>{day(r.requestedDeliveryDate)}</td>
                      <td className={`${cell} text-right`}>{r.lineCount}</td>
                      <td className={`${cell} whitespace-nowrap text-right`}>
                        {formatCurrencyAmount(r.currency, r.orderedValue)}
                        {r.unpricedLines > 0 ? <span className="block font-semibold text-red-700">{r.unpricedLines} without a price</span> : null}
                      </td>
                      <td className={cell}><Stage r={r} /></td>
                      <td className={`${cell} text-center`}>
                        {r.stage === "READY_TO_COMPARE" ? (
                          <Link href={`/invoicing/${r.orderId}`} className={primary}>Compare</Link>
                        ) : r.stage === "WAITING_FOR_INVOICE" ? (
                          <Link href={`/invoice-reconciliation/uploads?orderId=${r.orderId}`} className={secondary}>Upload SAP invoice</Link>
                        ) : (
                          <span className="inline-flex flex-wrap justify-center gap-1">
                            <Link href={`/orders/${r.orderId}`} className={secondary}>Send to invoicing</Link>
                            <Link href={`/invoice-reconciliation/uploads?orderId=${r.orderId}`} className={secondary}>Upload invoice</Link>
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data?.truncated ? <p className="text-xs text-[#5E6B63]">Only the first {data.rows.length} of {data.total} orders are listed, earliest delivery date first.</p> : null}
          <ComparedOrders orders={compared} canReset={canConfirm} />
        </div>
      </main>
    </div>
  );
}
