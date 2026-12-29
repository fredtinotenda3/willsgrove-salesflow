import Link from "next/link";
import type { LineFix, TripContribution } from "@/lib/contribution/core";

/**
 * Milestone 33 -- why the trip result is not complete, in specifics: no trip cost, and/or the exact order lines that
 * have no selling price or no buying cost, each linked to its order (to correct the line) and to Prices (to load the
 * price or cost for every future order). Replaces the single vague sentence.
 */

const MAX_ROWS = 60;

function pricesHref(tab: "selling" | "buying", productName: string) {
  return `/prices?tab=${tab}&q=${encodeURIComponent(productName.slice(0, 60))}`;
}

export function TripFixList({ trip, canSeeCosts }: { trip: TripContribution; canSeeCosts: boolean }) {
  const noTripCost = trip.tripCost === null;
  const fixes: LineFix[] = trip.fixes;
  const priceMissing = fixes.filter((f) => f.missingPrice).length;
  const costMissing = fixes.filter((f) => f.missingCost).length;
  if (!noTripCost && fixes.length === 0) {
    return trip.note ? <p className="mt-2 text-xs text-gray-600">{trip.note}</p> : null;
  }
  return (
    <div className="mt-3 space-y-3">
      {noTripCost && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <p className="font-semibold">No trip cost is recorded, so the contribution cannot be worked out.</p>
          <p className="mt-1">
            {trip.tripStatus === "SETTLED"
              ? "The settlement recorded no spend and no cash was given out in USD. Add the actual spend with “Correction to a settled trip” in the cash section below."
              : "Record the cash given to the crew (fuel, tolls, allowances) in the cash section below; the trip result then uses it as a provisional cost until the trip is settled."}
          </p>
        </div>
      )}
      {fixes.length > 0 && (
        <div className="rounded-lg border border-[#E7C98A] bg-[#FFF8E7] px-4 py-3">
          <p className="text-xs font-semibold text-[#5C4300]">
            {fixes.length} line{fixes.length === 1 ? "" : "s"} to fix before the graphs can be drawn
            {priceMissing > 0 ? ` · ${priceMissing} without a selling price` : ""}
            {costMissing > 0 ? ` · ${costMissing} without a buying cost` : ""}
          </p>
          <p className="mt-0.5 text-[11px] text-[#7A5B10]">Open the order to correct the line, or set the price or cost on Prices so every later order gets it.</p>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-[10px] uppercase tracking-wider text-[#8A6A20]">
                <tr>
                  <th className="py-1.5 pr-3 font-semibold">Order</th>
                  <th className="py-1.5 pr-3 font-semibold">Customer</th>
                  <th className="py-1.5 pr-3 font-semibold">Product</th>
                  <th className="py-1.5 pr-3 font-semibold">Unit</th>
                  <th className="py-1.5 pr-3 font-semibold">Missing</th>
                  <th className="py-1.5 font-semibold">Fix</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0DFB4]">
                {fixes.slice(0, MAX_ROWS).map((f, i) => (
                  <tr key={`${f.orderLineId ?? f.orderId}-${i}`} className="align-top">
                    <td className="py-1.5 pr-3"><Link href={`/orders/${f.orderId}`} className="font-semibold text-[#28583F] hover:underline">{f.reference}</Link></td>
                    <td className="py-1.5 pr-3 text-gray-700">{f.customerName}</td>
                    <td className="py-1.5 pr-3 text-gray-800">{f.productName}</td>
                    <td className="py-1.5 pr-3 text-gray-600">{f.unit}</td>
                    <td className="py-1.5 pr-3">
                      {f.missingPrice && <span className="mr-1 rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">selling price</span>}
                      {f.missingCost && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">buying cost</span>}
                      {f.costReason ? <span className="mt-0.5 block text-[10px] text-gray-500">{f.costReason}</span> : null}
                    </td>
                    <td className="py-1.5 whitespace-nowrap">
                      <Link href={`/orders/${f.orderId}`} className="text-[#28583F] hover:underline">Open order</Link>
                      {f.missingPrice && <> · <Link href={pricesHref("selling", f.productName)} className="text-[#28583F] hover:underline">Selling price</Link></>}
                      {f.missingCost && canSeeCosts && <> · <Link href={pricesHref("buying", f.productName)} className="text-[#28583F] hover:underline">Buying cost</Link></>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {fixes.length > MAX_ROWS && <p className="mt-1 text-[11px] text-gray-500">…and {fixes.length - MAX_ROWS} more. Fix these first and reload.</p>}
          </div>
        </div>
      )}
    </div>
  );
}

/** Shown above a computed result whose trip cost is provisional: only the hire is known, or the settlement itemised no spend. */
export function SettledWithoutSpendNote({ trip }: { trip: TripContribution }) {
  if (trip.hireOnly) {
    return (
      <div className="mx-6 mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
        <span className="font-semibold">Provisional:</span> only the truck hire (USD {trip.tripCost}) is recorded. If fuel or an assistant&apos;s allowance was paid, add it in the cash section; until then the contribution may be too high.
      </div>
    );
  }
  if (!trip.settledWithoutSpend || trip.tripCost === null) return null;
  return (
    <div className="mx-6 mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
      <span className="font-semibold">Provisional:</span> this trip was settled without recording what was spent, so the trip cost is the cash given out (USD {trip.tripCost}). Add the actual spend with “Correction to a settled trip” in the cash section to make it final.
    </div>
  );
}
