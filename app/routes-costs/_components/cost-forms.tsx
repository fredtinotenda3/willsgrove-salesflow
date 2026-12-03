"use client";

import { useState } from "react";
import { Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormSelect } from "@/app/components/form-select";
import { useJsonAction } from "@/app/components/use-json-action";

const today = () => new Date().toISOString().slice(0, 10);
const fieldLabel = "text-[11px] text-gray-500";

/** Add a dated USD unit cost for one product (append-only history). */
export function AddProductCost({ productId, unit }: { productId: string; unit: string | null }) {
  const [open, setOpen] = useState(false);
  const [unitCost, setUnitCost] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState(today());
  const [note, setNote] = useState("");
  const { busy, error, run } = useJsonAction();
  if (!unit) return <span className="text-[11px] text-amber-700">Set the product&apos;s unit first</span>;
  if (!open)
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Plus size={12} /> Cost
      </Button>
    );
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await run("/api/costs/products", "POST", { productId, currency: "USD", unitCost, effectiveFrom, note: note || undefined }, "Cost saved");
        if (r.ok) {
          setOpen(false);
          setUnitCost("");
          setNote("");
        }
      }}
    >
      <label className="space-y-1">
        <span className={fieldLabel}>USD per {unit}</span>
        <Input aria-label={`Unit cost in USD per ${unit}`} value={unitCost} onChange={(e) => setUnitCost(e.target.value)} className="h-8 w-24" inputMode="decimal" required />
      </label>
      <label className="space-y-1">
        <span className={fieldLabel}>Effective from</span>
        <Input type="date" aria-label="Effective from" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} className="h-8 w-36" required />
      </label>
      <label className="space-y-1">
        <span className={fieldLabel}>Note</span>
        <Input aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} className="h-8 w-36" maxLength={500} />
      </label>
      <Button size="sm" type="submit" disabled={busy}>{busy ? <Loader2 size={12} className="animate-spin" /> : null}Save</Button>
      <Button size="sm" type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      {error ? <p role="alert" className="w-full text-[11px] text-red-700">{error}</p> : null}
    </form>
  );
}

export function AddFuelPrice() {
  const [price, setPrice] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState(today());
  const [note, setNote] = useState("");
  const { busy, error, run } = useJsonAction();
  return (
    <form
      className="flex flex-wrap items-end gap-3 p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if ((await run("/api/costs/fuel-prices", "POST", { currency: "USD", pricePerLitre: price, effectiveFrom, note: note || undefined }, "Fuel price saved")).ok) setPrice("");
      }}
    >
      <label className="space-y-1"><span className={fieldLabel}>USD per litre</span><Input aria-label="Price per litre in USD" value={price} onChange={(e) => setPrice(e.target.value)} className="h-9 w-28" inputMode="decimal" required /></label>
      <label className="space-y-1"><span className={fieldLabel}>Effective from</span><Input type="date" aria-label="Effective from" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} className="h-9 w-40" required /></label>
      <label className="space-y-1"><span className={fieldLabel}>Note (e.g. supplier)</span><Input aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} className="h-9 w-56" maxLength={500} /></label>
      <Button type="submit" disabled={busy}>{busy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}Add price</Button>
      {error ? <p role="alert" className="w-full text-xs text-red-700">{error}</p> : null}
    </form>
  );
}

export function AddVehicleRate({ vehicles }: { vehicles: { id: string; registrationNumber: string }[] }) {
  const [vehicleId, setVehicleId] = useState(vehicles[0]?.id ?? "");
  const [fuel, setFuel] = useState("");
  const [running, setRunning] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState(today());
  const [note, setNote] = useState("");
  const { busy, error, run } = useJsonAction();
  if (vehicles.length === 0) return <p className="p-4 text-sm text-gray-500">No vehicles are registered yet (Settings &gt; Vehicles).</p>;
  return (
    <form
      className="flex flex-wrap items-end gap-3 p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await run("/api/costs/vehicle-rates", "POST", { vehicleId, currency: "USD", fuelLitresPer100Km: fuel || undefined, runningCostPerKm: running || undefined, effectiveFrom, note: note || undefined }, "Vehicle rate saved");
        if (r.ok) {
          setFuel("");
          setRunning("");
        }
      }}
    >
      <label className="space-y-1">
        <span className={fieldLabel}>Vehicle</span>
        <FormSelect aria-label="Vehicle" value={vehicleId} onValueChange={setVehicleId} className="h-9 w-40 text-xs" options={vehicles.map((v) => ({ value: v.id, label: v.registrationNumber }))} />
      </label>
      <label className="space-y-1"><span className={fieldLabel}>Fuel standard (L/100 km)</span><Input aria-label="Fuel standard, litres per 100 km" value={fuel} onChange={(e) => setFuel(e.target.value)} className="h-9 w-28" inputMode="decimal" /></label>
      <label className="space-y-1"><span className={fieldLabel}>Running cost (USD/km, excl. fuel)</span><Input aria-label="Running cost per km in USD, excluding fuel" value={running} onChange={(e) => setRunning(e.target.value)} className="h-9 w-28" inputMode="decimal" /></label>
      <label className="space-y-1"><span className={fieldLabel}>Effective from</span><Input type="date" aria-label="Effective from" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} className="h-9 w-40" required /></label>
      <label className="space-y-1"><span className={fieldLabel}>Note</span><Input aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} className="h-9 w-48" maxLength={500} /></label>
      <Button type="submit" disabled={busy}>{busy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}Add rate</Button>
      {error ? <p role="alert" className="w-full text-xs text-red-700">{error}</p> : null}
    </form>
  );
}
