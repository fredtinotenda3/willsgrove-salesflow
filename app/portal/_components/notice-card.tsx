"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronRight, PackageCheck, ReceiptText, ThumbsUp, Truck, XCircle, type LucideIcon } from "lucide-react";
import { ProductPicture } from "@/components/product-picture";
import type { PortalNotice } from "@/lib/portal/notifications";

const LOOK: Record<PortalNotice["kind"], { icon: LucideIcon; badge: string; title: string }> = {
  ACCEPTED: { icon: ThumbsUp, badge: "bg-[#DDEBE0] text-[#173D2E]", title: "Order accepted" },
  INVOICED: { icon: ReceiptText, badge: "bg-sky-100 text-sky-900", title: "Invoice ready" },
  DISPATCHED: { icon: Truck, badge: "bg-amber-100 text-amber-950", title: "On its way: confirm when it arrives" },
  DELIVERED: { icon: PackageCheck, badge: "bg-[#173D2E] text-white", title: "Delivered" },
  REJECTED: { icon: XCircle, badge: "bg-red-100 text-red-900", title: "Please correct this order" },
  CANCELLED: { icon: XCircle, badge: "bg-red-100 text-red-900", title: "Cancelled" },
};

/** Milestone 66 -- one update. It keeps its "New" mark while this page is open, although opening the page marks it read. */
export function NoticeCard({ notice, time }: { notice: PortalNotice; time: string }) {
  const [fresh] = useState(!notice.read);
  const look = LOOK[notice.kind];
  const Icon = look.icon;
  return (
    <Link href={`/portal/orders/${notice.orderId}${notice.kind === "REJECTED" ? "#correct" : notice.kind === "DISPATCHED" ? "/receive" : ""}`} className={`group flex items-center gap-4 rounded-2xl border bg-white p-4 transition hover:border-[#1F7A4D]/50 hover:shadow-md ${fresh ? "border-[#1F7A4D]/40" : "border-[#E1E7E2]"}`}>
      <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${look.badge}`}>
        <Icon className="h-6 w-6" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2 font-bold text-[#17251E]">
          {look.title}
          {fresh ? <span className="rounded-full bg-[#C2410C] px-2 py-0.5 text-xs font-bold text-white">New</span> : null}
        </span>
        <span className="mt-0.5 block text-sm text-[#5E6B63]">
          {notice.poReference ? `Your PO ${notice.poReference}` : notice.reference} · {notice.lines} product{notice.lines === 1 ? "" : "s"}
        </span>
        {notice.reason ? <span className="mt-1 block text-sm font-semibold text-red-800">{notice.reason} <span className="underline underline-offset-2">Open it to correct</span></span> : null}
      </span>
      <span className="hidden -space-x-2 sm:flex">
        {notice.products.map((p, i) => (
          <ProductPicture key={i} name={p} size={38} className="rounded-full ring-2 ring-white" />
        ))}
      </span>
      <span className="whitespace-nowrap text-sm tabular-nums text-[#5E6B63]">{time}</span>
      <ChevronRight className="hidden h-5 w-5 shrink-0 text-[#5E6B63] transition group-hover:translate-x-0.5 motion-reduce:transition-none sm:block" aria-hidden />
    </Link>
  );
}
