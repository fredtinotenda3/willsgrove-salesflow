"use client";

import { useState } from "react";
import { Loader2, Navigation, Shuffle, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormSelect } from "@/app/components/form-select";
import { PaginationButtons } from "@/app/components/pagination";
import { MapView, type MapLine, type MapMarker } from "@/components/maps/map-view";
import { useJsonAction } from "@/app/components/use-json-action";

/**
 * Milestone 17B -- the trip on a map: corridor and depot, the stored route
 * of the current stop order (cost per leg = the trip's USD cost shared by
 * leg distance), a stop-order suggestion and consolidation candidates.
 * Suggestions are only applied by a person; nothing here claims a saving
 * that was not computed, and every distance carries its basis.
 */

export type RoutePanelData = {
  tripId: string;
  status: string;
  corridorId: string | null;
  depot: { id: string; name: string; point: { lat: number; lng: number } } | null;
  stops: { stopId: string; sequence: number; label: string; point: { lat: number; lng: number } | null; pinBasis: string | null; legDistanceKm: number | null; legDurationMin: number | null; legBasis: string | null }[];
  unpinned: { stopId: string; label: string; reason: string }[];
  routed: { distanceKm: number | null; durationMin: number | null; basis: string | null; provider: string | null; at: string; stale: boolean } | null;
  actualKm: number | null;
  geometry: [number, number][] | null;
  usdCost: { total: string; bases: string[]; provisional: boolean } | null;
  hasStandardRunningLine: boolean;
};

type Suggestion = { basis: string; roadFactorPercent: number; currentKm: number; suggestedKm: number; differenceKm: number; current: { stopId: string; label: string }[]; suggested: { stopId: string; label: string }[]; sameOrder: boolean };
type Candidate = { orderId: string; orderReference: string; customerName: string; locationLabel: string; addedKm: number; insertAfter: string };

const BASIS_TEXT: Record<string, string> = { ROUTED: "routed (road distance from the routing engine)", ESTIMATED: "estimated (straight line x road factor)", ACTUAL: "actual (odometer)" };

