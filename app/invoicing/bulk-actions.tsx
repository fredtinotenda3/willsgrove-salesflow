"use client";

import { askConfirm } from "@/lib/ui/ask-store";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, RotateCcw } from "lucide-react";
import type { ComparedOrder } from "@/lib/invoice-first/reopen";

/** M59 -- confirm every clean comparison in one go. Each order is still confirmed and re-checked by the server. */
export function ConfirmReady({ orders }: { orders: { orderId: string; reference: string }[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  if (orders.length === 0 && !message) return null;

  async function run() {
    if (!(await askConfirm({ title: `Confirm ${orders.length} comparison${orders.length === 1 ? "" : "s"}?`, description: "Lines marked \"not available when invoicing\" become lost sales.", confirmLabel: "Confirm all" }))) return;
    setBusy(true);
    const failed: string[] = [];
    let ok = 0;
    let joined = 0;
    for (const o of orders) {
      try {
        const r = await fetch(`/api/orders/${o.orderId}/compare`, { method: "POST" });
        const d = (await r.json().catch(() => ({}))) as { success?: boolean; message?: string; trip?: { reference: string } | null };
        if (r.ok && d.success && d.trip) joined += 1;
        if (r.ok && d.success) ok += 1;
        else failed.push(`${o.reference}: ${d.message ?? "not confirmed"}`);
      } catch {
        failed.push(`${o.reference}: could not reach the server`);
      }
    }
    setBusy(false);
    setMessage(`${ok} confirmed.${joined > 0 ? ` ${joined} joined a trip going the same way.` : ""}${failed.length > 0 ? ` ${failed.join(" · ")}` : ""}`);
    router.refresh();
  }

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#D9E2D3] bg-[#F7FAF4] px-4 py-3">
      {orders.length > 0 ? (
        <button type="button" onClick={() => void run()} disabled={busy} className="inline-flex items-center gap-1.5 rounded-lg bg-[#173D2E] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">
          {busy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <CheckCircle2 size={14} aria-hidden />} Confirm all {orders.length} ready
        </button>
      ) : null}
      {message ? <p role="status" className="text-xs font-semibold text-[#17251E]">{message}</p> : null}
    </div>
  );
}

/** M59 -- compared orders, with a reset so they can be compared again. */
export function ComparedOrders({ orders, canReset }: { orders: ComparedOrder[]; canReset: boolean }) {
  const router = useRouter();
  const open = orders.filter((o) => !o.blockedBy);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function reset() {
    setBusy(true);
    setMessage(null);
    try {
      const r = await fetch("/api/invoicing/reopen", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderIds: [...picked], reason }) });
      const d = (await r.json().catch(() => ({}))) as { success?: boolean; message?: string; reopened?: string[]; refused?: { reference: string; reason: string }[]; lostSalesRemoved?: number };
      if (!r.ok || !d.success) return setMessage(d.message ?? "Could not reset.");
      const refused = (d.refused ?? []).map((x) => `${x.reference}: ${x.reason}`).join(" · ");
      setMessage(`${d.reopened?.length ?? 0} reset, ${d.lostSalesRemoved ?? 0} lost-sale line(s) removed.${refused ? ` Not reset: ${refused}` : ""}`);
      setPicked(new Set());
      router.refresh();
    } catch {
      setMessage("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  const cell = "border border-[#D9DED9] px-3 py-2 text-[#17251E]";

  return (
    <section aria-labelledby="compared" className="space-y-3 rounded-xl border border-[#E8EBE6] bg-white p-4">
      <h3 id="compared" className="text-sm font-bold text-[#17251E]">Already compared ({orders.length})</h3>
      {orders.length === 0 ? <p className="text-sm text-[#5E6B63]">None.</p> : (
        <>
          <div className="max-h-96 overflow-auto">
            <table className="w-full min-w-[760px] border-collapse text-xs">
              <thead>
                <tr className="bg-[#173D2E] text-left text-white">
                  {canReset ? (
                    <th scope="col" className="px-3 py-2">
                      <input type="checkbox" aria-label="Select all that can be reset" checked={open.length > 0 && picked.size === open.length} onChange={(e) => setPicked(new Set(e.target.checked ? open.map((o) => o.orderId) : []))} />
                    </th>
                  ) : null}
                  {["Order", "Customer", "Customer PO", "Compared", "Lost-sale lines", ""].map((h) => <th key={h} scope="col" className="px-3 py-2">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.orderId}>
                    {canReset ? <td className={cell}><input type="checkbox" aria-label={`Select ${o.reference}`} disabled={o.blockedBy !== null} checked={picked.has(o.orderId)} onChange={() => toggle(o.orderId)} /></td> : null}
                    <td className={cell}><a href={`/invoicing/${o.orderId}`} className="font-semibold text-[#173D2E] underline">{o.reference}</a></td>
                    <td className={cell}>{o.customerName}</td>
                    <td className={`${cell} font-mono`}>{o.customerPoReference ?? "—"}</td>
                    <td className={cell}>{new Date(o.comparedAt).toLocaleString("en-GB", { timeZone: "Africa/Harare", dateStyle: "medium", timeStyle: "short" })}</td>
                    <td className={`${cell} text-right`}>{o.lostSaleLines}</td>
                    <td className={`${cell} text-amber-900`}>{o.blockedBy ? `Cannot reset: ${o.blockedBy}` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {canReset ? (
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs font-semibold text-[#17251E]" htmlFor="reset-reason">Reason</label>
              <input id="reset-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Starting the comparison again with the SAP invoices" className="w-96 max-w-full rounded-lg border border-[#C9D5C3] px-3 py-1.5 text-xs" />
              <button type="button" onClick={() => void reset()} disabled={busy || picked.size === 0 || reason.trim().length < 10} className="inline-flex items-center gap-1.5 rounded-lg border border-[#173D2E] px-3 py-1.5 text-xs font-semibold text-[#173D2E] disabled:opacity-50">
                {busy ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <RotateCcw size={13} aria-hidden />} Reset {picked.size || ""} comparison{picked.size === 1 ? "" : "s"}
              </button>
            </div>
          ) : null}
        </>
      )}
      {message ? <p role="status" className="text-xs font-semibold text-[#17251E]">{message}</p> : null}
    </section>
  );
}
