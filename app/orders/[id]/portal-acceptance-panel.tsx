"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Clock, Loader2, XCircle } from "lucide-react";
import { toast } from "sonner";

const DT = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Harare", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

const DAY = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Harare", day: "numeric", month: "short", year: "numeric" });

/** Milestone 54 -- a portal order waits here until a member of staff accepts it, or rejects it with a reason the customer sees. */
export function PortalAcceptancePanel({ orderId, info }: { orderId: string; info: { accountName: string; email: string; submittedAt: string; requestedDeliveryDate: string | null } }) {
  const router = useRouter();
  const [busy, setBusy] = useState<"accept" | "reject" | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");

  async function decide(decision: "accept" | "reject") {
    setBusy(decision);
    try {
      const res = await fetch(`/api/orders/${orderId}/acceptance`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(decision === "accept" ? { decision } : { decision, reason }),
      });
      const body = (await res.json().catch(() => null)) as { success?: boolean; message?: string } | null;
      if (!res.ok || !body?.success) return void toast.error(body?.message ?? "That did not work.");
      toast.success(decision === "accept" ? "Order accepted. It can now be picked." : "Order rejected. The customer sees your reason.");
      router.refresh();
    } catch {
      toast.error("That did not work. Check your connection.");
    } finally {
      setBusy(null);
    }
  }

  const trimmed = reason.trim();
  return (
    <section aria-label="Portal order waiting for acceptance" className="rounded-xl border border-amber-200 bg-amber-50 p-5">
      <p className="flex items-center gap-2 font-semibold text-amber-900">
        <Clock className="h-4 w-4" aria-hidden />
        Customer portal order — waiting for acceptance
      </p>
      <p className="mt-1 text-sm text-amber-900">
        Sent by {info.accountName} ({info.email}) on {DT.format(new Date(info.submittedAt))}
        {info.requestedDeliveryDate ? `; delivery wanted ${DAY.format(new Date(`${info.requestedDeliveryDate}T12:00:00Z`))}` : ""}. Check the lines and prices, then accept it so it can be picked. Picking is blocked until then.
      </p>
      {rejecting ? (
        <div className="mt-3 space-y-2">
          <label className="block text-sm font-semibold text-amber-950">
            Reason the customer will see (10–500 characters)
            <textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 block w-full rounded-lg border border-amber-300 bg-white px-3 py-2 font-normal" />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy !== null || trimmed.length < 10} onClick={() => decide("reject")} className="flex min-h-10 items-center gap-1.5 rounded-lg bg-red-800 px-4 text-sm font-semibold text-white disabled:opacity-50">
              {busy === "reject" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <XCircle className="h-4 w-4" aria-hidden />}
              Reject order
            </button>
            <button type="button" onClick={() => setRejecting(false)} className="min-h-10 rounded-lg border border-amber-300 bg-white px-4 text-sm font-semibold text-amber-950">
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" disabled={busy !== null} onClick={() => decide("accept")} className="flex min-h-10 items-center gap-1.5 rounded-lg bg-[#173D2E] px-4 text-sm font-semibold text-white disabled:opacity-60">
            {busy === "accept" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />}
            Accept order
          </button>
          <button type="button" disabled={busy !== null} onClick={() => setRejecting(true)} className="flex min-h-10 items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-4 text-sm font-semibold text-amber-950">
            <XCircle className="h-4 w-4" aria-hidden />
            Reject…
          </button>
        </div>
      )}
    </section>
  );
}
