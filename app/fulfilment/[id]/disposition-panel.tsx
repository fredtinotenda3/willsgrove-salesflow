"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DISPOSITION_LABELS, type DispositionState } from "@/lib/contribution/disposition";

/**
 * Milestone 19C -- what happened to the rejected goods. Produce that is still
 * good goes back to stock or is resold (nothing thrown away); produce that is
 * not okay is thrown away. Enter how much was thrown away: its purchase cost
 * becomes a write-off in the trip result. Until recorded, the goods count as
 * back in stock and the trip result says "disposition not recorded".
 */

type Line = { deliveryLineId: string; lineNumber: number; description: string; unit: string; rejectedQuantity: string; writtenOffQuantity: string | null; state: DispositionState; recordedAt: string | null; note: string | null };
const trim = (v: string) => v.replace(/\.?0+$/, "");

export function DispositionPanel({ orderId, dispatchId }: { orderId: string; dispatchId: string }) {
  const [lines, setLines] = useState<Line[] | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = useCallback((data: { success?: boolean; lines?: Line[]; message?: string }, ok: boolean) => {
    if (!ok || !data.success) return setError(data.message ?? "Could not load.");
    setLines(data.lines ?? []);
    setValues(Object.fromEntries((data.lines ?? []).map((l) => [l.deliveryLineId, l.writtenOffQuantity ? trim(l.writtenOffQuantity) : ""])));
  }, []);

  const reload = useCallback(async () => {
    try {
      const response = await fetch(`/api/orders/${orderId}/dispatch/${dispatchId}/disposition`, { cache: "no-store" });
      apply((await response.json()) as { success?: boolean; lines?: Line[]; message?: string }, response.ok);
    } catch {
      setError("Could not load.");
    }
  }, [orderId, dispatchId, apply]);

  // Initial load: state is set only after the fetch resolves, never synchronously in the effect.
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/orders/${orderId}/dispatch/${dispatchId}/disposition`, { cache: "no-store" })
      .then(async (response) => ({ data: (await response.json()) as { success?: boolean; lines?: Line[]; message?: string }, ok: response.ok }))
      .then(({ data, ok }) => { if (!cancelled) apply(data, ok); })
      .catch(() => { if (!cancelled) setError("Could not load."); });
    return () => { cancelled = true; };
  }, [orderId, dispatchId, apply]);

  if (error && !lines) return <p className="text-[11px] text-[#9B3B3B]">{error}</p>;
  if (!lines) return <Loader2 size={14} className="animate-spin text-gray-500" />;
  if (lines.length === 0) return null;

  const setAll = (fn: (l: Line) => string) => setValues(Object.fromEntries(lines.map((l) => [l.deliveryLineId, fn(l)])));

  async function save() {
    setError(null);
    const missing = lines!.filter((l) => values[l.deliveryLineId] === undefined || values[l.deliveryLineId].trim() === "");
    if (missing.length > 0) return setError("Enter a quantity for every rejected line (0 if none was thrown away).");
    setBusy(true);
    try {
      const response = await fetch(`/api/orders/${orderId}/dispatch/${dispatchId}/disposition`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lines: lines!.map((l) => ({ deliveryLineId: l.deliveryLineId, writtenOffQuantity: values[l.deliveryLineId].trim() })), note: note.trim() || undefined }),
      });
      const data = (await response.json()) as { success?: boolean; message?: string };
      if (!response.ok || !data.success) {
        setError(data.message ?? "Not saved.");
        toast.error("Not saved", { description: data.message });
        return;
      }
      toast.success("What happened to the rejected goods is recorded");
      await reload();
    } catch {
      setError("Could not reach the server. Nothing was saved.");
    } finally {
      setBusy(false);
    }
  }

  const pending = lines.some((l) => l.state === "NOT_RECORDED");
  return (
    <div className="mt-3 rounded-lg border border-amber-100 bg-amber-50/40 p-3 text-xs">
      <p className="font-semibold text-[#17251E]">What happened to the rejected goods?</p>
      <p className="mt-0.5 text-[11px] text-gray-600">Still good: resold or back in stock, so nothing is thrown away. Not okay: thrown away. Enter the quantity thrown away; its purchase cost is written off in the trip result.{pending ? " Until you record it, the goods count as back in stock and the trip result says “disposition not recorded”." : ""}</p>
      <div className="mt-2 divide-y divide-amber-100 rounded-md border border-amber-100 bg-white">
        {lines.map((l) => (
          <div key={l.deliveryLineId} className="flex flex-wrap items-center gap-2 p-2">
            <span className="w-56 font-medium text-gray-700">#{l.lineNumber} {l.description}</span>
            <span className="text-gray-500">Rejected: {trim(l.rejectedQuantity)} {l.unit}</span>
            <label className="text-[10px] text-gray-500">Thrown away
              <Input value={values[l.deliveryLineId] ?? ""} inputMode="decimal" onChange={(e) => setValues((p) => ({ ...p, [l.deliveryLineId]: e.target.value }))} className="ml-1 inline-block h-8 w-24 text-xs" aria-label={`Quantity thrown away, line ${l.lineNumber}`} />
            </label>
            <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${l.state === "NOT_RECORDED" ? "bg-amber-100 text-amber-800" : "bg-emerald-50 text-emerald-700"}`}>{DISPOSITION_LABELS[l.state]}</span>
          </div>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button type="button" size="xs" variant="outline" onClick={() => setAll(() => "0")}>All still good (none thrown away)</Button>
        <Button type="button" size="xs" variant="outline" onClick={() => setAll((l) => trim(l.rejectedQuantity))}>All thrown away</Button>
        <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="Note (optional)" className="h-8 w-56 text-xs" aria-label="Note" />
        <Button type="button" size="xs" disabled={busy} onClick={() => void save()} className="bg-[#173D2E] hover:bg-[#122E23]">{busy ? <Loader2 size={12} className="animate-spin" /> : null} Save</Button>
      </div>
      {error && <p className="mt-2 text-[11px] text-[#9B3B3B]">{error}</p>}
    </div>
  );
}
