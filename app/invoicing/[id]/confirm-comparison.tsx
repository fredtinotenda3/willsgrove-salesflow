"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CheckCircle2, Loader2 } from "lucide-react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";

/** M57 -- confirm the comparison. The server re-checks everything under the order lock; this only asks once. */
export function ConfirmComparison({ orderId, lostSaleLines }: { orderId: string; lostSaleLines: string[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);

  async function confirm() {
    if (lock.current) return;
    lock.current = true;
    setWorking(true);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/compare`, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string; lostSaleLines?: number; trip?: { reference: string } | null };
      if (!res.ok || !body.success) return setError(body.message ?? "Could not confirm the comparison.");
      toast.success("Comparison confirmed", {
        description: `${body.lostSaleLines ? `${body.lostSaleLines} lost sale${body.lostSaleLines === 1 ? "" : "s"} recorded. ` : ""}${body.trip ? `The order was added to trip ${body.trip.reference}, which goes its way that day.` : "The order is ready to dispatch."}`,
      });
      setOpen(false);
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      lock.current = false;
      setWorking(false);
    }
  }

  return (
    <>
      <button type="button" onClick={() => { setError(null); setOpen(true); }} className="inline-flex items-center gap-1.5 rounded-lg bg-[#173D2E] px-4 py-2 text-xs font-semibold text-white hover:brightness-110">
        <CheckCircle2 size={14} aria-hidden /> Confirm comparison
      </button>
      <AlertDialog open={open} onOpenChange={(o) => { if (!working) setOpen(o); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm the comparison?</AlertDialogTitle>
            <AlertDialogDescription>
              The order moves to Ready to dispatch, by the invoiced quantities. The reasons can no longer be changed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {lostSaleLines.length > 0 ? (
            <div className="text-xs text-[#17251E]">
              <p className="font-semibold">Recorded as lost sales (not available when invoicing):</p>
              <ul className="mt-1 list-disc pl-5">{lostSaleLines.map((l) => <li key={l}>{l}</li>)}</ul>
            </div>
          ) : (
            <p className="text-xs text-[#5E6B63]">No line is recorded as a lost sale.</p>
          )}
          {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={working}>Not yet</AlertDialogCancel>
            <button type="button" onClick={() => void confirm()} disabled={working} className="inline-flex items-center justify-center gap-1.5 rounded-md bg-[#173D2E] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
              {working ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <CheckCircle2 size={14} aria-hidden />}
              Confirm
            </button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
