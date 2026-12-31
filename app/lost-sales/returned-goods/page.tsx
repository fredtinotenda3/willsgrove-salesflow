import { Trail } from "@/components/system/trail";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { listDeliveryReturnRows, getDeliveryReturnSummary } from "@/lib/lost-sales/delivery-returns";
import { getReturnedGoodsLostSalesValue } from "@/lib/returns-credits/lost-sale-analytics";
import { getWriteOffs } from "@/lib/lost-sales/write-offs";
import { DEFINITIONS } from "@/lib/metrics/definitions";
import { addDays, localDate, startOfLocalDay } from "@/lib/director/period";
import { hasPricePermission } from "@/lib/pricing/access";
import { loadPriceActor } from "@/lib/pricing/guard";
import { CLAIM_LINE_REASON_CATEGORY_LABELS, type AnyStoredClaimLineReasonCategory } from "@/lib/invoice-claims/validation";
import Sidebar from "../../components/sidebar";
import { PackageX, RotateCcw } from "lucide-react";
import { formatCurrencyAmount } from "@/lib/format/currency";

/**
 * Returned goods: every line rejected at delivery, with what it was sold for. M91: that value is not the loss. The loss
 * is what was thrown away, at purchase cost (lib/lost-sales/write-offs.ts), and what was never supplied is on the lost
 * sales page; the two are not added together.
 */
export const instant = false;

const PAGE_SIZE = 10;

