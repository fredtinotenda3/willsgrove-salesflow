import type { ReactNode } from "react";
import Link from "next/link";
import { Leaf } from "lucide-react";
import type { PortalPrincipal } from "@/lib/portal/session";
import { SignOutButton } from "./sign-out-button";

/** Milestone 54 -- the frame of every signed-in portal page. Nothing from the staff app (no sidebar, no staff links). */
export function PortalFrame({ principal, active, children }: { principal: PortalPrincipal; active: "home" | "orders" | "draft"; children: ReactNode }) {
  const link = (href: string, label: string, on: boolean) => (
    <Link href={href} aria-current={on ? "page" : undefined} className={`rounded-lg px-3 py-2 text-sm font-semibold ${on ? "bg-[#E8F1EA] text-[#173D2E]" : "text-[#3D4A42] hover:bg-[#F1F5F1]"}`}>
      {label}
    </Link>
  );
  return (
    <div className="min-h-screen bg-[#F4F7F4]">
      <header className="border-b border-[#E1E7E2] bg-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
          <Link href="/portal" className="flex items-center gap-2 text-[#173D2E]">
            <Leaf className="h-5 w-5" aria-hidden />
            <span className="font-bold">Willsgrove</span>
          </Link>
          <nav aria-label="Portal" className="flex gap-1">
            {link("/portal", "Home", active === "home")}
            {link("/portal/orders", "My orders", active === "orders")}
          </nav>
          <div className="ml-auto flex items-center gap-3 text-sm">
            <span className="text-right leading-tight">
              <span className="block font-semibold text-[#17251E]">{principal.customerName}</span>
              <span className="block text-xs text-[#5E6B63]">{principal.accountName}</span>
            </span>
            <SignOutButton />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
    </div>
  );
}
