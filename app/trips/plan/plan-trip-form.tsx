"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormSelect } from "../../components/form-select";
import { TRIP_EXPENSE_CATEGORIES, TRIP_EXPENSE_LABELS, type TripExpenseCategoryValue } from "@/lib/trips/constants";
import { summariseCash, summarisePlan } from "@/lib/trips/plan-core";
import type { PlannableOrder } from "@/lib/trips/plan";
import { OrderPicker } from "./order-picker";

/**
 * Milestone 19A -- Plan trip: (1) crew and vehicle, (2) cash for the run,
 * (3) tick the invoices, (4) one confirm. Cash is recorded once for the trip.
 */

type Option = { id: string; label: string };
type CashLine = { purpose: TripExpenseCategoryValue; amount: string; receivedById: string };

const box = "rounded-xl border border-[#E8EBE6] bg-white p-5";
const label = "text-[11px] text-gray-500";
const money = /^\d{1,14}(\.\d{1,4})?$/;

export function PlanTripForm({ orders, vehicles, drivers, assistants, canRecordCash, initialSelected, truncated }: { orders: PlannableOrder[]; vehicles: Option[]; drivers: Option[]; assistants: Option[]; canRecordCash: boolean; initialSelected: string[]; truncated: boolean }) {
  const router = useRouter();
  const [vehicleId, setVehicleId] = useState("");
  const [driverId, setDriverId] = useState("");
  const [assistantId, setAssistantId] = useState("");
  const [departure, setDeparture] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set(initialSelected.filter((id) => orders.some((o) => o.orderId === id))));
  const [cash, setCash] = useState<CashLine[]>([
    { purpose: "FUEL", amount: "", receivedById: "" },
    { purpose: "TOLLS", amount: "", receivedById: "" },
    { purpose: "DRIVER_ALLOWANCE", amount: "", receivedById: "" },
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chosen = useMemo(() => orders.filter((o) => selected.has(o.orderId)), [orders, selected]);
  const summary = useMemo(() => summarisePlan(chosen), [chosen]);
  const filledCash = cash.filter((c) => c.amount.trim() !== "");
  const cashTotals = summariseCash(filledCash.map((c) => ({ currency: "USD", amount: c.amount.trim() })));
  const crewOptions: Option[] = [...drivers.filter((d) => d.id === driverId).map((d) => ({ id: d.id, label: `${d.label} (driver)` })), ...assistants.filter((a) => a.id === assistantId).map((a) => ({ id: a.id, label: `${a.label} (assistant)` }))];

  const toggle = (id: string) => setSelected((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const toggleMany = (ids: string[], on: boolean) => setSelected((prev) => { const next = new Set(prev); for (const id of ids) { if (on) next.add(id); else next.delete(id); } return next; });

  const ready = vehicleId && driverId && assistantId && selected.size > 0;

  async function confirm() {
    setError(null);
    for (const c of filledCash) {
      if (!money.test(c.amount.trim()) || Number(c.amount) <= 0) return setError("Cash amounts must be numbers above zero, e.g. 120 or 120.50.");
      if (!c.receivedById && !driverId) return setError("Choose who received the cash.");
    }
    setBusy(true);
    try {
      const response = await fetch("/api/trips/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vehicleId,
          driverId,
          assistantId,
          plannedDepartureAt: departure ? new Date(departure).toISOString() : undefined,
          orderIds: [...selected],
          advances: filledCash.length > 0 ? filledCash.map((c) => ({ currency: "USD", amount: c.amount.trim(), purpose: c.purpose, receivedById: c.receivedById || driverId })) : undefined,
        }),
      });
      let data: Record<string, unknown> = {};
      try { data = (await response.json()) as Record<string, unknown>; } catch { data = {}; }
      if (!response.ok || data.success !== true) {
        const message = typeof data.message === "string" ? data.message : "The trip was not created.";
        setError(message);
        toast.error("Trip not created", { description: message });
        return;
      }
      toast.success(`Trip ${String(data.reference)} planned with ${String(data.dispatches)} order(s)`);
      router.push(`/trips/${String(data.tripId)}`);
      router.refresh();
    } catch {
      setError("Could not reach the server. Nothing was created.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <section className={box}>
        <h2 className="text-sm font-bold text-[#17251E]">1 · Crew and vehicle</h2>
        <p className="mt-1 text-[11px] text-gray-500">Chosen once for the whole trip.</p>
        <div className="mt-3 grid gap-3 md:grid-cols-4">
          <label className={label}>Vehicle<FormSelect value={vehicleId} onValueChange={setVehicleId} options={[{ value: "", label: "Select vehicle" }, ...vehicles.map((v) => ({ value: v.id, label: v.label }))]} className="mt-1 h-9 w-full text-xs" aria-label="Vehicle" /></label>
          <label className={label}>Driver<FormSelect value={driverId} onValueChange={setDriverId} options={[{ value: "", label: "Select driver" }, ...drivers.map((v) => ({ value: v.id, label: v.label }))]} className="mt-1 h-9 w-full text-xs" aria-label="Driver" /></label>
          <label className={label}>Assistant<FormSelect value={assistantId} onValueChange={setAssistantId} options={[{ value: "", label: "Select assistant" }, ...assistants.map((v) => ({ value: v.id, label: v.label }))]} className="mt-1 h-9 w-full text-xs" aria-label="Assistant" /></label>
          <label className={label}>Planned departure (optional)<Input type="datetime-local" value={departure} onChange={(e) => setDeparture(e.target.value)} className="mt-1 h-9 text-xs" /></label>
        </div>
      </section>

      <section className={box}>
        <h2 className="text-sm font-bold text-[#17251E]">2 · Cash given for the trip</h2>
        {canRecordCash ? (
          <>
            <p className="mt-1 text-[11px] text-gray-500">USD. Fuel, tolls and allowance are recorded once for the trip, not once per order. Leave a line empty to skip it. This is the provisional trip cost until the trip is settled.</p>
            <div className="mt-3 space-y-2">
              {cash.map((c, i) => (
                <div key={i} className="flex flex-wrap items-end gap-2">
                  <label className={label}>For<FormSelect value={c.purpose} onValueChange={(v) => setCash((p) => p.map((x, j) => (j === i ? { ...x, purpose: v as TripExpenseCategoryValue } : x)))} options={TRIP_EXPENSE_CATEGORIES.map((k) => ({ value: k, label: TRIP_EXPENSE_LABELS[k] }))} className="mt-1 h-8 w-44 text-xs" aria-label="Cash purpose" /></label>
                  <label className={label}>Amount (USD)<Input value={c.amount} inputMode="decimal" onChange={(e) => setCash((p) => p.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} className="mt-1 h-8 w-32 text-xs" placeholder="0.00" /></label>
                  <label className={label}>Received by<FormSelect value={c.receivedById} onValueChange={(v) => setCash((p) => p.map((x, j) => (j === i ? { ...x, receivedById: v } : x)))} options={[{ value: "", label: "Driver" }, ...crewOptions.map((o) => ({ value: o.id, label: o.label }))]} className="mt-1 h-8 w-44 text-xs" aria-label="Received by" /></label>
                  <Button type="button" size="sm" variant="outline" aria-label="Remove cash line" onClick={() => setCash((p) => p.filter((_, j) => j !== i))}><Trash2 size={13} /></Button>
                </div>
              ))}
              <Button type="button" size="sm" variant="outline" disabled={cash.length >= 20} onClick={() => setCash((p) => [...p, { purpose: "OTHER", amount: "", receivedById: "" }])}><Plus size={13} /> Add cash line</Button>
            </div>
          </>
        ) : (
          <p className="mt-2 text-[11px] text-gray-500">Cash for the crew is recorded by a sales manager, an administrator or a user allowed to handle trip cash, on the trip page after it is planned.</p>
        )}
      </section>

      <section className={box}>
        <h2 className="text-sm font-bold text-[#17251E]">3 · Tick the invoiced orders</h2>
        <p className="mt-1 text-[11px] text-gray-500">Only invoiced orders with goods not yet on a trip are listed. Each goes on the trip with everything invoiced and not yet dispatched. Same customer and place = one drop.</p>
        {truncated && <p className="mt-2 rounded-md bg-amber-50 p-2 text-[11px] text-amber-900">Only the oldest {orders.length} are shown. Plan these first; the rest appear afterwards.</p>}
        <div className="mt-3"><OrderPicker orders={orders} selected={selected} onToggle={toggle} onToggleMany={toggleMany} disabled={busy} /></div>
      </section>

      <section className={`${box} flex flex-wrap items-center justify-between gap-4`}>
        <div className="text-xs text-gray-700" aria-live="polite">
          <p className="font-semibold text-[#17251E]">
            {summary.invoices} order(s) selected · {summary.drops} drop(s) · Sales {summary.sales.length === 0 ? "—" : summary.sales.map((s) => `${s.currency} ${s.amount ?? "(a line has no price)"}`).join(" + ")}
          </p>
          <p className="mt-0.5 text-gray-500">Cash given {cashTotals.length === 0 ? "none" : cashTotals.map((c) => `${c.currency} ${c.amount}`).join(" + ")}{summary.sales.length > 1 ? " · currencies are never added together" : ""}</p>
          {error && <p className="mt-1 text-[#9B3B3B]">{error}</p>}
        </div>
        <Button type="button" disabled={!ready || busy} onClick={() => void confirm()} className="bg-[#173D2E] hover:bg-[#122E23]">
          {busy ? <Loader2 size={14} className="animate-spin" /> : null} Confirm trip
        </Button>
      </section>
    </div>
  );
}
