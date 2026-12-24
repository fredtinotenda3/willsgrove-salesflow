"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { toast } from "sonner";
import { ChevronDown, ChevronUp, FileText, Loader2, Check, RotateCcw, Lock, Truck, Upload } from "lucide-react";
import { formatCurrencyAmount } from "@/lib/format/currency";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/**
 * The "Mark as Invoiced" step of the order workflow (see lib/invoice-
 * recording/validation.ts's own comment for the underlying design).
 *
 * Invoicing comes BEFORE dispatch and is never skipped: once picking is
 * authorised (Ready to Invoice) this panel is where the order is marked as
 * invoiced -- the full order in one go, or line by line -- and only
 * invoiced goods can then be dispatched (lib/fulfilment/dispatch.ts). Once
 * everything picked is invoiced the panel offers the "Dispatch" button.
 *
 * Renders nothing for an order with nothing picked yet and nothing ever
 * invoiced, never an empty/disabled panel.
 */

type EligibilityLine = {
  orderLineId: string;
  pickedQuantity: string;
  lineNumber: number;
  description: string;
  sapItemCode: string | null;
  unitCode: string;
  dispatchedQuantity: string;
  alreadyInvoicedQuantity: string;
  remainingToInvoice: string;
  suggestedUnitPrice: string | null;
};

type Eligibility = {
  orderId: string;
  orderReference: string;
  currency: string;
  customerName: string;
  lines: EligibilityLine[];
};

type RecordedInvoice = {
  id: string;
  sapDocNum: string;
  invoiceDate: string | null;
  total: string | null;
  currencyCode: string | null;
  lineCount: number;
  state: "RECORDED" | "RESET";
  reset: { at: string | null; reason: string | null } | null;
  resetBlockers: string[];
};

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const data: unknown = await response.json();
    return data !== null && typeof data === "object" ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * `readOnly`: the order has been delivered / completed. Invoicing is closed -- the recorded invoices stay
 * visible, but no invoicing form, reset or Dispatch button is offered (a delivered order is a finished record).
 */
