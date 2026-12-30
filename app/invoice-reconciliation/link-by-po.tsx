"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Link2, Loader2 } from "lucide-react";
import type { PoRun } from "@/lib/invoice-reconciliation/po-link";

/** Milestone 82 -- links the invoices that are on no order yet, by PO number, compares each order with its invoice (M84), and says why any other could not be. */
export function LinkByPo() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PoRun | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch("/api/invoice-reconciliation/link-by-po", { method: "POST" });
      const d = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string } & Partial<PoRun>;
      if (!res.ok || !d.success) setError(d.message ?? "The invoices could not be linked.");
      else {
        setResult({ linked: d.linked ?? [], left: d.left ?? [], compared: d.compared ?? [], open: d.open ?? [], more: d.more ?? false });
        router.refresh();
      }
    } catch {
      setError("The server could not be reached. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="link-by-po" className="rounded-xl border border-[#E8EBE6] bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 id="link-by-po" className="text-sm font-bold text-[#17251E]">Link and compare by PO number</h3>
          <p className="mt-0.5 text-xs text-[#5E6B63]">The Reference or Vendor Inv# on the invoice is the customer&apos;s PO number on the order. When they are the same, the order is compared: what is not on the invoice becomes lost sales.</p>
        </div>
        <button type="button" onClick={() => void run()} disabled={busy} className="inline-flex items-center gap-2 rounded-lg bg-[#173D2E] px-4 py-2 text-xs font-semibold text-white hover:bg-[#122E23] disabled:opacity-50">
          {busy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Link2 size={14} aria-hidden />} Link and compare
        </button>
      </div>
      <div aria-live="polite">
        {error ? <p role="alert" className="mt-3 text-xs font-semibold text-red-800">{error}</p> : null}
        {result ? (
          <div className="mt-3 space-y-2 text-xs text-[#17251E]">
            <p className="font-semibold">{result.linked.length} linked, {result.compared.length} order(s) compared, {result.left.length + result.open.length} left.{result.more ? " There are more: press the button again." : ""}</p>
            {result.linked.length + result.left.length + result.compared.length + result.open.length > 0 ? (
              <table className="w-full table-fixed border-collapse">
                <thead>
                  <tr className="bg-[#173D2E] text-left text-white">
                    <th scope="col" className="w-52 px-2 py-1.5">Invoice or order</th>
                    <th scope="col" className="px-2 py-1.5">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {result.linked.map((l) => (
                    <tr key={l.invoice} className="border-t border-[#E8EBE6]">
                      <td className="px-2 py-1.5 font-mono">{l.invoice}</td>
                      <td className="px-2 py-1.5 text-emerald-800">Linked to {l.order} by PO {l.po}: {l.lines} line(s) matched.</td>
                    </tr>
                  ))}
                  {result.compared.map((o) => (
                    <tr key={o.order} className="border-t border-[#E8EBE6]">
                      <td className="px-2 py-1.5 font-mono">{o.order}</td>
                      <td className="px-2 py-1.5 text-emerald-800">Compared, ready to dispatch: {o.lostSaleLines} short line(s) are lost sales{o.corrected > 0 ? `, ${o.corrected} product(s) corrected from the invoice` : ""}{o.notOrdered > 0 ? `, ${o.notOrdered} invoiced item(s) were not ordered` : ""}.</td>
                    </tr>
                  ))}
                  {result.open.map((o) => (
                    <tr key={o.orderId} className="border-t border-[#E8EBE6]">
                      <td className="px-2 py-1.5 font-mono"><Link href={`/invoicing/${o.orderId}`} className="font-semibold underline">{o.order}</Link></td>
                      <td className="break-words px-2 py-1.5 text-amber-900">Not compared: {o.why}</td>
                    </tr>
                  ))}
                  {result.left.map((l) => (
                    <tr key={l.id} className="border-t border-[#E8EBE6]">
                      <td className="px-2 py-1.5 font-mono"><Link href={`/invoice-reconciliation/${l.id}`} className="font-semibold underline">{l.invoice}</Link></td>
                      <td className="break-words px-2 py-1.5"><span className="text-[#5E6B63]">{l.customer}</span><span className="block text-amber-900">{l.why}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
