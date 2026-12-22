"use client";

import { useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { canConfirm } from "@/lib/ui/confirm";

/**
 * Milestone 43 -- confirmation for a risky action. Optional typed confirmation (e.g. the order reference) and a
 * mandatory reason. The confirm button is disabled while the action runs, so a double click cannot submit twice; the
 * dialog stays open and shows the error if the action fails.
 */
export function ConfirmDialog({
  trigger,
  title,
  description,
  confirmLabel,
  onConfirm,
  requireText = null,
  requireReason = false,
  destructive = false,
  children,
}: {
  trigger: ReactNode;
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: (reason: string) => Promise<{ ok: true } | { ok: false; message: string }>;
  requireText?: string | null;
  requireReason?: boolean;
  destructive?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const check = canConfirm({ typed, reason, pending }, { requireText, requireReason });

  async function run() {
    if (!check.ok) return;
    setPending(true);
    setError(null);
    try {
      const r = await onConfirm(reason.trim());
      if (r.ok) {
        setOpen(false);
        setTyped("");
        setReason("");
      } else setError(r.message);
    } catch {
      setError("Something went wrong. Nothing was changed if this message stays; refresh to check.");
    } finally {
      setPending(false);
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={(o) => !pending && setOpen(o)}>
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {children}
        {requireReason ? (
          <label className="block text-sm">
            <span className="font-semibold text-stone-800">Reason (required)</span>
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} className="mt-1 w-full rounded-lg border border-stone-300 p-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E]" />
          </label>
        ) : null}
        {requireText ? (
          <label className="block text-sm">
            <span className="font-semibold text-stone-800">Type <code className="rounded bg-stone-100 px-1">{requireText}</code> to confirm</span>
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" className="mt-1 h-10 w-full rounded-lg border border-stone-300 px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E]" />
          </label>
        ) : null}
        {error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2 text-sm text-red-900">{error}</p> : null}
        {!check.ok && check.why && !pending ? <p className="text-xs text-stone-600">{check.why}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <button type="button" onClick={run} disabled={!check.ok} className={`inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 ${destructive ? "bg-red-700 hover:bg-red-800" : "bg-[#173D2E] hover:bg-[#24543F]"}`}>
            {pending ? <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden /> : null}
            {confirmLabel}
          </button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
