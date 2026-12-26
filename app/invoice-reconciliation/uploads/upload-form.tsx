"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Upload } from "lucide-react";
import { UPLOAD_PART_BYTES } from "@/lib/invoice-documents/upload-limits";

type Reply = { success?: boolean; id?: string; ids?: string[]; duplicates?: number; token?: string; message?: string };

async function call(url: string, init: RequestInit): Promise<Reply> {
  const r = await fetch(url, init);
  const d = (await r.json().catch(() => ({}))) as Reply;
  if (!r.ok || !d.success) throw new Error(d.message ?? "Upload failed.");
  return d;
}

/** A large file goes up in parts (the host refuses requests above 4.5 MB); the server puts it back together. */
async function upload(file: File, orderId: string | null): Promise<Reply> {
  if (file.size <= UPLOAD_PART_BYTES) {
    const form = new FormData();
    form.append("file", file);
    if (orderId) form.append("orderId", orderId);
    return call("/api/invoice-documents", { method: "POST", body: form });
  }
  const parts: string[] = [];
  for (let at = 0; at < file.size; at += UPLOAD_PART_BYTES) {
    const d = await call("/api/invoice-documents/parts", { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file.slice(at, at + UPLOAD_PART_BYTES) });
    parts.push(d.token!);
  }
  return call("/api/invoice-documents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ parts, name: file.name, orderId }) });
}

/**
 * Milestone 50/59 -- upload SAP invoice files. One invoice opens its verify screen; several (a route's PDF, or several
 * files) stay on the list, where they can be checked and verified together.
 */
export function InvoiceUploadForm({ orderId }: { orderId: string | null }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const files = [...(input.current?.files ?? [])];
    if (files.length === 0) return setError("Choose the invoice file first.");
    setBusy(true);
    setError(null);
    setDone(null);
    const ids: string[] = [];
    let duplicates = 0;
    const failed: string[] = [];
    for (const file of files) {
      try {
        const d = await upload(file, orderId);
        ids.push(...(d.ids ?? (d.id ? [d.id] : [])));
        duplicates += d.duplicates ?? 0;
      } catch (error) {
        failed.push(`${file.name}: ${error instanceof Error && error.message !== "Failed to fetch" ? error.message : "Could not reach the server."}`);
      }
    }
    setBusy(false);
    if (failed.length > 0) setError(failed.join(" "));
    if (ids.length === 1 && failed.length === 0) return router.push(`/invoice-reconciliation/uploads/${ids[0]}`);
    if (ids.length > 0) {
      setDone(`${ids.length} invoice${ids.length === 1 ? "" : "s"} found${duplicates > 0 ? `, ${duplicates} already uploaded before` : ""}. Check them below.`);
      router.refresh();
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-xl border border-[#E8EBE6] bg-white p-5">
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-[#B9C7B4] bg-[#F7FAF4] px-4 py-3 text-sm text-[#17251E] focus-within:ring-2 focus-within:ring-[#173D2E]">
          <Upload size={16} aria-hidden />
          <span>{name ?? "Choose SAP invoices (PDF with one or many invoices, JPEG or PNG; up to 15 MB each)"}</span>
          <input
            ref={input}
            type="file"
            multiple
            accept="application/pdf,image/jpeg,image/png"
            className="sr-only"
            onChange={(e) => {
              const n = e.target.files?.length ?? 0;
              setName(n > 1 ? `${n} files chosen` : (e.target.files?.[0]?.name ?? null));
            }}
          />
        </label>
        <button type="submit" disabled={busy} className="inline-flex items-center gap-2 rounded-lg bg-[#173D2E] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#28583F] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E] focus-visible:ring-offset-2">
          {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
          {busy ? "Uploading and reading…" : "Upload and read"}
        </button>
      </div>
      <p className="text-xs text-[#5E6B63]">
        Reading takes up to a minute. Nothing counts until someone allowed to verify invoices has checked it against the document.
      </p>
      {done ? (
        <p role="status" className="text-sm font-semibold text-emerald-800">
          {done}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      ) : null}
    </form>
  );
}
