"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MapView } from "@/components/maps/map-view";
import { useJsonAction } from "@/app/components/use-json-action";
import { PaginationButtons } from "@/app/components/pagination";

const PAGE = 10;
const info = (page: number, total: number) => ({ page, pageSize: PAGE, totalItems: total, totalPages: Math.max(1, Math.ceil(total / PAGE)) });

type Depot = { id: string; name: string; latitude: number; longitude: number; isDefault: boolean; isActive: boolean };
type Corridor = { id: string; name: string; description: string | null; isActive: boolean; tripCount: number };

/** Milestone 17B -- depots (where trips start and end) and named corridors. */
export function DepotEditor({ depots }: { depots: Depot[] }) {
  const [editing, setEditing] = useState<Depot | null>(null);
  const [name, setName] = useState("");
  const [lat, setLat] = useState("");
  const [lng, setLng] = useState("");
  const [isDefault, setIsDefault] = useState(depots.length === 0);
  const [isActive, setIsActive] = useState(true);
  const { busy, error, run } = useJsonAction();
  const [page, setPage] = useState(1);

  function edit(d: Depot | null) {
    setEditing(d);
    setName(d?.name ?? "");
    setLat(d ? String(d.latitude) : "");
    setLng(d ? String(d.longitude) : "");
    setIsDefault(d ? d.isDefault : depots.length === 0);
    setIsActive(d ? d.isActive : true);
  }

  const point = Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) && lat !== "" && lng !== "" ? { lat: Number(lat), lng: Number(lng) } : null;
  return (
    <div className="grid gap-4 p-4 lg:grid-cols-[1fr_360px]">
      <MapView
        ariaLabel="Depots"
        height={300}
        markers={[...depots.filter((d) => d.id !== editing?.id).map((d) => ({ id: d.id, lat: d.latitude, lng: d.longitude, label: d.name, color: d.isActive ? "#17251E" : "#9CA3AF" })), ...(point ? [{ id: "new", lat: point.lat, lng: point.lng, label: name || "New depot", color: "#2563EB", radius: 10 }] : [])]}
        onMapClick={(a, b) => { setLat(String(a)); setLng(String(b)); }}
      />
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          const r = await run(editing ? `/api/routing/depots/${editing.id}` : "/api/routing/depots", editing ? "PATCH" : "POST", { name, latitude: Number(lat), longitude: Number(lng), isDefault, isActive }, editing ? "Depot updated" : "Depot added");
          if (r.ok) edit(null);
        }}
      >
        <p className="text-xs font-semibold text-[#17251E]">{editing ? `Edit ${editing.name}` : "Add a depot"} <span className="font-normal text-gray-500">(click the map to set the position)</span></p>
        <Input aria-label="Depot name" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} className="h-9" required />
        <div className="flex gap-2">
          <Input aria-label="Latitude" placeholder="Latitude" value={lat} onChange={(e) => setLat(e.target.value)} className="h-9" required />
          <Input aria-label="Longitude" placeholder="Longitude" value={lng} onChange={(e) => setLng(e.target.value)} className="h-9" required />
        </div>
        <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} /> Default depot for new routes</label>
        <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> Active</label>
        <div className="flex gap-2">
          <Button type="submit" disabled={busy}>{busy ? <Loader2 size={14} className="animate-spin" /> : null}{editing ? "Save" : "Add depot"}</Button>
          {editing ? <Button type="button" variant="ghost" onClick={() => edit(null)}>Cancel</Button> : null}
        </div>
        {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : null}
        <ul className="divide-y divide-gray-100 rounded border border-gray-100 text-xs">
          {depots.length === 0 ? <li className="p-2 text-gray-500">No depot yet. Routes cannot be computed until one exists.</li> : null}
          {depots.slice((page - 1) * PAGE, page * PAGE).map((d) => (
            <li key={d.id} className="flex items-center justify-between p-2">
              <span>{d.name}{d.isDefault ? <span className="ml-2 rounded bg-[#E8F3EC] px-1.5 text-[10px] font-semibold text-[#1F7A4D]">Default</span> : null}{!d.isActive ? <span className="ml-2 text-gray-400">inactive</span> : null}</span>
              <Button size="sm" variant="ghost" type="button" onClick={() => edit(d)}>Edit</Button>
            </li>
          ))}
        </ul>
        {depots.length > PAGE ? <PaginationButtons info={info(page, depots.length)} onPage={setPage} noun="depots" /> : null}
      </form>
    </div>
  );
}

export function CorridorEditor({ corridors }: { corridors: Corridor[] }) {
  const [editing, setEditing] = useState<Corridor | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isActive, setIsActive] = useState(true);
  const { busy, error, run } = useJsonAction();
  const [page, setPage] = useState(1);
  function edit(c: Corridor | null) {
    setEditing(c);
    setName(c?.name ?? "");
    setDescription(c?.description ?? "");
    setIsActive(c ? c.isActive : true);
  }
  return (
    <div className="space-y-3 p-4">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if ((await run(editing ? `/api/routing/corridors/${editing.id}` : "/api/routing/corridors", editing ? "PATCH" : "POST", { name, description: description || undefined, isActive }, editing ? "Corridor updated" : "Corridor added")).ok) edit(null);
        }}
      >
        <Input aria-label="Corridor name" placeholder="Name, e.g. Harare - Kariba" value={name} onChange={(e) => setName(e.target.value)} className="h-9 w-64" required />
        <Input aria-label="Corridor description" placeholder="Towns served (optional)" value={description} onChange={(e) => setDescription(e.target.value)} className="h-9 w-80" />
        <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> Active</label>
        <Button type="submit" disabled={busy}>{editing ? "Save" : "Add corridor"}</Button>
        {editing ? <Button type="button" variant="ghost" onClick={() => edit(null)}>Cancel</Button> : null}
      </form>
      {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : null}
      <table className="w-full text-left text-xs">
        <thead className="text-[10px] uppercase tracking-wider text-gray-400"><tr><th className="py-2">Corridor</th><th>Description</th><th>Trips</th><th>Status</th><th /></tr></thead>
        <tbody className="divide-y divide-gray-100">
          {corridors.length === 0 ? <tr><td colSpan={5} className="py-3 text-gray-500">No corridors yet. Route profitability by corridor needs trips assigned to one.</td></tr> : null}
          {corridors.slice((page - 1) * PAGE, page * PAGE).map((c) => (
            <tr key={c.id}>
              <td className="py-2 font-semibold text-[#17251E]">{c.name}</td>
              <td className="text-gray-600">{c.description ?? "—"}</td>
              <td className="tabular-nums">{c.tripCount}</td>
              <td>{c.isActive ? "Active" : "Inactive"}</td>
              <td className="text-right"><Button size="sm" variant="ghost" type="button" onClick={() => edit(c)}>Edit</Button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <PaginationButtons info={info(page, corridors.length)} onPage={setPage} noun="corridors" />
    </div>
  );
}
