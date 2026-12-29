import Link from "next/link";
import { PackageCheck, Truck } from "lucide-react";
import type { DeliveryToConfirm } from "@/lib/portal/receiving";
import { portalDateTime } from "@/lib/portal/format";

/** Milestone 68 -- the one thing a customer must do: say that a delivery arrived. On every page, until it is done. */
export function DeliveryBanner({ deliveries }: { deliveries: DeliveryToConfirm[] }) {
  if (deliveries.length === 0) return null;
  return (
    <section aria-label="Deliveries to confirm" className="mb-3 overflow-hidden rounded-lg border-2 border-[#C2410C] bg-[#FFF4EC]">
      <h2 className="flex items-center gap-2 px-3 pt-2 text-sm font-bold text-[#7C2D12]">
        <Truck className="h-4 w-4 shrink-0" aria-hidden />
        {deliveries.length === 1 ? "A delivery is on its way to you" : `${deliveries.length} deliveries are on their way to you`}
      </h2>
      <p className="px-3 text-xs text-[#7C2D12]">When it arrives, count it and confirm it here. If something is wrong, say so on the same page.</p>
      <ul className="mt-2 divide-y divide-[#F3D3BF] border-t border-[#F3D3BF]">
        {deliveries.map((d) => (
          <li key={d.dispatchId} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1.5">
            <span className="min-w-0 flex-1 text-[#17251E]">
              <span className="block font-bold">{d.customerPoReference ? `Your PO ${d.customerPoReference}` : d.reference}</span>
              <span className="block text-sm text-[#5E4636]">{d.lines} product{d.lines === 1 ? "" : "s"}{d.departedAt ? ` · left Willsgrove ${portalDateTime(d.departedAt)}` : ""}</span>
            </span>
            <Link href={`/portal/orders/${d.orderId}/receive`} className="flex min-h-9 items-center gap-2 rounded-lg bg-[#C2410C] px-3 text-sm font-bold text-white hover:bg-[#9A3412]">
              <PackageCheck className="h-4 w-4" aria-hidden /> Confirm delivery
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
