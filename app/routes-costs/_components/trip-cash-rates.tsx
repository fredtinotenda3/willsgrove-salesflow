"use client";

import { askConfirm } from "@/lib/ui/ask-store";
import { useState } from "react";
import { Check, Loader2, Pencil, Plus, Save, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormSelect } from "@/app/components/form-select";
import { useJsonAction } from "@/app/components/use-json-action";
import { RATE_KINDS, RATE_KIND_BASIS, RATE_KIND_LABELS, formatDay, type RateKind, type RouteView } from "@/lib/trips/rates-core";
import type { RateRow } from "@/lib/trips/rates";

/**
 * Milestone 32 -- standard trip cash rates. Managers propose drafts; an
 * administrator approves. Only approved rates fill Plan trip, and every
 * amount there stays editable.
 */

const label = "text-[11px] text-gray-500";
const STATUS_STYLE = { DRAFT: "bg-amber-50 text-amber-800", APPROVED: "bg-emerald-50 text-emerald-700", RETIRED: "bg-gray-100 text-gray-500" } as const;

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

function RouteRow({ route }: { route: RouteView }) {
  const [name, setName] = useState(route.name);
  const [terms, setTerms] = useState(route.matchTerms.filter((t) => t !== route.name.toLowerCase()).join(", "));
  const [litres, setLitres] = useState(route.dieselLitres ?? "");
  const { busy, error, run } = useJsonAction();
  const save = (isActive: boolean) => run(`/api/trip-routes/${route.id}`, "PATCH", { name: name.trim(), matchTerms: terms, isActive, dieselLitres: litres.trim() }, isActive === route.isActive ? "Route saved" : isActive ? "Route switched on" : "Route switched off");
  return (
    <tr className={`align-top ${route.isActive ? "" : "opacity-60"}`}>
      <td className="px-6 py-2.5"><Input aria-label={`Route name, ${route.name}`} value={name} onChange={(e) => setName(e.target.value)} className="h-8 w-40 text-xs" maxLength={80} /></td>
      <td className="px-3 py-2.5"><Input aria-label={`Words that find route ${route.name} in an address`} value={terms} onChange={(e) => setTerms(e.target.value)} className="h-8 w-72 text-xs" maxLength={500} placeholder="e.g. ruwa, bromley" /></td>
      <td className="px-3 py-2.5"><Input aria-label={`Diesel budget in litres, ${route.name}`} value={litres} onChange={(e) => setLitres(e.target.value)} className="h-8 w-20 text-xs" inputMode="decimal" /></td>
      <td className="px-3 py-2.5 text-gray-500">{route.isActive ? "On" : "Off"}</td>
      <td className="px-3 py-2.5">
        <div className="flex gap-1.5">
          <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void save(route.isActive)}>{busy ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />} Save</Button>
          <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void save(!route.isActive)}>{route.isActive ? "Switch off" : "Switch on"}</Button>
        </div>
        {error ? <p role="alert" className="mt-1 max-w-48 text-[10px] text-red-700">{error}</p> : null}
      </td>
    </tr>
  );
}

