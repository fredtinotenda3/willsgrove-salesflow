"use client";

import { useState } from "react";
import { Loader2, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useJsonAction } from "@/app/components/use-json-action";

/**
 * Milestone 19 -- trip planning defaults. Set once, edit any time. They only
 * suggest cash on Plan trip; nothing is applied without the person confirming.
 */

const label = "text-[11px] text-gray-500";

export function AllowanceDefaults({ driver, assistant }: { driver: string; assistant: string }) {
  const [d, setD] = useState(driver);
  const [a, setA] = useState(assistant);
  const { busy, error, run } = useJsonAction();
  return (
    <form
      className="flex flex-wrap items-end gap-3 p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        await run("/api/trip-defaults/allowances", "PATCH", { DRIVER_ALLOWANCE: d.trim(), ASSISTANT_ALLOWANCE: a.trim() }, "Allowance defaults saved");
      }}
    >
      <label className="space-y-1"><span className={label}>Driver allowance per trip (USD)</span><Input aria-label="Driver allowance per trip in USD" value={d} onChange={(e) => setD(e.target.value)} className="h-9 w-40" inputMode="decimal" placeholder="not set" /></label>
      <label className="space-y-1"><span className={label}>Assistant allowance per assistant, per trip (USD)</span><Input aria-label="Assistant allowance per assistant per trip in USD" value={a} onChange={(e) => setA(e.target.value)} className="h-9 w-40" inputMode="decimal" placeholder="not set" /></label>
      <Button type="submit" disabled={busy}>{busy ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Save allowances</Button>
      <p className="w-full text-[11px] text-gray-500">Leave a box empty to clear that default. Fuel is not a default: it is entered per trip.</p>
      {error ? <p role="alert" className="w-full text-xs text-red-700">{error}</p> : null}
    </form>
  );
}

export type DefaultRow = { id: string; customerName: string; label: string; address: string; distanceKm: string; tollsUsd: string; note: string };

function Row({ row, index }: { row: DefaultRow; index: number }) {
  const [km, setKm] = useState(row.distanceKm);
  const [tolls, setTolls] = useState(row.tollsUsd);
  const [note, setNote] = useState(row.note);
  const { busy, error, run } = useJsonAction();
  const dirty = km !== row.distanceKm || tolls !== row.tollsUsd || note !== row.note;
  return (
    <tr className="align-top">
      <td className="px-6 py-2.5 tabular-nums text-gray-400">{index}</td>
      <td className="px-3 py-2.5"><span className="font-medium text-[#17251E]">{row.customerName}</span><span className="block text-[10px] text-gray-400">{row.label}{row.address ? ` · ${row.address}` : ""}</span></td>
      <td className="px-3 py-2.5"><Input aria-label={`Distance from depot in km, ${row.customerName} ${row.label}`} value={km} onChange={(e) => setKm(e.target.value)} className="h-8 w-24 text-xs" inputMode="decimal" placeholder="km" /></td>
      <td className="px-3 py-2.5"><Input aria-label={`Usual tolls in USD, ${row.customerName} ${row.label}`} value={tolls} onChange={(e) => setTolls(e.target.value)} className="h-8 w-24 text-xs" inputMode="decimal" placeholder="USD" /></td>
      <td className="px-3 py-2.5"><Input aria-label={`Note, ${row.customerName} ${row.label}`} value={note} onChange={(e) => setNote(e.target.value)} className="h-8 w-48 text-xs" maxLength={500} /></td>
      <td className="px-3 py-2.5">
        <Button type="button" size="xs" variant="outline" disabled={busy || !dirty} onClick={() => void run(`/api/trip-defaults/locations/${row.id}`, "PATCH", { distanceFromDepotKm: km.trim(), tollsUsd: tolls.trim(), note: note.trim() || undefined }, "Saved")}>{busy ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />} Save</Button>
        {error ? <p role="alert" className="mt-1 max-w-40 text-[10px] text-red-700">{error}</p> : null}
      </td>
    </tr>
  );
}

export function LocationDefaultsTable({ rows, startIndex }: { rows: DefaultRow[]; startIndex: number }) {
  if (rows.length === 0) return <p className="px-6 pb-5 text-xs text-gray-400">No delivery places found.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="bg-gray-50/70 text-[10px] uppercase tracking-wider text-gray-400">
          <tr><th className="px-6 py-2.5 font-semibold">#</th><th className="px-3 py-2.5 font-semibold">Customer · place</th><th className="px-3 py-2.5 font-semibold">Distance from depot (km, one way)</th><th className="px-3 py-2.5 font-semibold">Usual tolls (USD, return trip)</th><th className="px-3 py-2.5 font-semibold">Note</th><th className="px-3 py-2.5" /></tr>
        </thead>
        <tbody className="divide-y divide-gray-50">
          {rows.map((r, i) => <Row key={`${r.id}-${r.distanceKm}-${r.tollsUsd}-${r.note}`} row={r} index={startIndex + i} />)}
        </tbody>
      </table>
    </div>
  );
}
