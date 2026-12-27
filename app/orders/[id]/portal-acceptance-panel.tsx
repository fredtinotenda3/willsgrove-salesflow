"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Clock, Loader2, XCircle } from "lucide-react";
import { toast } from "sonner";
import type { PortalAcceptanceInfo } from "@/lib/portal/acceptance";
import { CustomerPrices } from "./customer-prices";

const DT = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Harare", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

const DAY = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Harare", day: "numeric", month: "short", year: "numeric" });

/** Milestone 54 -- a portal order waits here until a member of staff accepts it, or rejects it with a reason the customer sees. */
export function PortalAcceptancePanel({ orderId, info, currency, canChangeList }: { orderId: string; info: PortalAcceptanceInfo; currency: string; canChangeList: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<"accept" | "reject" | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [salespersonId, setSalespersonId] = useState("");
  const [toFix, setToFix] = useState<number[]>([]);

  async function decide(decision: "accept" | "reject") {
    setBusy(decision);
    try {
      const res = await fetch(`/api/orders/${orderId}/acceptance`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(decision === "accept" ? { decision, ...(salespersonId ? { salespersonId } : {}) } : { decision, reason, lines: toFix }),
      });
      const body = (await res.json().catch(() => null)) as { success?: boolean; message?: string } | null;
      if (!res.ok || !body?.success) return void toast.error(body?.message ?? "That did not work.");
      toast.success(decision === "accept" ? "Order accepted. Send it to invoicing next." : "Sent back. The customer sees your reason and a link to correct the order.");
      router.refresh();
    } catch {
      toast.error("That did not work. Check your connection.");
    } finally {
      setBusy(null);
    }
  }

  const trimmed = reason.trim();
  return (
    <section id="accept-order" aria-label="Portal order waiting for acceptance" className="rounded-xl border border-amber-200 bg-amber-50 p-4">
      <p className="flex items-center gap-2 font-semibold text-amber-900">
        <Clock className="h-4 w-4" aria-hidden />
        Customer portal order — waiting for acceptance
      </p>
      <p className="mt-1 text-sm text-amber-900">
        Sent by {info.accountName} ({info.email}) on {DT.format(new Date(info.submittedAt))}
        {info.requestedDeliveryDate ? `; delivery wanted ${DAY.format(new Date(`${info.requestedDeliveryDate}T12:00:00Z`))}` : ""}. Check the lines and prices, then accept it. It cannot be sent or printed until then.
      </p>
      {info.unpricedLines > 0 ? (
        <p role="note" className="mt-2 text-sm font-semibold text-red-800">
          {info.unpricedLines} line(s) have no unit price (no price on the customer&apos;s PO or price list). Set the prices before accepting.
        </p>
      ) : null}
      {info.toConfirm.length > 0 ? <CustomerPrices orderId={orderId} currency={currency} lines={info.toConfirm} canChangeList={canChangeList} /> : null}
      {info.needsSalesperson && !rejecting ? (
        <label className="mt-3 block max-w-sm text-sm font-semibold text-amber-950">
          Salesperson (this customer has no account manager)
          <select value={salespersonId} onChange={(e) => setSalespersonId(e.target.value)} className="mt-1 block w-full rounded-lg border border-amber-300 bg-white px-3 py-2 font-normal">
            <option value="">Choose…</option>
            {info.salespeople.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {rejecting ? (
        <div className="mt-3 space-y-2">
          <label className="block text-sm font-semibold text-amber-950">
            What must the customer correct? They see this text (10–500 characters)
            <textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 block w-full rounded-lg border border-amber-300 bg-white px-3 py-2 font-normal" />
          </label>
          <fieldset className="text-sm text-amber-950">
            <legend className="font-semibold">Lines to correct (optional). They are highlighted for the customer.</legend>
            <div className="mt-1 grid max-h-40 gap-x-4 overflow-y-auto rounded-lg border border-amber-300 bg-white p-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
              {info.lines.map((l) => (
                <label key={l.lineNumber} className="flex min-h-7 items-center gap-2">
                  <input type="checkbox" checked={toFix.includes(l.lineNumber)} onChange={(e) => setToFix((v) => (e.target.checked ? [...v, l.lineNumber] : v.filter((n) => n !== l.lineNumber)))} />
                  {l.lineNumber}. {l.product}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy !== null || trimmed.length < 10} onClick={() => decide("reject")} className="flex min-h-10 items-center gap-1.5 rounded-lg bg-red-800 px-4 text-sm font-semibold text-white disabled:opacity-50">
              {busy === "reject" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <XCircle className="h-4 w-4" aria-hidden />}
              Send back to the customer
            </button>
            <button type="button" onClick={() => setRejecting(false)} className="min-h-10 rounded-lg border border-amber-300 bg-white px-4 text-sm font-semibold text-amber-950">
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" disabled={busy !== null || info.unpricedLines > 0 || info.toConfirm.length > 0 || (info.needsSalesperson && !salespersonId)} onClick={() => decide("accept")} className="flex min-h-10 items-center gap-1.5 rounded-lg bg-[#173D2E] px-4 text-sm font-semibold text-white disabled:opacity-60">
            {busy === "accept" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />}
            Accept order
          </button>
          <button type="button" disabled={busy !== null} onClick={() => setRejecting(true)} className="flex min-h-10 items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-4 text-sm font-semibold text-amber-950">
            <XCircle className="h-4 w-4" aria-hidden />
            Not accepted…
          </button>
        </div>
      )}
    </section>
  );
}