type RouteParams = { searchParams: Promise<{ page?: string; customerId?: string; from?: string; to?: string }> };

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export default async function ReturnedGoodsPage({ searchParams }: RouteParams) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const params = await searchParams;
  const requestedPage = Number(params.page);
  const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const from = params.from && DATE_ONLY.test(params.from) ? params.from : undefined;
  const to = params.to && DATE_ONLY.test(params.to) ? params.to : undefined;
  const dateRange = {
    ...(from ? { gte: startOfLocalDay(from) } : {}),
    ...(to ? { lt: startOfLocalDay(addDays(to, 1)) } : {}),
  };
  const filters = { includeDemo: false, customerId: params.customerId || undefined, dateRange };

  // Purchase costs are only for people with the prices permission.
  const actor = await loadPriceActor(user.id);
  const canSeeCosts = actor !== null && hasPricePermission(actor);
  const [{ rows, totalMatching }, summary, headline, writeOffs] = await Promise.all([
    listDeliveryReturnRows(filters, { take: PAGE_SIZE, skip: (page - 1) * PAGE_SIZE }),
    getDeliveryReturnSummary(filters),
    getReturnedGoodsLostSalesValue(),
    getWriteOffs(filters, canSeeCosts),
  ]);

  const totalPages = Math.max(1, Math.ceil(totalMatching / PAGE_SIZE));
  const query = (next: number) => {
    const q = new URLSearchParams();
    if (params.customerId) q.set("customerId", params.customerId);
    if (from) q.set("from", from);
    if (to) q.set("to", to);
    q.set("page", String(next));
    return `/lost-sales/returned-goods?${q.toString()}`;
  };

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-[260px]">
        <header className="sticky top-0 z-30 flex h-[76px] items-center justify-between border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Results", "Lost sales"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Returned goods</h2>
          </div>
          <Link href="/lost-sales" className="flex items-center gap-2 rounded-xl border border-[#D7E0D5] px-4 py-2 text-xs font-semibold text-[#17251E] hover:bg-gray-50">
            <PackageX size={14} /> Lost sales
          </Link>
        </header>

        <div className="space-y-6 p-8">
          <section>
            <h1 className="text-2xl font-bold tracking-tight text-[#17251E]">Returned goods</h1>
            <p className="mt-1 text-sm text-gray-500">
              Products rejected at delivery and returned to Willsgrove. Each row is the product-level outcome recorded in Record Delivery:
              ordered, delivered, and returned quantities, with the reason. Goods that were resold or went back to stock are not a loss; goods thrown away are.
            </p>
          </section>

          <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="rounded-xl border border-[#E8EBE6] bg-white p-4">
              <p className="text-xs text-gray-500">Came back, all dates, at selling price</p>
              {headline.byCurrency.length === 0 ? (
                <p className="mt-1 text-lg font-bold text-[#17251E]">0.00</p>
              ) : (
                headline.byCurrency.map((bucket) => (
                  <p key={bucket.currencyCode} className="mt-1 text-lg font-bold text-[#17251E]">
                    {formatCurrencyAmount(bucket.currencyCode, bucket.estimatedValue)}
                  </p>
                ))
              )}
              <p className="mt-1 text-[11px] text-gray-500">
                {headline.sources.deliveryRejections.recordCount} delivery rejection(s)
                {headline.sources.manualReturns.recordCount > 0 ? ` + ${headline.sources.manualReturns.recordCount} legacy manual return(s)` : ""}
                {headline.recordsWithoutEstimate > 0 ? ` · ${headline.recordsWithoutEstimate} without a price are not valued` : ""}
              </p>
            </div>
            <div className="rounded-xl border border-[#E8EBE6] bg-white p-4">
              <p className="text-xs text-gray-500">In this filter</p>
              <p className="mt-1 text-lg font-bold text-[#17251E]">{summary.recordCount} returned line(s)</p>
              {summary.byCurrency.map((bucket) => (
                <p key={bucket.currencyCode} className="text-xs text-gray-500">
                  {formatCurrencyAmount(bucket.currencyCode, bucket.value)}
                </p>
              ))}
              {summary.unpricedRecordCount > 0 && <p className="mt-1 text-[11px] text-amber-700">{summary.unpricedRecordCount} line(s) have no unit price and carry no value (never counted as zero).</p>}
            </div>
            <div className="rounded-xl border border-[#E8EBE6] bg-white p-4" title={DEFINITIONS.thrownAway}>
              <p className="text-xs text-gray-500">The loss: thrown away, in this filter</p>
              <p className="mt-1 text-lg font-bold text-red-800">
                {writeOffs.value !== null ? formatCurrencyAmount("USD", writeOffs.value) : canSeeCosts ? "Cost missing" : `${writeOffs.thrownAwayLines} line(s)`}
              </p>
              <p className="mt-1 text-[11px] text-gray-500">
                {canSeeCosts ? `${writeOffs.thrownAwayLines} line(s), at purchase cost.` : "Recorded as thrown away."}
                {writeOffs.notValuedLines > 0 ? ` ${writeOffs.notValuedLines} have no cost and are not in the figure.` : ""}
              </p>
              {writeOffs.notRecordedLines > 0 ? <p className="mt-1 text-[11px] text-amber-700">{writeOffs.notRecordedLines} line(s): nobody recorded what happened to the goods. Open the order and record it, or the loss stays unknown.</p> : null}
            </div>
          </section>

          <form method="get" className="flex flex-wrap items-end gap-3 rounded-xl border border-[#E8EBE6] bg-white p-4">
            <label className="text-xs text-gray-500">From<input type="date" name="from" defaultValue={from} className="mt-1 block rounded-lg border border-gray-200 px-2 py-1 text-sm" /></label>
            <label className="text-xs text-gray-500">To<input type="date" name="to" defaultValue={to} className="mt-1 block rounded-lg border border-gray-200 px-2 py-1 text-sm" /></label>
            {params.customerId && <input type="hidden" name="customerId" value={params.customerId} />}
            <button type="submit" className="rounded-xl bg-[#173D2E] px-4 py-2 text-xs font-semibold text-white">Apply</button>
            <Link href="/lost-sales/returned-goods" className="text-xs font-semibold text-[#173D2E] hover:underline">Reset</Link>
          </form>

          <section className="overflow-hidden rounded-xl border border-[#E8EBE6] bg-white">
            {rows.length === 0 ? (
              <div className="px-6 py-14 text-center">
                <RotateCcw size={28} className="mx-auto text-gray-300" />
                <p className="mt-3 text-sm font-semibold text-gray-600">No returned goods</p>
                <p className="mt-1 text-xs text-gray-500">Rejected quantities recorded in Record Delivery appear here automatically.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-y border-gray-100 bg-gray-50/70 text-[10px] uppercase tracking-wider text-gray-500">
                      <th className="px-4 py-3">Date</th>
                      <th className="px-4 py-3">Customer</th>
                      <th className="px-4 py-3">Product</th>
                      <th className="px-4 py-3 text-right">Ordered</th>
                      <th className="px-4 py-3 text-right">Delivered</th>
                      <th className="px-4 py-3 text-right">Returned</th>
                      <th className="px-4 py-3 text-right">Unit price</th>
                      <th className="px-4 py-3 text-right">Value</th>
                      <th className="px-4 py-3">Reason</th>
                      <th className="px-4 py-3">Order</th>
                      <th className="px-4 py-3">Claim</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.id} className="border-t border-gray-100 align-top">
                        <td className="px-4 py-3 text-xs text-gray-500">{localDate(row.recordedAt)}</td>
                        <td className="px-4 py-3 text-xs font-semibold text-[#17251E]">{row.customerName}</td>
                        <td className="px-4 py-3 text-xs">{row.description}{row.sapItemCode ? <span className="block text-[10px] text-gray-500">{row.sapItemCode}</span> : null}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{row.orderedQuantity}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{row.deliveredQuantity}</td>
                        <td className="px-4 py-3 text-right font-semibold tabular-nums text-red-700">{row.returnedQuantity}{row.unitOfMeasure ? <span className="ml-1 text-[10px] font-normal text-gray-500">{row.unitOfMeasure}</span> : null}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{row.unitPrice ? formatCurrencyAmount(row.currencyCode, row.unitPrice) : <span className="text-amber-700">No price</span>}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{row.totalValue ? formatCurrencyAmount(row.currencyCode, row.totalValue) : "—"}</td>
                        <td className="px-4 py-3 text-xs">
                          {row.reasonCategory ? CLAIM_LINE_REASON_CATEGORY_LABELS[row.reasonCategory as AnyStoredClaimLineReasonCategory] : (row.reason ?? "—")}
                        </td>
                        <td className="px-4 py-3 text-xs"><Link href={`/orders/${row.orderId}`} className="font-semibold text-[#173D2E] hover:underline">{row.orderReference}</Link></td>
                        <td className="px-4 py-3 text-xs">
                          {row.claimId ? <Link href={`/invoice-claims/${row.claimId}`} className="font-semibold text-[#173D2E] hover:underline">{row.claimReference}</Link> : <span className="text-gray-500">Not yet created</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="flex items-center justify-between border-t border-gray-100 px-6 py-3 text-xs text-gray-500">
              <span>Page {page} of {totalPages} · {totalMatching} line(s)</span>
              <span className="flex gap-3">
                {page > 1 && <Link href={query(page - 1)} className="font-semibold text-[#173D2E] hover:underline">Previous</Link>}
                {page < totalPages && <Link href={query(page + 1)} className="font-semibold text-[#173D2E] hover:underline">Next</Link>}
              </span>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
