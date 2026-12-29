"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

export type OrderChoice = { id: string; label: string };

/** Milestone 77 -- the order a verified invoice belongs to, and moving it when it was put on the wrong one. */
export function ChangeOrder({ invoiceId, current, choices }: { invoiceId: string; current: string | null; choices: OrderChoice[] }) {
  const router = useRouter();
  const [orderId, setOrderId] = useState(current ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = orderId !== (current ?? "");
  async function save() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/invoice-reconciliation/${invoiceId}/order`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderId: orderId || null, reason }) });
      const d = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string; matchedLines?: number };
      if (!res.ok || !d.success) return setError(d.message ?? "Could not change the order.");
      toast.success(orderId ? `Moved; ${d.matchedLines ?? 0} line(s) matched` : "Taken off the order");
      setReason("");
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-labelledby="change-order" className="rounded-xl border border-[#E8EBE6] bg-white p-5">
      <h2 id="change-order" className="text-sm font-bold text-[#17251E]">Order this invoice belongs to</h2>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <select value={orderId} onChange={(e) => setOrderId(e.target.value)} aria-label="Order this invoice belongs to" className="h-8 min-w-0 max-w-full rounded-md border border-[#D9E2D3] bg-white px-2 text-xs">
          <option value="">No order (its order is not in SalesFlow)</option>
          {choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
        {changed && (
          <>
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Why" aria-label="Why the order changes" className="h-8 w-64 max-w-full rounded-md border border-[#D9E2D3] px-2 text-xs" />
            <button type="button" onClick={save} disabled={busy || reason.trim().length < 5} className="inline-flex h-8 items-center gap-1 rounded-md bg-[#173D2E] px-3 text-xs font-semibold text-white disabled:opacity-50">
              {busy && <Loader2 size={12} className="animate-spin" />} Change order
            </button>
          </>
        )}
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-red-800">{error}</p>}
      {changed && <p className="mt-1 text-[11px] text-[#5E6B63]">Its lines are matched again from the start. The invoice itself does not change.</p>}
    </section>
  );
}
