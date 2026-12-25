import Link from "next/link";
import { CheckCircle2, Info, XCircle } from "lucide-react";
import { requirePortalPage } from "@/lib/portal/guard";
import { listNotices } from "@/lib/portal/notifications";
import { portalDateTime } from "@/lib/portal/format";
import { PortalFrame } from "../../_components/frame";
import { MarkRead } from "../../_components/mark-read";

/**
 * Milestone 55 -- notices about this customer's orders, worked out from recorded events only. Shown in the portal;
 * email follows once Willsgrove sets up an email provider.
 */
export const instant = false;

export default async function PortalNotificationsPage() {
  const principal = await requirePortalPage();
  const notices = await listNotices(principal);
  const unread = notices.filter((n) => !n.read).map((n) => n.id);
  return (
    <PortalFrame principal={principal} active="notices">
      <h1 className="text-2xl font-bold text-[#17251E]">Notifications</h1>
      <p className="text-sm text-[#5E6B63]">Updates on your orders: accepted, invoiced, on its way, delivered — or not accepted or cancelled.</p>
      {notices.length === 0 ? (
        <p className="mt-6 rounded-2xl border border-[#E1E7E2] bg-white p-5 text-sm text-[#5E6B63]">Nothing yet. Updates appear here as your orders move.</p>
      ) : (
        <ul className="mt-6 divide-y divide-[#EEF2EE] rounded-2xl border border-[#E1E7E2] bg-white">
          {notices.map((n) => {
            const Icon = n.tone === "good" ? CheckCircle2 : n.tone === "bad" ? XCircle : Info;
            const color = n.tone === "good" ? "text-emerald-700" : n.tone === "bad" ? "text-red-700" : "text-sky-700";
            return (
              <li key={n.id}>
                <Link href={`/portal/orders/${n.orderId}`} className="flex items-center gap-3 px-5 py-3 hover:bg-[#F8FAF8]">
                  <Icon className={`h-5 w-5 shrink-0 ${color}`} aria-hidden />
                  <span className={n.read ? "text-[#3D4A42]" : "font-semibold text-[#17251E]"}>
                    Order {n.reference} {n.title}
                    {!n.read ? <span className="ml-2 rounded bg-[#E8F1EA] px-1.5 py-0.5 text-xs font-semibold text-[#173D2E]">New</span> : null}
                  </span>
                  <span className="ml-auto whitespace-nowrap text-sm text-[#5E6B63]">{portalDateTime(n.eventAt)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <MarkRead ids={unread} />
    </PortalFrame>
  );
}
