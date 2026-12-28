"use client";

import { useEffect, useState } from "react";
import { Loader2, Plus, Printer, Save, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useJsonAction } from "@/app/components/use-json-action";
import { PRINT_ROWS, normaliseInvoiceNumber, type SheetRow } from "@/lib/trips/despatch-core";
import type { DespatchSheet } from "@/lib/trips/despatch";

type Row = Omit<SheetRow, "binsLoaded"> & { key: string; binsLoaded: string };

const cell = "border border-gray-400 px-2 py-1.5 align-middle";
const yesNo = (v: boolean | null) => (v === null ? "" : v ? "Yes" : "No");

function YesNo({ value, onChange, label, disabled }: { value: boolean | null; onChange: (v: boolean | null) => void; label: string; disabled: boolean }) {
  return (
    <>
      <select aria-label={label} disabled={disabled} value={value === null ? "" : value ? "y" : "n"} onChange={(e) => onChange(e.target.value === "" ? null : e.target.value === "y")} className="h-8 w-full rounded-md border border-gray-200 bg-white px-1 text-xs print:hidden">
        <option value="">—</option>
        <option value="y">Yes</option>
        <option value="n">No</option>
      </select>
      <span className="hidden print:inline">{yesNo(value)}</span>
    </>
  );
}

function HeaderLine({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-end gap-2">
      <span className="shrink-0 text-xs font-semibold">{label}:</span>
      <span className="flex min-h-8 flex-1 items-end border-b border-gray-500 pb-0.5 text-sm">{children}</span>
    </div>
  );
}

