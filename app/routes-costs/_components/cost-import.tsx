"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { COST_IMPORT_FIELD_LABELS, COST_IMPORT_FIELDS, type CostImportField } from "@/lib/costs/import-fields";

/**
 * Milestone 17B -- product cost import with an operator-confirmed column
 * mapping: inspect the file (suggested mapping shown, never applied
 * silently) -> preview every row against the confirmed mapping -> confirm.
 */

type Inspect = { fileName: string; headers: string[]; rowCount: number; firstRows: string[][]; suggestedMapping: Partial<Record<CostImportField, number>> };
type Preview = { importedCount: number; skippedCount: number; errors: { rowNumber: number; message: string }[]; sample: { itemCode: string; currency: string; unitCost: string; unitOfMeasure: string; effectiveFrom: string }[]; batchId: string | null };

async function post(form: FormData): Promise<{ ok: boolean; message: string; data: Record<string, unknown> }> {
  try {
    const res = await fetch("/api/costs/import", { method: "POST", body: form });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok && data.success === true, message: typeof data.message === "string" ? data.message : "The request failed.", data };
  } catch {
    return { ok: false, message: "Could not reach the server.", data: {} };
  }
}

export function CostImport() {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [inspect, setInspect] = useState<Inspect | null>(null);
  const [mapping, setMapping] = useState<Partial<Record<CostImportField, number>>>({});
  const [effectiveFrom, setEffectiveFrom] = useState(new Date().toISOString().slice(0, 10));
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function step(name: "inspect" | "preview" | "confirm") {
    if (!file) return;
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.set("file", file);
    form.set("step", name);
    if (name !== "inspect") form.set("options", JSON.stringify({ mapping, defaultCurrency: "USD", defaultEffectiveFrom: effectiveFrom }));
    const r = await post(form);
    setBusy(false);
    if (!r.ok) {
      setError(r.message);
      return;
    }
    if (name === "inspect") {
      const d = r.data as unknown as Inspect;
      setInspect(d);
      setMapping(d.suggestedMapping);
      setPreview(null);
    } else if (name === "preview") {
      setPreview(r.data as unknown as Preview);
    } else {
      const d = r.data as unknown as Preview;
      toast.success(`Imported ${d.importedCount} cost row(s)`, { description: d.skippedCount ? `${d.skippedCount} row(s) skipped -- see the list.` : undefined });
      setPreview(d);
      router.refresh();
    }
  }

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1">
          <span className="text-[11px] text-gray-500">CSV or Excel (.xlsx), header row first</span>
          <Input type="file" accept=".csv,.xlsx" aria-label="Cost file" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setInspect(null); setPreview(null); }} className="h-9 w-80" />
        </label>
        <Button type="button" disabled={!file || busy} onClick={() => step("inspect")}>{busy ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}Read file</Button>
      </div>
      {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : null}

      {inspect ? (
        <div className="space-y-3 rounded-lg border border-gray-100 bg-gray-50/60 p-4">
          <p className="text-xs text-gray-600"><strong>{inspect.fileName}</strong>: {inspect.rowCount} data row(s). Confirm which column holds each field. The suggestion below is only a guess from the header names.</p>
          <div className="grid gap-3 sm:grid-cols-3">
            {COST_IMPORT_FIELDS.map((field) => (
              <label key={field} className="space-y-1">
                <span className="text-[11px] text-gray-500">{COST_IMPORT_FIELD_LABELS[field]}</span>
                <select
                  aria-label={COST_IMPORT_FIELD_LABELS[field]}
                  className="h-9 w-full rounded-md border border-gray-200 bg-white px-2 text-xs"
                  value={mapping[field] ?? ""}
                  onChange={(e) => { setMapping((m) => { const next = { ...m }; if (e.target.value === "") delete next[field]; else next[field] = Number(e.target.value); return next; }); setPreview(null); }}
                >
                  <option value="">{field === "currency" ? "Not in file (USD)" : field === "effectiveFrom" ? "Not in file (date below)" : field === "unitOfMeasure" ? "Not in file (product's unit)" : "Not in file"}</option>
                  {inspect.headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                </select>
              </label>
            ))}
            <label className="space-y-1">
              <span className="text-[11px] text-gray-500">Effective from (rows without a date)</span>
              <Input type="date" aria-label="Default effective date" value={effectiveFrom} onChange={(e) => { setEffectiveFrom(e.target.value); setPreview(null); }} className="h-9" />
            </label>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[11px]">
              <thead className="text-gray-400"><tr>{inspect.headers.map((h, i) => <th key={i} className="px-2 py-1 font-semibold">{h}</th>)}</tr></thead>
              <tbody>{inspect.firstRows.map((r, i) => <tr key={i} className="border-t border-gray-100">{inspect.headers.map((_, c) => <td key={c} className="px-2 py-1 text-gray-600">{r[c] ?? ""}</td>)}</tr>)}</tbody>
            </table>
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => step("preview")}>Check every row</Button>
            <Button type="button" disabled={busy || !preview || preview.batchId !== null || preview.importedCount === 0} onClick={() => step("confirm")}>Import {preview && preview.batchId === null ? `${preview.importedCount} valid row(s)` : ""}</Button>
          </div>
        </div>
      ) : null}

      {preview ? (
        <div className="space-y-2 text-xs">
          <p className="font-semibold text-[#17251E]">{preview.batchId ? "Imported" : "Would import"} {preview.importedCount} row(s); {preview.skippedCount} row(s) {preview.batchId ? "skipped" : "would be skipped"}.</p>
          {preview.sample.length > 0 ? (
            <p className="text-gray-500">First rows: {preview.sample.map((s) => `${s.itemCode} ${s.currency} ${s.unitCost}/${s.unitOfMeasure} from ${s.effectiveFrom}`).join(" · ")}</p>
          ) : null}
          {preview.errors.length > 0 ? (
            <ul className="max-h-48 space-y-0.5 overflow-y-auto rounded border border-amber-100 bg-amber-50/50 p-2 text-amber-900">
              {preview.errors.map((e, i) => <li key={i}>Row {e.rowNumber}: {e.message}</li>)}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
