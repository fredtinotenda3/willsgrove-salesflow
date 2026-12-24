"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Ban, Loader2 } from "lucide-react";

/**
 * Milestone 51 -- record that SAP cancelled this invoice (a corrected invoice is then uploaded as a new one). The
 * server refuses it when a delivery outcome, claim or credit note already depends on the invoice.
 */
export function CancelInSap({ invoiceId, sapDocNum }: { invoiceId: string; sapDocNum: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/invoice-reconciliation/${invoiceId}/cancel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason }) });
      const d = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string };
      if (!res.ok || !d.success) return setError(d.message ?? "Could not record the cancellation.");
      setOpen(false);
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-labelledby="cancel-sap" className="rounded-xl border border-[#E8EBE6] bg-white p-5">
      <h2 id="cancel-sap" className="text-sm font-bold text-[#17251E]">
        Cancelled in SAP?
      </h2>
      <p className="mt-1 text-xs text-[#5E6B63]">
        If SAP cancelled {sapDocNum} (for example to issue a corrected invoice), record it here. It stays on record, stops counting everywhere, and the corrected invoice is uploaded as a new one.
      </p>
      {open ? (
        <div className="mt-3 space-y-2">
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} placeholder="Why SAP cancelled it (at least 10 characters)" aria-label="Why SAP cancelled the invoice" className="w-full rounded-md border border-[#D9E2D3] px-2 py-1.5 text-xs" />
          {error ? <p role="alert" className="text-xs text-red-800">{error}</p> : null}
          <div className="flex gap-2">
            <button type="button" onClick={submit} disabled={busy || reason.trim().length < 10} className="inline-flex items-center gap-1 rounded-md bg-red-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
              {busy ? <Loader2 size={12} className="animate-spin" /> : <Ban size={12} />} Record as cancelled
            </button>
            <button type="button" onClick={() => setOpen(false)} className="rounded-md px-3 py-1.5 text-xs text-[#5E6B63] hover:underline">
              Keep it
            </button>
          </div>
        </div>
      ) : (
        <button type="button" onClick={() => setOpen(true)} className="mt-3 text-xs font-semibold text-red-700 hover:underline">
          Record that SAP cancelled this invoice
        </button>
      )}
    </section>
  );
}
