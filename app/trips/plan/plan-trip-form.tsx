"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormSelect } from "../../components/form-select";
import { TRIP_EXPENSE_CATEGORIES, TRIP_EXPENSE_LABELS, type TripExpenseCategoryValue } from "@/lib/trips/constants";
import { defaultDropNumbers, estimatePlanContribution, summariseCash, summarisePlan } from "@/lib/trips/plan-core";
import { suggestCash, type AllowancePurpose, type PlaceDefault } from "@/lib/trips/defaults-core";
import { litresText, suggestDieselLitres } from "@/lib/trips/despatch-core";
import { MAX_NIGHTS, MEAL_KINDS, RATE_KIND_LABELS, buildStandardCash, rateDateFor, suggestRoutes, type MealKind, type RateView, type RouteView } from "@/lib/trips/rates-core";
import type { PlannableOrder } from "@/lib/trips/plan";
import { OrderPicker } from "./order-picker";

/**
 * Milestone 19A -- Plan trip: (1) crew and vehicle, (2) cash for the run,
 * (3) tick the invoices, (4) one confirm. Cash is recorded once for the trip.
 */

type Option = { id: string; label: string };
/** Milestone 32: `standard` is set when the line was filled from an approved rate; the amount stays editable. */
type CashLine = { auto?: boolean; purpose: TripExpenseCategoryValue; amount: string; receivedById: string; standard?: { rateId: string; quantity: number; amount: string; source: string }; reason?: string };
export type PlanRates = { routes: RouteView[]; rates: RateView[]; today: string };
const STANDARD_PURPOSES: TripExpenseCategoryValue[] = ["TOLLS", "MEALS", "ACCOMMODATION"];
const sameMoney = (a: string, b: string) => money.test(a.trim()) && Number(a) === Number(b);

const box = "rounded-xl border border-[#E8EBE6] bg-white p-5";
const label = "text-[11px] text-gray-500";
const money = /^\d{1,14}(\.\d{1,4})?$/;

