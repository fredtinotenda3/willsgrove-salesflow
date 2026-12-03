"use client";

import dynamic from "next/dynamic";
import type { MapViewProps } from "./map-types";

export type { MapMarker, MapLine, MapViewProps } from "./map-types";

/** Leaflet touches `window`, so it is loaded only in the browser. */
const LeafletMap = dynamic(() => import("./leaflet-map"), {
  ssr: false,
  loading: () => <div className="flex h-[360px] items-center justify-center rounded-lg border border-dashed border-[#E8EBE6] text-sm text-[#718078]">Loading map...</div>,
});

export function MapView(props: MapViewProps) {
  return <LeafletMap {...props} />;
}