export function TripRoutePanel({ data, corridors, depots }: { data: RoutePanelData; corridors: { id: string; name: string }[]; depots: { id: string; name: string }[] }) {
  const { busy, error, run } = useJsonAction();
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [candidates, setCandidates] = useState<{ list: Candidate[]; withoutPin: number } | null>(null);
  const [candPage, setCandPage] = useState(1);
  const [costBasis, setCostBasis] = useState<string>(data.actualKm !== null ? "ACTUAL" : data.routed?.basis ?? "ESTIMATED");
  const planned = data.status === "PLANNED";

  const markers: MapMarker[] = [
    ...(data.depot ? [{ id: "depot", lat: data.depot.point.lat, lng: data.depot.point.lng, label: `Depot: ${data.depot.name}`, color: "#17251E", radius: 9 }] : []),
    ...data.stops.filter((s) => s.point).map((s, i) => ({ id: s.stopId, lat: s.point!.lat, lng: s.point!.lng, label: `${i + 1}. ${s.label}`, color: s.pinBasis === "ACTUAL_PIN" ? "#1F7A4D" : "#D97706", tooltip: s.legDistanceKm !== null ? `Leg ${s.legDistanceKm} km (${(s.legBasis ?? "").toLowerCase()})` : undefined })),
  ];
  const straight: [number, number][] = data.depot ? [[data.depot.point.lat, data.depot.point.lng], ...data.stops.filter((s) => s.point).map((s) => [s.point!.lat, s.point!.lng] as [number, number]), [data.depot.point.lat, data.depot.point.lng]] : [];
  const lines: MapLine[] = data.geometry && data.routed?.basis === "ROUTED" && !data.routed.stale ? [{ points: data.geometry, color: "#28583F", tooltip: "Routed road path" }] : straight.length > 2 ? [{ points: straight, color: "#718078", dashed: true, weight: 3, tooltip: "Stop order (straight lines, not the road path)" }] : [];

  const routedTotal = data.routed?.distanceKm ?? null;
  const stopLegSum = data.stops.reduce((s, x) => s + (x.legDistanceKm ?? 0), 0);
  const returnLeg = routedTotal !== null && data.stops.every((s) => s.legDistanceKm !== null) ? Math.round((routedTotal - stopLegSum) * 100) / 100 : null;
  const costPerKm = data.usdCost && routedTotal && routedTotal > 0 ? Number(data.usdCost.total) / routedTotal : null;
  const share = (km: number | null) => (km === null || costPerKm === null ? null : (km * costPerKm).toFixed(2));

  return (
    <div className="space-y-4 p-6">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-[11px] text-gray-500">
          Corridor
          <FormSelect aria-label="Corridor" value={data.corridorId ?? ""} onValueChange={(v) => run(`/api/trips/${data.tripId}/corridor`, "POST", { corridorId: v || null }, "Corridor saved")} options={[{ value: "", label: "No corridor" }, ...corridors.map((c) => ({ value: c.id, label: c.name }))]} className="mt-1 h-8 w-56 text-xs" />
        </label>
        <label className="text-[11px] text-gray-500">
          Depot
          <FormSelect aria-label="Depot" value={data.depot?.id ?? ""} onValueChange={(v) => v && run(`/api/trips/${data.tripId}/corridor`, "POST", { corridorId: data.corridorId, depotId: v }, "Depot saved")} options={[{ value: "", label: data.depot ? data.depot.name : "No depot" }, ...depots.filter((d) => d.id !== data.depot?.id).map((d) => ({ value: d.id, label: d.name }))]} className="mt-1 h-8 w-48 text-xs" />
        </label>
        <Button size="sm" type="button" disabled={busy || data.status === "CANCELLED"} onClick={() => run(`/api/trips/${data.tripId}/route`, "POST", {}, "Route computed")}>{busy ? <Loader2 size={12} className="animate-spin" /> : <Navigation size={12} />}{data.routed ? "Recompute route" : "Compute route"}</Button>
        {planned && data.stops.length > 1 ? (
          <Button size="sm" variant="outline" type="button" disabled={busy} onClick={async () => { const r = await run(`/api/trips/${data.tripId}/route-suggestion`, "POST", {}, null, { refresh: false }); if (r.ok) setSuggestion(r.data as unknown as Suggestion); }}><Shuffle size={12} />Suggest stop order</Button>
        ) : null}
        {planned ? (
          <Button size="sm" variant="outline" type="button" disabled={busy} onClick={async () => { const r = await run(`/api/trips/${data.tripId}/consolidation`, "POST", {}, null, { refresh: false }); if (r.ok) { setCandidates({ list: r.data.candidates as Candidate[], withoutPin: r.data.withoutPin as number }); setCandPage(1); } }}><Truck size={12} />Orders that could join</Button>
        ) : null}
      </div>
      {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : null}
      {data.unpinned.length > 0 ? (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {data.unpinned.length} stop(s) cannot be routed yet: {data.unpinned.map((u) => `${u.label} (${u.reason.toLowerCase()})`).join("; ")}. <a href="/routes-costs?tab=locations&filter=unpinned" className="font-semibold underline">Pin locations</a>
        </p>
      ) : null}
      {!data.depot ? <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">No depot. <a href="/routes-costs?tab=network" className="font-semibold underline">Add one</a> to route trips.</p> : null}

      {markers.length > 0 ? <MapView ariaLabel={`Route map for this trip`} markers={markers} lines={lines} height={340} /> : <p className="text-xs text-gray-500">Nothing to show on the map yet: no depot and no pinned stops.</p>}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="rounded-lg border border-gray-100 p-3 text-xs">
          <p className="text-[11px] uppercase tracking-wider text-gray-400">Distance</p>
          <p className="mt-1"><span className="font-semibold">Actual (odometer):</span> {data.actualKm !== null ? `${data.actualKm} km` : "not recorded yet"}</p>
          <p><span className="font-semibold">Route of current order:</span> {routedTotal !== null ? `${routedTotal} km, ${BASIS_TEXT[data.routed?.basis ?? ""] ?? data.routed?.basis}` : "not computed"}{data.routed?.durationMin ? ` · ${Math.round(data.routed.durationMin)} min driving` : ""}</p>
          {data.routed?.stale ? <p className="text-amber-700">Stops changed since the route was computed: recompute it.</p> : null}
          {data.actualKm !== null && routedTotal !== null ? <p className="text-gray-500">Actual minus route: {(data.actualKm - routedTotal).toFixed(1)} km (detours, refuelling, wrong turns, or an estimated route).</p> : null}
        </div>
        <div className="rounded-lg border border-gray-100 p-3 text-xs lg:col-span-2">
          <p className="text-[11px] uppercase tracking-wider text-gray-400">Legs, and the trip&apos;s USD cost shared by distance</p>
          {data.usdCost ? <p className="text-gray-500">Trip cost USD {data.usdCost.total} ({data.usdCost.bases.join(" + ").toLowerCase()}{data.usdCost.provisional ? ", provisional" : ""}). A leg&apos;s share = cost x leg km / route km.</p> : <p className="text-gray-500">No USD cost on this trip yet, so no cost per leg.</p>}
          <table className="mt-2 w-full text-left">
            <thead className="text-[10px] uppercase tracking-wider text-gray-400"><tr><th className="py-1">#</th><th>To</th><th>Km</th><th>Basis</th><th>Cost share (USD)</th></tr></thead>
            <tbody className="divide-y divide-gray-50">
              {data.stops.map((s, i) => (
                <tr key={s.stopId}><td className="py-1">{i + 1}</td><td>{s.label}</td><td className="tabular-nums">{s.legDistanceKm ?? "—"}</td><td>{s.legBasis ? s.legBasis.toLowerCase() : "—"}</td><td className="tabular-nums">{share(s.legDistanceKm) ?? "—"}</td></tr>
              ))}
              {returnLeg !== null ? <tr><td className="py-1">↩</td><td>Back to {data.depot?.name}</td><td className="tabular-nums">{returnLeg}</td><td>{(data.routed?.basis ?? "").toLowerCase()}</td><td className="tabular-nums">{share(returnLeg) ?? "—"}</td></tr> : null}
            </tbody>
          </table>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-2 rounded-lg border border-gray-100 p-3 text-xs">
        <label className="text-[11px] text-gray-500">
          Standard running cost on
          <FormSelect aria-label="Distance to use" value={costBasis} onValueChange={setCostBasis} options={[{ value: "ACTUAL", label: "Actual km (odometer)" }, { value: "ROUTED", label: "Routed km" }, { value: "ESTIMATED", label: "Estimated km" }]} className="mt-1 h-8 w-48 text-xs" />
        </label>
        <Button size="sm" variant="outline" type="button" disabled={busy || data.hasStandardRunningLine || data.status === "CANCELLED"} onClick={() => run(`/api/trips/${data.tripId}/standard-cost`, "POST", { distanceBasis: costBasis }, "Standard running cost added")}>Add standard running cost</Button>
        <p className="text-gray-500">{data.hasStandardRunningLine ? "Already added (void it under Other costs to replace it)." : "km x the vehicle's running cost per km. Recorded as STANDARD, never as actual spend."}</p>
      </div>

      {suggestion ? (
        <div className="rounded-lg border border-[#DCE8E0] bg-[#F4F8F5] p-3 text-xs">
          <p className="font-semibold text-[#17251E]">Stop-order suggestion (estimated distances, road factor {suggestion.roadFactorPercent}%)</p>
          {suggestion.sameOrder ? (
            <p className="mt-1 text-gray-600">The current order is already the shortest order found: {suggestion.currentKm} km estimated.</p>
          ) : (
            <>
              <p className="mt-1 text-gray-600">Current order {suggestion.currentKm} km · suggested order {suggestion.suggestedKm} km · difference {suggestion.differenceKm} km on the estimated basis. Road conditions, delivery windows and customer opening times are not known to this calculation.</p>
              <ol className="mt-2 list-decimal pl-5">{suggestion.suggested.map((s) => <li key={s.stopId}>{s.label}</li>)}</ol>
              <Button size="sm" className="mt-2" type="button" disabled={busy} onClick={async () => { if ((await run(`/api/trips/${data.tripId}/stop-order`, "POST", { stopIds: suggestion.suggested.map((s) => s.stopId), reason: "Applied the suggested stop order" }, "Stop order applied")).ok) setSuggestion(null); }}>Apply this order</Button>
            </>
          )}
        </div>
      ) : null}

      {candidates ? (
        <div className="rounded-lg border border-gray-100 text-xs">
          <p className="px-3 pt-3 font-semibold text-[#17251E]">Invoiced orders not yet dispatched, by extra estimated km if added to this trip</p>
          <p className="px-3 text-gray-500">A suggestion list, smallest detour first. {candidates.withoutPin > 0 ? `${candidates.withoutPin} other ready order(s) have no confirmed pin and are not ranked.` : ""}</p>
          {candidates.list.length === 0 ? <p className="p-3 text-gray-500">No pinned order is waiting to be dispatched.</p> : (
            <>
              <table className="mt-2 w-full text-left">
                <thead className="text-[10px] uppercase tracking-wider text-gray-400"><tr><th className="px-3 py-1">Order</th><th>Customer · location</th><th>Extra km (est.)</th><th>Best inserted after</th></tr></thead>
                <tbody className="divide-y divide-gray-50">
                  {candidates.list.slice((candPage - 1) * 10, candPage * 10).map((c) => (
                    <tr key={c.orderId}><td className="px-3 py-1"><a href={`/orders/${c.orderId}`} className="font-semibold text-[#173D2E] hover:underline">{c.orderReference}</a></td><td>{c.customerName} · {c.locationLabel}</td><td className="tabular-nums">{c.addedKm}</td><td>{c.insertAfter}</td></tr>
                  ))}
                </tbody>
              </table>
              <PaginationButtons info={{ page: candPage, pageSize: 10, totalItems: candidates.list.length, totalPages: Math.max(1, Math.ceil(candidates.list.length / 10)) }} onPage={setCandPage} noun="orders" />
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
