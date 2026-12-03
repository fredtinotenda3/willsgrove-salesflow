export type MapMarker = { id: string; lat: number; lng: number; label: string; color: string; radius?: number; tooltip?: string };
export type MapLine = { points: [number, number][]; color: string; dashed?: boolean; weight?: number; tooltip?: string };
export type MapViewProps = {
  markers: MapMarker[];
  lines?: MapLine[];
  height?: number;
  ariaLabel: string;
  center?: [number, number];
  onMapClick?: (lat: number, lng: number) => void;
};
