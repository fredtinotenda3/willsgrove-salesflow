"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";

/** Milestone 68 -- staff recorded the delivery; the customer agrees with it in one click. */
export function AgreeDelivery({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const res = await fetch(`/api/portal/orders/${orderId}/claims`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: crypto.randomUUID(), lines: [] }) }).catch(() => null);
        const body = (await res?.json().catch(() => null)) as { success?: boolean; message?: string } | null;
        setBusy(false);
        if (!body?.success) {
          toast.error(body?.message ?? "This could not be saved. Try again.");
          return;
        }
        toast.success("Delivery confirmed. Thank you.");
        router.refresh();
      }}
      className="flex min-h-9 items-center gap-2 rounded-lg bg-[#173D2E] px-3 py-1.5 text-sm font-semibold text-white hover:bg-[#1F4D3A] disabled:opacity-60"
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />} Yes, everything arrived
    </button>
  );
}