export default function RecordInvoicePanel({ orderId, readOnly = false }: { orderId: string; readOnly?: boolean }) {
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [eligibility, setEligibility] = useState<Eligibility | null>(null);
  const [recorded, setRecorded] = useState<RecordedInvoice[]>([]);
  const [canResetRaw, setCanReset] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const initialised = useRef(false);

  const [resetTarget, setResetTarget] = useState<RecordedInvoice | null>(null);
  const [resetReason, setResetReason] = useState("");
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/orders/${orderId}/record-invoice`, { cache: "no-store" });
      const data = await readJson(response);
      if (response.ok && data.success === true) {
        const loaded = data.eligibility as Eligibility;
        setEligibility(loaded);
        setRecorded((data.recordedInvoices as RecordedInvoice[] | undefined) ?? []);
        setCanReset(data.canReset === true);
        // First load only: open the panel straight away when there is something to invoice, so the
        // required step is visible rather than hidden behind a collapsed header.
        if (!initialised.current) {
          initialised.current = true;
          setExpanded(loaded.lines.length > 0);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    // Deferred so no setState runs synchronously in the effect body.
    const handle = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(handle);
  }, [load]);

  async function confirmReset() {
    if (!resetTarget || resetting) return;
    setResetting(true);
    setResetError(null);
    try {
      const response = await fetch(`/api/orders/${orderId}/record-invoice/${resetTarget.id}/reset`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: resetReason }),
      });
      const data = await readJson(response);
      if (!response.ok || data.success !== true) {
        setResetError(typeof data.message === "string" ? data.message : "Unable to reset this invoice.");
        return;
      }
      toast.success("Invoice reset", { description: `${resetTarget.sapDocNum} has been voided and its quantity can be invoiced again.` });
      setResetTarget(null);
      setResetReason("");
      await load();
      router.refresh();
    } catch {
      setResetError("A network error occurred.");
    } finally {
      setResetting(false);
    }
  }

  const canReset = canResetRaw && !readOnly;
  const activeInvoices = recorded.filter((invoice) => invoice.state === "RECORDED");
  const hasRemaining = !readOnly && (eligibility?.lines.length ?? 0) > 0;
  // Nothing to invoice and nothing ever recorded (or a delivered order with no invoice on file): nothing to show.
  if (loading || !eligibility || (!hasRemaining && recorded.length === 0)) return null;

  return (
    <section id="invoice" className="scroll-mt-24 rounded-xl border border-[#E8EBE6] bg-white">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between px-5 py-4 text-left"
      >
        <span className="flex items-center gap-2 text-sm font-semibold text-[#17251E]">
          <FileText size={16} className="text-[#315C43]" />
          {hasRemaining ? "Waiting for the SAP invoice" : "Invoiced"}
          {hasRemaining ? (
            <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700">
              {eligibility.lines.length} line(s) picked, not yet invoiced
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
              <Check size={10} /> Completed
            </span>
          )}
        </span>
        {expanded ? <ChevronUp size={16} className="text-gray-500" /> : <ChevronDown size={16} className="text-gray-500" />}
      </button>

      {expanded && (
        <div className="border-t border-[#E8EBE6] p-5">
          {recorded.length > 0 && (
            <ul className="mb-5 space-y-2" aria-label="Invoices recorded for this order">
              {recorded.map((invoice) => (
                <li key={invoice.id} className={`rounded-lg border p-3 text-xs ${invoice.state === "RESET" ? "border-gray-200 bg-gray-50 text-gray-500" : "border-emerald-200 bg-emerald-50/50"}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`font-semibold tabular-nums ${invoice.state === "RESET" ? "line-through" : "text-[#17251E]"}`}>{invoice.sapDocNum}</span>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${invoice.state === "RESET" ? "bg-gray-200 text-gray-600" : "bg-emerald-100 text-emerald-700"}`}>
                      {invoice.state === "RESET" ? "Reset" : "Recorded"}
                    </span>
                    <span className="tabular-nums text-gray-500">
                      {invoice.invoiceDate ?? "—"} · {invoice.lineCount} line(s)
                      {invoice.total ? ` · ${formatCurrencyAmount(invoice.currencyCode, invoice.total)}` : ""}
                    </span>
                    <span className="ml-auto flex items-center gap-3">
                      {invoice.state === "RECORDED" && (
                        <Link href={`/invoice-reconciliation/${invoice.id}`} className="font-semibold text-[#173D2E] hover:underline">
                          Open invoice
                        </Link>
                      )}
                      {invoice.state === "RECORDED" && canReset && invoice.resetBlockers.length === 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setResetTarget(invoice);
                            setResetReason("");
                            setResetError(null);
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-red-200 px-2 py-1 font-semibold text-red-700 hover:bg-red-50"
                        >
                          <RotateCcw size={12} /> Reset
                        </button>
                      )}
                    </span>
                  </div>
                  {invoice.state === "RECORDED" && canReset && invoice.resetBlockers.length > 0 && (
                    <p className="mt-2 flex items-start gap-1.5 text-gray-500">
                      <Lock size={12} className="mt-0.5 shrink-0" />
                      Cannot be reset: {invoice.resetBlockers.join("; ")}.
                    </p>
                  )}
                  {invoice.state === "RESET" && invoice.reset?.reason && (
                    <p className="mt-1.5">Reset{invoice.reset.at ? ` on ${invoice.reset.at.slice(0, 10)}` : ""}: {invoice.reset.reason}</p>
                  )}
                </li>
              ))}
            </ul>
          )}

          {!hasRemaining && (
            <p className="text-xs text-gray-500">
              {readOnly ? "This order has been delivered, so invoicing is closed and shown read-only." : "Everything picked has been invoiced."}
              {activeInvoices.length > 0 && canReset && !readOnly ? " A Sales Manager or Administrator can reset an invoice to correct a mistake." : ""}
            </p>
          )}

          {!hasRemaining && !readOnly && activeInvoices.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg bg-emerald-50 p-3 text-xs">
              <span className="font-semibold text-emerald-700">Next step: dispatch the invoiced goods.</span>
              <Link href={`/fulfilment/${orderId}`} className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-[#173D2E] px-4 py-2 font-semibold text-white hover:brightness-110">
                <Truck size={14} /> Dispatch
              </Link>
            </div>
          )}

          {hasRemaining && (
            <div className="space-y-3">
              <p className="text-xs text-gray-600">
                Invoicing is done in SAP. Save the SAP invoice for this order as a PDF (a scan works) and upload it here.
                Once someone allowed to verify invoices has checked it, the invoiced lines are marked on this order and the
                goods can be dispatched. Typing an invoice into SalesFlow is no longer used.
              </p>
              <ul className="space-y-1 text-xs text-gray-600" aria-label="Lines still to invoice">
                {eligibility.lines.map((line) => (
                  <li key={line.orderLineId} className="flex justify-between gap-3">
                    <span>
                      {line.lineNumber}. {line.description} {line.sapItemCode ? <span className="font-mono text-gray-500">({line.sapItemCode})</span> : null}
                    </span>
                    <span className="tabular-nums">
                      {line.remainingToInvoice} {line.unitCode} picked, not invoiced
                    </span>
                  </li>
                ))}
              </ul>
              <Link href={`/invoice-reconciliation/uploads?orderId=${orderId}`} className="inline-flex items-center gap-1.5 rounded-lg bg-[#173D2E] px-4 py-2 text-xs font-semibold text-white hover:brightness-110">
                <Upload size={14} /> Upload the SAP invoice
              </Link>
            </div>
          )}
        </div>
      )}

      <AlertDialog open={resetTarget !== null} onOpenChange={(open) => { if (!open && !resetting) setResetTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset invoice {resetTarget?.sapDocNum}?</AlertDialogTitle>
            <AlertDialogDescription>
              This voids the invoice recorded in SalesFlow and makes its quantities available to invoice again. The
              invoice stays visible here as &ldquo;Reset&rdquo; and the action is written to the audit history. It cannot be
              undone, but a new invoice can be recorded afterwards.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label className="block text-xs font-medium text-gray-700">
            Reason (required)
            <textarea
              value={resetReason}
              onChange={(event) => setResetReason(event.target.value)}
              rows={3}
              maxLength={500}
              className="mt-1 w-full rounded-lg border border-gray-200 px-2 py-1.5 text-sm"
              placeholder="e.g. Wrong quantities entered"
            />
          </label>
          {resetError && <p role="alert" className="text-xs text-red-600">{resetError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={resetting}>Keep invoice</AlertDialogCancel>
            <button
              type="button"
              onClick={confirmReset}
              disabled={resetting || resetReason.trim().length < 5}
              className="inline-flex items-center justify-center gap-1.5 rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {resetting ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
              Reset invoice
            </button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
