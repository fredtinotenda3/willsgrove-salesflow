"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus, RotateCcw } from "lucide-react";
import { toast } from "sonner";

/** Starts a new draft (or, with fromOrderId, copies an earlier order) and opens it. */
export function NewOrderButton({ fromOrderId, label }: { fromOrderId?: string; label?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const res = await fetch("/api/portal/drafts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fromOrderId ? { fromOrderId } : {}) });
          const body = (await res.json().catch(() => null)) as { success?: boolean; message?: string; id?: string; copied?: number; skipped?: number } | null;
          if (!res.ok || !body?.success || !body.id) {
            toast.error(body?.message ?? "Could not start the order.");
            return;
          }
          if (fromOrderId && body.skipped) toast.warning(`${body.copied} line(s) copied. ${body.skipped} line(s) left out because those products can no longer be ordered.`);
          router.push(`/portal/drafts/${body.id}`);
        } catch {
          toast.error("Could not start the order. Check your connection.");
        } finally {
          setBusy(false);
        }
      }}
      className="flex min-h-9 items-center gap-2 rounded-lg bg-[#173D2E] px-3 py-1.5 text-sm font-semibold text-white hover:bg-[#1F4D3A] disabled:opacity-60"
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : fromOrderId ? <RotateCcw className="h-4 w-4" aria-hidden /> : <Plus className="h-4 w-4" aria-hidden />}
      {label ?? (fromOrderId ? "Order again" : "Start a new order")}
    </button>
  );
}
