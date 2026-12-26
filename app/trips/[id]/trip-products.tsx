import Link from "next/link";
import { Upload } from "lucide-react";
import { getInsight } from "@/lib/insights/queries";
import { Bridge, ProductBars } from "@/app/insights/charts";

/** Milestone 59 -- this trip's invoiced orders against what was ordered, product by product, with invoice upload. */
export async function TripProducts({ tripId }: { tripId: string }) {
  const [usd, zwg] = await Promise.all(
    ["USD", "ZWG"].map((currency) =>
      getInsight({ from: "2000-01-01", to: "2100-12-31", currency, customerId: null, stage: "all", tripId }, { includeCosts: false }).catch((error) => {
        console.error("Trip products section failed:", error);
        return null;
      })
    )
  );
  const shown = [["USD", usd], ["ZWG", zwg]] as const;
  return (
    <section aria-labelledby="trip-products" className="space-y-4 rounded-xl border border-[#E8EBE6] bg-white p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id="trip-products" className="text-sm font-bold text-[#17251E]">Ordered and invoiced on this trip</h3>
        <Link href="/invoice-reconciliation/uploads" className="inline-flex items-center gap-1.5 rounded-lg border border-[#C9D5C3] px-3 py-1.5 text-xs font-semibold text-[#173D2E]">
          <Upload size={13} aria-hidden /> Upload SAP invoices (one PDF or several)
        </Link>
      </div>
      {!usd && !zwg ? <p role="alert" className="text-sm text-red-800">These figures could not be loaded.</p> : null}
      {usd && zwg && usd.orders.length + zwg.orders.length === 0 ? <p className="text-sm text-[#5E6B63]">No order on this trip has a verified SAP invoice yet.</p> : null}
      {shown.map(([currency, data]) =>
        data && data.orders.length > 0 ? (
          <div key={currency} className="space-y-4">
            <Bridge summary={data.summary} currency={currency} />
            <ProductBars products={data.summary.products} currency={currency} />
          </div>
        ) : null
      )}
    </section>
  );
}
