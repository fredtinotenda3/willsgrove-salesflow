"use client";

import { MapView, type MapLine, type MapMarker } from "@/components/maps/map-view";

export const RUN_COLORS = ["#1F77B4", "#D62728", "#2CA02C", "#9467BD", "#FF7F0E", "#17BECF", "#8C564B", "#E377C2", "#7F7F7F", "#BCBD22"];

type Run = { run: number; km: number; drops: { id: string; label: string; point: { lat: number; lng: number }; detail?: string }[] };

/** Milestone 18 -- suggested runs on the map: one colour per run, numbered drops, straight lines between stops (not the road path). */
export function PlannerMap({ depot, runs }: { depot: { name: string; lat: number; lng: number }; runs: Run[] }) {
  const markers: MapMarker[] = [{ id: "depot", lat: depot.lat, lng: depot.lng, label: `Depot: ${depot.name}`, color: "#17251E", radius: 10 }];
  const lines: MapLine[] = [];
  for (const r of runs) {
    const color = RUN_COLORS[(r.run - 1) % RUN_COLORS.length];
    r.drops.forEach((d, i) => markers.push({ id: d.id, lat: d.point.lat, lng: d.point.lng, label: `Run ${r.run}, stop ${i + 1}: ${d.label}`, color, tooltip: d.detail }));
    lines.push({ points: [[depot.lat, depot.lng], ...r.drops.map((d) => [d.point.lat, d.point.lng] as [number, number]), [depot.lat, depot.lng]], color, weight: 3, tooltip: `Run ${r.run}: ${r.drops.length} drop(s), about ${r.km} km (estimated)` });
  }
  return (
    <div className="space-y-2">
      <MapView ariaLabel="Suggested delivery runs" markers={markers} lines={lines} height={460} />
      <ul className="flex flex-wrap gap-3 text-[11px] text-gray-600" aria-label="Legend">
        <li className="flex items-center gap-1.5"><span className="inline-block h-3 w-3 rounded-full bg-[#17251E]" aria-hidden /> Depot</li>
        {runs.map((r) => (
          <li key={r.run} className="flex items-center gap-1.5"><span className="inline-block h-3 w-3 rounded-full" style={{ background: RUN_COLORS[(r.run - 1) % RUN_COLORS.length] }} aria-hidden /> Run {r.run} ({r.drops.length} drops, {r.km} km)</li>
        ))}
      </ul>
    </div>
  );
}
