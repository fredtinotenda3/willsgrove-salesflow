import { Trail } from "@/components/system/trail";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { listUnfulfilledDemands } from "@/lib/lost-sales/queries";
import { getSupplyShortfall, harareWindow } from "@/lib/reporting/supply-shortfall";
import { isValidDateOnlyString } from "@/lib/dates";
import SupplyShortfallTable from "../components/supply-shortfall-table";
import {
  UNFULFILLED_DEMAND_STATUS_LABELS,
  UNFULFILLED_DEMAND_STATUS_STYLES,
} from "@/lib/lost-sales/display";
import { unfulfilledDemandStatusValues } from "@/lib/lost-sales/validation";
import { initialsFor, avatarColorFor } from "@/lib/order-display";
import Sidebar from "../components/sidebar";
import { formatCurrencyAmount } from "@/lib/format/currency";
import { TrendingDown, ChevronRight, ChevronLeft, Ban, Download } from "lucide-react";

/**
 * Milestone 4, rebuilt in M58: first the combined product table (ordered, supplied and short, each with its sales
 * value at the unit price), then the individual shortage records behind it.
 */
export const instant = false;

const PAGE_SIZE = 10;

type RouteParams = { searchParams: Promise<{ page?: string; status?: string; from?: string; to?: string; short?: string }> };

