import Link from "next/link";
import { BellRing } from "lucide-react";
import { requirePortalPage } from "@/lib/portal/guard";
import { groupNoticesByDay, listNotices } from "@/lib/portal/notifications";
import { harareToday, listOrders } from "@/lib/portal/ordering";
import { portalDate } from "@/lib/portal/format";
import { PortalFrame } from "../../_components/frame";
import { MarkRead } from "../../_components/mark-read";
import { NewOrderButton } from "../../_components/new-order-button";
import { NoticeCard } from "../../_components/notice-card";
import { OrderSteps } from "../../_components/order-steps";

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
      <h1 className="text-lg font-bold text-[#17251E]">Notifications</h1>

      {moving.length > 0 ? (
        <section aria-labelledby="moving" className="mt-3 rounded-lg border border-[#DDE3DD] bg-white">
          <h2 id="moving" className="border-b border-[#EEF2EE] px-3 py-2 text-sm font-bold text-[#17251E]">
            Where your orders are
          </h2>
          <ul className="divide-y divide-[#EEF2EE]">
            {moving.map((o) => (
              <li key={o.id}>
                <Link href={`/portal/orders/${o.id}`} className="grid items-center gap-x-4 gap-y-1.5 px-3 py-2 hover:bg-[#F6FAF7] sm:grid-cols-[14rem_minmax(0,1fr)]">
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-[#17251E]">{o.customerPoReference ? `Your PO ${o.customerPoReference}` : o.reference}</span>
                    <span className="block truncate text-xs text-[#5E6B63]">{o.status.startsWith("Submitted") ? "Waiting for Willsgrove to accept" : (o.steps.filter((s) => s.done).at(-1)?.label ?? o.status)}</span>
                  </span>
                  <OrderSteps steps={o.steps} />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {days.length === 0 ? (
        <section className="mt-3 flex flex-col items-center rounded-lg border border-[#E1E7E2] bg-white px-6 py-6 text-center">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#E8F1EA] text-[#173D2E]">
            <BellRing className="h-5 w-5" aria-hidden />
          </span>
          <h2 className="mt-2 text-sm font-bold text-[#17251E]">No updates yet</h2>
          <p className="mb-3 mt-1 max-w-sm text-sm text-[#5E6B63]">You are told here when an order is accepted, invoiced, on its way and delivered.</p>
          <NewOrderButton />
        </section>
      ) : (
        days.map((d) => (
          <section key={d.day} aria-label={d.label ?? portalDate(d.day)} className="mt-4">
            <h2 className="mb-1.5 text-xs font-bold text-[#3D4A42]">{d.label ?? portalDate(d.day)}</h2>
            <ul className="space-y-1.5">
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
