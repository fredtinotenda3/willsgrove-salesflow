"use client";

import "leaflet/dist/leaflet.css";
import { useEffect } from "react";
import { CircleMarker, MapContainer, Polyline, TileLayer, Tooltip, useMap, useMapEvents } from "react-leaflet";
import type { LatLngBoundsExpression } from "leaflet";
import { DEFAULT_TILE_ATTRIBUTION, DEFAULT_TILE_URL } from "@/lib/maps/provider-select";
import type { MapViewProps } from "./map-types";

/**
 * Milestone 17B -- the one Leaflet surface. CircleMarkers and Polylines only
 * (no marker image assets, so no extra CSP or bundler handling). Tiles come
 * from NEXT_PUBLIC_MAP_TILE_URL (default: OpenStreetMap, with attribution);
 * the CSP img-src allows exactly that host (next.config.ts).
 */

function FitBounds({ bounds }: { bounds: LatLngBoundsExpression | null }) {
  const map = useMap();
  useEffect(() => {
    if (bounds) map.fitBounds(bounds, { padding: [24, 24], maxZoom: 14 });
  }, [map, bounds]);
  return null;
}

function ClickHandler({ onClick }: { onClick: (lat: number, lng: number) => void }) {
  useMapEvents({ click: (e) => onClick(Math.round(e.latlng.lat * 1e6) / 1e6, Math.round(e.latlng.lng * 1e6) / 1e6) });
  return null;
}

export default function LeafletMap({ markers, lines = [], height = 360, onMapClick, ariaLabel, center }: MapViewProps) {
  const pts: [number, number][] = [...markers.map((m) => [m.lat, m.lng] as [number, number]), ...lines.flatMap((l) => l.points)];
  const bounds: LatLngBoundsExpression | null = pts.length >= 2 ? pts : null;
  const start: [number, number] = pts[0] ?? center ?? [-17.8292, 31.0522];
  const tileUrl = process.env.NEXT_PUBLIC_MAP_TILE_URL || DEFAULT_TILE_URL;
  const attribution = process.env.NEXT_PUBLIC_MAP_TILE_ATTRIBUTION || DEFAULT_TILE_ATTRIBUTION;
  return (
    <div role="region" aria-label={ariaLabel} className="overflow-hidden rounded-lg border border-[#E8EBE6]" style={{ height }}>
      <MapContainer center={start} zoom={pts.length === 1 ? 12 : 7} scrollWheelZoom={false} style={{ height: "100%", width: "100%" }}>
        <TileLayer url={tileUrl} attribution={attribution} />
        <FitBounds bounds={bounds} />
        {onMapClick ? <ClickHandler onClick={onMapClick} /> : null}
        {lines.map((l, i) => (
          <Polyline key={`l${i}`} positions={l.points} pathOptions={{ color: l.color, weight: l.weight ?? 4, opacity: 0.85, dashArray: l.dashed ? "6 6" : undefined }}>
            {l.tooltip ? <Tooltip sticky>{l.tooltip}</Tooltip> : null}
          </Polyline>
        ))}
        {markers.map((m) => (
          <CircleMarker key={m.id} center={[m.lat, m.lng]} radius={m.radius ?? 8} pathOptions={{ color: "#17251E", weight: 1, fillColor: m.color, fillOpacity: 0.9 }}>
            <Tooltip direction="top" offset={[0, -6]}>
              <span className="text-xs">
                <strong>{m.label}</strong>
                {m.tooltip ? <><br />{m.tooltip}</> : null}
              </span>
            </Tooltip>
          </CircleMarker>
        ))}
      </MapContainer>
    </div>
  );
}