export default async function LostSalesPage({ searchParams }: RouteParams) {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  const resolved = await searchParams;
  const requestedPage = Number(resolved.page);
  const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const status =
    resolved.status && unfulfilledDemandStatusValues.includes(resolved.status as (typeof unfulfilledDemandStatusValues)[number])
      ? resolved.status
      : undefined;

  const window = harareWindow(90);
  const dateFrom = resolved.from && isValidDateOnlyString(resolved.from) ? resolved.from : window.dateFrom;
  const dateTo = resolved.to && isValidDateOnlyString(resolved.to) ? resolved.to : window.dateTo;
  const onlyShort = resolved.short === "1";

  const [{ demands, pagination }, supply] = await Promise.all([listUnfulfilledDemands({ page, pageSize: PAGE_SIZE, status }), getSupplyShortfall({ dateFrom, dateTo })]);
  const productRows = onlyShort ? supply.rows.filter((r) => r.shortQty > 0) : supply.rows;
  const rangeQuery = `from=${dateFrom}&to=${dateTo}${onlyShort ? "&short=1" : ""}`;

  const statusQuery = (targetStatus: string | undefined) => `${targetStatus ? `&status=${targetStatus}` : ""}&${rangeQuery}`;

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />

      <main className="min-h-screen md:pl-[260px]">
        <header className="sticky top-0 z-30 flex h-[76px] items-center justify-between border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Results", "Lost sales"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Lost-Sales Management</h2>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/lost-sales/returned-goods"
              className="flex items-center gap-2 rounded-xl border border-[#D7E0D5] px-4 py-2 text-xs font-semibold text-[#17251E] transition hover:bg-gray-50"
            >
              <Ban size={14} />
              Confirmed Loss (Returned Goods)
            </Link>
            <Link
              href="/lost-sales/analytics"
              className="flex items-center gap-2 rounded-xl border border-[#D7E0D5] px-4 py-2 text-xs font-semibold text-[#17251E] transition hover:bg-gray-50"
            >
              <TrendingDown size={14} />
              View analytics
            </Link>
          </div>
        </header>

        <div className="space-y-6 p-8">
          <section aria-labelledby="supply-h" className="rounded-lg border border-[#C9D2C9] bg-white">
            <div className="flex flex-wrap items-end justify-between gap-3 px-4 py-3">
              <div>
                <h1 id="supply-h" className="text-lg font-bold text-[#17251E]">What was ordered, supplied and lost, by product</h1>
                <p className="text-xs text-gray-600">Orders received {supply.dateFrom} to {supply.dateTo}. Sales before VAT where SAP shows it; credit notes are not deducted.</p>
              </div>
              <form method="get" className="flex flex-wrap items-end gap-2 text-xs">
                <label className="flex flex-col font-semibold text-gray-700">From<input type="date" name="from" defaultValue={dateFrom} className="rounded-md border border-gray-300 px-2 py-1.5 font-normal" /></label>
                <label className="flex flex-col font-semibold text-gray-700">To<input type="date" name="to" defaultValue={dateTo} className="rounded-md border border-gray-300 px-2 py-1.5 font-normal" /></label>
                <label className="flex items-center gap-1.5 py-2 font-semibold text-gray-700"><input type="checkbox" name="short" value="1" defaultChecked={onlyShort} /> Only short products (to buy)</label>
                <button type="submit" className="rounded-md bg-[#173D2E] px-3 py-2 font-semibold text-white">Show</button>
                <a href={`/api/lost-sales/supply-export?${rangeQuery}`} className="flex items-center gap-1.5 rounded-md border border-gray-300 px-3 py-2 font-semibold text-gray-700">
                  <Download size={13} aria-hidden /> CSV
                </a>
              </form>
            </div>
            {supply.truncated ? <p role="status" className="border-t border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">This period has too many lines to show in full. Choose a shorter one.</p> : null}
            <SupplyShortfallTable rows={productRows} totals={onlyShort ? [] : supply.totals} showMoney caption="Ordered, supplied and short quantities and sales by product" />
          </section>

          <h2 className="text-sm font-bold text-[#17251E]">Shortage records, order by order</h2>

          <section className="flex flex-wrap items-center gap-2">
            <Link
              href={`/lost-sales?${rangeQuery}`}
              className={`rounded-full px-3 py-1.5 text-[11px] font-semibold ${
                !status ? "bg-[#173D2E] text-white" : "bg-white text-gray-500 border border-gray-200"
              }`}
            >
              All
            </Link>
            {unfulfilledDemandStatusValues.map((value) => (
              <Link
                key={value}
                href={`/lost-sales?page=1${statusQuery(value)}`}
                className={`rounded-full px-3 py-1.5 text-[11px] font-semibold ${
                  status === value ? "bg-[#173D2E] text-white" : "bg-white text-gray-500 border border-gray-200"
                }`}
              >
                {UNFULFILLED_DEMAND_STATUS_LABELS[value] ?? value}
              </Link>
            ))}
          </section>

          <section className="overflow-hidden rounded-xl border border-[#E8EBE6] bg-white">
            {demands.length === 0 ? (
              <div className="px-6 py-14 text-center">
                <TrendingDown size={28} className="mx-auto text-gray-300" />
                <p className="mt-3 text-sm font-semibold text-gray-600">Nothing here</p>
                <p className="mt-1 text-xs text-gray-500">
                  No shortage records match this filter. A record is created when an order is compared with its invoice and
                  something ordered was not supplied.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-y border-gray-100 bg-gray-50/70">
                      <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">Order</th>
                      <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">Customer</th>
                      <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">Product</th>
                      <th className="px-6 py-3 text-right text-[10px] font-semibold uppercase tracking-wider text-gray-500">Requested</th>
                      <th className="px-6 py-3 text-right text-[10px] font-semibold uppercase tracking-wider text-gray-500">Unavailable</th>
                      <th className="px-6 py-3 text-right text-[10px] font-semibold uppercase tracking-wider text-gray-500">Outstanding</th>
                      <th className="px-6 py-3 text-right text-[10px] font-semibold uppercase tracking-wider text-gray-500">Lost qty</th>
                      <th className="px-6 py-3 text-right text-[10px] font-semibold uppercase tracking-wider text-gray-500">Unit price</th>
                      <th className="px-6 py-3 text-right text-[10px] font-semibold uppercase tracking-wider text-gray-500">Lost Value</th>
                      <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">Status</th>
                      <th className="px-6 py-3" />
                    </tr>
                  </thead>
                  <tbody>
                    {demands.map((demand) => (
                      <tr key={demand.id} className="border-b border-gray-50">
                        <td className="whitespace-nowrap px-6 py-4">
                          <Link href={`/orders/${demand.orderId}`} className="text-xs font-semibold text-[#173D2E] hover:underline">
                            {demand.orderReference}
                          </Link>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-2">
                            <div
                              className={`flex h-7 w-7 items-center justify-center rounded-lg text-[10px] font-bold ${avatarColorFor(demand.customerName)}`}
                            >
                              {initialsFor(demand.customerName)}
                            </div>
                            <span className="text-xs font-medium text-gray-700">{demand.customerName}</span>
                          </div>
                        </td>
                        <td className="px-6 py-4 text-xs text-gray-600">
                          <p className="font-medium text-gray-700">{demand.productDescriptionSnapshot}</p>
                          {demand.sapItemCodeSnapshot && <p className="text-[10px] text-gray-500">{demand.sapItemCodeSnapshot}</p>}
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-right text-xs text-gray-600">{demand.requestedQuantity}</td>
                        <td className="whitespace-nowrap px-6 py-4 text-right text-xs text-gray-600">{demand.unavailableQuantity}</td>
                        <td className="whitespace-nowrap px-6 py-4 text-right text-xs text-gray-600">{demand.outstandingQuantity}</td>
                        <td className="whitespace-nowrap px-6 py-4 text-right text-xs text-gray-600">{demand.confirmedLostQuantity}</td>
                        <td className="whitespace-nowrap px-6 py-4 text-right text-xs text-gray-600">
                          {demand.estimatedUnitPrice !== null ? formatCurrencyAmount(demand.currencyCode, demand.estimatedUnitPrice) : <span className="text-gray-300">--</span>}
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-right text-xs font-semibold text-gray-700">
                          {/* Real-world fix ("lost sales... show unit price/currency, confirm
                              valuation methodology"): "Lost Value" (renamed from "Est. Value")
                              is quantity x unit price, resolved once at creation from either
                              this order line's own price (approved, falling back to the price
                              entered at order creation) or the customer's price list -- never
                              a guessed figure (see resolveEstimatedLostSaleValue's own
                              comment). The tooltip states which of the two it came from and
                              the unit price it was computed from, so the methodology is never
                              hidden behind a single number. */}
                          {demand.estimatedValue !== null ? (
                            <span
                              title={`${demand.confirmedLostQuantity} x ${formatCurrencyAmount(demand.currencyCode, demand.estimatedUnitPrice)} -- priced from ${
                                demand.estimatedValueSource === "ORDER_LINE_APPROVED_PRICE"
                                  ? "this order line's own price (approved price, or the price entered at order creation if none was separately approved)"
                                  : "the customer's assigned price list"
                              }`}
                            >
                              {formatCurrencyAmount(demand.currencyCode, demand.estimatedValue)}
                            </span>
                          ) : (
                            <span className="text-gray-300">--</span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-6 py-4">
                          <span
                            className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${
                              UNFULFILLED_DEMAND_STATUS_STYLES[demand.status] ?? "bg-gray-100 text-gray-500"
                            }`}
                          >
                            {UNFULFILLED_DEMAND_STATUS_LABELS[demand.status] ?? demand.status}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-right">
                          <Link
                            href={`/lost-sales/${demand.id}`}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-gray-500 hover:text-[#173D2E]"
                          >
                            Open
                            <ChevronRight size={13} />
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {pagination.totalPages > 1 && (
            <nav className="flex items-center justify-between">
              <Link
                href={`/lost-sales?page=${Math.max(1, page - 1)}${statusQuery(status)}`}
                aria-disabled={page <= 1}
                className={`flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-2 text-xs font-semibold text-gray-600 transition hover:bg-gray-50 ${
                  page <= 1 ? "pointer-events-none opacity-40" : ""
                }`}
              >
                <ChevronLeft size={14} />
                Previous
              </Link>
              <p className="text-xs text-gray-500">
                Page {pagination.page} of {pagination.totalPages}
              </p>
              <Link
                href={`/lost-sales?page=${Math.min(pagination.totalPages, page + 1)}${statusQuery(status)}`}
                aria-disabled={page >= pagination.totalPages}
                className={`flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-2 text-xs font-semibold text-gray-600 transition hover:bg-gray-50 ${
                  page >= pagination.totalPages ? "pointer-events-none opacity-40" : ""
                }`}
              >
                Next
                <ChevronRight size={14} />
              </Link>
            </nav>
          )}

          <footer className="flex items-center justify-between pb-2 text-[10px] text-gray-500">
            <p>Willsgrove SalesFlow © 2026</p>
            <p>Sales Operations Platform · Harare</p>
          </footer>
        </div>
      </main>
    </div>
  );
}
