"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FilePlus2, Loader2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import type { FromInvoiceOffer } from "@/lib/invoice-first/order-from-invoice";

const BUTTON = "inline-flex h-9 items-center gap-1.5 rounded-md px-3 text-xs font-semibold disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E] focus-visible:ring-offset-2";

function useCall(invoiceId: string) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function call(method: "POST" | "DELETE", body?: { reason: string | null }, done?: (reference: string) => string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/invoice-reconciliation/${invoiceId}/create-order`, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const d = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string; reference?: string };
      if (!res.ok || !d.success) return setError(d.message ?? "Could not save.");
      toast.success(done?.(d.reference ?? "") ?? "Saved");
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, call };
}

/** Milestone 85 -- an invoice with no order: make the order from it, after checking the customer's own order is not here. */
export function CreateOrderFromInvoice({ invoiceId, offer }: { invoiceId: string; offer: FromInvoiceOffer }) {
  const { busy, error, call } = useCall(invoiceId);
  const [reason, setReason] = useState("");
  return (
    <section aria-labelledby="create-order" className="rounded-xl border border-[#E8EBE6] bg-white p-5">
      <h2 id="create-order" className="text-sm font-bold text-[#17251E]">No order for this invoice</h2>
      {offer.state === "BLOCKED" ? (
        <p className="mt-1 text-xs text-amber-900">{offer.why}</p>
      ) : (
        <div className="mt-1 space-y-3 text-xs text-[#17251E]">
          {offer.notice ? <p className="text-amber-900">{offer.notice}</p> : null}
          {offer.waiting.length > 0 ? (
            <div>
              <p>This customer has {offer.waiting.length === 1 ? "an open order" : `${offer.waiting.length} open orders`} with no invoice. Is it one of these? Then choose it under &quot;Order this invoice belongs to&quot;.</p>
              <ul className="mt-1 space-y-0.5">
                {offer.waiting.map((o) => <li key={o.id}><Link href={`/orders/${o.id}`} className="font-semibold text-[#173D2E] underline">{o.label}</Link></li>)}
              </ul>
            </div>
          ) : null}
          <p className="text-[#5E6B63]">If the customer sent an order, enter that order: only then are lost sales counted. If goods went out with no order, create it from this invoice. It is marked &quot;Created from invoice&quot; and left out of lost sales and supply reports.</p>
          {offer.needsReason ? (
            <label className="block max-w-xl font-semibold">
              Why is the customer&apos;s own order not entered? (required)
              <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} className="mt-1 h-9 w-full rounded-md border border-[#D9E2D3] px-2 text-xs font-normal" />
            </label>
          ) : null}
          <button type="button" disabled={busy || (offer.needsReason && reason.trim().length < 10)} onClick={() => void call("POST", { reason: reason.trim() || null }, (r) => `${r} created, ready to dispatch`)} className={`${BUTTON} bg-[#173D2E] text-white hover:bg-[#122E23]`}>
            {busy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <FilePlus2 size={14} aria-hidden />} Create order from this invoice
          </button>
        </div>
      )}
      {error ? <p role="alert" className="mt-2 text-xs font-semibold text-red-800">{error}</p> : null}
    </section>
  );
}

export function UndoOrderFromInvoice({ invoiceId, orderId, reference }: { invoiceId: string; orderId: string; reference: string }) {
  const { busy, error, call } = useCall(invoiceId);
  const [sure, setSure] = useState(false);
  return (
    <section aria-labelledby="created-order" className="rounded-xl border border-[#E8EBE6] bg-white p-5 text-xs text-[#17251E]">
      <h2 id="created-order" className="text-sm font-bold">Order created from this invoice</h2>
      <p className="mt-1"><Link href={`/orders/${orderId}`} className="font-semibold text-[#173D2E] underline">{reference}</Link> copies this invoice. If the customer&apos;s own order with the same PO number is entered later, it replaces this one by itself.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {sure ? (
          <>
            <button type="button" disabled={busy} onClick={() => void call("DELETE", undefined, (r) => `${r} removed`)} className={`${BUTTON} bg-red-800 text-white hover:bg-red-900`}>{busy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Undo2 size={14} aria-hidden />} Yes, remove the order</button>
            <button type="button" disabled={busy} onClick={() => setSure(false)} className={`${BUTTON} border border-[#D9E2D3]`}>Keep it</button>
          </>
        ) : (
          <button type="button" onClick={() => setSure(true)} className={`${BUTTON} border border-[#D9E2D3] text-[#173D2E] hover:bg-[#EEF3EF]`}><Undo2 size={14} aria-hidden /> Undo</button>
        )}
      </div>
      {error ? <p role="alert" className="mt-2 font-semibold text-red-800">{error}</p> : null}
    </section>
  );
}
