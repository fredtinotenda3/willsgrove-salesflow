import { AlertTriangle, ArrowRight } from "lucide-react";
import type { OrderToFix } from "@/lib/orders-to-fix";

/** Milestone 67 -- orders waiting for a correction. Each link opens the order at the line or field to correct. */
export function OrdersToFix({ total, orders }: { total: number; orders: OrderToFix[] }) {
  return (
    <section aria-labelledby="to-fix" className="rounded-xl border border-amber-300 bg-white">
      <h2 id="to-fix" className="flex items-center gap-2 px-4 py-2 text-sm font-bold text-amber-950">
        <AlertTriangle size={15} aria-hidden /> {total} order{total === 1 ? "" : "s"} to correct
      </h2>
      <ul className="grid border-t border-amber-200 text-xs sm:grid-cols-2">
        {orders.map((o) => (
          <li key={o.orderId}>
            {/* A plain link: the browser then marks the exact line it points at. */}
            <a href={o.href} className="flex min-h-9 items-center gap-2 px-4 py-1 hover:bg-amber-50">
              <span className="min-w-0 flex-1">
                <span className="font-semibold text-[#17251E]">{o.problem}</span>
                {o.more > 0 ? <span className="text-amber-900"> and {o.more} more</span> : null}
                <span className="block truncate text-[#5E6B63]">{o.customer}, {o.reference}</span>
              </span>
              <ArrowRight size={13} className="shrink-0 text-[#28583F]" aria-hidden />
            </a>
          </li>
        ))}
      </ul>
      {total > orders.length ? <p className="border-t border-amber-200 px-4 py-1.5 text-xs text-[#5E6B63]">And {total - orders.length} more after these.</p> : null}
    </section>
  );
}
