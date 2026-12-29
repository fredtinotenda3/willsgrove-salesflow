import type { ReactNode } from "react";
import Link from "next/link";
import { Bell, Leaf } from "lucide-react";
import { unreadNoticeCount } from "@/lib/portal/notifications";
import type { PortalPrincipal } from "@/lib/portal/session";
import { unreadPortalMessages } from "@/lib/assistant/messages";
import { deliveriesToConfirm, type DeliveryToConfirm } from "@/lib/portal/receiving";
import { DeliveryBanner } from "./delivery-banner";
import { SignOutButton } from "./sign-out-button";

/** Milestone 54 -- the frame of every signed-in portal page. Nothing from the staff app (no sidebar, no staff links). */
type Active = "home" | "orders" | "draft" | "lists" | "notices" | "messages" | "quotations";

export async function PortalFrame({ principal, active, confirming = false, children }: { principal: PortalPrincipal; active: Active; /** The page is the confirmation itself: no banner. */ confirming?: boolean; children: ReactNode }) {
  const [unread, replies, deliveries] = await Promise.all([
    unreadNoticeCount(principal),
    active === "messages" ? 0 : unreadPortalMessages(principal).catch(() => 0),
    // Milestone 68: a problem here must not take the page down.
    confirming ? [] : deliveriesToConfirm(principal).catch((error) => {
      console.error("Deliveries to confirm failed:", error);
      return [];
    }),
  ]);
  return (
    <PortalFrameView principal={principal} active={active} unread={unread} replies={replies} deliveries={deliveries}>
      {children}
    </PortalFrameView>
  );
}

export function PortalFrameView({ principal, active, unread, replies = 0, deliveries = [], children }: { principal: PortalPrincipal; active: Active; unread: number; replies?: number; deliveries?: DeliveryToConfirm[]; children: ReactNode }) {
  const link = (href: string, label: string, on: boolean) => (
    <Link href={href} aria-current={on ? "page" : undefined} className={`rounded-md px-2.5 py-1.5 text-[13px] font-semibold ${on ? "bg-[#E8F1EA] text-[#173D2E]" : "text-[#3D4A42] hover:bg-[#F1F5F1]"}`}>
      {label}
    </Link>
  );
  return (
    <div className="min-h-screen bg-[#F4F7F4]">
      <header className="sticky top-0 z-40 border-b border-[#E1E7E2] bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-0.5 px-4 py-1.5">
          <Link href="/portal" className="flex items-center gap-2 text-[#173D2E]">
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-[#173D2E] text-white">
              <Leaf className="h-4 w-4" aria-hidden />
            </span>
            <span className="text-base font-bold">Willsgrove</span>
          </Link>
          <nav aria-label="Portal" className="order-last flex w-full flex-wrap gap-1 sm:order-none sm:w-auto">
            {link("/portal", "Home", active === "home")}
            {link("/portal/orders", "My orders", active === "orders")}
            {link("/portal/quotations", "Quotations", active === "quotations")}
            {link("/portal/lists", "Saved lists", active === "lists")}
            {link("/portal/messages", replies > 0 ? `Ask us (${replies} new)` : "Ask us", active === "messages")}
          </nav>
          <div className="ml-auto flex items-center gap-2 text-sm">
            <Link
              href="/portal/notifications"
              aria-current={active === "notices" ? "page" : undefined}
              aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
              className={`relative flex h-9 w-9 items-center justify-center rounded-full ${active === "notices" ? "bg-[#E8F1EA] text-[#173D2E]" : "text-[#3D4A42] hover:bg-[#F1F5F1]"}`}
            >
              <Bell className="h-4 w-4" aria-hidden />
              {unread ? <span className="absolute right-0 top-0 min-w-4 rounded-full bg-[#C2410C] px-1 text-center text-[10px] font-bold leading-4 text-white">{unread > 99 ? "99+" : unread}</span> : null}
            </Link>
            <span className="hidden text-right leading-tight md:block">
              <span className="block text-xs font-semibold text-[#17251E]">{principal.customerName}</span>
              <span className="block text-[11px] text-[#5E6B63]">{principal.accountName}</span>
            </span>
            <SignOutButton />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-3 text-sm">
        <DeliveryBanner deliveries={deliveries} />
        {children}
      </main>
    </div>
  );
}