export function RoutesPanel({ routes }: { routes: RouteView[] }) {
  const [name, setName] = useState("");
  const [terms, setTerms] = useState("");
  const { busy, error, run } = useJsonAction();
  return (
    <div>
      <form
        className="flex flex-wrap items-end gap-3 px-6 pb-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const r = await run("/api/trip-routes", "POST", { name: name.trim(), matchTerms: terms }, "Route added");
          if (r.ok) { setName(""); setTerms(""); }
        }}
      >
        <label className="space-y-1"><span className={label}>New route</span><Input aria-label="New route name" value={name} onChange={(e) => setName(e.target.value)} className="h-9 w-44" maxLength={80} placeholder="e.g. Marondera" /></label>
        <label className="space-y-1"><span className={label}>Other words in addresses on this route (comma-separated, optional)</span><Input aria-label="Other words that find this route in an address" value={terms} onChange={(e) => setTerms(e.target.value)} className="h-9 w-80" maxLength={500} placeholder="e.g. macheke, headlands" /></label>
        <Button type="submit" disabled={busy || name.trim().length < 2}>{busy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Add route</Button>
        {error ? <p role="alert" className="w-full text-xs text-red-700">{error}</p> : null}
      </form>
      {routes.length === 0 ? (
        <p className="px-6 pb-5 text-xs text-gray-500">No routes yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-gray-50/70 text-[10px] uppercase tracking-wider text-gray-500">
              <tr><th className="px-6 py-2.5 font-semibold">Route</th><th className="px-3 py-2.5 font-semibold">Also found by (the name always counts)</th><th className="px-3 py-2.5 font-semibold">Diesel (L)</th><th className="px-3 py-2.5 font-semibold">State</th><th className="px-3 py-2.5" /></tr>
            </thead>
            <tbody className="divide-y divide-gray-50">{routes.map((r) => <RouteRow key={`${r.id}-${r.name}-${r.isActive}-${r.matchTerms.join(",")}-${r.dieselLitres ?? ""}`} route={r} />)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Rate form (new draft, or edit a draft)
// ---------------------------------------------------------------------------

type Draft = { kind: RateKind; routeId: string; amountUsd: string; validFrom: string; validTo: string; note: string; evidence: string };

function RateForm({ routes, initial, rateId, onDone }: { routes: RouteView[]; initial: Draft; rateId: string | null; onDone?: () => void }) {
  const [d, setD] = useState<Draft>(initial);
  const { busy, error, run } = useJsonAction();
  const set = (patch: Partial<Draft>) => setD((p) => ({ ...p, ...patch }));
  const activeRoutes = routes.filter((r) => r.isActive || r.id === d.routeId);
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const body = { kind: d.kind, routeId: d.routeId || null, amountUsd: d.amountUsd.trim(), validFrom: d.validFrom, validTo: d.validTo || null, note: d.note.trim() || undefined, evidence: d.evidence.trim() || undefined };
        const r = rateId ? await run(`/api/trip-cash-rates/${rateId}`, "PATCH", body, "Draft saved") : await run("/api/trip-cash-rates", "POST", body, "Draft rate added. An administrator approves it before it is used.");
        if (r.ok) { if (!rateId) setD(initial); onDone?.(); }
      }}
    >
      <label className="space-y-1"><span className={label}>Cost</span><FormSelect value={d.kind} onValueChange={(v) => set({ kind: v as RateKind })} options={RATE_KINDS.map((k) => ({ value: k, label: RATE_KIND_LABELS[k] }))} className="h-9 w-48 text-xs" aria-label="Cost type" /></label>
      <label className="space-y-1"><span className={label}>Route</span><FormSelect value={d.routeId} onValueChange={(v) => set({ routeId: v })} options={[{ value: "", label: d.kind === "TOLLS" ? "Choose route" : "Any route" }, ...activeRoutes.map((r) => ({ value: r.id, label: r.name }))]} className="h-9 w-40 text-xs" aria-label="Route" /></label>
      <label className="space-y-1"><span className={label}>Amount (USD)</span><Input aria-label="Amount in USD" value={d.amountUsd} onChange={(e) => set({ amountUsd: e.target.value })} className="h-9 w-24" inputMode="decimal" placeholder="0.00" /></label>
      <label className="space-y-1"><span className={label}>Valid from</span><Input aria-label="Valid from" type="date" value={d.validFrom} onChange={(e) => set({ validFrom: e.target.value })} className="h-9 w-36" /></label>
      <label className="space-y-1"><span className={label}>Valid to (optional)</span><Input aria-label="Valid to" type="date" value={d.validTo} onChange={(e) => set({ validTo: e.target.value })} className="h-9 w-36" /></label>
      <label className="space-y-1"><span className={label}>Where the figure comes from</span><Input aria-label="Evidence" value={d.evidence} onChange={(e) => set({ evidence: e.target.value })} className="h-9 w-56" maxLength={500} placeholder="e.g. cash book, 14 of 15 trips" /></label>
      <label className="space-y-1"><span className={label}>Note</span><Input aria-label="Note" value={d.note} onChange={(e) => set({ note: e.target.value })} className="h-9 w-48" maxLength={500} /></label>
      <Button type="submit" disabled={busy || !d.amountUsd.trim() || !d.validFrom || (d.kind === "TOLLS" && !d.routeId)}>{busy ? <Loader2 size={14} className="animate-spin" /> : rateId ? <Save size={14} /> : <Plus size={14} />} {rateId ? "Save draft" : "Add draft rate"}</Button>
      <p className="w-full text-[11px] text-gray-500">{RATE_KIND_LABELS[d.kind]}: {RATE_KIND_BASIS[d.kind]}.{d.kind !== "TOLLS" ? " A rate for one route is used on that route instead of the any-route rate." : ""}</p>
      {error ? <p role="alert" className="w-full text-xs text-red-700">{error}</p> : null}
    </form>
  );
}

export function NewRateForm({ routes, today }: { routes: RouteView[]; today: string }) {
  return <RateForm routes={routes} rateId={null} initial={{ kind: "TOLLS", routeId: "", amountUsd: "", validFrom: today, validTo: "", note: "", evidence: "" }} />;
}

// ---------------------------------------------------------------------------
// Rates table
// ---------------------------------------------------------------------------

function RateActions({ row, routes, isAdmin }: { row: RateRow; routes: RouteView[]; isAdmin: boolean }) {
  const [editing, setEditing] = useState(false);
  const [retiring, setRetiring] = useState(false);
  const [reason, setReason] = useState("");
  const { busy, error, run } = useJsonAction();
  if (editing) {
    return (
      <div className="rounded-lg border border-gray-100 bg-gray-50/60 p-3">
        <RateForm routes={routes} rateId={row.id} onDone={() => setEditing(false)} initial={{ kind: row.kind, routeId: row.routeId ?? "", amountUsd: row.amountUsd, validFrom: row.validFrom, validTo: row.validTo ?? "", note: row.note ?? "", evidence: row.evidence ?? "" }} />
        <Button type="button" size="xs" variant="outline" className="mt-2" onClick={() => setEditing(false)}><X size={12} /> Cancel</Button>
      </div>
    );
  }
  return (
    <div>
      <div className="flex flex-wrap gap-1.5">
        {row.status === "DRAFT" && <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => setEditing(true)}><Pencil size={12} /> Edit</Button>}
        {row.status === "DRAFT" && isAdmin && <Button type="button" size="xs" disabled={busy} className="bg-[#173D2E] hover:bg-[#122E23]" onClick={() => void run(`/api/trip-cash-rates/${row.id}/approve`, "POST", {}, "Rate approved: Plan trip uses it from its start date")}>{busy ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />} Approve</Button>}
        {row.status === "DRAFT" && <Button type="button" size="xs" variant="outline" disabled={busy} aria-label="Delete draft" onClick={async () => { if (await askConfirm({ title: "Delete this draft rate?", confirmLabel: "Delete draft", destructive: true })) void run(`/api/trip-cash-rates/${row.id}/delete`, "POST", {}, "Draft deleted"); }}><Trash2 size={12} /></Button>}
        {row.status === "APPROVED" && isAdmin && !retiring && <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => setRetiring(true)}>Retire</Button>}
      </div>
      {retiring && (
        <form className="mt-2 flex flex-wrap items-center gap-1.5" onSubmit={async (e) => { e.preventDefault(); const r = await run(`/api/trip-cash-rates/${row.id}/retire`, "POST", { reason: reason.trim() }, "Rate retired"); if (r.ok) setRetiring(false); }}>
          <Input aria-label="Reason for retiring" value={reason} onChange={(e) => setReason(e.target.value)} className="h-8 w-48 text-xs" maxLength={500} placeholder="Reason" />
          <Button type="submit" size="xs" disabled={busy || reason.trim().length < 3}>Retire</Button>
          <Button type="button" size="xs" variant="outline" onClick={() => setRetiring(false)}><X size={12} /></Button>
        </form>
      )}
      {error ? <p role="alert" className="mt-1 max-w-64 text-[10px] text-red-700">{error}</p> : null}
    </div>
  );
}

