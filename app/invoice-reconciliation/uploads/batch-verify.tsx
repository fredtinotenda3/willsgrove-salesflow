"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import type { InvoiceReading } from "@/lib/invoice-documents/reading";

export type BatchRow = {
  id: string;
  reading: InvoiceReading;
  customerFound: boolean;
  /** Why this one must be opened on its own, or null. */
  problem: string | null;
  orders: { id: string; label: string; matches: boolean }[];
  proposedOrderId: string | null;
  /** Why no order was found by the PO number, or null. */
  notice: string | null;
};

/**
 * Milestone 59 -- check several read invoices side by side and verify them together. Each is still verified on the
 * server by the same rules as one at a time; any with a problem is opened individually.
 */
export function BatchVerify({ rows }: { rows: BatchRow[] }) {
  const router = useRouter();
  const [orderFor, setOrderFor] = useState<Record<string, string>>(() => Object.fromEntries(rows.map((r) => [r.id, r.proposedOrderId ?? ""])));
  const [picked, setPicked] = useState<Set<string>>(() => new Set(rows.filter((r) => !r.problem && r.proposedOrderId).map((r) => r.id)));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  // Refreshing after a run removes verified rows, so only rows still listed can be sent.
  const chosen = rows.filter((r) => picked.has(r.id) && !r.problem && orderFor[r.id]);

  async function run() {
    setBusy(true);
    setResult(null);
    const failed: string[] = [];
    let ok = 0;
    const compared = new Set<string>();
    const open: string[] = [];
    for (const r of chosen) {
      const orderId = orderFor[r.id] === "none" ? null : orderFor[r.id]!;
      try {
        const res = await fetch(`/api/invoice-documents/${r.id}/verify`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reading: r.reading, orderId, acknowledgeMismatches: false, note: null }),
        });
        const d = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string; comparison?: { state: string; reference: string; why?: string } | null };
        if (res.ok && d.success) {
          ok += 1;
          if (d.comparison?.state === "COMPARED") compared.add(d.comparison.reference);
          if (d.comparison?.state === "OPEN") open.push(`${d.comparison.reference} is still to compare: ${d.comparison.why}`);
        }
        else failed.push(`${r.reading.invoiceNumber}: ${d.message ?? "not saved"}`);
      } catch {
        failed.push(`${r.reading.invoiceNumber}: could not reach the server`);
      }
    }
    setBusy(false);
    setResult(`${ok} invoice${ok === 1 ? "" : "s"} verified, ${compared.size} order${compared.size === 1 ? "" : "s"} compared.${open.length > 0 ? ` ${open.join(" · ")}` : ""}${failed.length > 0 ? ` ${failed.join(" · ")}` : ""}`);
    router.refresh();
  }

  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  const cell = "border border-[#D9DED9] px-2.5 py-2 align-top text-[#17251E]";

  return (
    <section aria-labelledby="batch" className="space-y-3 rounded-xl border border-[#E8EBE6] bg-white p-4">
      <h3 id="batch" className="text-sm font-bold text-[#17251E]">Verify together ({rows.length})</h3>
      <p className="text-xs text-[#5E6B63]">
        Check the number, customer and total against your paper. The order is chosen by the PO number: Reference (or Vendor Inv#) on the invoice is the customer&apos;s PO on the order. For the others, choose the order; several invoices can go on the same order. When the PO is the same, the order is compared at once and what is not on the invoice becomes lost sales.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] border-collapse text-xs tabular-nums">
          <thead>
            <tr className="bg-[#173D2E] text-left text-white">
              {["", "Invoice", "Customer", "PO (Reference)", "Lines", "Total", "Order", "Check"].map((h, i) => <th key={i} scope="col" className="px-2.5 py-2">{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className={cell}><input type="checkbox" aria-label={`Select invoice ${r.reading.invoiceNumber}`} disabled={r.problem !== null} checked={!r.problem && picked.has(r.id)} onChange={() => toggle(r.id)} /></td>
                <td className={cell}>
                  <Link href={`/invoice-reconciliation/uploads/${r.id}`} className="font-mono font-semibold text-[#173D2E] underline">{r.reading.invoiceNumber}</Link>
                  <span className="block text-[#5E6B63]">{r.reading.invoiceDate}</span>
                </td>
                <td className={cell}>{r.reading.customerName}<span className="block font-mono text-[#5E6B63]">{r.reading.customerCode}</span></td>
                <td className={`${cell} font-mono`}>{r.reading.reference || r.reading.vendorInvoiceNumber || "—"}</td>
                <td className={`${cell} text-right`}>{r.reading.lines.length}</td>
                <td className={`${cell} whitespace-nowrap text-right font-semibold`}>{r.reading.currency} {r.reading.total}</td>
                <td className={cell}>
                  <select aria-label={`Order for invoice ${r.reading.invoiceNumber}`} disabled={!r.customerFound} value={orderFor[r.id] ?? ""} onChange={(e) => { setOrderFor((s) => ({ ...s, [r.id]: e.target.value })); if (e.target.value && !r.problem) setPicked((s) => new Set(s).add(r.id)); }} className="max-w-[260px] rounded border border-[#C9D5C3] bg-white px-2 py-1">
                    <option value="">Choose an order…</option>
                    {r.orders.map((o) => <option key={o.id} value={o.id}>{o.matches ? "✓ PO match · " : ""}{o.label}</option>)}
                    <option value="none">No order (keep unassigned)</option>
                  </select>
                  {r.notice ? <span className="mt-1 block max-w-[260px] text-amber-900">{r.notice}</span> : null}
                </td>
                <td className={cell}>
                  {r.problem ? (
                    <span className="flex items-start gap-1 font-semibold text-amber-900"><AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />{r.problem} Open it.</span>
                  ) : (
                    <span className="flex items-center gap-1 font-semibold text-emerald-800"><CheckCircle2 size={12} aria-hidden />Numbers add up</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => void run()} disabled={busy || chosen.length === 0} className="inline-flex items-center gap-1.5 rounded-lg bg-[#173D2E] px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">
          {busy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <CheckCircle2 size={14} aria-hidden />} Verify {chosen.length} selected
        </button>
        <Link href="/invoicing" className="text-xs font-semibold text-[#173D2E] underline">Next: compare with the orders</Link>
        {result ? <p role="status" className="text-xs font-semibold text-[#17251E]">{result}</p> : null}
      </div>
    </section>
  );
}
