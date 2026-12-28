"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, X } from "lucide-react";
import { toast } from "sonner";

export function QuotationAnswer({ id }: { id: string }) {
  const router = useRouter();
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  async function answer(accept: boolean) {
    setBusy(true);
    const res = await fetch(`/api/portal/quotations/${id}/answer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accept, reason: reason.trim() || undefined }) }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as { success?: boolean; message?: string } | null;
    setBusy(false);
    if (!body?.success) {
      toast.error(body?.message ?? "Your answer could not be saved. Try again.");
      return;
    }
    toast.success(accept ? "Accepted. Willsgrove will make it an order." : "Declined.");
    router.refresh();
  }
  return (
    <div className="mt-5 flex flex-wrap items-end gap-3">
      {declining ? (
        <>
          <label className="min-w-60 flex-1 text-sm text-[#3D4A42]">Why, if you want to say
            <input value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} className="mt-1 h-11 w-full rounded-lg border border-[#B9C6BC] bg-white px-3 text-base" />
          </label>
          <button type="button" disabled={busy} onClick={() => void answer(false)} className="flex min-h-11 items-center gap-2 rounded-lg bg-red-800 px-4 font-semibold text-white disabled:opacity-60">{busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}Decline it</button>
          <button type="button" disabled={busy} onClick={() => setDeclining(false)} className="min-h-11 rounded-lg border border-[#C9D5C3] bg-white px-4 font-semibold text-[#3D4A42]">Back</button>
        </>
      ) : (
        <>
          <button type="button" disabled={busy} onClick={() => void answer(true)} className="flex min-h-12 items-center gap-2 rounded-xl bg-[#173D2E] px-6 text-base font-bold text-white hover:bg-[#1F4D3A] disabled:opacity-60">{busy ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <Check className="h-5 w-5" aria-hidden />}Accept quotation</button>
          <button type="button" disabled={busy} onClick={() => setDeclining(true)} className="flex min-h-12 items-center gap-2 rounded-xl border border-[#C9D5C3] bg-white px-5 font-semibold text-[#3D4A42] hover:bg-[#F1F5F1]"><X className="h-5 w-5" aria-hidden />Decline</button>
        </>
      )}
    </div>
  );
}