export function PlanTripForm({ orders, vehicles, drivers, assistants, canRecordCash, canSeeCosts, initialSelected, truncated, placeDefaults, allowanceDefaults, planRates, hiredTruckRate, fuelPrice }: { orders: PlannableOrder[]; vehicles: (Option & { isHired: boolean | null; hiredFrom: string; hireRate: string })[]; drivers: Option[]; assistants: Option[]; canRecordCash: boolean; canSeeCosts: boolean; initialSelected: string[]; truncated: boolean; placeDefaults: PlaceDefault[]; allowanceDefaults: { purpose: AllowancePurpose; amount: string }[]; planRates: PlanRates; hiredTruckRate: number; fuelPrice: string }) {
  const router = useRouter();
  const [vehicleId, setVehicleId] = useState("");
  const [driverId, setDriverId] = useState("");
  const [assistantId, setAssistantId] = useState("");
  // Milestone 20: a run carries one or two assistants; "" = no second assistant.
  const [secondAssistantId, setSecondAssistantId] = useState("");
  const [departure, setDeparture] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set(initialSelected.filter((id) => orders.some((o) => o.orderId === id))));
  const [cash, setCash] = useState<CashLine[]>([
    { purpose: "FUEL", amount: "", receivedById: "", auto: true },
    { purpose: "TOLLS", amount: "", receivedById: "" },
    { purpose: "DRIVER_ALLOWANCE", amount: "", receivedById: "" },
  ]);
  const [dropOverride, setDropOverride] = useState<Record<string, number> | null>(null);
  // Milestone 32: routes (null = follow the suggestion from the drops), meals basis and nights away.
  const [routeChoice, setRouteChoice] = useState<string[] | null>(null);
  const [mealKind, setMealKind] = useState<MealKind | "">("TEAM_MEALS");
  const [nights, setNights] = useState("");
  // Milestone 60: loader/checker for the Despatch Sheet, and the diesel budget (null = follow the routes).
  const [loaderChecker, setLoaderChecker] = useState("");
  const [dieselChoice, setDieselChoice] = useState<string | null>(null);
  // Milestone 40: our own truck, or a truck hired for this trip (its hire is part of the trip cost).
  const [hired, setHired] = useState(false);
  const [hireAmount, setHireAmount] = useState(hiredTruckRate > 0 ? String(hiredTruckRate) : "");
  // Milestone 61: diesel price for this trip; the standing price is kept under Routes & costs -> Fuel prices.
  const [litrePrice, setLitrePrice] = useState(fuelPrice);
  const [hiredFrom, setHiredFrom] = useState("");
  const [hireNote, setHireNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chosen = useMemo(() => orders.filter((o) => selected.has(o.orderId)), [orders, selected]);
  // A tick only counts while its order is still in the list: after a trip is created, or another user dispatches an
  // order, the list refreshes and that order drops out. Everything below (count, drops, totals, what is sent) uses
  // `chosen`, never the raw tick set, so a stale id is never sent.
  const chosenIds = useMemo(() => new Set(chosen.map((o) => o.orderId)), [chosen]);
  const summary = useMemo(() => summarisePlan(chosen, dropOverride ?? undefined), [chosen, dropOverride]);
  const defaultDrops = useMemo(() => defaultDropNumbers(chosen), [chosen]);
  const drops = dropOverride ?? defaultDrops;
  const suggestion = useMemo(
    () => suggestCash(chosen.map((o) => ({ customerLocationId: o.customerLocationId, label: o.locationLabel ?? o.customerName })), new Map(placeDefaults.map((p) => [p.customerLocationId, p])), new Map(allowanceDefaults.map((a) => [a.purpose, a.amount]))),
    [chosen, placeDefaults, allowanceDefaults]
  );
  const hasRates = planRates.rates.length > 0;
  const rateDay = departure && !Number.isNaN(new Date(departure).getTime()) ? rateDateFor(new Date(departure)) : planRates.today;
  const routeSuggestion = useMemo(() => suggestRoutes(planRates.routes, chosen.map((o) => o.locationLabel ?? o.customerName)), [planRates.routes, chosen]);
  const routeIds = routeChoice ?? routeSuggestion.routeIds;
  const diesel = suggestDieselLitres(planRates.routes, routeIds);
  const dieselLitres = dieselChoice ?? diesel?.litres ?? "";
  const nightsNumber = /^\d{1,2}$/.test(nights.trim()) ? Number(nights.trim()) : 0;
  const nightsValid = nights.trim() === "" || (/^\d{1,2}$/.test(nights.trim()) && nightsNumber <= MAX_NIGHTS);
  const standard = useMemo(
    () => buildStandardCash({ routeIds, routes: planRates.routes, rates: planRates.rates, day: rateDay, meals: mealKind || null, nights: nightsNumber }),
    [routeIds, planRates.routes, planRates.rates, rateDay, mealKind, nightsNumber]
  );
  // A standard line goes stale when the date, routes, meals basis or nights change after it was filled.
  const staleStandard = cash.some((c) => c.standard && !standard.lines.some((l) => l.rateId === c.standard!.rateId && l.quantity === c.standard!.quantity && l.category === c.purpose));
  const routeName = new Map(planRates.routes.map((r) => [r.id, r.name]));

  function applyStandard() {
    setCash((prev) => {
      // Keep fuel, allowances and any amount typed by hand; replace empty or standard-filled tolls, meals and accommodation lines.
      const kept = prev.filter((l) => !(STANDARD_PURPOSES.includes(l.purpose) && (l.standard || l.amount.trim() === "")));
      return [...kept, ...standard.lines.map((l) => ({ purpose: l.category, amount: l.amount, receivedById: "", standard: { rateId: l.rateId, quantity: l.quantity, amount: l.amount, source: l.source }, reason: "" }))];
    });
  }

  const fuelCash = money.test(litrePrice.trim()) && Number(dieselLitres) > 0 && Number(litrePrice) > 0 ? (Math.round(Number(dieselLitres) * Number(litrePrice) * 100) / 100).toFixed(2) : "";
  // A fuel line nobody has typed into follows litres x price. A hired truck's driver gets no allowance.
  const amountOf = (c: CashLine) => (c.auto && c.purpose === "FUEL" ? fuelCash : c.amount);
  const allowed = (c: CashLine) => !(hired && c.purpose === "DRIVER_ALLOWANCE");
  const filledCash = cash.filter((c) => allowed(c) && amountOf(c).trim() !== "").map((c) => ({ ...c, amount: amountOf(c) }));
  const cashTotals = summariseCash(filledCash.map((c) => ({ currency: "USD", amount: c.amount.trim() })));
  const hireValid = money.test(hireAmount.trim()) && Number(hireAmount) > 0;
  const hireUsd = hired && canRecordCash && hireValid ? Number(hireAmount).toFixed(2) : null;
  const estimate = estimatePlanContribution(chosen, cashTotals.find((c) => c.currency === "USD")?.amount ?? null, hireUsd);
  const crewOptions: Option[] = [...drivers.filter((d) => d.id === driverId).map((d) => ({ id: d.id, label: `${d.label} (driver)` })), ...assistants.filter((a) => a.id === assistantId || a.id === secondAssistantId).map((a) => ({ id: a.id, label: `${a.label} (assistant)` }))];
  const assistantIds = [assistantId, secondAssistantId].filter(Boolean);

  // Changing which orders are ticked puts the drops back on the default rule, so a hand-made grouping never points at the wrong orders.
  const toggle = (id: string) => { setDropOverride(null); setSelected((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; }); };
  const toggleMany = (ids: string[], on: boolean) => { setDropOverride(null); setSelected((prev) => { const next = new Set(prev); for (const id of ids) { if (on) next.add(id); else next.delete(id); } return next; }); };

  function applySuggestion() {
    setCash((prev) => {
      const set = (lines: CashLine[], purpose: TripExpenseCategoryValue, amount: string | null) => {
        if (amount === null) return lines;
        const i = lines.findIndex((l) => l.purpose === purpose);
        return i >= 0 ? lines.map((l, j) => (j === i ? { ...l, amount, standard: undefined, reason: "" } : l)) : [...lines, { purpose, amount, receivedById: "" }];
      };
      let next = set(prev, "TOLLS", suggestion.tolls);
      next = set(next, "DRIVER_ALLOWANCE", suggestion.allowances.find((a) => a.purpose === "DRIVER_ALLOWANCE")?.amount ?? null);
      // The assistant allowance is per assistant: one line each, handed to that assistant.
      const perAssistant = suggestion.allowances.find((a) => a.purpose === "ASSISTANT_ALLOWANCE")?.amount ?? null;
      if (perAssistant !== null) {
        const others = next.filter((l) => l.purpose !== "ASSISTANT_ALLOWANCE");
        next = [...others, ...(assistantIds.length > 0 ? assistantIds : [""]).map((id) => ({ purpose: "ASSISTANT_ALLOWANCE" as const, amount: perAssistant, receivedById: id }))];
      }
      return next;
    });
  }

  // Milestone 69: the truck's record says whose it is; the choice below can still be changed for this trip.
  function chooseVehicle(id: string) {
    setVehicleId(id);
    const v = vehicles.find((x) => x.id === id);
    if (!v || v.isHired === null) return;
    setHired(v.isHired);
    if (v.isHired) {
      setHiredFrom(v.hiredFrom);
      if (v.hireRate) setHireAmount(v.hireRate);
    }
  }

  const ready = vehicleId && driverId && assistantId && chosen.length > 0 && secondAssistantId !== assistantId;

  async function confirm() {
    setError(null);
    if (!nightsValid) return setError(`Nights away is a whole number from 0 to ${MAX_NIGHTS}.`);
    if (!litresText.safeParse(dieselLitres).success) return setError("The diesel budget is a number of litres, e.g. 200.");
    if (staleStandard) return setError('The standard cash is out of date for this trip. Press "Fill standard cash" again.');
    if (hired && canRecordCash) {
      if (!hireValid) return setError("Enter the hire cost of the hired truck (USD), e.g. 250 or 250.50.");
      if (hiredFrom.trim().length < 2) return setError("Say who the truck is hired from.");
    }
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
          secondAssistantId: secondAssistantId || undefined,
          plannedDepartureAt: departure ? new Date(departure).toISOString() : undefined,
          orderIds: chosen.map((o) => o.orderId),
          drops: dropOverride ?? undefined,
          nightsAway: nights.trim() !== "" ? nightsNumber : undefined,
          loaderChecker: loaderChecker.trim() || undefined,
          plannedDieselLitres: dieselLitres.trim() || undefined,
          vehicleHire: hired && canRecordCash ? { amount: hireAmount.trim(), hiredFrom: hiredFrom.trim(), ...(hireNote.trim() ? { note: hireNote.trim() } : {}) } : undefined,
          advances:
            filledCash.length > 0
              ? filledCash.map((c) => ({
                  currency: "USD",
                  amount: c.amount.trim(),
                  purpose: c.purpose,
                  receivedById: c.receivedById || driverId,
                  ...(c.standard ? { standardRateId: c.standard.rateId, standardQuantity: String(c.standard.quantity), ...(c.reason?.trim() && !sameMoney(c.amount, c.standard.amount) ? { varianceReason: c.reason.trim() } : {}) } : {}),
                }))
              : undefined,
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
        <p className="mt-1 text-[11px] text-gray-500">Chosen once for the whole trip. A run carries one or two assistants.</p>
        <div className="mt-3 grid gap-3 md:grid-cols-5">
          <label className={label}>Vehicle<FormSelect value={vehicleId} onValueChange={chooseVehicle} options={[{ value: "", label: "Select vehicle" }, ...vehicles.map((v) => ({ value: v.id, label: v.label }))]} className="mt-1 h-9 w-full text-xs" aria-label="Vehicle" /></label>
          <label className={label}>Driver<FormSelect value={driverId} onValueChange={setDriverId} options={[{ value: "", label: "Select driver" }, ...drivers.map((v) => ({ value: v.id, label: v.label }))]} className="mt-1 h-9 w-full text-xs" aria-label="Driver" /></label>
          <label className={label}>Assistant<FormSelect value={assistantId} onValueChange={setAssistantId} options={[{ value: "", label: "Select assistant" }, ...assistants.map((v) => ({ value: v.id, label: v.label }))]} className="mt-1 h-9 w-full text-xs" aria-label="Assistant" /></label>
          <label className={label}>Second assistant (optional)<FormSelect value={secondAssistantId} onValueChange={setSecondAssistantId} options={[{ value: "", label: "None" }, ...assistants.filter((v) => v.id !== assistantId).map((v) => ({ value: v.id, label: v.label }))]} className="mt-1 h-9 w-full text-xs" aria-label="Second assistant" /></label>
          <label className={label}>Planned departure (optional)<Input type="datetime-local" value={departure} onChange={(e) => setDeparture(e.target.value)} className="mt-1 h-9 text-xs" /></label>
          <label className={label}>Loader/Checker (optional)<Input value={loaderChecker} onChange={(e) => setLoaderChecker(e.target.value)} maxLength={80} className="mt-1 h-9 text-xs" /></label>
          <label className={label}>Diesel budget, litres (optional)<Input value={dieselLitres} inputMode="decimal" onChange={(e) => setDieselChoice(e.target.value)} className="mt-1 h-9 text-xs" />{dieselChoice === null && diesel ? <span className="mt-0.5 block text-[10px]">From route {diesel.route}</span> : null}</label>
          <label className={label}>Diesel price, USD per litre<Input value={litrePrice} inputMode="decimal" onChange={(e) => setLitrePrice(e.target.value)} className="mt-1 h-9 text-xs" placeholder="0.00" /><span className="mt-0.5 block text-[10px]">{fuelPrice ? `Standing price USD ${fuelPrice}; change it under Routes & costs, Fuel prices` : "Not set: add it under Routes & costs, Fuel prices"}</span></label>
        </div>
      </section>

      <section className={box}>
        <h2 className="text-sm font-bold text-[#17251E]">2 · Cash given for the trip</h2>
        {canRecordCash ? (
          <>
            <p className="mt-1 text-[11px] text-gray-500">USD. Fuel, tolls and allowance are recorded once for the trip, not once per order. Leave a line empty to skip it. This is the provisional trip cost until the trip is settled.</p>

            <fieldset className="mt-3 rounded-lg border border-gray-200 p-3">
              <legend className="px-1 text-xs font-bold text-[#17251E]">Whose truck is it?</legend>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Whose truck is it">
                {[
                  { value: false, title: "Our truck", hint: "Trip cost = fuel, tolls, allowance" },
                  { value: true, title: "Hired truck", hint: "Trip cost also includes the hire" },
                ].map((o) => (
                  <label key={String(o.value)} className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-xs ${hired === o.value ? (o.value ? "border-amber-500 bg-amber-50" : "border-[#173D2E] bg-emerald-50") : "border-gray-200 bg-white"}`}>
                    <input type="radio" name="truck-ownership" className="mt-0.5" checked={hired === o.value} onChange={() => setHired(o.value)} />
                    <span>
                      <span className="block font-semibold text-[#17251E]">{o.title}</span>
                      <span className="block text-[11px] text-gray-500">{o.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
              {hired && (
                <div className="mt-3 rounded-lg border-2 border-amber-400 bg-amber-50 p-3">
                  <p className="text-xs font-bold text-amber-900">Vehicle hire for this trip</p>
                  <p className="mt-0.5 text-[11px] text-amber-900">Paid to the truck&apos;s owner, not handed to the crew. It is added to the trip cost and taken off the trip&apos;s contribution, like fuel and tolls.</p>
                  <div className="mt-2 flex flex-wrap items-end gap-2">
                    <label className="flex flex-col text-[11px] font-semibold text-amber-900">
                      Hire cost (USD) *
                      <Input value={hireAmount} inputMode="decimal" onChange={(e) => setHireAmount(e.target.value)} className="mt-1 h-9 w-36 border-amber-400 bg-white text-sm font-semibold" placeholder="0.00" aria-label="Hire cost in USD" aria-invalid={hireAmount.trim() !== "" && !hireValid} />
                    </label>
                    <label className="flex flex-col text-[11px] font-semibold text-amber-900">
                      Hired from (owner or company) *
                      <Input value={hiredFrom} onChange={(e) => setHiredFrom(e.target.value)} className="mt-1 h-9 w-64 border-amber-400 bg-white text-sm" maxLength={120} placeholder="e.g. Moyo Transport" aria-label="Hired from" />
                    </label>
                    <label className="flex flex-col text-[11px] text-amber-900">
                      Note (optional)
                      <Input value={hireNote} onChange={(e) => setHireNote(e.target.value)} className="mt-1 h-9 w-64 border-amber-300 bg-white text-xs" maxLength={500} placeholder="e.g. paid by transfer, includes driver" aria-label="Hire note" />
                    </label>
                  </div>
                  <p className="mt-2 text-[11px] font-semibold text-amber-900">No driver allowance on a hired truck. Assistant allowances and fuel are recorded as usual.{mealKind === "TEAM_MEALS" ? " Meals is set to Team meals, which may include the driver: check the Meals choice below." : ""}</p>
                  {hireAmount.trim() !== "" && !hireValid && <p className="mt-1 text-[11px] font-semibold text-[#9B3B3B]">Hire cost must be a number above zero, e.g. 250 or 250.50.</p>}
                </div>
              )}
            </fieldset>

            <div className="mt-3 space-y-2">
              {cash.map((c, i) => !allowed(c) ? null : (
                <div key={i} className="flex flex-wrap items-end gap-2">
                  <label className={label}>For<FormSelect value={c.purpose} onValueChange={(v) => setCash((p) => p.map((x, j) => (j === i ? { ...x, amount: amountOf(x), auto: false, purpose: v as TripExpenseCategoryValue, standard: v === x.purpose ? x.standard : undefined, reason: v === x.purpose ? x.reason : "" } : x)))} options={TRIP_EXPENSE_CATEGORIES.map((k) => ({ value: k, label: TRIP_EXPENSE_LABELS[k] }))} className="mt-1 h-8 w-44 text-xs" aria-label="Cash purpose" /></label>
                  <label className={label}>Amount (USD)<Input value={amountOf(c)} inputMode="decimal" onChange={(e) => setCash((p) => p.map((x, j) => (j === i ? { ...x, amount: e.target.value, auto: false } : x)))} className="mt-1 h-8 w-32 text-xs" placeholder="0.00" />{c.auto && c.purpose === "FUEL" && fuelCash ? <span className="mt-0.5 block text-[10px] font-normal">{dieselLitres} L x USD {litrePrice}</span> : null}</label>
                  <label className={label}>Received by<FormSelect value={c.receivedById} onValueChange={(v) => setCash((p) => p.map((x, j) => (j === i ? { ...x, receivedById: v } : x)))} options={[{ value: "", label: "Driver" }, ...crewOptions.map((o) => ({ value: o.id, label: o.label }))]} className="mt-1 h-8 w-44 text-xs" aria-label="Received by" /></label>
                  <Button type="button" size="sm" variant="outline" aria-label="Remove cash line" onClick={() => setCash((p) => p.filter((_, j) => j !== i))}><Trash2 size={13} /></Button>
                  {c.standard && (
                    <div className="basis-full pl-1 text-[11px]">
                      <span className="text-gray-500">{c.standard.source}</span>
                      {!sameMoney(c.amount, c.standard.amount) && (
                        <span className="mt-1 flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-amber-800">Differs from the standard USD {c.standard.amount}{money.test(c.amount.trim()) ? ` by ${(Number(c.amount) - Number(c.standard.amount)).toFixed(2)}` : ""}.</span>
                          <Input value={c.reason ?? ""} onChange={(e) => setCash((p) => p.map((x, j) => (j === i ? { ...x, reason: e.target.value } : x)))} className="h-7 w-72 text-xs" maxLength={500} placeholder="Why (optional, shown at settlement)" aria-label="Reason the amount differs from the standard" />
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ))}
              {chosen.length > 0 && hasRates && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 text-[11px] text-gray-700">
                  <p className="font-semibold text-[#17251E]">Standard cash (approved rates for {rateDay}) · every amount stays editable</p>
                  <div className="mt-2 flex flex-wrap items-end gap-3">
                    <fieldset className="min-w-0">
                      <legend className={label}>Routes{routeChoice ? " (chosen by hand)" : " (suggested from the drops)"}</legend>
                      <div className="mt-1 flex max-w-xl flex-wrap gap-x-3 gap-y-1">
                        {planRates.routes.map((r) => (
                          <label key={r.id} className="flex items-center gap-1">
                            <input type="checkbox" checked={routeIds.includes(r.id)} onChange={(e) => setRouteChoice(e.target.checked ? [...routeIds, r.id] : routeIds.filter((id) => id !== r.id))} />
                            {r.name}
                          </label>
                        ))}
                        {planRates.routes.length === 0 && <span className="text-gray-500">No routes set up yet (Routes &amp; costs → Trip cash rates).</span>}
                      </div>
                    </fieldset>
                    {routeChoice && <Button type="button" size="xs" variant="outline" onClick={() => setRouteChoice(null)}>Use suggested routes</Button>}
                    <label className={label}>Meals<FormSelect value={mealKind} onValueChange={(v) => setMealKind(v as MealKind | "")} options={[...MEAL_KINDS.map((k) => ({ value: k, label: RATE_KIND_LABELS[k] })), { value: "", label: "No meals" }]} className="mt-1 h-8 w-48 text-xs" aria-label="Meals basis" /></label>
                    <label className={label}>Nights away<Input value={nights} inputMode="numeric" onChange={(e) => setNights(e.target.value)} className="mt-1 h-8 w-20 text-xs" placeholder="0" aria-label="Nights away" /></label>
                  </div>
                  {!nightsValid && <p className="mt-1 text-[#9B3B3B]">Nights away is a whole number from 0 to {MAX_NIGHTS}.</p>}
                  {routeSuggestion.unmatched.length > 0 && <p className="mt-1 text-amber-800">No route found for: {routeSuggestion.unmatched.join("; ")}. Tick its route by hand if it has one.</p>}
                  {standard.lines.length > 0 && (
                    <ul className="mt-2 space-y-0.5">
                      {standard.lines.map((l) => <li key={`${l.rateId}-${l.routeId ?? "any"}`}>{TRIP_EXPENSE_LABELS[l.category]}{l.routeId ? ` · ${routeName.get(l.routeId)}` : ""}: USD {l.amount}{l.quantity > 1 ? ` (${l.quantity} x ${l.unitAmount})` : ""}</li>)}
                    </ul>
                  )}
                  {standard.missing.map((m) => <p key={m} className="mt-1 text-amber-800">{m}</p>)}
                  {standard.notes.map((m) => <p key={m} className="mt-1 text-gray-500">{m}</p>)}
                  <p className="mt-1 text-gray-500">Fuel is worked out from diesel litres x price. Lines you typed by hand are kept.</p>
                  <Button type="button" size="sm" variant="outline" className="mt-2" disabled={standard.lines.length === 0 || !nightsValid} onClick={applyStandard}>Fill standard cash</Button>
                  {staleStandard && <p className="mt-1 font-semibold text-[#9B3B3B]">The date, routes, meals or nights changed after the standard was filled. Press &quot;Fill standard cash&quot; again.</p>}
                </div>
              )}
              {chosen.length > 0 && (
                <div className="rounded-lg border border-emerald-100 bg-emerald-50/40 p-3 text-[11px] text-gray-700">
                  <p className="font-semibold text-[#17251E]">{hasRates ? "Older per-place defaults (from Trip defaults). Prefer the standard cash above." : "Suggested from your defaults (you can still change every amount)"}</p>
                  <p className="mt-1">
                    Tolls {suggestion.tolls === null ? "not set for these places" : `USD ${suggestion.tolls}`}
                    {suggestion.allowances.filter((a) => !(hired && a.purpose === "DRIVER_ALLOWANCE")).map((a) => a.purpose === "DRIVER_ALLOWANCE" ? ` · Driver allowance USD ${a.amount}` : ` · Assistant allowance USD ${a.amount} per assistant${assistantIds.length > 1 ? " (two lines, one each)" : ""}`).join("")}
                    {suggestion.allowances.length === 0 ? " · no allowance default set" : ""}. Fuel is worked out from diesel litres x price.
                  </p>
                  {suggestion.tollBreakdown.length > 0 && <p className="mt-1 text-gray-500">Tolls: {suggestion.tollBreakdown.map((t) => `${t.label} ${t.amount}`).join(" + ")}. Places on the same road are counted once each, so lower the total if they share tolls.</p>}
                  {suggestion.placesWithoutToll.length > 0 && <p className="mt-1 text-amber-800">No toll default for: {suggestion.placesWithoutToll.join("; ")}. Their tolls are not in the suggestion.</p>}
                  {suggestion.distanceKnown.length > 0 && <p className="mt-1 text-gray-500">Distance from depot: {suggestion.distanceKnown.map((d) => `${d.label} ${d.km} km`).join("; ")}.</p>}
                  <Button type="button" size="sm" variant="outline" className="mt-2" disabled={suggestion.tolls === null && suggestion.allowances.length === 0} onClick={applySuggestion}>Fill tolls and allowance lines</Button>
                </div>
              )}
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
        <div className="mt-3"><OrderPicker orders={orders} selected={chosenIds} onToggle={toggle} onToggleMany={toggleMany} disabled={busy} /></div>
      </section>

      {chosen.length > 0 && (
        <section className={box}>
          <h2 className="text-sm font-bold text-[#17251E]">4 · Drops</h2>
          <p className="mt-1 text-[11px] text-gray-500">Same customer and same place = one drop. To merge orders, give them the same drop number; to split, give them different ones. Trip cost is shared per drop first.{dropOverride ? " Drops were changed by hand." : ""}</p>
          <div className="mt-3 overflow-x-auto rounded-lg border border-gray-100">
            <table className="w-full text-left text-xs">
              <tbody className="divide-y divide-gray-50">
                {chosen.slice(0, 30).map((o, i) => (
                  <tr key={o.orderId}>
                    <td className="w-10 px-3 py-2 tabular-nums text-gray-500">{i + 1}</td>
                    <td className="px-3 py-2"><span className="font-semibold text-[#173D2E]">{o.reference}</span> · {o.customerName}<span className="block text-[10px] text-gray-500">{o.locationLabel ?? "address not recorded"}</span></td>
                    <td className="w-32 px-3 py-2">
                      <FormSelect value={String(drops[o.orderId])} onValueChange={(v) => setDropOverride({ ...drops, [o.orderId]: Number(v) })} options={Array.from({ length: chosen.length }, (_, k) => ({ value: String(k + 1), label: `Drop ${k + 1}` }))} className="h-8 w-full text-xs" aria-label={`Drop for ${o.reference}`} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {dropOverride && <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => setDropOverride(null)}>Reset to the default rule</Button>}
        </section>
      )}

      <section className={`${box} flex flex-wrap items-center justify-between gap-4`}>
        <div className="text-xs text-gray-700" aria-live="polite">
          <p className="font-semibold text-[#17251E]">
            {summary.invoices} order(s) selected · {summary.drops} drop(s) · Sales {summary.sales.length === 0 ? "—" : summary.sales.map((s) => `${s.currency} ${s.amount ?? "(a line has no price)"}`).join(" + ")}
          </p>
          <p className="mt-0.5 text-gray-500">
            Cash given {cashTotals.length === 0 ? "none" : cashTotals.map((c) => `${c.currency} ${c.amount}`).join(" + ")}
            {hired && canRecordCash ? <span className="font-semibold text-amber-900"> · Vehicle hire {hireUsd ? `USD ${hireUsd}` : "not entered yet"}</span> : null}
            {summary.sales.length > 1 ? " · currencies are never added together" : ""}
          </p>
          {!canSeeCosts ? null : estimate.status === "ESTIMATE" ? (
            <p className="mt-1">
              <span className="font-semibold text-[#17251E]">Estimated contribution USD {estimate.contribution}</span>
              <span className="text-gray-500"> = sales {estimate.sales} − goods cost {estimate.goodsCost} − cash given {estimate.cash}{estimate.vehicleHire ? ` − vehicle hire ${estimate.vehicleHire}` : ""}. Provisional: it uses the advance, not the settled spend, and write-offs are not known yet. Overheads are not included.</span>
            </p>
          ) : (
            <p className="mt-1 text-gray-500">Estimated contribution not shown: {estimate.reason}</p>
          )}
          {error && <p className="mt-1 text-[#9B3B3B]">{error}</p>}
        </div>
        <Button type="button" disabled={!ready || busy} onClick={() => void confirm()} className="bg-[#173D2E] hover:bg-[#122E23]">
          {busy ? <Loader2 size={14} className="animate-spin" /> : null} Confirm trip
        </Button>
      </section>
    </div>
  );
}
