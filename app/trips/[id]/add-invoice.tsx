"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PlannableOrder } from "@/lib/trips/plan";
import { summarisePlan } from "@/lib/trips/plan-core";
import { OrderPicker } from "../plan/order-picker";

/** Milestone 19A -- "Add invoice": more invoiced orders on a trip until it departs. */
export function AddInvoice({ tripId, orders }: { tripId: string; orders: PlannableOrder[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only ticks on orders still in the list count (the list refreshes after another user dispatches an order).
  const chosen = orders.filter((o) => selected.has(o.orderId));
  const chosenIds = new Set(chosen.map((o) => o.orderId));
  const summary = summarisePlan(chosen);

  const toggle = (id: string) => setSelected((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleMany = (ids: string[], on: boolean) => setSelected((p) => { const n = new Set(p); for (const id of ids) { if (on) n.add(id); else n.delete(id); } return n; });

  async function add() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/trips/${tripId}/add-orders`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderIds: chosen.map((o) => o.orderId) }) });
      let data: Record<string, unknown> = {};
      try { data = (await response.json()) as Record<string, unknown>; } catch { data = {}; }
      if (!response.ok || data.success !== true) {
        const message = typeof data.message === "string" ? data.message : "Nothing was added.";
        setError(message);
        toast.error("Not added", { description: message });
        return;
      }
      toast.success(`${String(data.added)} order(s) added to the trip`);
      setSelected(new Set());
      setOpen(false);
      router.refresh();
    } catch {
      setError("Could not reach the server. Nothing was added.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg border border-gray-100 bg-gray-50/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold text-[#17251E]">Add invoice</p>
          <p className="mt-0.5 text-[11px] text-gray-500">Put more invoiced orders on this trip until it departs. They ride with the same vehicle, driver and assistant.</p>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => setOpen((v) => !v)}><Plus size={13} /> {open ? "Close" : "Add invoice"}</Button>
      </div>
      {open && (
        <div className="mt-3">
          <OrderPicker orders={orders} selected={chosenIds} onToggle={toggle} onToggleMany={toggleMany} disabled={busy} />
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-gray-600" aria-live="polite">{summary.invoices} order(s) ticked · {summary.drops} drop(s){summary.sales.length ? ` · Sales ${summary.sales.map((s) => `${s.currency} ${s.amount ?? "(a line has no price)"}`).join(" + ")}` : ""}</p>
            <Button type="button" size="sm" disabled={busy || chosen.length === 0} onClick={() => void add()} className="bg-[#173D2E] hover:bg-[#122E23]">{busy ? <Loader2 size={14} className="animate-spin" /> : null} Add to trip</Button>
          </div>
          {error && <p className="mt-2 text-[11px] text-[#9B3B3B]">{error}</p>}
        </div>
      )}
    </div>
  );
}
