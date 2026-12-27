"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Download, FileSpreadsheet, Loader2, Mail } from "lucide-react";
import { toast } from "sonner";
import { SAP_INVOICING_EMAIL } from "@/lib/handover/recipients";
import { formatCurrencyAmount } from "@/lib/format/currency";
import type { listOrderHandovers } from "@/lib/handover/queries";

type SavedFile = Awaited<ReturnType<typeof listOrderHandovers>>[number];
const WHEN = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Harare", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Milestone 67 -- the files "Send to invoicing" made for this order, kept here as they were sent. Newest first. */
export default function InvoicingFiles({ orderId, files, canSeeCosts }: { orderId: string; files: SavedFile[]; canSeeCosts: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const shown = files.filter((f) => f.downloadUrl && (canSeeCosts || !f.includesCost));

  async function email(id: string) {
    setBusy(id);
    try {
      const res = await fetch(`/api/orders/${orderId}/handover/${id}/email`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: SAP_INVOICING_EMAIL }) });
      const body = (await res.json().catch(() => null)) as { success?: boolean; message?: string } | null;
      if (!res.ok || !body?.success) return void toast.error(body?.message ?? "The file could not be emailed.");
      toast.success(`Emailed to ${SAP_INVOICING_EMAIL}`);
      router.refresh();
    } catch {
      toast.error("Could not reach the server.");
    } finally {
      setBusy(null);
    }
  }

  const button = "inline-flex items-center gap-1 rounded-md border border-[#C9D2C9] bg-white px-2 text-[11px] font-semibold text-[#173D2E] hover:bg-[#F1F5F1] disabled:opacity-50";
  return (
    <section id="invoicing-files" aria-labelledby="invoicing-files-h" className="rounded-lg border border-[#C9D2C9] bg-white">
      <h2 id="invoicing-files-h" className="flex items-center gap-2 px-4 py-2 text-sm font-bold text-[#17251E]">
        <FileSpreadsheet size={15} aria-hidden /> Files sent to invoicing
      </h2>
      {shown.length === 0 ? (
        <p className="border-t border-[#DDE3DD] px-4 py-3 text-xs text-gray-600">None yet. The Excel file is saved here when the order is sent to invoicing.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse tabular-nums">
            <thead>
              <tr>
                <th scope="col" className="text-left">Sent</th>
                <th scope="col" className="text-right">Lines</th>
                <th scope="col" className="text-right">Total before VAT</th>
                <th scope="col" className="text-left">Emailed</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((f, i) => (
                <tr key={f.id} className={i === 0 ? "font-semibold" : "text-gray-600"}>
                  <td title={f.reference ?? undefined}>
                    {WHEN.format(new Date(f.createdAt))}
                    <span className="ml-1.5 font-normal text-gray-600">{f.generatedBy?.name ?? "Unknown"}</span>
                  </td>
                  <td className="text-right">{f.lineCount}</td>
                  <td className="whitespace-nowrap text-right">{f.totalAmount !== null && f.currencyCode ? formatCurrencyAmount(f.currencyCode, f.totalAmount) : <span className="font-normal">Not recorded</span>}</td>
                  <td>{f.includesCost ? "Has buying costs: never emailed" : f.emailedAt ? `${WHEN.format(new Date(f.emailedAt))}, ${f.emailedTo}` : <span className="font-semibold text-amber-800">Not emailed</span>}</td>
                  <td>
                    <span className="flex justify-end gap-1">
                      <a href={f.downloadUrl!} className={button}>
                        <Download size={12} aria-hidden /> {f.format === "CSV" ? "CSV" : "Excel"}
                      </a>
                      {!f.includesCost ? (
                        <button type="button" disabled={busy !== null} onClick={() => email(f.id)} className={button}>
                          {busy === f.id ? <Loader2 size={12} className="animate-spin" aria-hidden /> : <Mail size={12} aria-hidden />} Email
                        </button>
                      ) : null}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
