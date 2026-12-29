"use client";

import { askConfirm, askText } from "@/lib/ui/ask-store";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Pencil, ShoppingCart, Trash2 } from "lucide-react";
import { toast } from "sonner";

type Res = { success?: boolean; message?: string; id?: string; copied?: number; skipped?: number };

/** Milestone 55 -- order from a saved list, rename it, or delete it. */
export function ListActions({ listId, name, compact = false }: { listId: string; name: string; compact?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);

  async function call(key: string, method: "POST" | "DELETE", body?: unknown): Promise<Res | null> {
    setBusy(key);
    try {
      const res = await fetch(`/api/portal/lists/${listId}`, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      const r = (await res.json().catch(() => null)) as Res | null;
      if (!res.ok || !r?.success) {
        toast.error(r?.message ?? "That did not work.");
        return null;
      }
      return r;
    } catch {
      toast.error("That did not work. Check your connection.");
      return null;
    } finally {
      setBusy(null);
    }
  }

  const btn = "flex min-h-8 items-center gap-1.5 rounded-lg border border-[#D9DED7] bg-white px-3 text-sm font-semibold text-[#3D4A42] hover:bg-[#F1F5F1] disabled:opacity-60";
  return (
    <div className="flex flex-wrap gap-2">
      <button
        type="button"
        disabled={busy !== null}
        className="flex min-h-8 items-center gap-1.5 rounded-lg bg-[#173D2E] px-3 text-sm font-semibold text-white disabled:opacity-60"
        onClick={async () => {
          const r = await call("order", "POST", { action: "order" });
          if (!r?.id) return;
          if (r.skipped) toast.warning(`${r.copied} line(s) copied. ${r.skipped} left out because those products can no longer be ordered.`);
          router.push(`/portal/drafts/${r.id}`);
        }}
      >
        {busy === "order" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ShoppingCart className="h-4 w-4" aria-hidden />}
        Order from this list
      </button>
      {!compact ? (
        <>
          <button
            type="button"
            disabled={busy !== null}
            className={btn}
            onClick={async () => {
              const next = await askText({ title: "Rename this list", confirmLabel: "Rename", input: { label: "Name", initial: name, maxLength: 80 } });
              if (next === null || next === name) return;
              if (await call("rename", "POST", { action: "rename", name: next })) router.refresh();
            }}
          >
            <Pencil className="h-4 w-4" aria-hidden />
            Rename
          </button>
          <button
            type="button"
            disabled={busy !== null}
            className={`${btn} text-red-800`}
            onClick={async () => {
              if (!(await askConfirm({ title: `Delete the list "${name}"?`, description: "Your orders are not affected.", confirmLabel: "Delete list", destructive: true }))) return;
              if (await call("delete", "DELETE")) router.refresh();
            }}
          >
            <Trash2 className="h-4 w-4" aria-hidden />
            Delete
          </button>
        </>
      ) : null}
    </div>
  );
}
