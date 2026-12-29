"use client";

import { askText } from "@/lib/ui/ask-store";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Plus, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormSelect } from "../../components/form-select";
import {
  COST_ALLOCATION_LABELS,
  COST_ALLOCATION_METHODS,
  TRIP_COST_CATEGORIES,
  TRIP_COST_CATEGORY_LABELS,
  TRIP_EXPENSE_CATEGORIES,
  TRIP_EXPENSE_LABELS,
  TRIP_PAYMENT_METHOD_LABELS,
  TRIP_PAYMENT_METHODS,
  type CostAllocationMethodValue,
  type TripExpenseCategoryValue,
  type TripPaymentMethodValue,
} from "@/lib/trips/constants";

/**
 * Milestone 17A -- the trip page's interactive parts. Every action posts to
 * /api/trips/[id]/..., shows the server's own message, and refreshes the
 * server-rendered page (never an optimistic update): money figures are only
 * ever shown as the server computed them.
 */

async function send(url: string, method: "POST" | "PATCH", body: unknown): Promise<{ ok: boolean; message: string; data: Record<string, unknown> }> {
  try {
    const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    let data: Record<string, unknown> = {};
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      data = {};
    }
    return { ok: response.ok && data.success === true, message: typeof data.message === "string" ? data.message : response.ok ? "" : "The request failed.", data };
  } catch {
    return { ok: false, message: "Could not reach the server.", data: {} };
  }
}

function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(url: string, method: "POST" | "PATCH", body: unknown, success: string, onDone?: () => void) {
    setBusy(true);
    setError(null);
    const result = await send(url, method, body);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      toast.error("Not saved", { description: result.message });
      return false;
    }
    toast.success(success);
    onDone?.();
    router.refresh();
    return true;
  }
  return { busy, error, run };
}

const box = "rounded-lg border border-gray-100 bg-gray-50/60 p-4";
const label = "text-[11px] text-gray-500";

// ---------------------------------------------------------------------------
// Lifecycle: depart, return, cancel
// ---------------------------------------------------------------------------