export function RatesTable({ rows, routes, isAdmin }: { rows: RateRow[]; routes: RouteView[]; isAdmin: boolean }) {
  if (rows.length === 0) return <p className="px-6 pb-5 text-xs text-gray-500">No rates here.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="bg-gray-50/70 text-[10px] uppercase tracking-wider text-gray-500">
          <tr><th className="px-6 py-2.5 font-semibold">Cost</th><th className="px-3 py-2.5 font-semibold">Route</th><th className="px-3 py-2.5 font-semibold">Amount (USD)</th><th className="px-3 py-2.5 font-semibold">Valid</th><th className="px-3 py-2.5 font-semibold">Status</th><th className="px-3 py-2.5 font-semibold">Source and history</th><th className="px-3 py-2.5" /></tr>
        </thead>
        <tbody className="divide-y divide-gray-50">
          {rows.map((r) => (
            <tr key={`${r.id}-${r.status}-${r.amountUsd}-${r.validFrom}-${r.validTo}`} className="align-top">
              <td className="px-6 py-2.5"><span className="font-medium text-[#17251E]">{RATE_KIND_LABELS[r.kind]}</span><span className="block text-[10px] text-gray-500">{RATE_KIND_BASIS[r.kind]}</span></td>
              <td className="px-3 py-2.5">{r.routeName ?? <span className="text-gray-500">Any route</span>}</td>
              <td className="px-3 py-2.5 font-semibold tabular-nums">{r.amountUsd}</td>
              <td className="px-3 py-2.5 tabular-nums">{r.validTo ? `${formatDay(r.validFrom)} – ${formatDay(r.validTo)}` : `From ${formatDay(r.validFrom)}`}</td>
              <td className="px-3 py-2.5"><span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${STATUS_STYLE[r.status]}`}>{r.status === "DRAFT" ? "Draft" : r.status === "APPROVED" ? "Approved" : "Retired"}</span></td>
              <td className="max-w-72 px-3 py-2.5 text-[11px] text-gray-500">
                {r.evidence ? <p>{r.evidence}</p> : null}
                {r.note ? <p>{r.note}</p> : null}
                <p className="text-gray-500">Proposed by {r.createdBy}{r.approvedBy ? ` · approved by ${r.approvedBy}${r.approvedAt ? ` on ${new Date(r.approvedAt).toLocaleDateString("en-GB")}` : ""}` : ""}{r.retiredBy ? ` · retired by ${r.retiredBy}: ${r.retireReason ?? ""}` : ""}{r.usedOnLines > 0 ? ` · used on ${r.usedOnLines} cash line(s)` : ""}</p>
              </td>
              <td className="px-3 py-2.5"><RateActions row={r} routes={routes} isAdmin={isAdmin} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