export function SheetForm({ sheet }: { sheet: DespatchSheet }) {
  const [loader, setLoader] = useState(sheet.loaderChecker);
  const [litres, setLitres] = useState(sheet.plannedDieselLitres);
  const [rows, setRows] = useState<Row[]>(() => sheet.rows.map((r) => ({ ...r, key: r.invoiceNumber, binsLoaded: r.binsLoaded === null ? "" : String(r.binsLoaded) })));
  const [dirty, setDirty] = useState(false);
  const { busy, error, run, setError } = useJsonAction();
  const locked = sheet.cancelled || busy;

  // The printout must be what is saved, and a half-typed sheet should not be lost by leaving the page.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const change = (key: string, patch: Partial<Row>) => { setDirty(true); setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r))); };

  async function save() {
    const bad = rows.find((r) => r.binsLoaded.trim() !== "" && !/^\d{1,4}$/.test(r.binsLoaded.trim()));
    if (bad) return setError(`Bins loaded for invoice ${bad.invoiceNumber || "(new row)"} is a whole number.`);
    const result = await run(
      `/api/trips/${sheet.tripId}/despatch-sheet`,
      "POST",
      {
        version: sheet.version,
        loaderChecker: loader,
        plannedDieselLitres: litres.trim(),
        rows: rows.map((r) => ({ invoiceNumber: r.invoiceNumber, customerName: r.customerName, extra: r.extra, returned: r.returned, binsLoaded: r.binsLoaded.trim() === "" ? null : Number(r.binsLoaded.trim()), binsReturned: r.binsReturned })),
      },
      "Despatch sheet saved"
    );
    if (result.ok) setDirty(false);
  }

  const blanks = Math.max(0, PRINT_ROWS - rows.length);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <Button type="button" disabled={locked || !dirty} onClick={() => void save()} className="bg-[#173D2E] hover:bg-[#122E23]">{busy ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Save</Button>
        <Button type="button" variant="outline" disabled={dirty} onClick={() => window.print()}><Printer size={14} /> Print</Button>
        <Button type="button" variant="outline" disabled={locked} onClick={() => { setDirty(true); setRows((all) => [...all, { key: `new-${Date.now()}-${all.length}`, invoiceNumber: "", customerName: "", extra: true, returned: null, binsLoaded: "", binsReturned: null }]); }}><Plus size={14} /> Invoice with no order in SalesFlow</Button>
        <label className="ml-auto flex items-center gap-2 text-xs text-gray-600">
          Diesel budget (litres)
          <Input value={litres} disabled={locked} inputMode="decimal" onChange={(e) => { setDirty(true); setLitres(e.target.value); }} className="h-9 w-24" />
        </label>
        {dirty ? <p className="w-full text-xs font-semibold text-amber-800">Not saved yet. Save before printing.</p> : null}
        {error ? <p role="alert" className="w-full text-xs text-red-700">{error}</p> : null}
        {sheet.cancelled ? <p className="w-full text-xs font-semibold text-red-700">This trip is cancelled.</p> : null}
        {sheet.ordersWithoutInvoice.length > 0 ? <p className="w-full text-xs text-amber-800">On the trip with no invoice to list: {sheet.ordersWithoutInvoice.join(", ")}.</p> : null}
        <p className="w-full text-xs text-gray-500">
          Diesel used: {sheet.diesel.recorded === null ? "not recorded" : `${sheet.diesel.recorded} L`}
          {sheet.diesel.difference !== null ? ` (${Number(sheet.diesel.difference) > 0 ? "+" : ""}${sheet.diesel.difference} L against budget)` : ""}
          {sheet.diesel.note ? `. ${sheet.diesel.note}` : ""}
        </p>
      </div>

      <article className="rounded-xl border border-[#E8EBE6] bg-white p-6 text-[#17251E] print:rounded-none print:border-0 print:p-0">
        <h1 className="text-center text-base font-bold uppercase tracking-wide">Willsgrove Farm Enterprises</h1>
        <p className="text-center text-sm font-bold uppercase underline">Despatch Sheet</p>
        <p className="text-center text-[10px] text-gray-500">Trip {sheet.reference}</p>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 print:grid-cols-2">
          <HeaderLine label="Date">{sheet.date ? new Date(`${sheet.date}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }) : ""}</HeaderLine>
          <HeaderLine label="Loader/Checker">
            <Input aria-label="Loader/Checker" value={loader} disabled={locked} maxLength={80} onChange={(e) => { setDirty(true); setLoader(e.target.value); }} className="h-8 text-sm print:hidden" />
            <span className="hidden print:inline">{loader}</span>
          </HeaderLine>
          <HeaderLine label="Driver">{sheet.driver}</HeaderLine>
          <HeaderLine label="Vehicle Reg No.">{sheet.vehicle}{sheet.hire !== null ? " (hired)" : ""}</HeaderLine>
        </div>

        <div className="mt-4 overflow-x-auto print:overflow-visible">
          <table className="w-full min-w-[640px] border-collapse text-left text-xs print:min-w-0">
            <thead>
              <tr className="bg-gray-100">
                <th className={`${cell} w-10`}>No.</th>
                <th className={`${cell} w-36`}>Invoice Number</th>
                <th className={cell}>Customer</th>
                <th className={`${cell} w-24`}>Returned (Yes/No)</th>
                <th className={`${cell} w-24`}>Bins Loaded</th>
                <th className={`${cell} w-24`}>Returned (Yes/No)</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const name = r.invoiceNumber || `row ${i + 1}`;
                return (
                  <tr key={r.key} className="h-9">
                    <td className={`${cell} tabular-nums`}>{i + 1}</td>
                    <td className={`${cell} font-mono`}>
                      {r.extra ? (
                        <>
                          <Input aria-label={`Invoice number, row ${i + 1}`} value={r.invoiceNumber} disabled={locked} maxLength={40} onChange={(e) => change(r.key, { invoiceNumber: e.target.value })} onBlur={() => change(r.key, { invoiceNumber: normaliseInvoiceNumber(r.invoiceNumber) })} className="h-8 text-xs print:hidden" />
                          <span className="hidden print:inline">{r.invoiceNumber}</span>
                        </>
                      ) : (
                        r.invoiceNumber
                      )}
                    </td>
                    <td className={cell}>
                      {r.extra ? (
                        <span className="flex items-center gap-1">
                          <Input aria-label={`Customer, row ${i + 1}`} value={r.customerName} disabled={locked} maxLength={160} onChange={(e) => change(r.key, { customerName: e.target.value })} className="h-8 text-xs print:hidden" />
                          <span className="hidden print:inline">{r.customerName}</span>
                          <button type="button" aria-label={`Remove ${name}`} disabled={locked} onClick={() => { setDirty(true); setRows((all) => all.filter((x) => x.key !== r.key)); }} className="rounded p-1 text-gray-500 hover:text-red-700 print:hidden"><Trash2 size={13} /></button>
                        </span>
                      ) : (
                        r.customerName
                      )}
                      {r.extra ? <span className="block text-[10px] text-amber-800 print:hidden">No order in SalesFlow: not counted as a sale</span> : null}
                    </td>
                    <td className={cell}><YesNo label={`Returned, ${name}`} value={r.returned} disabled={locked} onChange={(v) => change(r.key, { returned: v })} /></td>
                    <td className={cell}>
                      <Input aria-label={`Bins loaded, ${name}`} value={r.binsLoaded} disabled={locked} inputMode="numeric" onChange={(e) => change(r.key, { binsLoaded: e.target.value })} className="h-8 text-xs print:hidden" />
                      <span className="hidden print:inline">{r.binsLoaded}</span>
                    </td>
                    <td className={cell}><YesNo label={`Bins returned, ${name}`} value={r.binsReturned} disabled={locked} onChange={(v) => change(r.key, { binsReturned: v })} /></td>
                  </tr>
                );
              })}
              {Array.from({ length: blanks }, (_, i) => (
                <tr key={`blank-${i}`} className="hidden h-8 print:table-row">
                  <td className={cell}>{rows.length + i + 1}</td>
                  <td className={cell} /><td className={cell} /><td className={cell} /><td className={cell} /><td className={cell} />
                </tr>
              ))}
              {rows.length === 0 ? <tr className="print:hidden"><td colSpan={6} className={`${cell} text-gray-500`}>No invoices on this trip yet.</td></tr> : null}
            </tbody>
          </table>
        </div>

        <div className="mt-8 hidden text-xs font-semibold print:block">
          <p>SIGNED</p>
          <div className="mt-8 grid grid-cols-2 gap-10">
            <p className="border-t border-gray-700 pt-1">DRIVER</p>
            <p className="border-t border-gray-700 pt-1">Loader</p>
          </div>
        </div>
      </article>
    </div>
  );
}