export function TripLifecycleActions({ tripId, status, requireOdometer, plannedDispatches, openDispatches }: { tripId: string; status: string; requireOdometer: boolean; plannedDispatches: number; openDispatches: string[] }) {
  const { busy, error, run } = useAction();
  const [odometer, setOdometer] = useState("");
  const [reason, setReason] = useState("");
  const [showCancel, setShowCancel] = useState(false);
  const [confirmDeliver, setConfirmDeliver] = useState(false);

  if (status === "PLANNED") {
    return (
      <div className={box}>
        <p className="text-xs font-semibold text-[#17251E]">Depart</p>
        <p className="mt-1 text-[11px] text-gray-500">All {plannedDispatches} planned dispatch(es) on this trip leave together.</p>
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className={label}>
            Odometer at departure (km){requireOdometer ? " *" : " (optional)"}
            <Input value={odometer} inputMode="decimal" onChange={(e) => setOdometer(e.target.value)} className="mt-1 h-8 w-40 text-xs" placeholder="e.g. 182345" />
          </label>
          <Button type="button" size="sm" disabled={busy || plannedDispatches === 0} onClick={() => void run(`/api/trips/${tripId}/depart`, "POST", { odometerStartKm: odometer.trim() || undefined }, "Trip departed")} className="bg-[#173D2E] hover:bg-[#122E23]">
            {busy ? <Loader2 size={14} className="animate-spin" /> : null} Depart trip
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setShowCancel((v) => !v)} className="text-[#9B3B3B]">
            Cancel trip…
          </Button>
        </div>
        {showCancel && (
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <label className={label}>
              Reason for cancelling
              <Input value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 h-8 w-80 text-xs" />
            </label>
            <Button type="button" size="sm" variant="outline" disabled={busy || reason.trim().length < 3} onClick={() => void run(`/api/trips/${tripId}/cancel`, "POST", { reason: reason.trim() }, "Trip cancelled")} className="text-[#9B3B3B]">
              Confirm cancel
            </Button>
          </div>
        )}
        {error && <p className="mt-2 text-[11px] text-[#9B3B3B]">{error}</p>}
      </div>
    );
  }
  if (status === "DEPARTED") {
    return (
      <div className={box}>
        <p className="text-xs font-semibold text-[#17251E]">Record the return</p>
        <p className="mt-1 text-[11px] text-gray-500">
          {openDispatches.length > 0 ? `Record the delivery outcome first for: ${openDispatches.join(", ")}.` : "Every delivery outcome is recorded. Enter the reading when the truck is back."}
        </p>
        {openDispatches.length > 0 && (
          <div className="mt-3 rounded-md border border-[#CFE0D6] bg-white p-3">
            <p className="text-[11px] text-gray-600">Everything on the truck was delivered and nothing came back? Record all {openDispatches.length} deliveries in one step. If any order had a rejection or a short delivery, record that order on its dispatch page first.</p>
            {!confirmDeliver ? (
              <Button type="button" size="sm" variant="outline" className="mt-2" disabled={busy} onClick={() => setConfirmDeliver(true)}>
                Mark all {openDispatches.length} as delivered in full…
              </Button>
            ) : (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-semibold text-[#17251E]">Record {openDispatches.join(", ")} as delivered in full, with no rejections?</span>
                <Button type="button" size="sm" disabled={busy} className="bg-[#173D2E] hover:bg-[#122E23]" onClick={() => void run(`/api/trips/${tripId}/deliver-all`, "POST", {}, "Deliveries recorded", () => setConfirmDeliver(false))}>
                  {busy ? <Loader2 size={14} className="animate-spin" /> : null} Yes, record
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setConfirmDeliver(false)}>
                  Not yet
                </Button>
              </div>
            )}
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className={label}>
            Odometer on return (km){requireOdometer ? " *" : " (optional)"}
            <Input value={odometer} inputMode="decimal" onChange={(e) => setOdometer(e.target.value)} className="mt-1 h-8 w-40 text-xs" />
          </label>
          <Button type="button" size="sm" disabled={busy || openDispatches.length > 0} onClick={() => void run(`/api/trips/${tripId}/return`, "POST", { odometerEndKm: odometer.trim() || undefined }, "Return recorded")} className="bg-[#173D2E] hover:bg-[#122E23]">
            {busy ? <Loader2 size={14} className="animate-spin" /> : null} Record return
          </Button>
        </div>
        {error && <p className="mt-2 text-[11px] text-[#9B3B3B]">{error}</p>}
      </div>
    );
  }
  return null;
}

// ---------------------------------------------------------------------------
// Crew change
// ---------------------------------------------------------------------------

type Option = { id: string; name?: string; registrationNumber?: string };

export function ChangeCrew({ tripId, current }: { tripId: string; current: { vehicleId: string; driverId: string; assistantId: string; secondAssistantId: string | null } }) {
  const { busy, error, run } = useAction();
  const [open, setOpen] = useState(false);
  const [drivers, setDrivers] = useState<Option[]>([]);
  const [assistants, setAssistants] = useState<Option[]>([]);
  const [vehicles, setVehicles] = useState<Option[]>([]);
  const [next, setNext] = useState(current);
  const [reason, setReason] = useState("");
  const NO_SECOND = "none";

  useEffect(() => {
    if (!open || drivers.length > 0) return;
    let ignore = false;
    void Promise.all([
      fetch("/api/personnel?role=DRIVER&status=ACTIVE", { cache: "no-store" }).then((r) => r.json()),
      fetch("/api/personnel?role=DRIVER_ASSISTANT&status=ACTIVE", { cache: "no-store" }).then((r) => r.json()),
      fetch("/api/vehicles?status=ACTIVE", { cache: "no-store" }).then((r) => r.json()),
    ])
      .then(([d, a, v]) => {
        if (ignore) return;
        setDrivers((d?.personnel as Option[]) ?? []);
        setAssistants((a?.personnel as Option[]) ?? []);
        setVehicles((v?.vehicles as Option[]) ?? []);
      })
      .catch(() => toast.error("Could not load drivers and vehicles."));
    return () => {
      ignore = true;
    };
  }, [open, drivers.length]);

  if (!open) {
    return (
      <Button type="button" variant="outline" size="xs" onClick={() => setOpen(true)}>
        Change crew or vehicle
      </Button>
    );
  }
  const secondChanged = (next.secondAssistantId ?? null) !== (current.secondAssistantId ?? null);
  const changed = {
    vehicleId: next.vehicleId !== current.vehicleId ? next.vehicleId : undefined,
    driverId: next.driverId !== current.driverId ? next.driverId : undefined,
    assistantId: next.assistantId !== current.assistantId ? next.assistantId : undefined,
    // null removes the second assistant; absent leaves them as they are.
    secondAssistantId: secondChanged ? (next.secondAssistantId ?? null) : undefined,
  };
  return (
    <div className={box}>
      <p className="text-xs font-semibold text-[#17251E]">Change crew or vehicle</p>
      <p className="mt-1 text-[11px] text-gray-500">Applies to the trip and every dispatch still on it; each change is written to the order history. A run carries one or two assistants.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <FormSelect value={next.driverId} onValueChange={(v) => setNext({ ...next, driverId: v })} options={drivers.map((o) => ({ value: o.id, label: o.name ?? o.id }))} className="h-8 w-48 text-xs" />
        <FormSelect value={next.assistantId} onValueChange={(v) => setNext({ ...next, assistantId: v })} options={assistants.map((o) => ({ value: o.id, label: o.name ?? o.id }))} className="h-8 w-48 text-xs" aria-label="First assistant" />
        <FormSelect value={next.secondAssistantId ?? NO_SECOND} onValueChange={(v) => setNext({ ...next, secondAssistantId: v === NO_SECOND ? null : v })} options={[{ value: NO_SECOND, label: "No second assistant" }, ...assistants.filter((o) => o.id !== next.assistantId).map((o) => ({ value: o.id, label: o.name ?? o.id }))]} className="h-8 w-48 text-xs" aria-label="Second assistant" />
        <FormSelect value={next.vehicleId} onValueChange={(v) => setNext({ ...next, vehicleId: v })} options={vehicles.map((o) => ({ value: o.id, label: o.registrationNumber ?? o.id }))} className="h-8 w-40 text-xs" />
        <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason" className="h-8 w-64 text-xs" />
        <Button type="button" size="sm" disabled={busy || reason.trim().length < 3} onClick={() => void run(`/api/trips/${tripId}/crew`, "PATCH", { ...changed, reason: reason.trim() }, "Crew updated", () => setOpen(false))}>
          Save
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
      {error && <p className="mt-2 text-[11px] text-[#9B3B3B]">{error}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Cash advance
// ---------------------------------------------------------------------------

type AdvanceDraft = { currency: string; amount: string; purpose: TripExpenseCategoryValue; receivedById: string; notes: string };

export function AddAdvance({ tripId, crew, defaultCurrency }: { tripId: string; crew: { id: string; label: string }[]; defaultCurrency: string }) {
  const { busy, error, run } = useAction();
  const blank = (): AdvanceDraft => ({ currency: defaultCurrency, amount: "", purpose: "FUEL", receivedById: crew[0]?.id ?? "", notes: "" });
  const [lines, setLines] = useState<AdvanceDraft[]>([blank()]);
  const [reason, setReason] = useState("");
  const update = (i: number, patch: Partial<AdvanceDraft>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <div className={box}>
      <p className="text-xs font-semibold text-[#17251E]">Record cash handed to the crew</p>
      <div className="mt-3 space-y-2">
        {lines.map((l, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2">
            <label className={label}>
              Currency
              <Input value={l.currency} maxLength={3} onChange={(e) => update(i, { currency: e.target.value.toUpperCase() })} className="mt-1 h-8 w-20 text-xs uppercase" />
            </label>
            <label className={label}>
              Amount
              <Input value={l.amount} inputMode="decimal" onChange={(e) => update(i, { amount: e.target.value })} className="mt-1 h-8 w-28 text-xs" />
            </label>
            <label className={label}>
              For
              <FormSelect value={l.purpose} onValueChange={(v) => update(i, { purpose: v as TripExpenseCategoryValue })} options={TRIP_EXPENSE_CATEGORIES.map((c) => ({ value: c, label: TRIP_EXPENSE_LABELS[c] }))} className="mt-1 h-8 w-44 text-xs" />
            </label>
            <label className={label}>
              Handed to
              <FormSelect value={l.receivedById} onValueChange={(v) => update(i, { receivedById: v })} options={crew.map((c) => ({ value: c.id, label: c.label }))} className="mt-1 h-8 w-48 text-xs" />
            </label>
            {lines.length > 1 && (
              <Button type="button" variant="outline" size="xs" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label="Remove line">
                <Trash2 size={12} />
              </Button>
            )}
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <Button type="button" variant="outline" size="xs" onClick={() => setLines([...lines, { ...blank(), currency: lines.at(-1)?.currency ?? defaultCurrency }])}>
          <Plus size={12} /> Line
        </Button>
        <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Note for the approver (optional)" className="h-8 w-72 text-xs" />
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={() =>
            void run(
              `/api/trips/${tripId}/advances`,
              "POST",
              { lines: lines.filter((l) => l.amount.trim()).map((l) => ({ currency: l.currency.trim(), amount: l.amount.trim(), purpose: l.purpose, receivedById: l.receivedById, notes: l.notes || undefined })), reason: reason.trim() || undefined },
              "Cash advance recorded",
              () => setLines([blank()])
            )
          }
          className="bg-[#173D2E] hover:bg-[#122E23]"
        >
          Record advance
        </Button>
      </div>
      <p className="mt-2 text-[11px] text-gray-500">Above an approval policy&apos;s limit for that currency, the advance waits for approval and is not counted as issued until approved.</p>
      {error && <p className="mt-2 text-[11px] text-[#9B3B3B]">{error}</p>}
    </div>
  );
}

export function VoidButton({ url, what }: { url: string; what: string }) {
  const { busy, run } = useAction();
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      disabled={busy}
      className="text-[#9B3B3B]"
      onClick={async () => {
        const reason = await askText({ title: `Void this ${what}?`, description: "It stays on record, marked as void.", confirmLabel: "Void", destructive: true, input: { label: "Reason", minLength: 3 } });
        if (reason) void run(url, "POST", { reason }, `${what[0].toUpperCase()}${what.slice(1)} voided`);
      }}
    >
      Void
    </Button>
  );
}

// ---------------------------------------------------------------------------
// Settlement
// ---------------------------------------------------------------------------

type SpendDraft = { category: TripExpenseCategoryValue; paymentMethod: TripPaymentMethodValue; currency: string; amount: string; litres: string; pricePerLitre: string; receiptReference: string; description: string };

export function SettleTrip({ tripId, currencies, needsOverride, requireReceipts, cashGiven = [] }: { tripId: string; currencies: string[]; needsOverride: boolean; requireReceipts: boolean; cashGiven?: { purpose: TripExpenseCategoryValue; currency: string; amount: string }[] }) {
  const { busy, error, run } = useAction();
  const firstCurrency = currencies[0] ?? "";
  const blank = (category: TripExpenseCategoryValue = "FUEL"): SpendDraft => ({ category, paymentMethod: "CASH", currency: firstCurrency, amount: "", litres: "", pricePerLitre: "", receiptReference: "", description: "" });
  const [lines, setLines] = useState<SpendDraft[]>([blank()]);
  const [returns, setReturns] = useState<Record<string, string>>(Object.fromEntries(currencies.map((c) => [c, ""])));
  const [notes, setNotes] = useState("");
  const [override, setOverride] = useState("");
  const update = (i: number, patch: Partial<SpendDraft>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  // Milestone 33: settling with cash given and nothing recorded leaves the trip without a cost. Offer to start from the cash given.
  const fillFromCashGiven = () => setLines(cashGiven.map((g) => ({ ...blank(g.purpose), currency: g.currency, amount: g.amount })));
  const nothingRecorded = cashGiven.length > 0 && !lines.some((l) => l.amount.trim()) && !Object.values(returns).some((v) => v.trim() && Number(v) > 0);

  return (
    <div className={box}>
      <p className="text-xs font-semibold text-[#17251E]">Settle the trip</p>
      {cashGiven.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-emerald-100 bg-emerald-50/50 px-3 py-2 text-[11px] text-gray-700">
          <span>Cash given: {cashGiven.map((g) => `${TRIP_EXPENSE_LABELS[g.purpose]} ${g.currency} ${g.amount}`).join(" · ")}</span>
          <Button type="button" variant="outline" size="xs" onClick={fillFromCashGiven}>Fill spend from the cash given</Button>
          <span className="text-gray-500">then change any amount that differs, and enter the cash brought back.</span>
        </div>
      )}
      <p className="mt-1 text-[11px] text-gray-500">Enter what was actually spent and the cash brought back. Fuel drawn on the company fuel account: choose &quot;Company fuel account&quot; -- it counts in full as a trip cost, but it did not come out of the cash advance, so it is not part of the cash the crew must account for.</p>
      <div className="mt-3 space-y-2">
        {lines.map((l, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2 rounded-md bg-white p-2">
            <label className={label}>
              Spend
              <FormSelect value={l.category} onValueChange={(v) => update(i, { category: v as TripExpenseCategoryValue })} options={TRIP_EXPENSE_CATEGORIES.map((c) => ({ value: c, label: TRIP_EXPENSE_LABELS[c] }))} className="mt-1 h-8 w-40 text-xs" />
            </label>
            <label className={label}>
              Paid by
              <FormSelect value={l.paymentMethod} onValueChange={(v) => update(i, { paymentMethod: v as TripPaymentMethodValue })} options={TRIP_PAYMENT_METHODS.map((m) => ({ value: m, label: TRIP_PAYMENT_METHOD_LABELS[m] }))} className="mt-1 h-8 w-44 text-xs" />
            </label>
            <label className={label}>
              Currency
              <Input value={l.currency} maxLength={3} onChange={(e) => update(i, { currency: e.target.value.toUpperCase() })} className="mt-1 h-8 w-20 text-xs uppercase" />
            </label>
            <label className={label}>
              Amount
              <Input value={l.amount} inputMode="decimal" onChange={(e) => update(i, { amount: e.target.value })} className="mt-1 h-8 w-24 text-xs" />
            </label>
            {l.category === "FUEL" && (
              <>
                <label className={label}>
                  Litres
                  <Input value={l.litres} inputMode="decimal" onChange={(e) => update(i, { litres: e.target.value })} className="mt-1 h-8 w-20 text-xs" />
                </label>
                <label className={label}>
                  Price / litre
                  <Input value={l.pricePerLitre} inputMode="decimal" onChange={(e) => update(i, { pricePerLitre: e.target.value })} className="mt-1 h-8 w-24 text-xs" />
                </label>
              </>
            )}
            <label className={label}>
              Receipt no.{requireReceipts ? " *" : ""}
              <Input value={l.receiptReference} onChange={(e) => update(i, { receiptReference: e.target.value })} className="mt-1 h-8 w-28 text-xs" />
            </label>
            <Button type="button" variant="outline" size="xs" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label="Remove line">
              <Trash2 size={12} />
            </Button>
          </div>
        ))}
        <Button type="button" variant="outline" size="xs" onClick={() => setLines([...lines, blank("TOLLS")])}>
          <Plus size={12} /> Spend line
        </Button>
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        {currencies.map((c) => (
          <label key={c} className={label}>
            Cash returned ({c})
            <Input value={returns[c] ?? ""} inputMode="decimal" onChange={(e) => setReturns({ ...returns, [c]: e.target.value })} className="mt-1 h-8 w-28 text-xs" placeholder="0.00" />
          </label>
        ))}
        <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes (optional)" className="h-8 w-64 text-xs" />
      </div>
      {needsOverride && (
        <label className={`${label} mt-3 block`}>
          You issued cash on this trip. As an administrator you may still settle it -- give the reason (audited) *
          <Input value={override} onChange={(e) => setOverride(e.target.value)} className="mt-1 h-8 w-full max-w-xl text-xs" />
        </label>
      )}
      {nothingRecorded && <p className="mt-3 text-[11px] font-semibold text-[#9B3B3B]">Cash was given on this trip but no spend and no cash returned are entered. Enter what was spent (or press “Fill spend from the cash given”) and any cash brought back: a trip settled with nothing recorded has no actual cost.</p>}
      <Button
        type="button"
        size="sm"
        disabled={busy || nothingRecorded}
        className="mt-3 bg-[#173D2E] hover:bg-[#122E23]"
        onClick={() =>
          void run(
            `/api/trips/${tripId}/settle`,
            "POST",
            {
              lines: lines
                .filter((l) => l.amount.trim())
                .map((l) => ({
                  category: l.category,
                  paymentMethod: l.paymentMethod,
                  currency: l.currency.trim(),
                  amount: l.amount.trim(),
                  litres: l.litres.trim() || undefined,
                  pricePerLitre: l.pricePerLitre.trim() || undefined,
                  receiptReference: l.receiptReference.trim() || undefined,
                  description: l.description.trim() || undefined,
                })),
              cashReturns: Object.entries(returns)
                .filter(([, v]) => v.trim() && Number(v) > 0)
                .map(([currency, amount]) => ({ currency, amount: amount.trim() })),
              notes: notes.trim() || undefined,
              sameUserOverrideReason: override.trim() || undefined,
            },
            "Trip settled"
          )
        }
      >
        {busy ? <Loader2 size={14} className="animate-spin" /> : null} Settle trip
      </Button>
      {error && <p className="mt-2 text-[11px] text-[#9B3B3B]">{error}</p>}
    </div>
  );
}

export function SettlementCorrection({ tripId, defaultCurrency }: { tripId: string; defaultCurrency: string }) {
  const { busy, error, run } = useAction();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<"line" | "cashReturn">("line");
  const [category, setCategory] = useState<TripExpenseCategoryValue>("FUEL");
  const [paymentMethod, setPaymentMethod] = useState<TripPaymentMethodValue>("CASH");
  const [currency, setCurrency] = useState(defaultCurrency);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  if (!open)
    return (
      <Button type="button" variant="outline" size="xs" onClick={() => setOpen(true)}>
        Add a correction…
      </Button>
    );
  return (
    <div className={box}>
      <p className="text-xs font-semibold text-[#17251E]">Correction to a settled trip</p>
      <p className="mt-1 text-[11px] text-gray-500">Settled figures are never edited. Add an adjusting entry (negative to reduce) with the reason; it is audited.</p>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <FormSelect value={kind} onValueChange={(v) => setKind(v as "line" | "cashReturn")} options={[{ value: "line", label: "Spend line" }, { value: "cashReturn", label: "Cash returned" }]} className="h-8 w-36 text-xs" />
        {kind === "line" && (
          <>
            <FormSelect value={category} onValueChange={(v) => setCategory(v as TripExpenseCategoryValue)} options={TRIP_EXPENSE_CATEGORIES.map((c) => ({ value: c, label: TRIP_EXPENSE_LABELS[c] }))} className="h-8 w-40 text-xs" />
            <FormSelect value={paymentMethod} onValueChange={(v) => setPaymentMethod(v as TripPaymentMethodValue)} options={TRIP_PAYMENT_METHODS.map((m) => ({ value: m, label: TRIP_PAYMENT_METHOD_LABELS[m] }))} className="h-8 w-44 text-xs" />
          </>
        )}
        <Input value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} className="h-8 w-20 text-xs uppercase" />
        <Input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="e.g. -12.50" className="h-8 w-28 text-xs" />
        <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason *" className="h-8 w-72 text-xs" />
        <Button
          type="button"
          size="sm"
          disabled={busy || reason.trim().length < 3}
          onClick={() =>
            void run(
              `/api/trips/${tripId}/settlement-corrections`,
              "POST",
              kind === "line" ? { kind, category, paymentMethod, currency, amount: amount.trim(), reason: reason.trim() } : { kind, currency, amount: amount.trim(), reason: reason.trim() },
              "Correction recorded",
              () => setOpen(false)
            )
          }
        >
          Save
        </Button>
      </div>
      {error && <p className="mt-2 text-[11px] text-[#9B3B3B]">{error}</p>}
    </div>
  );
}

export function ReceiptUpload({ tripId, settlementLineId }: { tripId: string; settlementLineId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-gray-200 px-2 py-1 text-[11px] text-gray-600 hover:bg-gray-50">
      {busy ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />} Receipt
      <input
        type="file"
        accept="application/pdf,image/jpeg,image/png"
        className="sr-only"
        disabled={busy}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setBusy(true);
          const form = new FormData();
          form.set("file", file);
          form.set("settlementLineId", settlementLineId);
          try {
            const response = await fetch(`/api/trips/${tripId}/attachments`, { method: "POST", body: form });
            const data = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string };
            if (!response.ok || !data.success) toast.error("Receipt not saved", { description: data.message ?? "Upload failed." });
            else {
              toast.success("Receipt attached");
              router.refresh();
            }
          } catch {
            toast.error("Receipt not saved", { description: "Could not reach the server." });
          } finally {
            setBusy(false);
          }
        }}
      />
    </label>
  );
}

// ---------------------------------------------------------------------------
// Costs outside the advance, allocation method
// ---------------------------------------------------------------------------

export function AddCostLine({ tripId, defaultCurrency, distanceKm }: { tripId: string; defaultCurrency: string; distanceKm: string | null }) {
  const { busy, error, run } = useAction();
  const [basis, setBasis] = useState<"ACTUAL" | "STANDARD">("ACTUAL");
  const [category, setCategory] = useState<(typeof TRIP_COST_CATEGORIES)[number]>("LOADING_LABOUR");
  const [currency, setCurrency] = useState(defaultCurrency);
  const [amount, setAmount] = useState("");
  const [quantity, setQuantity] = useState(distanceKm ?? "");
  const [unit, setUnit] = useState("km");
  const [rate, setRate] = useState("");
  const [description, setDescription] = useState("");
  return (
    <div className={box}>
      <p className="text-xs font-semibold text-[#17251E]">Add a cost not paid from the advance</p>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <FormSelect value={basis} onValueChange={(v) => setBasis(v as "ACTUAL" | "STANDARD")} options={[{ value: "ACTUAL", label: "Actual amount" }, { value: "STANDARD", label: "Standard: quantity × rate" }]} className="h-8 w-52 text-xs" />
        <FormSelect value={category} onValueChange={(v) => setCategory(v as (typeof TRIP_COST_CATEGORIES)[number])} options={TRIP_COST_CATEGORIES.map((c) => ({ value: c, label: TRIP_COST_CATEGORY_LABELS[c] }))} className="h-8 w-48 text-xs" />
        <Input value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} className="h-8 w-20 text-xs uppercase" />
        {basis === "ACTUAL" ? (
          <Input value={amount} inputMode="decimal" onChange={(e) => setAmount(e.target.value)} placeholder="Amount" className="h-8 w-28 text-xs" />
        ) : (
          <>
            <Input value={quantity} inputMode="decimal" onChange={(e) => setQuantity(e.target.value)} placeholder="Quantity" className="h-8 w-24 text-xs" />
            <Input value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="Unit" className="h-8 w-16 text-xs" />
            <Input value={rate} inputMode="decimal" onChange={(e) => setRate(e.target.value)} placeholder="Rate per unit" className="h-8 w-28 text-xs" />
          </>
        )}
        <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Description" className="h-8 w-56 text-xs" />
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={() =>
            void run(
              `/api/trips/${tripId}/costs`,
              "POST",
              basis === "ACTUAL"
                ? { basis, category, currency, amount: amount.trim(), description: description.trim() || undefined }
                : { basis, category, currency, quantity: quantity.trim(), unit: unit.trim(), rate: rate.trim(), description: description.trim() || undefined },
              "Cost added",
              () => {
                setAmount("");
                setRate("");
                setDescription("");
              }
            )
          }
        >
          Add cost
        </Button>
      </div>
      {basis === "STANDARD" && <p className="mt-2 text-[11px] text-gray-500">The amount is computed on the server as quantity × rate and labelled Standard.{distanceKm ? ` Odometer distance for this trip: ${distanceKm} km.` : ""}</p>}
      {error && <p className="mt-2 text-[11px] text-[#9B3B3B]">{error}</p>}
    </div>
  );
}

export function AllocationMethodPicker({ tripId, current }: { tripId: string; current: CostAllocationMethodValue }) {
  const { busy, error, run } = useAction();
  const [method, setMethod] = useState<CostAllocationMethodValue>(current);
  const [reason, setReason] = useState("");
  return (
    <div className="flex flex-wrap items-end gap-2">
      <FormSelect value={method} onValueChange={(v) => setMethod(v as CostAllocationMethodValue)} options={COST_ALLOCATION_METHODS.map((m) => ({ value: m, label: COST_ALLOCATION_LABELS[m] }))} className="h-8 w-80 text-xs" />
      {method !== current && (
        <>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason *" className="h-8 w-56 text-xs" />
          <Button type="button" size="sm" disabled={busy || reason.trim().length < 3} onClick={() => void run(`/api/trips/${tripId}/allocation`, "PATCH", { method, reason: reason.trim() }, "Allocation method changed")}>
            Apply
          </Button>
        </>
      )}
      {error && <p className="w-full text-[11px] text-[#9B3B3B]">{error}</p>}
    </div>
  );
}
