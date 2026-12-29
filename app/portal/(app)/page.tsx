import Link from "next/link";
import { FileText } from "lucide-react";
import { requirePortalPage } from "@/lib/portal/guard";
import { listDrafts, listOrders } from "@/lib/portal/ordering";
import { frequentProducts, listSavedLists } from "@/lib/portal/lists";
import { UploadButton } from "../_components/upload-button";
import { ListActions } from "../_components/list-actions";
import { portalDate, portalDateTime, portalMoney } from "@/lib/portal/format";
import { PortalFrame } from "../_components/frame";
import { NewOrderButton } from "../_components/new-order-button";
import { StatusPill } from "../_components/status-pill";
import { ProductPicture } from "@/components/product-picture";

/** Milestone 54 -- portal home: unfinished orders and the latest orders. */
export const instant = false;

export default async function PortalHomePage() {
  const principal = await requirePortalPage();
  const [drafts, recent, lists, frequent] = await Promise.all([listDrafts(principal), listOrders(principal, { page: 1 }), listSavedLists(principal), frequentProducts(principal)]);
  const latest = recent.rows.slice(0, 5);
  return (
    <PortalFrame principal={principal} active="home">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-[#17251E]">Hello, {principal.accountName}</h1>
          <p className="text-sm text-[#5E6B63]">Ordering for {principal.customerName}.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <UploadButton />
          <NewOrderButton />
        </div>
      </div>
      <p className="mt-2 text-xs text-[#5E6B63]">Upload your purchase order as a PDF, a photo, an Excel file or a CSV (up to 15 MB). You check every line before you submit.</p>

      <section aria-labelledby="drafts" className="mt-3 rounded-lg border border-[#E1E7E2] bg-white px-4 py-3">
        <h2 id="drafts" className="text-sm font-bold text-[#17251E]">
          Unfinished orders
        </h2>
        {drafts.length === 0 ? (
          <p className="mt-2 text-sm text-[#5E6B63]">None. Orders you start but do not submit are kept here.</p>
        ) : (
          <ul className="mt-3 divide-y divide-[#EEF2EE]">
            {drafts.map((d) => (
              <li key={d.id}>
                <Link href={`/portal/drafts/${d.id}`} className="flex items-center gap-3 py-1.5 text-sm hover:bg-[#F8FAF8]">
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

      {lists.length > 0 ? (
        <section aria-labelledby="lists" className="mt-3 rounded-lg border border-[#E1E7E2] bg-white px-4 py-3">
          <div className="flex items-center justify-between">
            <h2 id="lists" className="text-sm font-bold text-[#17251E]">
              Saved lists
            </h2>
            <Link href="/portal/lists" className="text-sm font-semibold text-[#1F7A4D] hover:underline">
              Manage lists
            </Link>
          </div>
          <ul className="mt-3 divide-y divide-[#EEF2EE]">
            {lists.slice(0, 5).map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-3 py-3">
                <span className="font-semibold text-[#17251E]">{l.name}</span>
                <span className="text-sm text-[#5E6B63]">
                  {l.lines} product{l.lines === 1 ? "" : "s"}
                </span>
                <span className="ml-auto">
                  <ListActions listId={l.id} name={l.name} compact />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {frequent.length > 0 ? (
        <section aria-labelledby="frequent" className="mt-3 rounded-lg border border-[#E1E7E2] bg-white px-4 py-3">
          <h2 id="frequent" className="text-sm font-bold text-[#17251E]">
            What you order most
          </h2>
          <p className="text-xs text-[#5E6B63]">Last 6 months, by number of orders. Add them quickly on the order form.</p>
          <ul className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            {frequent.map((f) => (
              <li key={f.productId} className="flex items-center gap-3 py-1">
                <ProductPicture name={f.name} size={20} />
                <span className="min-w-0 flex-1 text-[#17251E]">{f.name}</span>
                <span className="whitespace-nowrap text-[#5E6B63]">
                  {f.orders} order{f.orders === 1 ? "" : "s"} · last {f.lastQuantity} {f.unit}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="recent" className="mt-3 rounded-lg border border-[#E1E7E2] bg-white px-4 py-3">
        <div className="flex items-center justify-between">
          <h2 id="recent" className="text-sm font-bold text-[#17251E]">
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
                <Link href={`/portal/orders/${o.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-sm hover:bg-[#F8FAF8]">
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
