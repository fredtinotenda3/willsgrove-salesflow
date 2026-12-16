import Link from "next/link";
import { PagedTable } from "@/app/reports/director/_components/paged-table";
import { basisLabel, type OrderContribution, type TripContribution } from "@/lib/contribution/core";
import type { InvoiceBundle } from "@/lib/contribution/queries";

/**
 * Milestone 19B -- the trip result. "Contribution per trip" is sales minus
 * the cost of the goods, minus write-offs, minus the trip's cash cost. It is
 * NOT full profit: depreciation, insurance, driver pay beyond the allowance
 * and warehouse costs are not counted. Every figure says provisional or
 * settled, and a figure missing a cost is shown as partial, never as complete.
 */

const card = "overflow-hidden rounded-xl border border-[#E8EBE6] bg-white";
const usd = (v: string | null) => (v === null ? "—" : `USD ${Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

export function orderResultText(o: OrderContribution): string {
  if (o.status === "COMPLETE") return usd(o.contribution);
  if (o.status === "PARTIAL" && o.partial) return `${usd(o.partial.amount)} partial (${o.partial.missingCostLines} line(s) no cost)`;
  return "Not computed";
}

export function ContributionPanel({ trip, orders, invoices, tripHref }: { trip: TripContribution | null; orders: OrderContribution[]; invoices: InvoiceBundle | undefined; tripHref?: string }) {
  if (!trip) {
    return (
      <section className={`${card} p-6`}>
        <h3 className="text-sm font-bold text-[#17251E]">Trip result · Contribution per trip</h3>
        <p className="mt-2 text-xs text-gray-500">No USD orders with dispatched goods are on this trip yet, so there is nothing to compute.</p>
      </section>
    );
  }
  const badge = trip.basis === "SETTLED" ? "bg-emerald-50 text-emerald-700" : trip.basis === "PROVISIONAL" ? "bg-amber-50 text-amber-800" : "bg-gray-100 text-gray-500";
  const headline = trip.status === "COMPLETE" ? usd(trip.contribution) : trip.status === "PARTIAL" && trip.partial ? usd(trip.partial.amount) : "Not computed";
  const negative = trip.status === "COMPLETE" && Number(trip.contribution) < 0;

  return (
    <section className={card}>
      <div className="flex flex-wrap items-start justify-between gap-3 px-6 py-4">
        <div>
          <h3 className="text-sm font-bold text-[#17251E]">Trip result · Contribution per trip</h3>
          <p className="mt-1 text-xs text-gray-400">Contribution = sales (TSP) − goods cost (TPP) − write-offs − trip cash cost. Overheads are not included, so this is not full profit.</p>
        </div>
        <span className={`rounded-full px-3 py-1 text-[11px] font-semibold ${badge}`}>{basisLabel(trip.basis)}</span>
      </div>

      <div className="grid gap-4 border-t border-gray-100 px-6 py-5 md:grid-cols-3">
        <div className="md:col-span-1">
          <p className="text-[11px] text-gray-400">{trip.status === "COMPLETE" ? "Contribution per trip" : trip.status === "PARTIAL" ? "Contribution on costed lines (partial)" : "Contribution per trip"}</p>
          <p className={`mt-1 text-2xl font-bold tabular-nums ${negative ? "text-[#9B3B3B]" : "text-[#17251E]"}`}>{headline}</p>
          {trip.status === "PARTIAL" && trip.partial && (
            <p className="mt-1 rounded-md bg-amber-50 p-2 text-[11px] text-amber-900">
              Partial: {trip.partial.costedLines} of {trip.partial.totalLines} line(s) are costed; {trip.partial.missingCostLines} line(s) have no purchase cost, so the complete figure cannot be shown yet.
            </p>
          )}
          {trip.status === "NOT_COMPUTED" && trip.note && <p className="mt-1 text-[11px] text-gray-500">{trip.note}</p>}
          {trip.status !== "NOT_COMPUTED" && trip.note && <p className="mt-1 text-[11px] text-gray-500">{trip.note}</p>}
          {trip.unaccountedUsd !== null && (
            <p className="mt-2 rounded-md bg-amber-50 p-2 text-[11px] text-amber-900">
              The settlement does not balance: USD {Math.abs(Number(trip.unaccountedUsd)).toLocaleString("en-US", { minimumFractionDigits: 2 })} of the advance is {Number(trip.unaccountedUsd) > 0 ? "not accounted for (a shortfall owed by the crew)" : "spent beyond the advance (owed to the crew)"}. This figure uses the actual spend recorded. Record the missing spend or the cash returned as a correction so the cost is right.
            </p>
          )}
          {trip.dispositionNotRecorded > 0 && <p className="mt-2 rounded-md bg-amber-50 p-2 text-[11px] text-amber-900">Disposition not recorded on {trip.dispositionNotRecorded} rejected line(s). Until staff record what happened, that stock is treated as back in stock (no cost).</p>}
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-xs md:col-span-2">
          <dt className="text-gray-500">Sales (TSP){trip.tspComplete ? "" : " · priced lines only"}</dt>
          <dd className="text-right tabular-nums">{usd(trip.tsp)}</dd>
          <dt className="text-gray-500">Goods cost (TPP){trip.tppComplete ? "" : " · costed lines only"}</dt>
          <dd className="text-right tabular-nums">{usd(trip.tppCosted)}</dd>
          <dt className="text-gray-500">Written-off rejected goods</dt>
          <dd className="text-right tabular-nums">{usd(trip.writeOff)}</dd>
          <dt className="text-gray-500">Trip cash cost ({trip.basis === "SETTLED" ? "actual" : trip.basis === "PROVISIONAL" ? "advance" : "none recorded"})</dt>
          <dd className="text-right tabular-nums">{usd(trip.tripCost)}</dd>
          {trip.costBreakdown.map((b) => (
            <div key={b.label} className="col-span-2 flex justify-between pl-4 text-[11px] text-gray-400">
              <span>{b.label}</span>
              <span className="tabular-nums">{usd(b.amount)}</span>
            </div>
          ))}
          <dt className="text-gray-500">Orders · drops</dt>
          <dd className="text-right tabular-nums">{trip.orders} · {trip.drops}</dd>
          <dt className="text-gray-500">Cost dates used</dt>
          <dd className="text-right">{trip.oldestCostDate ? (trip.oldestCostDate === trip.newestCostDate ? trip.oldestCostDate : `${trip.oldestCostDate} to ${trip.newestCostDate}`) : "no cost used"}</dd>
        </dl>
      </div>

      {trip.allocationExplanation && <p className="border-t border-gray-100 px-6 py-3 text-[11px] text-gray-500">How the trip cost is shared: {trip.allocationExplanation}</p>}
      {(trip.excludedOrders > 0 || trip.otherCostCurrencies.length > 0) && (
        <p className="border-t border-gray-100 px-6 py-3 text-[11px] text-gray-500">
          {trip.excludedOrders > 0 ? `${trip.excludedOrders} order(s) in a currency other than USD are counted but left out; currencies are never added together. ` : ""}
          {trip.otherCostCurrencies.length > 0 ? `Trip cash in ${trip.otherCostCurrencies.join(", ")} is not included.` : ""}
        </p>
      )}
      {trip.orderCostLines > 0 && (
        <p className="border-t border-gray-100 px-6 py-3 text-[11px] text-gray-500">{trip.orderCostLines} line(s) are costed from the purchase cost entered on the order (dated the day it was entered), because no dated product cost in the same unit applies. Load that product&rsquo;s cost under Prices to use the dated cost instead.</p>
      )}
      {trip.excludedCostLinesUsd && (
        <p className="border-t border-gray-100 px-6 py-3 text-[11px] text-gray-500">Memo: other recorded cost lines (standard running cost and similar, USD {Number(trip.excludedCostLinesUsd).toLocaleString("en-US", { minimumFractionDigits: 2 })}) are shown under &ldquo;What this trip cost&rdquo; and are not part of this figure.</p>
      )}

      <div className="border-t border-gray-100">
        <div className="px-6 py-3">
          <h4 className="text-xs font-bold text-[#17251E]">Contribution per invoice</h4>
          <p className="mt-0.5 text-[11px] text-gray-400">One row per order on this trip. The invoice total is checked against the order.</p>
        </div>
        <PagedTable
          numbered
          columns={["Order", "Customer", "Invoice", "Sales", "Goods cost", "Written off", "Trip cost share", "Contribution per invoice", "Cost dates"]}
          rows={orders.map((o) => {
            const inv = invoices?.rows.filter((r) => r.orderId === o.orderId) ?? [];
            const invoiceText = invoices === undefined ? "—" : inv.length === 0 ? "none found" : inv.map((r) => `${r.number}: ${r.check.status === "MATCHES" ? "matches order" : r.check.status === "DIFFERS" ? "DIFFERS from order" : r.check.status === "NO_TOTAL" ? "no total on invoice" : "cannot check"}`).join("; ");
            return [o.reference, o.customerName, invoiceText, usd(o.tsp), usd(o.tpp), usd(o.writeOff), usd(o.tripShare), orderResultText(o), o.oldestCostDate ? (o.oldestCostDate === o.newestCostDate ? o.oldestCostDate : `${o.oldestCostDate} to ${o.newestCostDate}`) : "—"];
          })}
          emptyText="No orders."
        />
        {invoices && invoices.differing > 0 && <p className="border-t border-gray-100 px-6 py-3 text-[11px] text-[#9B3B3B]">{invoices.differing} invoice(s) have a total that differs from the order. Check them before relying on this result.</p>}
        {invoices && invoices.notOnOneOrder > 0 && <p className="border-t border-gray-100 px-6 py-3 text-[11px] text-gray-500">{invoices.notOnOneOrder} invoice(s) cover several orders (or an order is on several invoices), so they are not compared to a single order.</p>}
      </div>
      <p className="border-t border-gray-100 px-6 py-3 text-[11px] text-gray-400">
        What is missing from this figure: goods cost uses the latest dated purchase price (see cost dates); spoilage and shrinkage; overheads. <Link href={tripHref ?? "/trips/contribution-guide"} className="font-semibold text-[#173D2E] hover:underline">Read what this number means and its limits</Link>
      </p>
    </section>
  );
}
