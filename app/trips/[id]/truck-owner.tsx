"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useJsonAction } from "@/app/components/use-json-action";

/** Milestone 69 -- hired truck or ours. Pressing one corrects the costs that follow from it, and is remembered on the truck. */
export function TruckOwner({ tripId, hired, amount, usual, disabled }: { tripId: string; hired: boolean; amount: string; usual: string; disabled?: boolean }) {
  const { busy, error, run } = useJsonAction();
  const [hire, setHire] = useState(amount || usual);
  const set = async (next: boolean) => {
    const r = await run(`/api/trips/${tripId}/ownership`, "POST", { hired: next, ...(next && hire.trim() ? { hireAmount: hire.trim() } : {}) }, null);
    if (r.ok) toast.success(next ? "Hired truck" : "Our truck", { description: ((r.data.changes as string[] | undefined) ?? []).join(". ") || "No cost changed." });
  };
  const button = (value: boolean, text: string) => (
    <button type="button" aria-pressed={hired === value} disabled={busy || disabled || hired === value} onClick={() => void set(value)} className={`h-8 px-3 text-xs font-semibold ${hired === value ? (value ? "bg-amber-200 text-amber-950" : "bg-[#173D2E] text-white") : "bg-white text-[#3D4A42] hover:bg-[#F1F5F1] disabled:opacity-60"}`}>{text}</button>
  );
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <div role="group" aria-label="Whose truck" className="flex overflow-hidden rounded-md border border-[#C9D5C3]">{button(false, "Our truck")}{button(true, "Hired truck")}</div>
      <label className="flex items-center gap-1 text-[#5E6B63]">Hire, USD<input inputMode="decimal" value={hire} disabled={busy || disabled} onChange={(e) => setHire(e.target.value)} className="h-8 w-20 rounded-md border border-[#C9D5C3] bg-white px-2 text-right tabular-nums text-[#17251E]" /></label>
      {hired && hire.trim() !== "" && Number(hire) !== Number(amount) ? <button type="button" disabled={busy || disabled} onClick={() => void set(true)} className="h-8 rounded-md bg-[#173D2E] px-3 font-semibold text-white">Save hire</button> : null}
      {busy ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null}
      {error ? <p role="alert" className="w-full text-red-800">{error}</p> : null}
    </div>
  );
}
