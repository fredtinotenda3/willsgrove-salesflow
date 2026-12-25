"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, PackageCheck } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CLAIM_LINE_REASON_CATEGORIES, CLAIM_LINE_REASON_CATEGORY_LABELS } from "@/lib/invoice-claims/validation";
import { DELIVERY_METHOD_LABELS, harareToday, type DeliveryMethod } from "@/lib/invoice-first/core";

/**
 * M57 -- "Delivered without a trip": the customer collected it, or our own transport delivered it with no trip
 * recorded. Loads what may leave (invoiced, compared, not yet dispatched) from the order's fulfilment status and
 * records the hand-over in one step: who received it, the date, and per line what was accepted or rejected (a
 * rejected quantity opens a claim, with one of the standardised reasons). No vehicle, crew or trip cost.
 */
type Line = { orderLineId: string; lineNumber: number; originalProductDescription: string; requestedUnitCode: string; dispatchableQuantity: string };
type Row = Line & { include: boolean; quantity: string; rejected: string; reason: string };

const qty = (v: string) => Number(v).toLocaleString("en-GB", { maximumFractionDigits: 4 });

export function DeliverWithoutTripButton({ orderId, reference, className }: { orderId: string; reference: string; className: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [method, setMethod] = useState<DeliveryMethod>("CUSTOMER_COLLECTED");
  const [deliveredOn, setDeliveredOn] = useState(harareToday());
  const [recipient, setRecipient] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const lock = useRef(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/orders/${orderId}/fulfilment`, { cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string; fulfilment?: { lines: Line[] } };
        if (cancelled) return;
        if (!res.ok || !body.success || !body.fulfilment) {
          setLoadError(body.message ?? "Could not load this order.");
          return;
        }
        const ready = body.fulfilment.lines.filter((l) => Number(l.dispatchableQuantity) > 0);
        setRows(ready.map((l) => ({ ...l, include: true, quantity: l.dispatchableQuantity, rejected: "0", reason: "" })));
      } catch {
        if (!cancelled) setLoadError("Could not reach the server.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, orderId]);

  function update(id: string, patch: Partial<Row>) {
    setRows((current) => current?.map((r) => (r.orderLineId === id ? { ...r, ...patch } : r)) ?? null);
  }

  async function save() {
    if (lock.current || !rows) return;
    const chosen = rows.filter((r) => r.include);
    if (chosen.length === 0) return setError("Tick at least one line.");
    lock.current = true;
    setWorking(true);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/deliver-without-trip`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          method,
          deliveredOn,
          recipientName: recipient,
          notes: notes.trim() || undefined,
          lines: chosen.map((r) => ({
            orderLineId: r.orderLineId,
            quantity: r.quantity.trim(),
            rejectedQuantity: r.rejected.trim() === "" ? "0" : r.rejected.trim(),
            rejectionReason: Number(r.rejected) > 0 ? r.reason : undefined,
          })),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string; claim?: { claimReference: string } | null };
      if (!res.ok || !body.success) return setError(body.message ?? "Could not record this delivery.");
      toast.success(`${reference} delivered`, { description: body.claim ? `Claim ${body.claim.claimReference} opened for the rejected products.` : "Nothing rejected." });
      setOpen(false);
      setRows(null);
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      lock.current = false;
      setWorking(false);
    }
  }

  const input = "w-full rounded-md border border-[#D9E2D3] bg-white px-2 py-1.5 text-xs";
  return (
    <>
      <button type="button" onClick={() => { setError(null); setLoadError(null); setRows(null); setOpen(true); }} className={className}>
        <PackageCheck size={14} aria-hidden /> Delivered without a trip
      </button>
      <Dialog open={open} onOpenChange={(o) => { if (!working) setOpen(o); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Delivered without a trip -- {reference}</DialogTitle>
            <DialogDescription>For a customer collection, or our own transport with no trip recorded. No vehicle, crew or trip cost is recorded.</DialogDescription>
          </DialogHeader>

          {loadError ? <p role="alert" className="text-xs text-red-700">{loadError}</p> : null}
          {!rows && !loadError ? (
            <p className="flex items-center gap-2 text-xs text-[#5E6B63]"><Loader2 size={13} className="animate-spin" aria-hidden /> Loading what is ready to leave…</p>
          ) : null}
          {rows && rows.length === 0 ? <p className="text-xs text-[#5E6B63]">Nothing on this order is invoiced and waiting to leave.</p> : null}

          {rows && rows.length > 0 ? (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="text-[11px] font-semibold text-[#5E6B63]">
                  How
                  <select value={method} onChange={(e) => setMethod(e.target.value as DeliveryMethod)} className={`mt-0.5 ${input}`}>
                    {(Object.keys(DELIVERY_METHOD_LABELS) as DeliveryMethod[]).map((m) => (
                      <option key={m} value={m}>{DELIVERY_METHOD_LABELS[m]}</option>
                    ))}
                  </select>
                </label>
                <label className="text-[11px] font-semibold text-[#5E6B63]">
                  Date
                  <input type="date" value={deliveredOn} max={harareToday()} onChange={(e) => setDeliveredOn(e.target.value)} className={`mt-0.5 ${input}`} required />
                </label>
                <label className="text-[11px] font-semibold text-[#5E6B63]">
                  Received / collected by
                  <input value={recipient} onChange={(e) => setRecipient(e.target.value)} maxLength={200} className={`mt-0.5 ${input}`} required />
                </label>
              </div>

              <table className="w-full text-left text-xs">
                <caption className="sr-only">Lines handed over</caption>
                <thead className="text-[10px] uppercase tracking-wide text-[#5E6B63]">
                  <tr>
                    <th className="py-1">Line</th>
                    <th className="py-1 text-right">Ready</th>
                    <th className="py-1">Handed over</th>
                    <th className="py-1">Rejected</th>
                    <th className="py-1">Claim reason</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.orderLineId} className="border-t border-[#F0F2EE] align-top">
                      <td className="py-1.5 pr-2">
                        <label className="inline-flex items-start gap-1.5">
                          <input type="checkbox" checked={r.include} onChange={(e) => update(r.orderLineId, { include: e.target.checked })} className="mt-0.5" />
                          <span>{r.lineNumber}. {r.originalProductDescription}</span>
                        </label>
                      </td>
                      <td className="py-1.5 pr-2 text-right tabular-nums">{qty(r.dispatchableQuantity)} {r.requestedUnitCode}</td>
                      <td className="w-24 py-1.5 pr-2">
                        <input aria-label={`Line ${r.lineNumber} quantity handed over`} inputMode="decimal" value={r.quantity} disabled={!r.include} onChange={(e) => update(r.orderLineId, { quantity: e.target.value })} className={input} />
                      </td>
                      <td className="w-20 py-1.5 pr-2">
                        <input aria-label={`Line ${r.lineNumber} quantity rejected`} inputMode="decimal" value={r.rejected} disabled={!r.include} onChange={(e) => update(r.orderLineId, { rejected: e.target.value })} className={input} />
                      </td>
                      <td className="py-1.5">
                        <select aria-label={`Line ${r.lineNumber} claim reason`} value={r.reason} disabled={!r.include || !(Number(r.rejected) > 0)} onChange={(e) => update(r.orderLineId, { reason: e.target.value })} className={input}>
                          <option value="">{Number(r.rejected) > 0 ? "Choose a reason…" : "Nothing rejected"}</option>
                          {CLAIM_LINE_REASON_CATEGORIES.map((c) => (
                            <option key={c} value={CLAIM_LINE_REASON_CATEGORY_LABELS[c]}>{CLAIM_LINE_REASON_CATEGORY_LABELS[c]}</option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <label className="block text-[11px] font-semibold text-[#5E6B63]">
                Notes (optional)
                <input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} className={`mt-0.5 ${input}`} />
              </label>
            </div>
          ) : null}

          {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : null}
          <DialogFooter>
            <button type="button" onClick={() => setOpen(false)} disabled={working} className="rounded-md px-3 py-2 text-xs text-[#5E6B63] hover:underline">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={working || !rows || rows.length === 0 || recipient.trim().length < 2}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#173D2E] px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
            >
              {working ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <PackageCheck size={13} aria-hidden />}
              Record as delivered
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
