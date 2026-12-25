import Link from "next/link";
import { Search } from "lucide-react";
import { requirePortalPage } from "@/lib/portal/guard";
import { listOrders } from "@/lib/portal/ordering";
import { portalDate, portalMoney } from "@/lib/portal/format";
import { PortalFrame } from "../../_components/frame";
import { StatusPill } from "../../_components/status-pill";

/** Milestone 54 -- the customer's own order history, searchable by order or PO reference. */
export const instant = false;

export default async function PortalOrdersPage({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  const principal = await requirePortalPage();
  const sp = await searchParams;
  const q = (sp.q ?? "").slice(0, 60);
  const r = await listOrders(principal, { q, page: Number(sp.page) || 1 });
  const href = (page: number) => `/portal/orders?${new URLSearchParams({ ...(q ? { q } : {}), page: String(page) })}`;
  return (
    <PortalFrame principal={principal} active="orders">
      <h1 className="text-2xl font-bold text-[#17251E]">My orders</h1>
      <form role="search" className="mt-4 flex max-w-md gap-2">
        <label className="sr-only" htmlFor="q">
          Search by order or PO reference
        </label>
        <input id="q" name="q" defaultValue={q} placeholder="Order or PO reference" className="min-h-11 flex-1 rounded-lg border border-[#D9DED7] bg-white px-3" />
        <button type="submit" className="flex min-h-11 items-center gap-1.5 rounded-lg border border-[#D9DED7] bg-white px-3 font-semibold text-[#3D4A42]">
          <Search className="h-4 w-4" aria-hidden />
          Search
        </button>
      </form>

      <div className="mt-4 overflow-x-auto rounded-2xl border border-[#E1E7E2] bg-white">
        <table className="w-full text-sm">
          <caption className="sr-only">Orders</caption>
          <thead className="bg-[#F8FAF8] text-left text-xs uppercase tracking-wide text-[#5E6B63]">
            <tr>
              <th scope="col" className="px-4 py-2.5">Order</th>
              <th scope="col" className="px-4 py-2.5">PO</th>
              <th scope="col" className="px-4 py-2.5">Date</th>
              <th scope="col" className="px-4 py-2.5">Lines</th>
              <th scope="col" className="px-4 py-2.5">Status</th>
              {principal.pricesVisible ? <th scope="col" className="px-4 py-2.5 text-right">Value excl. VAT</th> : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EEF2EE]">
            {r.rows.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-[#5E6B63]">
                  {q ? "No orders match that reference." : "No orders yet."}
                </td>
              </tr>
            ) : (
              r.rows.map((o) => (
                <tr key={o.id}>
                  <td className="px-4 py-2.5">
                    <Link href={`/portal/orders/${o.id}`} className="font-semibold text-[#1F7A4D] hover:underline">
                      {o.reference}
                    </Link>
                  </td>
                  <td className="px-4 py-2.5">{o.customerPoReference ?? "—"}</td>
                  <td className="whitespace-nowrap px-4 py-2.5">{portalDate(o.date)}</td>
                  <td className="px-4 py-2.5 tabular-nums">{o.lines}</td>
                  <td className="px-4 py-2.5">
                    <StatusPill status={o.status} stopped={o.stopped} />
                  </td>
                  {principal.pricesVisible ? <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums">{portalMoney(o.value, o.currency)}</td> : null}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {r.pages > 1 ? (
        <nav aria-label="Pages" className="mt-4 flex items-center gap-3 text-sm">
          {r.page > 1 ? <Link href={href(r.page - 1)} className="font-semibold text-[#1F7A4D]">Previous</Link> : null}
          <span className="text-[#5E6B63]">
            Page {r.page} of {r.pages} · {r.total} orders
          </span>
          {r.page < r.pages ? <Link href={href(r.page + 1)} className="font-semibold text-[#1F7A4D]">Next</Link> : null}
        </nav>
      ) : null}
    </PortalFrame>
  );
}
