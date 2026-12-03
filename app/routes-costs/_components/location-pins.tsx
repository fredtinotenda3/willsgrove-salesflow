"use client";

import { useState } from "react";
import { Loader2, MapPin, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MapView, type MapMarker } from "@/components/maps/map-view";
import { useJsonAction } from "@/app/components/use-json-action";

/**
 * Milestone 17B -- pin customer locations. A pin placed or confirmed by a
 * person on the map is ACTUAL_PIN; an address-search hit saved without
 * confirming is GEOCODED (shown amber, not used for routing).
 */

export type PinRow = { id: string; customerName: string; label: string; address: string; latitude: number | null; longitude: number | null; geoBasis: "ACTUAL_PIN" | "GEOCODED" | null; geoConfidence: number | null; pinnedBy: string | null; pinnedAt: string | null; orderCount: number };
type Candidate = { label: string; lat: number; lng: number; confidence: number | null; provider: string };

const COLORS = { ACTUAL_PIN: "#1F7A4D", GEOCODED: "#D97706", CANDIDATE: "#2563EB", DEPOT: "#17251E" } as const;

export function LocationPins({ rows, depots, liveSearch }: { rows: PinRow[]; depots: { id: string; name: string; latitude: number; longitude: number }[]; liveSearch: boolean }) {
  const [editing, setEditing] = useState<PinRow | null>(null);
  const [point, setPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Candidate[]>([]);
  const [latText, setLatText] = useState("");
  const [lngText, setLngText] = useState("");
  const [clearReason, setClearReason] = useState("");
  const { busy, error, run, setError } = useJsonAction();

  const markers: MapMarker[] = [
    ...depots.map((d) => ({ id: `d-${d.id}`, lat: d.latitude, lng: d.longitude, label: `Depot: ${d.name}`, color: COLORS.DEPOT, radius: 7 })),
    ...rows.filter((r) => r.latitude !== null && r.longitude !== null && r.id !== editing?.id).map((r) => ({ id: r.id, lat: r.latitude!, lng: r.longitude!, label: `${r.customerName} -- ${r.label}`, color: r.geoBasis === "ACTUAL_PIN" ? COLORS.ACTUAL_PIN : COLORS.GEOCODED, tooltip: r.geoBasis === "ACTUAL_PIN" ? "Confirmed pin" : "Geocoded guess, not confirmed" })),
    ...(point && editing ? [{ id: "editing", lat: point.lat, lng: point.lng, label: `${editing.customerName} -- ${editing.label}`, color: candidate ? COLORS.CANDIDATE : COLORS.ACTUAL_PIN, radius: 10, tooltip: "New position (not saved)" }] : []),
  ];

  function start(row: PinRow) {
    setEditing(row);
    setPoint(row.latitude !== null && row.longitude !== null ? { lat: row.latitude, lng: row.longitude } : null);
    setCandidate(null);
    setResults([]);
    setQuery([row.address, row.label].filter(Boolean).join(", "));
    setLatText(row.latitude?.toString() ?? "");
    setLngText(row.longitude?.toString() ?? "");
    setClearReason("");
    setError(null);
  }

  async function search() {
    const r = await run("/api/routing/geocode", "POST", { text: query }, null, { refresh: false });
    if (r.ok) setResults((r.data.candidates as Candidate[]) ?? []);
  }

  async function save(basis: "ACTUAL_PIN" | "GEOCODED") {
    if (!editing || !point) return;
    const body = basis === "GEOCODED" && candidate ? { action: "pin", latitude: point.lat, longitude: point.lng, basis, confidence: candidate.confidence ?? undefined, provider: candidate.provider } : { action: "pin", latitude: point.lat, longitude: point.lng, basis };
    if ((await run(`/api/routing/locations/${editing.id}/pin`, "POST", body, basis === "ACTUAL_PIN" ? "Pin confirmed" : "Saved as unconfirmed")).ok) setEditing(null);
  }

  return (
    <div className="grid gap-4 p-4 lg:grid-cols-[1fr_420px]">
      <div className="space-y-2">
        <MapView
          ariaLabel="Customer delivery locations"
          markers={markers}
          height={420}
          onMapClick={editing ? (lat, lng) => { setPoint({ lat, lng }); setCandidate(null); setLatText(String(lat)); setLngText(String(lng)); } : undefined}
        />
        <p className="text-[11px] text-gray-500">
          <span className="font-semibold text-[#1F7A4D]">Green</span> confirmed pin (used for routes) · <span className="font-semibold text-amber-700">Amber</span> geocoded guess (not used for routes until confirmed) · <span className="font-semibold">Dark</span> depot.
          {editing ? " Click the map to place the pin." : ""}
        </p>
      </div>

      <div className="space-y-3">
        {editing ? (
          <div className="space-y-3 rounded-lg border border-[#E8EBE6] bg-white p-4">
            <div>
              <p className="text-sm font-semibold text-[#17251E]">{editing.customerName}</p>
              <p className="text-xs text-gray-500">{editing.label}{editing.address ? ` · ${editing.address}` : ""}</p>
            </div>
            {liveSearch ? (
              <div className="space-y-2">
                <div className="flex gap-2">
                  <Input aria-label="Address search" value={query} onChange={(e) => setQuery(e.target.value)} className="h-8" />
                  <Button size="sm" variant="outline" type="button" onClick={search} disabled={busy || query.trim().length < 3}><Search size={12} />Find</Button>
                </div>
                {results.length > 0 ? (
                  <ul className="space-y-1 text-xs">
                    {results.map((c, i) => (
                      <li key={i}>
                        <button type="button" className="text-left text-[#173D2E] hover:underline" onClick={() => { setCandidate(c); setPoint({ lat: c.lat, lng: c.lng }); setLatText(String(c.lat)); setLngText(String(c.lng)); }}>
                          {c.label}{c.confidence !== null ? ` (confidence ${Math.round(c.confidence * 100)}%)` : ""}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : (
              <p className="text-[11px] text-gray-500">Address search is off (no live routing provider). Click the map or type the coordinates.</p>
            )}
            <div className="flex gap-2">
              <label className="space-y-1"><span className="text-[11px] text-gray-500">Latitude</span><Input aria-label="Latitude" value={latText} onChange={(e) => setLatText(e.target.value)} className="h-8 w-32" /></label>
              <label className="space-y-1"><span className="text-[11px] text-gray-500">Longitude</span><Input aria-label="Longitude" value={lngText} onChange={(e) => setLngText(e.target.value)} className="h-8 w-32" /></label>
              <Button size="sm" variant="ghost" type="button" className="self-end" onClick={() => { const lat = Number(latText); const lng = Number(lngText); if (Number.isFinite(lat) && Number.isFinite(lng)) { setPoint({ lat, lng }); setCandidate(null); } }}>Show</Button>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" type="button" disabled={busy || !point} onClick={() => save("ACTUAL_PIN")}>{busy ? <Loader2 size={12} className="animate-spin" /> : <MapPin size={12} />}Confirm pin here</Button>
              {candidate ? <Button size="sm" variant="outline" type="button" disabled={busy} onClick={() => save("GEOCODED")}>Save as unconfirmed guess</Button> : null}
              <Button size="sm" variant="ghost" type="button" onClick={() => setEditing(null)}>Cancel</Button>
            </div>
            {editing.latitude !== null ? (
              <div className="flex gap-2 border-t border-gray-100 pt-3">
                <Input aria-label="Reason for removing the pin" placeholder="Reason to remove the pin" value={clearReason} onChange={(e) => setClearReason(e.target.value)} className="h-8" />
                <Button size="sm" variant="outline" type="button" disabled={busy || clearReason.trim().length < 3} onClick={async () => { if ((await run(`/api/routing/locations/${editing.id}/pin`, "POST", { action: "clear", reason: clearReason }, "Pin removed")).ok) setEditing(null); }}>Remove pin</Button>
              </div>
            ) : null}
            {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : null}
          </div>
        ) : (
          <p className="rounded-lg border border-dashed border-gray-200 p-4 text-xs text-gray-500">Choose &quot;Set pin&quot; on a location below to place or confirm it.</p>
        )}
        <ul className="divide-y divide-gray-100 rounded-lg border border-[#E8EBE6] bg-white">
          {rows.length === 0 ? <li className="p-4 text-xs text-gray-500">No locations match.</li> : null}
          {rows.map((r) => (
            <li key={r.id} className="flex items-start justify-between gap-2 p-3">
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-[#17251E]">{r.customerName} -- {r.label}</p>
                <p className="truncate text-[11px] text-gray-500">{r.address || "No address recorded"} · {r.orderCount} order(s)</p>
                <p className="text-[11px]">
                  {r.geoBasis === "ACTUAL_PIN" ? <span className="text-[#1F7A4D]">Confirmed pin{r.pinnedBy ? ` by ${r.pinnedBy}` : ""}</span> : r.geoBasis === "GEOCODED" ? <span className="text-amber-700">Geocoded guess{r.geoConfidence !== null ? ` (${Math.round(r.geoConfidence * 100)}%)` : ""} -- confirm it</span> : <span className="text-gray-400">Not pinned</span>}
                </p>
              </div>
              <Button size="sm" variant={editing?.id === r.id ? "default" : "outline"} type="button" onClick={() => start(r)}>{r.geoBasis === "GEOCODED" ? "Confirm" : r.latitude !== null ? "Move" : "Set pin"}</Button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
