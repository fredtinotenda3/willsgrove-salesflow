"use client";

import { Fragment, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, FileSpreadsheet, Loader2, Pencil, Printer, Send } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { formatCurrencyAmount } from "@/lib/format/currency";
import { productRowStyle } from "@/lib/ui/product-tint";
import type { InvoicingPreview } from "@/lib/invoice-first/send";
import { FixLine } from "./fix-line";

type Sent = { handoverUrl: string | null; handoverError: string | null; emailedTo: string | null; emailError: string | null; formUrl: string };

/**
 * M57 "Send to invoicing". Milestone 67: before anything is sent, the person sees the order's total, the file's total
 * and every line in the file, and agrees or goes back to correct a line. The server refuses to send if the total has
 * changed since. The Excel file is emailed when email is set up, and always saved on the order page.
 */
export function SendToInvoicingButton({ orderId, mode, className }: { orderId: string; mode: "send" | "reprint"; className: string }) {
  const router = useRouter();
  const [working, setWorking] = useState(false);
  const [preview, setPreview] = useState<InvoicingPreview | null>(null);
  const [done, setDone] = useState<Sent | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** M74: the line being corrected inside the dialog. */
  const [fixing, setFixing] = useState<string | null>(null);
  const lock = useRef(false);

  async function check() {
    setWorking(true);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/send-to-invoicing`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string; preview?: InvoicingPreview };
      if (!res.ok || !body.preview) return void toast.error(body.message ?? "Could not prepare the invoicing file.");
      setPreview(body.preview);
      setFixing(null);
    } catch {
      toast.error("Could not reach the server.");
    } finally {
      setWorking(false);
    }
  }

  async function send() {
    if (lock.current || !preview?.fileTotal) return;
    lock.current = true;
    setWorking(true);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/send-to-invoicing`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agreedTotal: preview.fileTotal }) });
      const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string; handover?: { downloadUrl?: string } | null; handoverError?: string | null; emailedTo?: string | null; emailError?: string | null; assemblyFormUrl?: string };
      if (!res.ok || !body.success) return setError(body.message ?? "Could not send this order to invoicing.");
      setPreview(null);
      setDone({ handoverUrl: body.handover?.downloadUrl ?? null, handoverError: body.handoverError ?? null, emailedTo: body.emailedTo ?? null, emailError: body.emailError ?? null, formUrl: body.assemblyFormUrl ?? `/orders/${orderId}/assembly-form` });
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      lock.current = false;
      setWorking(false);
    }
  }

  async function saved() {
    await check();
    toast.success("Line corrected", { description: "Kept on the order timeline. The total below is the new one." });
    router.refresh();
  }

  function fix(hash: string) {
    setPreview(null);
    // After the window has closed, so the page can scroll. Setting the hash marks the line.
    setTimeout(() => {
      window.location.hash = "";
      window.location.hash = hash;
    }, 200);
  }

  const primary = "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-[#173D2E] px-4 text-sm font-semibold text-white hover:bg-[#24543F] disabled:opacity-50";
  const plain = "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-[#C9D2C9] bg-white px-4 text-sm font-semibold text-[#17251E] hover:bg-[#F1F5F1] disabled:opacity-50";
  const money = (v: string | null) => (v === null || !preview ? "Not complete" : formatCurrencyAmount(preview.currency, v));
  const same = preview?.orderTotal != null && Number(preview.orderTotal) === Number(preview.fileTotal);
  const warned = preview?.lines.filter((l) => l.warnings.length > 0).length ?? 0;
  const cell = "border border-[#DDE3DD] px-2 py-0.5";

  return (
    <>
      <button type="button" onClick={() => void check()} disabled={working} className={className}>
        {working && !preview ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Send size={14} aria-hidden />}
        {mode === "send" ? "Send to invoicing" : "Send again"}
      </button>

      <Dialog open={preview !== null} onOpenChange={(open) => (!open && !working ? setPreview(null) : null)}>
        <DialogContent className="flex max-h-[92vh] flex-col gap-3 sm:max-w-4xl">
          <DialogTitle className="text-lg font-bold text-[#17251E]">Do you agree with this total?</DialogTitle>
          {preview ? (
            <>
              <dl className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-[#DDE3DD] px-4 py-2">
                  <dt className="text-xs text-[#5E6B63]">This order, before VAT</dt>
                  <dd className="text-xl font-bold tabular-nums text-[#17251E]">{money(preview.orderTotal)}</dd>
                </div>
                <div className={`rounded-lg border px-4 py-2 ${same ? "border-[#DDE3DD]" : "border-amber-400 bg-amber-50"}`}>
                  <dt className="text-xs text-[#5E6B63]">File for invoicing, before VAT</dt>
                  <dd className="text-xl font-bold tabular-nums text-[#17251E]">{money(preview.fileTotal)}</dd>
                </div>
              </dl>
              <DialogDescription className="text-xs text-[#3D4A42]">
                {preview.lines.length} line{preview.lines.length === 1 ? "" : "s"}. {warned > 0 ? `${warned} to look at first, marked below. ` : ""}
                {!same && preview.orderTotal !== null && preview.fileTotal !== null ? "The cents differ because the file rounds each line, as an invoice does. " : ""}
                {preview.emailReady ? `The file goes to ${preview.email} and stays on this order.` : "Email is not set up, so the file is saved on this order for you to download and send."}
              </DialogDescription>
              {preview.problems.length > 0 ? (
                <ul role="alert" className="rounded-lg bg-red-50 px-4 py-2 text-xs font-semibold text-red-800">
                  {preview.problems.map((p) => <li key={p}>{p}</li>)}
                </ul>
              ) : null}
              <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-[#C9D2C9]">
                <table className="w-full border-collapse text-xs tabular-nums">
                  <thead className="sticky top-0 z-10 text-left">
                    <tr>
                      <th scope="col" className={`${cell} w-8 text-center`}>#</th>
                      <th scope="col" className={cell}>SAP code</th>
                      <th scope="col" className={cell}>Product</th>
                      <th scope="col" className={`${cell} text-right`}>Qty</th>
                      <th scope="col" className={cell}>Unit</th>
                      <th scope="col" className={`${cell} text-right`}>Price</th>
                      <th scope="col" className={`${cell} text-right`}>Total</th>
                      <th scope="col" className={cell}><span className="sr-only">Correct</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.lines.map((l) => (
                      <Fragment key={l.id}>
                      <tr className={l.warnings.length > 0 ? "bg-amber-100" : undefined} style={l.warnings.length > 0 ? undefined : productRowStyle(l.description)}>
                        <td className={`${cell} text-center text-gray-600`}>{l.lineNumber}</td>
                        <td className={`${cell} font-mono`}>{l.code ?? "Missing"}</td>
                        <td className={cell}>
                          <span className="font-semibold">{l.description}</span>
                          {l.warnings.length > 0 ? <span className="ml-2 font-semibold text-amber-900">{l.warnings.join(". ")}</span> : null}
                        </td>
                        <td className={`${cell} text-right`}>{Number(l.quantity)}</td>
                        <td className={cell}>{l.unit}</td>
                        <td className={`${cell} text-right`}>{money(l.unitPrice)}</td>
                        <td className={`${cell} text-right font-semibold`}>{money(l.lineTotal)}</td>
                        <td className={cell}>
                          {l.edit === "none" ? null : (
                            <button type="button" disabled={working} aria-expanded={fixing === l.id} onClick={() => setFixing(fixing === l.id ? null : l.id)} aria-label={`Correct line ${l.lineNumber}`} className="inline-flex items-center gap-1 font-semibold text-[#17633D] hover:underline disabled:opacity-50">
                              <Pencil size={11} aria-hidden /> Fix
                            </button>
                          )}
                        </td>
                      </tr>
                      {fixing === l.id ? (
                        <tr>
                          <td colSpan={8} className="border-2 border-[#1F7A4D] p-0">
                            <FixLine orderId={orderId} customerId={preview.customerId} currency={preview.currency} line={l} onSaved={saved} onCancel={() => setFixing(null)} />
                          </td>
                        </tr>
                      ) : null}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
              {error ? <p role="alert" className="text-sm font-semibold text-red-700">{error}</p> : null}
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" disabled={working} onClick={() => fix("order-lines")} className={plain}>Go to the order lines</button>
                <button type="button" disabled={working || fixing !== null || preview.fileTotal === null || preview.problems.length > 0} onClick={() => void send()} className={primary}>
                  {working ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Send size={14} aria-hidden />}
                  Yes, send {money(preview.fileTotal)}
                </button>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={done !== null} onOpenChange={(open) => (!open ? setDone(null) : null)}>
        <DialogContent className="sm:max-w-md">
          <DialogTitle className="flex items-center gap-2 text-lg font-bold text-[#17251E]">
            <CheckCircle2 size={20} className="text-[#1F7A4D]" aria-hidden /> Sent to invoicing
          </DialogTitle>
          <DialogDescription className="text-sm text-[#3D4A42]">
            {done?.emailedTo ? `The file was emailed to ${done.emailedTo} and is saved on this order.` : done?.handoverUrl ? "The order is marked as sent and the file is saved on this order." : "The order is marked as sent, but its file was not made."}
          </DialogDescription>
          {done?.emailError ? (
            <p role="alert" className="flex gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950">
              <AlertTriangle size={15} className="shrink-0" aria-hidden /> Not emailed. {done.emailError}
            </p>
          ) : null}
          {done?.handoverError ? <p role="alert" className="text-xs font-semibold text-red-700">{done.handoverError}</p> : null}
          <div className="flex flex-col gap-2">
            {done?.handoverUrl ? <a href={done.handoverUrl} className={done.emailedTo ? plain : primary}><FileSpreadsheet size={14} aria-hidden /> Download the Excel file</a> : null}
            <a href={done?.formUrl ?? "#"} target="_blank" rel="noopener" className={plain}><Printer size={14} aria-hidden /> Print the warehouse form</a>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
