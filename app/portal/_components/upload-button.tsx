"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileUp, Loader2 } from "lucide-react";
import { toast } from "sonner";

/** Milestone 55 -- upload a PO file; it opens as a new order to check, with any unsure lines waiting for a choice. */
export function UploadButton() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function send(file: File) {
    if (file.size > 15 * 1024 * 1024) return void toast.error("The file is larger than 15 MB.");
    setBusy(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/portal/uploads", { method: "POST", body: form });
      const body = (await res.json().catch(() => null)) as { success?: boolean; message?: string; draftId?: string; added?: number; needsChoice?: number } | null;
      if (!res.ok || !body?.success || !body.draftId) return void toast.error(body?.message ?? "The file could not be read.");
      toast.success(body.needsChoice ? `${body.added} line(s) added. ${body.needsChoice} line(s) need your choice.` : `${body.added} line(s) added. Check them and submit.`);
      router.push(`/portal/drafts/${body.draftId}`);
    } catch {
      toast.error("The upload failed. Check your connection and try again.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <>
      <input
        ref={input}
        type="file"
        accept="application/pdf,image/jpeg,image/png,.xlsx,.csv,text/csv"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        id="po-upload"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void send(f);
        }}
      />
      <button
        type="button"
        disabled={busy}
        onClick={() => input.current?.click()}
        className="flex min-h-9 items-center gap-2 rounded-lg border border-[#173D2E] bg-white px-3 py-1.5 text-sm font-semibold text-[#173D2E] hover:bg-[#F1F5F1] disabled:opacity-60"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <FileUp className="h-4 w-4" aria-hidden />}
        {busy ? "Reading your file…" : "Upload a PO"}
      </button>
    </>
  );
}
