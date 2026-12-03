"use client";

import { MapView, type MapMarker } from "@/components/maps/map-view";

export type DensityPoint = { id: string; lat: number; lng: number; label: string; deliveries: number; sales: number; deliveryAdjusted: number; marginPercent: number | null };

/** Delivery density and route profitability: circle size = deliveries, colour = delivery-adjusted margin. */
export function DensityMap({ points, depots }: { points: DensityPoint[]; depots: { id: string; name: string; lat: number; lng: number }[] }) {
  if (points.length === 0) return <div className="flex h-40 items-center justify-center rounded-lg border border-dashed border-gray-200 text-xs text-gray-500">No delivered order in the period has a pinned delivery location.</div>;
  const max = Math.max(...points.map((p) => p.deliveries), 1);
  const color = (m: number | null) => (m === null ? "#9CA3AF" : m < 0 ? "#DC2626" : "#16A34A");
  const markers: MapMarker[] = [
    ...depots.map((d) => ({ id: `d${d.id}`, lat: d.lat, lng: d.lng, label: `Depot: ${d.name}`, color: "#17251E", radius: 6 })),
    ...points.map((p) => ({
      id: p.id,
      lat: p.lat,
      lng: p.lng,
      label: p.label,
      color: color(p.marginPercent),
      radius: 5 + Math.round((p.deliveries / max) * 12),
      tooltip: `${p.deliveries} order(s) · sales USD ${p.sales.toFixed(2)} · delivery-adjusted USD ${p.deliveryAdjusted.toFixed(2)}${p.marginPercent === null ? "" : ` (${p.marginPercent}%)`}`,
    })),
  ];
  return (
    <div className="space-y-2">
      <MapView ariaLabel="Delivered orders by location, coloured by delivery-adjusted margin" markers={markers} height={380} />
      <p className="text-[11px] text-gray-500">
        Circle size = orders delivered there. Colour = delivery-adjusted margin (sales minus delivery cost, as % of sales): <span className="font-semibold text-red-600">red</span> = delivery cost exceeded sales there, <span className="font-semibold text-green-700">green</span> = covered, grey = no cost allocated. Hover for the exact margin. Confirmed and geocoded pins are shown.
      </p>
    </div>
  );
}
