import Link from "next/link";
import { BellRing, ArrowRight } from "lucide-react";

/** M58: portal orders wait for a person to accept them, so they are announced in a banner, not left in a tab. */
export default function PortalOrdersAlert({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-orange-600 bg-orange-100 px-5 py-4">
      <p className="flex items-center gap-3 text-sm font-bold text-orange-950">
        <BellRing size={22} className="shrink-0 text-orange-700" aria-hidden />
        {count === 1 ? "1 customer portal order is" : `${count} customer portal orders are`} waiting for you to accept or reject.
      </p>
      <Link href="/orders?view=AWAITING_ACCEPTANCE" className="flex items-center gap-1.5 rounded-lg bg-orange-700 px-4 py-2 text-xs font-bold text-white hover:bg-orange-800">
        Review now <ArrowRight size={14} aria-hidden />
      </Link>
    </div>
  );
}
