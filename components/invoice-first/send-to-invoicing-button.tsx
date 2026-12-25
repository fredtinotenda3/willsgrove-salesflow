"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { FileSpreadsheet, Loader2, Printer, Send } from "lucide-react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";

/**
 * M57 -- "Send to invoicing" / "Reprint forms". One POST; then both documents are offered together for printing:
 * the Warehouse Assembly Form (the warehouse writes what it had) and the SAP Invoice Handover (ordered quantities).
 * Links rather than automatic pop-ups, so a browser's pop-up blocker can never swallow one of them silently.
 */
export function SendToInvoicingButton({ orderId, mode, className }: { orderId: string; mode: "send" | "reprint"; className: string }) {
  const router = useRouter();
  const [working, setWorking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<{ handoverUrl: string | null; handoverError: string | null; formUrl: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);

  async function send() {
    if (lock.current) return;
    lock.current = true;
    setWorking(true);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/send-to-invoicing`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const body = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        message?: string;
        alreadySent?: boolean;
        handover?: { downloadUrl?: string } | null;
        handoverError?: string | null;
        assemblyFormUrl?: string;
      };
      if (!res.ok || !body.success) {
        setError(body.message ?? "Could not send this order to invoicing.");
        return;
      }
      setConfirming(false);
      setDone({ handoverUrl: body.handover?.downloadUrl ?? null, handoverError: body.handoverError ?? null, formUrl: body.assemblyFormUrl ?? `/orders/${orderId}/assembly-form` });
      toast.success(body.alreadySent ? "Forms ready to reprint" : "Sent to invoicing", { description: "Print the warehouse form and the SAP handover." });
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      lock.current = false;
      setWorking(false);
    }
  }

  const primary = "inline-flex items-center justify-center gap-1.5 rounded-md bg-[#173D2E] px-4 py-2 text-sm font-medium text-white disabled:opacity-50";
  return (
    <>
      <button type="button" onClick={() => (mode === "send" ? (setError(null), setConfirming(true)) : void send())} disabled={working} className={className}>
        {working ? <Loader2 size={14} className="animate-spin" aria-hidden /> : mode === "send" ? <Send size={14} aria-hidden /> : <Printer size={14} aria-hidden />}
        {mode === "send" ? "Send to invoicing" : "Reprint forms"}
      </button>
      {mode === "reprint" && error ? <p role="alert" className="w-full text-xs text-red-700">{error}</p> : null}

      <AlertDialog open={confirming} onOpenChange={(open) => { if (!working) setConfirming(open); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Send this order to invoicing?</AlertDialogTitle>
            <AlertDialogDescription>
              This prints the warehouse form and the SAP Invoice Handover together. The warehouse fills in the form and hands
              it to the invoicing team, who invoice in SAP from both. The order then waits for its SAP invoice; you can still
              correct it until the invoice is recorded (then reprint the forms).
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={working}>Not yet</AlertDialogCancel>
            <button type="button" onClick={() => void send()} disabled={working} className={primary}>
              {working ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Send size={14} aria-hidden />}
              Send to invoicing
            </button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={done !== null} onOpenChange={(open) => { if (!open) setDone(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Print both documents</AlertDialogTitle>
            <AlertDialogDescription>Give both to the warehouse; the completed form goes to the invoicing team with the handover.</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex flex-col gap-2">
            <a href={done?.formUrl ?? "#"} target="_blank" rel="noopener" className={primary}>
              <Printer size={14} aria-hidden /> Open the warehouse form
            </a>
            {done?.handoverUrl ? (
              <a href={done.handoverUrl} className={primary}>
                <FileSpreadsheet size={14} aria-hidden /> Download the SAP handover (Excel)
              </a>
            ) : (
              <p role="alert" className="text-xs text-red-700">{done?.handoverError ?? "The handover file is not available."} Use Reprint forms to try again.</p>
            )}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Close</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
