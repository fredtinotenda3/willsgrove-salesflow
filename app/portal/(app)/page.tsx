import Link from "next/link";
import { FileText } from "lucide-react";
import { requirePortalPage } from "@/lib/portal/guard";
import { listDrafts, listOrders } from "@/lib/portal/ordering";
import { portalDate, portalDateTime, portalMoney } from "@/lib/portal/format";
import { PortalFrame } from "../_components/frame";
import { NewOrderButton } from "../_components/new-order-button";
import { StatusPill } from "../_components/status-pill";

/** Milestone 54 -- portal home: unfinished orders and the latest orders. */
export const instant = false;

export default async function PortalHomePage() {
  const principal = await requirePortalPage();
  const [drafts, recent] = await Promise.all([listDrafts(principal), listOrders(principal, { page: 1 })]);
  const latest = recent.rows.slice(0, 5);
  return (
    <PortalFrame principal={principal} active="home">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[#17251E]">Hello, {principal.accountName}</h1>
          <p className="text-sm text-[#5E6B63]">Ordering for {principal.customerName}.</p>
        </div>
        <NewOrderButton />
      </div>

      <section aria-labelledby="drafts" className="mt-6 rounded-2xl border border-[#E1E7E2] bg-white p-5">
        <h2 id="drafts" className="font-bold text-[#17251E]">
          Unfinished orders
        </h2>
        {drafts.length === 0 ? (
          <p className="mt-2 text-sm text-[#5E6B63]">None. Orders you start but do not submit are kept here.</p>
        ) : (
          <ul className="mt-3 divide-y divide-[#EEF2EE]">
            {drafts.map((d) => (
              <li key={d.id}>
                <Link href={`/portal/drafts/${d.id}`} className="flex items-center gap-3 py-3 hover:bg-[#F8FAF8]">
                  <FileText className="h-4 w-4 text-[#5E6B63]" aria-hidden />
                  <span className="font-semibold text-[#17251E]">{d.customerPoReference ? `PO ${d.customerPoReference}` : "Order without a PO yet"}</span>
                  <span className="text-sm text-[#5E6B63]">
                    {d.lines} line{d.lines === 1 ? "" : "s"} · saved {portalDateTime(d.updatedAt)}
                  </span>
                  <span className="ml-auto text-sm font-semibold text-[#1F7A4D]">Continue</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="recent" className="mt-6 rounded-2xl border border-[#E1E7E2] bg-white p-5">
        <div className="flex items-center justify-between">
          <h2 id="recent" className="font-bold text-[#17251E]">
            Latest orders
          </h2>
          <Link href="/portal/orders" className="text-sm font-semibold text-[#1F7A4D] hover:underline">
            All orders
          </Link>
        </div>
        {latest.length === 0 ? (
          <p className="mt-2 text-sm text-[#5E6B63]">No orders yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-[#EEF2EE]">
            {latest.map((o) => (
              <li key={o.id}>
                <Link href={`/portal/orders/${o.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 hover:bg-[#F8FAF8]">
                  <span className="font-semibold text-[#17251E]">{o.reference}</span>
                  {o.customerPoReference ? <span className="text-sm text-[#5E6B63]">PO {o.customerPoReference}</span> : null}
                  <span className="text-sm text-[#5E6B63]">{portalDate(o.date)}</span>
                  <StatusPill status={o.status} stopped={o.stopped} />
                  {o.value !== null ? <span className="ml-auto text-sm tabular-nums text-[#17251E]">{portalMoney(o.value, o.currency)} excl. VAT</span> : null}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </PortalFrame>
  );
}
