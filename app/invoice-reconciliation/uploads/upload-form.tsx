"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Upload } from "lucide-react";

/** Milestone 50 -- upload one SAP invoice file; on success opens its verify screen. */
export function InvoiceUploadForm({ orderId }: { orderId: string | null }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const file = input.current?.files?.[0];
    if (!file) return setError("Choose the invoice file first.");
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.append("file", file);
    if (orderId) form.append("orderId", orderId);
    try {
      const r = await fetch("/api/invoice-documents", { method: "POST", body: form });
      const d = (await r.json().catch(() => ({}))) as { success?: boolean; id?: string; message?: string };
      if (!r.ok || !d.success || !d.id) return setError(d.message ?? "Upload failed.");
      router.push(`/invoice-reconciliation/uploads/${d.id}`);
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-xl border border-[#E8EBE6] bg-white p-5">
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-[#B9C7B4] bg-[#F7FAF4] px-4 py-3 text-sm text-[#17251E] focus-within:ring-2 focus-within:ring-[#173D2E]">
          <Upload size={16} aria-hidden />
          <span>{name ?? "Choose the SAP invoice (PDF, JPEG or PNG, up to 15 MB)"}</span>
          <input ref={input} type="file" accept="application/pdf,image/jpeg,image/png" className="sr-only" onChange={(e) => setName(e.target.files?.[0]?.name ?? null)} />
        </label>
        <button type="submit" disabled={busy} className="inline-flex items-center gap-2 rounded-lg bg-[#173D2E] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#28583F] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E] focus-visible:ring-offset-2">
          {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
          {busy ? "Uploading and reading…" : "Upload and read"}
        </button>
      </div>
      <p className="text-xs text-[#5E6B63]">
        Reading takes up to a minute. Nothing counts until someone allowed to verify invoices has checked it against the document.
      </p>
      {error ? (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      ) : null}
    </form>
  );
}
