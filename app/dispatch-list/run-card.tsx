"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Loader2, Truck } from "lucide-react";
import { toast } from "sonner";
import { sendJson } from "@/app/components/use-json-action";
import { routesOf, runCash } from "@/lib/trips/auto-plan-core";
import { rateDateFor } from "@/lib/trips/rates-core";
import type { BoardRun, DispatchBoard } from "@/lib/trips/auto-plan";

type Tools = Pick<DispatchBoard, "routes" | "rates" | "allowances" | "fuelPrice" | "vehicles" | "drivers" | "assistants">;
const FIELD = "min-h-6 rounded border border-[#C9D5C3] bg-white px-1.5 text-xs text-[#17251E]";
const money = /^\d{1,8}(\.\d{1,2})?$/;
const usd = (n: number) => `USD ${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const DAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "2-digit", month: "short", timeZone: "UTC" });

/** Milestone 69 -- one trip, ready made: the orders going one way on one day, the usual truck and crew, and what it costs. One press creates it. */
export function RunCard({ run, tools, canRecordCash }: { run: BoardRun; tools: Tools; canRecordCash: boolean }) {
  const router = useRouter();
  const [left, setLeft] = useState<Set<string>>(new Set());
  const [vehicleId, setVehicleId] = useState(run.crew?.vehicleId ?? "");
  const [driverId, setDriverId] = useState(run.crew?.driverId ?? "");
  const [assistantId, setAssistantId] = useState(run.crew?.assistantId ?? "");
  const [secondId, setSecondId] = useState(run.crew?.secondAssistantId ?? "");
  const [leaves, setLeaves] = useState(`${run.date}T06:00`);
  const [owner, setOwner] = useState<{ vehicleId: string; hired: boolean } | null>(null);
  const [hire, setHire] = useState<string | null>(null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const vehicle = tools.vehicles.find((v) => v.id === vehicleId) ?? null;
  // What was said for this truck here, else what the truck's record says. Null = nobody has said.
  const hired = owner && owner.vehicleId === vehicleId ? owner.hired : (vehicle?.isHired ?? null);
  const hireAmount = hire ?? vehicle?.hireRate ?? "";
  const orders = run.orders.filter((o) => !left.has(o.orderId));
  const day = leaves ? leaves.slice(0, 10) : rateDateFor(new Date());
  const cash = useMemo(
    () => runCash({ routeIds: routesOf(tools.routes, run.orders.filter((o) => !left.has(o.orderId)).map((o) => o.place)), routes: tools.routes, rates: tools.rates, day, hired: hired === true, fuelPrice: tools.fuelPrice, allowances: new Map(tools.allowances.map((a) => [a.purpose, a.amount])), driverId: driverId || null, assistantIds: [assistantId, secondId].filter(Boolean) }),
    [tools, run.orders, left, day, hired, driverId, assistantId, secondId],
  );
  const amount = (key: string, standard: string) => typed[key] ?? standard;
  const lines = cash.lines.map((l) => ({ ...l, amount: amount(l.key, l.amount).trim() })).filter((l) => l.amount !== "" && Number(l.amount) !== 0);
  const total = lines.reduce((s, l) => s + (Number(l.amount) || 0), 0) + (hired ? Number(hireAmount) || 0 : 0);
  const value = orders.every((o) => o.value !== null && o.currency === "USD") ? orders.reduce((s, o) => s + Number(o.value), 0) : null;

  const wrong = !vehicleId ? "Choose the truck." : hired === null ? "Say whether the truck is hired or ours." : !driverId || !assistantId ? "Choose the driver and assistant." : secondId && secondId === assistantId ? "The two assistants must be different people." : orders.length === 0 ? "Tick at least one order." : !leaves ? "Enter when it leaves." : canRecordCash && hired && !(money.test(hireAmount) && Number(hireAmount) > 0) ? "Enter the hire cost." : canRecordCash && lines.some((l) => !money.test(l.amount)) ? "Cash amounts are numbers, for example 120 or 120.50." : null;

  async function send(url: string, body: unknown, done: (data: Record<string, unknown>) => void) {
    setBusy(true);
    setError(null);
    const r = await sendJson(url, "POST", body);
    setBusy(false);
    if (!r.ok) return setError(r.message || "This could not be saved.");
    done(r.data);
    router.refresh();
  }

  const create = () =>
    wrong
      ? setError(wrong)
      : send(
          "/api/trips/plan",
          {
            vehicleId, driverId, assistantId, secondAssistantId: secondId || undefined,
            plannedDepartureAt: new Date(`${leaves}:00+02:00`).toISOString(),
            orderIds: orders.map((o) => o.orderId),
            plannedDieselLitres: cash.litres ?? undefined,
            truckIsHired: hired ?? undefined,
            vehicleHire: canRecordCash && hired ? { amount: hireAmount, hiredFrom: vehicle?.hiredFrom || `Owner of ${vehicle?.label ?? "the truck"}` } : undefined,
            advances: canRecordCash && lines.length > 0 ? lines.map((l) => ({ currency: "USD", amount: l.amount, purpose: l.purpose, receivedById: l.receivedById || driverId, standardRateId: l.standardRateId, standardQuantity: l.standardQuantity })) : undefined,
          },
          (d) => {
            toast.success(`Trip ${String(d.reference)} created with ${orders.length} order${orders.length === 1 ? "" : "s"}`);
            router.push(`/trips/${String(d.tripId)}`);
          },
        );

  const select = (label: string, v: string, set: (v: string) => void, options: { id: string; label: string }[], none: string) => (
    <label className="grid gap-0.5 text-[11px] text-[#5E6B63]">{label}
      <select value={v} onChange={(e) => set(e.target.value)} className={`${FIELD} h-7 w-32`}><option value="">{none}</option>{options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select>
    </label>
  );

  return (
    <section aria-label={`${run.routeNames.join(", ") || "No route"} ${run.date}`} className="overflow-hidden rounded-xl border border-[#D9E2D3] bg-white">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-1 bg-[#173D2E] px-4 py-2 text-white">
        <h3 className="flex items-center gap-2 text-sm font-bold"><Truck size={15} aria-hidden />{run.routeNames.length > 0 ? run.routeNames.join(" + ") : "Route not known"}</h3>
        <span className="text-xs text-[#CFE9D9]">{DAY.format(new Date(`${run.date}T00:00:00Z`))} · {orders.length} order{orders.length === 1 ? "" : "s"}{value !== null ? ` · ${usd(value)}` : ""}</span>
        {run.late > 0 ? <span className="flex items-center gap-1 rounded-full bg-amber-200 px-2 text-[11px] font-semibold text-amber-950"><AlertTriangle size={11} aria-hidden />{run.late} past the date</span> : null}
      </header>
      <div className="grid lg:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="min-w-0">
          <table className="w-full text-left text-xs">
            <tbody className="divide-y divide-[#F0F2EE]">
              {run.orders.map((o) => (
                <tr key={o.orderId} className={left.has(o.orderId) ? "text-gray-500" : undefined}>
                  <td className="w-8 pl-4"><input type="checkbox" aria-label={`Put ${o.reference} on this trip`} checked={!left.has(o.orderId)} onChange={() => setLeft((s) => { const n = new Set(s); if (!n.delete(o.orderId)) n.add(o.orderId); return n; })} /></td>
                  <td className="py-1"><Link href={`/orders/${o.orderId}`} className="font-semibold text-[#173D2E] hover:underline">{o.customerName}</Link> <span className="text-[#5E6B63]">{o.locationLabel ?? "no address"}</span></td>
                  <td className="whitespace-nowrap px-2 font-mono">{o.invoiceNumbers.join(", ")}</td>
                  <td className="whitespace-nowrap px-3 text-right tabular-nums">{o.value === null ? "Not priced" : `${o.currency} ${Number(o.value).toLocaleString("en-US", { minimumFractionDigits: 2 })}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex flex-wrap items-end gap-3 border-t border-[#E8EBE6] px-4 py-3">
            {select("Truck", vehicleId, (v) => { setVehicleId(v); setHire(null); }, tools.vehicles, "Choose")}
            <fieldset className="grid gap-0.5">
              <legend className="text-[11px] text-[#5E6B63]">Whose truck</legend>
              <div className="flex h-7 overflow-hidden rounded border border-[#C9D5C3] text-xs">
                {([[false, "Ours"], [true, "Hired"]] as const).map(([v, text]) => (
                  <label key={text} className={`flex cursor-pointer items-center px-3 font-semibold has-focus-visible:ring-2 has-focus-visible:ring-inset has-focus-visible:ring-[#1F7A4D] ${hired === v ? (v ? "bg-amber-200 text-amber-950" : "bg-[#173D2E] text-white") : "text-[#3D4A42] hover:bg-[#F1F5F1]"}`}>
                    <input type="radio" name={`owner-${run.key}`} className="sr-only" disabled={!vehicleId} checked={hired === v} onChange={() => setOwner({ vehicleId, hired: v })} />{text}
                  </label>
                ))}
              </div>
            </fieldset>
            {select("Driver", driverId, setDriverId, tools.drivers, "Choose")}
            {select("Assistant", assistantId, setAssistantId, tools.assistants, "Choose")}
            {select("Second assistant", secondId, setSecondId, tools.assistants.filter((a) => a.id !== assistantId), "None")}
            <label className="grid gap-0.5 text-[11px] text-[#5E6B63]">Leaves<input type="datetime-local" value={leaves} onChange={(e) => setLeaves(e.target.value)} className={`${FIELD} h-7`} /></label>
          </div>
          {run.crew ? <p className="px-4 pb-2 text-[11px] text-[#5E6B63]">Truck and crew as on {run.crew.from}, the last trip on this route. Change them if today is different.</p> : null}
        </div>
        <div className="flex flex-col border-t border-[#E8EBE6] bg-[#F7FAF4] p-3 lg:border-l lg:border-t-0">
          {canRecordCash ? (
            <dl className="space-y-0.5 text-xs">
              {hired ? <Row label="Hire" value={hireAmount} onChange={setHire} strong /> : null}
              {cash.lines.map((l) => <Row key={l.key} label={l.label} value={amount(l.key, l.amount)} onChange={(v) => setTyped((t) => ({ ...t, [l.key]: v }))} />)}
              <div className="flex justify-between border-t border-[#D9E2D3] pt-1 text-sm font-bold text-[#17251E]"><dt>Trip cost</dt><dd className="tabular-nums">{usd(total)}</dd></div>
            </dl>
          ) : <p className="text-xs text-[#5E6B63]">A manager records the hire and the cash on the trip page.</p>}
          {canRecordCash && cash.missing.length > 0 ? <p className="mt-2 text-[11px] text-amber-900">Not in this cost: {cash.missing.join(" ")} <Link href="/routes-costs" className="font-semibold underline">Set them</Link></p> : null}
          <div className="mt-auto space-y-2 pt-3">
            {error ? <p role="alert" className="text-xs font-semibold text-red-800">{error}</p> : null}
            <button type="button" disabled={busy} onClick={() => void create()} className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#173D2E] px-4 py-2 text-sm font-bold text-white hover:brightness-110 disabled:opacity-60">{busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Truck size={15} aria-hidden />}Create trip{canRecordCash && lines.length > 0 ? " and give the cash" : ""}</button>
            {run.openTrips.map((t) => (
              <button key={t.id} type="button" disabled={busy || orders.length === 0} onClick={() => void send(`/api/trips/${t.id}/add-orders`, { orderIds: orders.map((o) => o.orderId) }, () => toast.success(`Added to trip ${t.reference}`))} className="w-full rounded-lg border border-[#173D2E] bg-white px-3 py-1.5 text-xs font-semibold text-[#173D2E] hover:bg-[#F1F5F1] disabled:opacity-60">Add to {t.reference} ({t.vehicle}) instead</button>
            ))}
            <Link href={`/trips/plan?orders=${orders.map((o) => o.orderId).join(",")}`} className="block text-center text-[11px] font-semibold text-[#28583F] hover:underline">Nights away, drops or other cash: full form</Link>
          </div>
        </div>
      </div>
    </section>
  );
}

function Row({ label, value, onChange, strong }: { label: string; value: string; onChange: (v: string) => void; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <dt className={strong ? "font-bold text-amber-950" : "text-[#3D4A42]"}>{label}</dt>
      <dd><input aria-label={`${label}, USD`} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} className={`${FIELD} h-6 w-20 text-right tabular-nums`} /></dd>
    </div>
  );
}
