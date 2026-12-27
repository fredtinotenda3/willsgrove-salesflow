import Link from "next/link";
import { ArrowRight, BellRing } from "lucide-react";
import { ProductPicture } from "@/components/product-picture";
import { requirePortalPage } from "@/lib/portal/guard";
import { groupNoticesByDay, listNotices } from "@/lib/portal/notifications";
import { harareToday, listOrders } from "@/lib/portal/ordering";
import { portalDate } from "@/lib/portal/format";
import { PortalFrame } from "../../_components/frame";
import { MarkRead } from "../../_components/mark-read";
import { NewOrderButton } from "../../_components/new-order-button";
import { NoticeCard } from "../../_components/notice-card";
import { OrderProgress } from "../../_components/order-progress";

/**
 * Milestone 55 -- notices about this customer's orders, worked out from recorded events only. Milestone 66: the orders
 * still moving come first, with where each one is; then the updates, day by day.
 */
export const instant = false;

const TIME = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Harare", hour: "2-digit", minute: "2-digit" });

export default async function PortalNotificationsPage() {
  const principal = await requirePortalPage();
  const [notices, orders] = await Promise.all([listNotices(principal), listOrders(principal, { page: 1 })]);
  const unread = notices.filter((n) => !n.read).map((n) => n.id);
  const moving = orders.rows.filter((o) => !o.stopped && !o.steps.some((s) => s.key === "DELIVERED" && s.done)).slice(0, 3);
  const days = groupNoticesByDay(notices, harareToday());
  return (
    <PortalFrame principal={principal} active="notices">
      <h1 className="text-3xl font-bold tracking-tight text-[#17251E]">Notifications</h1>

      {moving.length > 0 ? (
        <section aria-labelledby="moving" className="mt-5 rounded-3xl bg-[#173D2E] p-5 text-white sm:p-7">
          <h2 id="moving" className="text-lg font-bold">
            Where your orders are
          </h2>
          <ul className="mt-4 divide-y divide-white/15">
            {moving.map((o) => (
              <li key={o.id} className="py-4 first:pt-0 last:pb-0">
                <Link href={`/portal/orders/${o.id}`} className="group block">
                  <span className="mb-3 flex items-center gap-3">
                    <span className="flex -space-x-2">
                      {o.products.slice(0, 3).map((p, i) => (
                        <ProductPicture key={i} name={p} size={40} className="rounded-full ring-2 ring-[#173D2E]" />
                      ))}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold group-hover:underline">{o.customerPoReference ? `Your PO ${o.customerPoReference}` : o.reference}</span>
                      <span className="block text-sm text-[#C5DACD]">{o.status.startsWith("Submitted") ? "Waiting for Willsgrove to accept" : (o.steps.filter((s) => s.done).at(-1)?.label ?? o.status)}</span>
                    </span>
                    <ArrowRight className="h-5 w-5 shrink-0 text-[#C5DACD]" aria-hidden />
                  </span>
                  <OrderProgress steps={o.steps} />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {days.length === 0 ? (
        <section className="mt-6 flex flex-col items-center rounded-3xl border border-[#E1E7E2] bg-white px-6 py-12 text-center">
          <span className="flex h-16 w-16 items-center justify-center rounded-3xl bg-[#E8F1EA] text-[#173D2E]">
            <BellRing className="h-8 w-8" aria-hidden />
          </span>
          <h2 className="mt-4 text-lg font-bold text-[#17251E]">No updates yet</h2>
          <p className="mb-5 mt-1 max-w-sm text-sm text-[#5E6B63]">You are told here when an order is accepted, invoiced, on its way and delivered.</p>
          <NewOrderButton />
        </section>
      ) : (
        days.map((d) => (
          <section key={d.day} aria-label={d.label ?? portalDate(d.day)} className="mt-7">
            <h2 className="mb-2.5 text-sm font-bold text-[#3D4A42]">{d.label ?? portalDate(d.day)}</h2>
            <ul className="space-y-2.5">
              {d.notices.map((n) => (
                <li key={n.id}>
                  <NoticeCard notice={n} time={TIME.format(new Date(n.eventAt))} />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      <MarkRead ids={unread} />
    </PortalFrame>
  );
}
