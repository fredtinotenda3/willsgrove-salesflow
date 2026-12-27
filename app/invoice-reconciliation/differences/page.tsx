import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { Trail } from "@/components/system/trail";
import { PageHeader } from "@/components/system/page-header";
import { listDifferences } from "@/lib/invoice-differences/service";
import { REASON_LABELS, STATUS_LABELS } from "@/lib/invoice-differences/core";
import Sidebar from "../../components/sidebar";

/**
 * Milestone 51 -- every order line whose invoiced quantity still needs a person: an unexplained or over-invoiced
 * difference, a reason given for quantities that have since changed, or an invoice in another unit; plus invoice
 * lines that are on an order's invoice but not on the order. Reasons are recorded on the order page.
 */
export const instant = false;

const q = (v: string | null) => (v === null ? "—" : Number(v).toLocaleString("en-GB", { maximumFractionDigits: 4 }));

export default async function InvoiceDifferencesPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  let data: Awaited<ReturnType<typeof listDifferences>> | null = null;
  try {
    data = await listDifferences();
  } catch (error) {
    console.error("Invoice differences failed:", error);
  }

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-[260px]">
        <header className="sticky top-0 z-30 flex h-[76px] items-center border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Other pages", "Invoice reconciliation", "Ordered vs invoiced"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Ordered vs invoiced</h2>
          </div>
        </header>
        <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
          <PageHeader
            title="Differences to explain"
            purpose="Order lines where the SAP invoice does not match what was ordered, and no reason has been recorded yet. Open the order to record why. A difference is never assumed to be a stock shortage."
          />
          {!data ? (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">This list could not be loaded. Try again.</p>
          ) : (
            <>
              <p className="text-xs text-[#5E6B63]">
                Checked {data.ordersChecked} order{data.ordersChecked === 1 ? "" : "s"} with SAP invoices from the last 120 days{data.truncated ? " (the most recent ones; older orders are not listed here)" : ""}.
              </p>
              <section aria-labelledby="lines-h" className="rounded-xl border border-[#E8EBE6] bg-white">
                <h3 id="lines-h" className="border-b border-[#E8EBE6] px-4 py-2.5 text-sm font-semibold text-[#17251E]">
                  Lines needing a reason ({data.rows.length})
                </h3>
                {data.rows.length === 0 ? (
                  <p className="px-4 py-4 text-sm text-[#5E6B63]">Nothing to explain.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[820px] text-left text-xs">
                      <thead className="bg-[#F7F8F6] text-[10px] uppercase tracking-wide text-[#5E6B63]">
                        <tr>
                          <th className="px-4 py-2">Order</th>
                          <th className="px-3 py-2">Line</th>
                          <th className="px-3 py-2 text-right">Ordered</th>
                          <th className="px-3 py-2 text-right">Supplied on paper</th>
                          <th className="px-3 py-2 text-right">Invoiced</th>
                          <th className="px-4 py-2">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.rows.map((r) => (
                          <tr key={r.line.orderLineId} className="border-t border-[#F0F2EE]">
                            <td className="px-4 py-2">
                              <Link href={`/orders/${r.orderId}`} className="font-semibold text-[#173D2E] hover:underline">
                                {r.reference}
                              </Link>
                              <span className="block text-[11px] text-[#5E6B63]">
                                {r.customerName}
                                {r.customerPoReference ? ` · PO ${r.customerPoReference}` : ""}
                              </span>
                            </td>
                            <td className="px-3 py-2">
                              {r.line.lineNumber}. {r.line.description}
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums">{q(r.line.ordered)} {r.line.unit}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{q(r.line.picked)}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{q(r.line.invoiced)}</td>
                            <td className="px-4 py-2 font-semibold text-amber-900">
                              {STATUS_LABELS[r.line.status]}
                              {r.line.latest ? <span className="block text-[11px] font-normal text-[#5E6B63]">Was: {REASON_LABELS[r.line.latest.reason]}</span> : null}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
              <section aria-labelledby="extras-h" className="rounded-xl border border-[#E8EBE6] bg-white">
                <h3 id="extras-h" className="border-b border-[#E8EBE6] px-4 py-2.5 text-sm font-semibold text-[#17251E]">
                  On an invoice, not on the order ({data.extras.length})
                </h3>
                {data.extras.length === 0 ? (
                  <p className="px-4 py-4 text-sm text-[#5E6B63]">None.</p>
                ) : (
                  <ul className="divide-y divide-[#F0F2EE] text-xs">
                    {data.extras.map((e) => (
                      <li key={`${e.invoiceId}-${e.lineNumber}`} className="px-4 py-2">
                        <Link href={`/invoice-reconciliation/${e.invoiceId}`} className="font-mono font-semibold text-[#173D2E] hover:underline">
                          {e.sapDocNum}
                        </Link>{" "}
                        line {e.lineNumber}: {e.sapItemCode ?? "no code"} {e.description} · {q(e.quantity)} {e.unit} · order{" "}
                        <Link href={`/orders/${e.orderId}`} className="hover:underline">
                          {e.reference}
                        </Link>{" "}
                        ({e.customerName})
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
