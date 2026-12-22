"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, FileSpreadsheet, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PaginationButtons } from "@/app/components/pagination";
import { money } from "./api";
import { ProductPicker, type PickedProduct } from "./product-picker";
import type { PriceListOption } from "./prices-client";

type Product = { id: string; code: string; name: string; unit: string | null };
type Suggestion = { productId: string; code: string; name: string; unit: string | null; why: string };
type Outcome = "APPLY" | "CONFIRM" | "UNRESOLVED" | "INVALID" | "DUPLICATE" | "CONFLICT";
type Planned = {
  rowNumber: number;
  code: string | null;
  name: string;
  rawPrice: string;
  price: string | null;
  outcome: Outcome;
  confidence: "HIGH" | "MEDIUM" | "LOW" | null;
  method: "SAP_CODE" | "ALIAS" | "EXACT_IDENTITY" | "NEAR_IDENTITY" | "NONE" | null;
  product: Product | null;
  equivalents: Product[];
  suggestions: Suggestion[];
  reasons: string[];
  flags: string[];
  problem: string | null;
  unitOk: boolean | null;
  current: { price: string; from: string; source: string | null } | null;
};
type Summary = { records: number; apply: number; confirm: number; unresolved: number; invalid: number; duplicates: number; conflicts: number; productsPriced: number; unitProblems: number; flagged: number };
type Plan = { fileName: string; sheetName: string; sha256: string; signature: "SELLING_BOOK" | "BUYING_BOOK" | "GENERIC"; ignoredColumns: { header: string; why: string }[]; rows: Planned[]; summary: Summary };
type ApplyOutcome = { rowNumber: number; name: string; productCode: string | null; status: "CREATED" | "CHANGED" | "UNCHANGED" | "SKIPPED"; message?: string };
type Applied = { outcomes: ApplyOutcome[]; created: number; changed: number; unchanged: number; skipped: number };
/** A person's decision: a product, or "skip" (leave the row out). No decision on a matched row = save as matched. */
type Choice = PickedProduct | "skip";
type View = "attention" | "clash" | "save" | "unusable" | "all";

const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Harare" });
const label = "text-xs font-medium text-gray-600";
const field = "h-9 rounded-md border border-gray-200 bg-white px-3 text-sm";
const th = "px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500";
const PAGE = 10;
const METHOD_TEXT: Record<NonNullable<Planned["method"]>, string> = { SAP_CODE: "SAP code", ALIAS: "name you confirmed before", EXACT_IDENTITY: "same product", NEAR_IDENTITY: "close, not identical", NONE: "no safe match" };
const needsPerson = (r: Planned) => r.outcome === "CONFIRM" || r.outcome === "UNRESOLVED" || r.outcome === "CONFLICT";
const unusable = (r: Planned) => r.outcome === "INVALID" || r.outcome === "DUPLICATE";

/**
 * Milestone 31 -- import a price book in three steps: choose the file and the
 * tab it belongs to, review, save. Rows matched with HIGH confidence (SAP code,
 * a name you confirmed, or the same product written another way, with a unit
 * that fits) are saved as matched. Every other row is saved only when you
 * confirm or choose its product here; nothing uncertain is pre-accepted.
 * Saving sends the file again: the server re-reads it and takes every price
 * from the file itself, and writes the whole book in one go or not at all.
 */
export function ImportSheet({ lists, onClose, onApplied }: { lists: PriceListOption[]; onClose: () => void; onApplied: () => void }) {
  const [target, setTarget] = useState<string>(lists[0]?.id ?? "BUYING");
  const [from, setFrom] = useState(todayIso());
  const [file, setFile] = useState<File | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const [view, setView] = useState<View>("attention");
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveAliases, setSaveAliases] = useState(true);
  const [applied, setApplied] = useState<Applied | null>(null);
  const [searching, setSearching] = useState<number | null>(null);

  const isBuying = target === "BUYING";
  const targetName = isBuying ? "Buying costs (Unit Cost on orders)" : `Selling prices: ${lists.find((l) => l.id === target)?.name ?? "price list"} (Unit Price on orders)`;
  const targetBody = () => (isBuying ? { kind: "BUYING" as const } : { kind: "SELLING" as const, priceListId: target });

  async function post(url: string, form: FormData): Promise<{ ok: boolean; message: string; data: Record<string, unknown> }> {
    try {
      const response = await fetch(url, { method: "POST", body: form });
      const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      return { ok: response.ok && data.success === true, message: typeof data.message === "string" ? data.message : "The request failed.", data };
    } catch {
      return { ok: false, message: "Could not reach the server.", data: {} };
    }
  }

  async function readSheet() {
    if (!file) return;
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.set("file", file);
    form.set("target", JSON.stringify(targetBody()));
    const r = await post("/api/prices/sheet/plan", form);
    setBusy(false);
    if (!r.ok || !Array.isArray(r.data.rows)) return setError(r.message);
    const loaded = r.data as unknown as Plan;
    setPlan(loaded);
    setChoices({});
    setView(loaded.rows.some(needsPerson) ? "attention" : "save");
    setPage(1);
  }

  const rows = useMemo(() => plan?.rows ?? [], [plan]);
  /** The product a row will be saved against, or null when it will not be saved. */
  const productFor = (r: Planned): Product | null => {
    const c = choices[r.rowNumber];
    if (c === "skip") return null;
    if (c) return c;
    return r.outcome === "APPLY" ? r.product : null;
  };
  // A product may be set by ONE row. A product a row reaches only as a "same product" duplicate is dropped from
  // that row when another row sets it directly (your choice, or another row's own match, wins). Two rows that both
  // set the same product directly are a clash: you keep one and change or leave out the other.
  const { clashRows, clashWith, droppedEquivalents } = useMemo(() => {
    const direct = new Map<string, number[]>();
    for (const r of rows) {
      const p = productFor(r);
      if (p) direct.set(p.id, [...(direct.get(p.id) ?? []), r.rowNumber]);
    }
    const clashRows = new Set<number>();
    const clashWith = new Map<number, number[]>();
    for (const list of direct.values()) {
      if (list.length < 2) continue;
      for (const n of list) {
        clashRows.add(n);
        clashWith.set(n, list.filter((x) => x !== n));
      }
    }
    const droppedEquivalents = new Map<number, Product[]>();
    for (const r of rows) {
      if (choices[r.rowNumber] !== undefined || r.outcome !== "APPLY") continue;
      const dropped = r.equivalents.filter((e) => direct.has(e.id));
      if (dropped.length) droppedEquivalents.set(r.rowNumber, dropped);
    }
    return { clashRows, clashWith, droppedEquivalents };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, choices]);
  const dupeRows = clashRows;
  const visible = useMemo(() => {
    if (view === "all") return rows;
    if (view === "unusable") return rows.filter(unusable);
    if (view === "clash") return rows.filter((r) => clashRows.has(r.rowNumber));
    if (view === "save") return rows.filter((r) => productFor(r) !== null);
    return rows.filter((r) => needsPerson(r) && choices[r.rowNumber] === undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, view, choices, clashRows]);

  const toSave = rows.filter((r) => productFor(r) !== null && !dupeRows.has(r.rowNumber));
  const waiting = rows.filter((r) => needsPerson(r) && choices[r.rowNumber] === undefined).length;
  const choose = (rowNumber: number, c: Choice | null) => setChoices((prev) => { const next = { ...prev }; if (c === null) delete next[rowNumber]; else next[rowNumber] = c; return next; });

  async function apply() {
    if (!plan || !file) return;
    if (dupeRows.size > 0) return setError(`${dupeRows.size} rows set the same product as another row. Open "Same product twice", keep one row and change or leave out the other.`);
    const decisions = rows.flatMap((r): { rowNumber: number; productId: string | null }[] => {
      const c = choices[r.rowNumber];
      if (c === undefined) return [];
      if (c === "skip") return [{ rowNumber: r.rowNumber, productId: null }];
      // Choosing the product the engine already matched with HIGH confidence is not a decision.
      if (r.outcome === "APPLY" && r.product && c.id === r.product.id) return [];
      return [{ rowNumber: r.rowNumber, productId: c.id }];
    });
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.set("file", file);
    form.set("options", JSON.stringify({ target: targetBody(), effectiveFrom: from, saveAliases, sha256: plan.sha256, decisions }));
    const r = await post("/api/prices/sheet/apply", form);
    setBusy(false);
    if (!r.ok) return setError(r.message);
    const result = r.data as unknown as Applied;
    setApplied(result);
    toast.success(`${result.created + result.changed} ${isBuying ? "costs" : "prices"} saved`);
    onApplied();
  }

  const pages = Math.max(1, Math.ceil(visible.length / PAGE));
  const shown = visible.slice((page - 1) * PAGE, page * PAGE);
  const viewButton = (id: View, text: string, n: number) => (
    <button key={id} type="button" onClick={() => { setView(id); setPage(1); }} aria-pressed={view === id} className={`rounded-full border px-3 py-1 text-xs font-semibold ${view === id ? "border-[#28583F] bg-[#28583F] text-white" : "border-gray-200 text-gray-600 hover:bg-gray-50"}`}>{text} ({n})</button>
  );

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>Import a price book</DialogTitle>
          <DialogDescription>{applied ? "Done." : plan ? `${plan.fileName} → ${targetName}. Check the matches, then save.` : "Selling Prices book → a selling price list. Buying Costs book → Buying costs. The two are never mixed."}</DialogDescription>
        </DialogHeader>

        {!plan && !applied ? (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void readSheet(); }}>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1"><span className={label}>Where do these prices go?</span>
                <select value={target} onChange={(e) => setTarget(e.target.value)} className={`${field} block w-full`} aria-label="Destination">
                  {lists.map((l) => <option key={l.id} value={l.id}>Selling prices: {l.name} ({l.code}) → Unit Price</option>)}
                  <option value="BUYING">Buying costs (what Willsgrove pays) → Unit Cost</option>
                </select></label>
              <label className="space-y-1"><span className={label}>Prices apply from</span><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} required aria-label="Prices apply from" /></label>
            </div>
            <label className="block space-y-1"><span className={label}>Price book</span>
              <span className="flex items-center gap-3 rounded-lg border border-dashed border-gray-300 bg-gray-50 px-4 py-6 text-sm text-gray-600"><FileSpreadsheet size={20} className="text-gray-500" />
                <input type="file" accept=".csv,.xlsx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} aria-label="Price book file" /></span></label>
            <p className="text-xs text-gray-500">The Buying Costs book (ItemCode, Description, Avg_Cost) is matched by SAP code; its Avg_Selling_Price column is never used. The Selling Prices book (Order Code, Name, Supplier, Nett Cost) is matched by description. A book loaded into the wrong tab is refused. Prices of zero, missing or below 0.05 are listed and never saved. Prices are in USD, as written, with no VAT change.</p>
            {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
            <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!file || busy}>{busy ? <Loader2 size={14} className="animate-spin" /> : null}Read book</Button></div>
          </form>
        ) : null}

        {plan && !applied ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {[["Rows", plan.summary.records], ["Matched (high confidence)", plan.summary.apply], ["Need confirmation", plan.summary.confirm + plan.summary.conflicts], ["No safe product", plan.summary.unresolved], ["Not usable", plan.summary.invalid + plan.summary.duplicates]].map(([t, n]) => (
                <div key={String(t)} className="rounded-lg border border-gray-200 px-3 py-2"><div className="text-lg font-bold tabular-nums text-[#17251E]">{n}</div><div className="text-[11px] text-gray-500">{t}</div></div>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {viewButton("attention", "Needs you", waiting)}
              {clashRows.size > 0 ? viewButton("clash", "Same product twice", clashRows.size) : null}
              {viewButton("save", "Will be saved", toSave.length)}
              {viewButton("unusable", "Not usable", rows.filter(unusable).length)}
              {viewButton("all", "All rows", rows.length)}
            </div>
            <p className="text-xs text-gray-500"><strong>Matched</strong> rows are certain: the SAP code, a name you confirmed before, or the same product written another way (R/G = Royal Gala, P/KG = per kg, 1/2 = Half) with a unit that fits. Everything else waits for you: <strong>Confirm</strong> the proposed product, choose another, or leave the row out. Rows you do not decide are not saved.</p>
            {plan.ignoredColumns.length > 0 ? <p className="text-xs text-gray-500">Not read: {plan.ignoredColumns.map((c) => `${c.header} (${c.why})`).join("; ")}.</p> : null}
            {clashRows.size > 0 ? (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                <span><strong>{clashRows.size} rows</strong> set the same product as another row, so nothing can be saved yet. For each pair, keep the right row and press <strong>Change</strong> or <strong>Leave out</strong> on the other.</span>
                {view !== "clash" ? <button type="button" className="font-semibold underline" onClick={() => { setView("clash"); setPage(1); }}>Show them</button> : null}
              </div>
            ) : null}
            <div className="overflow-x-auto rounded-lg border border-gray-200">
              <table className="w-full text-sm">
                <thead className="bg-gray-50"><tr><th className={th}>Book row</th><th className={`${th} text-right`}>Book {isBuying ? "cost" : "price"}</th><th className={`${th} text-right`}>Now</th><th className={th}>Product</th></tr></thead>
                <tbody className="divide-y divide-gray-100">
                  {shown.map((r) => {
                    const c = choices[r.rowNumber];
                    const product = productFor(r);
                    return (
                      <tr key={r.rowNumber} className="align-top">
                        <td className="px-3 py-2">
                          <div className="font-medium text-[#17251E]">{r.name}</div>
                          <div className="text-xs text-gray-500">Row {r.rowNumber}{r.code ? ` · ${isBuying ? "SAP" : "order"} code ${r.code}` : ""}{r.method ? ` · ${METHOD_TEXT[r.method]}` : ""}{r.confidence ? ` · ${r.confidence.toLowerCase()} confidence` : ""}</div>
                          {r.problem ? <div className="mt-0.5 text-xs text-red-700">{r.problem}</div> : null}
                          {r.outcome !== "APPLY" && r.reasons.length > 0 ? <ul className="mt-0.5 list-disc pl-4 text-xs text-gray-500">{r.reasons.slice(0, 3).map((x, i) => <li key={i}>{x}</li>)}</ul> : null}
                          {r.flags.length > 0 ? <div className="mt-0.5 flex items-start gap-1 text-xs text-amber-800"><AlertTriangle size={12} className="mt-0.5 shrink-0" />{r.flags.join("; ")}</div> : null}
                        </td>
                        <td className="px-3 py-2 text-right font-semibold tabular-nums">{r.price ? money(r.price) : <span className="text-red-700">{r.rawPrice || "—"}</span>}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-gray-500">{product && r.product && product.id === r.product.id && r.current ? <>{money(r.current.price)}{r.current.source === "MANUAL" ? <div className="text-[10px] text-amber-700">entered by hand</div> : null}</> : "—"}</td>
                        <td className="min-w-72 px-3 py-2">
                          {unusable(r) ? (
                            <span className="text-xs text-gray-500">Not saved.</span>
                          ) : c === "skip" ? (
                            <div className="flex items-center gap-2 text-xs text-gray-500">Left out <button type="button" className="font-semibold text-[#28583F] underline" onClick={() => choose(r.rowNumber, null)}>Undo</button></div>
                          ) : product ? (
                            <div>
                              <div className="flex items-center justify-between gap-2"><span className="flex min-w-0 items-center gap-1.5"><CheckCircle2 size={14} className="shrink-0 text-emerald-600" /><span className="truncate">{product.name}</span><span className="shrink-0 text-xs text-gray-500">{product.code}{product.unit ? ` · ${product.unit}` : ""}</span>{dupeRows.has(r.rowNumber) ? <span className="shrink-0 text-xs font-semibold text-amber-700">also set by row {(clashWith.get(r.rowNumber) ?? []).join(", ")}</span> : null}</span>
                                <span className="flex shrink-0 gap-2 text-xs"><button type="button" className="font-semibold text-[#28583F] underline" onClick={() => choose(r.rowNumber, c ? null : "skip")}>{c ? "Change" : "Leave out"}</button></span></div>
                              {c === undefined && r.equivalents.length > 0 ? (() => {
                                const dropped = new Set((droppedEquivalents.get(r.rowNumber) ?? []).map((p) => p.id));
                                const kept = r.equivalents.filter((p) => !dropped.has(p.id));
                                return (
                                  <>
                                    {kept.length > 0 ? <div className="mt-1 text-[11px] text-sky-800">Same product under other SAP codes, also gets this price: {kept.map((p) => `${p.name} (${p.code})`).join(", ")}</div> : null}
                                    {dropped.size > 0 ? <div className="mt-1 text-[11px] text-gray-500">Not given this price (another row sets it): {r.equivalents.filter((p) => dropped.has(p.id)).map((p) => `${p.name} (${p.code})`).join(", ")}</div> : null}
                                  </>
                                );
                              })() : null}
                            </div>
                          ) : searching === r.rowNumber ? (
                            <div className="space-y-1"><ProductPicker value={null} onChange={(p) => { if (p) { choose(r.rowNumber, p); setSearching(null); } }} label="Search products" autoFocus /><button type="button" className="text-xs text-gray-500 underline" onClick={() => setSearching(null)}>Back</button></div>
                          ) : (
                            <div className="space-y-1.5">
                              {[...(r.product ? [{ productId: r.product.id, code: r.product.code, name: r.product.name, unit: r.product.unit, why: "proposed" }] : []), ...r.suggestions.filter((s) => s.productId !== r.product?.id)].slice(0, 4).map((cand, i) => (
                                <button key={cand.productId} type="button" onClick={() => choose(r.rowNumber, { id: cand.productId, code: cand.code, name: cand.name, unit: cand.unit })} className="flex w-full items-center justify-between gap-2 rounded-md border border-gray-200 px-2.5 py-1.5 text-left text-xs hover:border-[#28583F] hover:bg-emerald-50/40">
                                  <span className="min-w-0"><span className="block truncate">{cand.name}<span className="text-gray-500"> · {cand.code}{cand.unit ? ` · ${cand.unit}` : ""}</span></span>{cand.why !== "proposed" ? <span className="block truncate text-[10px] text-gray-500">{cand.why}</span> : null}</span>
                                  <span className="shrink-0 font-semibold text-[#28583F]">{i === 0 && r.product ? "Confirm" : "Use"}</span>
                                </button>
                              ))}
                              <div className="flex gap-3 text-xs"><button type="button" className="font-semibold text-[#28583F] underline" onClick={() => setSearching(r.rowNumber)}>Search another product</button><button type="button" className="text-gray-500 underline" onClick={() => choose(r.rowNumber, "skip")}>Leave out</button></div>
                              {r.unitOk === false ? <p className="text-[11px] text-amber-800">The product&apos;s unit does not fit what this {isBuying ? "cost" : "price"} is per. Correct the product&apos;s unit first if it is wrong.</p> : null}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {shown.length === 0 ? <tr><td colSpan={4} className="px-3 py-8 text-center text-sm text-gray-500">{view === "attention" ? "Nothing needs you. Every row is matched, decided or not usable." : "No rows here."}</td></tr> : null}
                </tbody>
              </table>
              <PaginationButtons info={{ page, pageSize: PAGE, totalItems: visible.length, totalPages: pages }} onPage={setPage} noun="rows" />
            </div>
            <label className="flex items-center gap-2 text-xs text-gray-600"><input type="checkbox" checked={saveAliases} onChange={(e) => setSaveAliases(e.target.checked)} /> Remember the products I choose here, so the next book with the same names matches by itself</label>
            {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-3">
              <p className="text-sm text-gray-600"><strong className="text-[#17251E]">{toSave.length}</strong> rows will be saved{clashRows.size > 0 ? <span className="font-semibold text-amber-800"> (blocked: {clashRows.size} rows set the same product)</span> : null}{toSave.some((r) => choices[r.rowNumber] === undefined && r.equivalents.length > 0) ? " (plus same-product SAP codes)" : ""} · {waiting} still need you (they will not be saved) · saved all together, or not at all</p>
              <div className="flex gap-2"><Button variant="ghost" onClick={() => { setPlan(null); setChoices({}); }}>Start over</Button><Button onClick={() => void apply()} disabled={busy || toSave.length === 0 || dupeRows.size > 0}>{busy ? <Loader2 size={14} className="animate-spin" /> : null}Save {toSave.length} {isBuying ? "costs" : "prices"}</Button></div>
            </div>
          </div>
        ) : null}

        {applied ? <Result applied={applied} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function Result({ applied, onClose }: { applied: Applied; onClose: () => void }) {
  const [page, setPage] = useState(1);
  const skipped = applied.outcomes.filter((o) => o.status === "SKIPPED");
  const slice = skipped.slice((page - 1) * PAGE, page * PAGE);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[["Added", applied.created], ["Changed", applied.changed], ["Already the same", applied.unchanged], ["Left for a person", applied.skipped]].map(([t, n]) => (
          <div key={String(t)} className="rounded-lg border border-gray-200 px-4 py-3"><div className="text-2xl font-bold tabular-nums text-[#17251E]">{n}</div><div className="text-xs text-gray-500">{t}</div></div>
        ))}
      </div>
      {skipped.length > 0 ? (
        <div className="overflow-hidden rounded-lg border border-amber-200">
          <table className="w-full text-sm"><thead className="bg-amber-50"><tr><th className={th}>Book row</th><th className={th}>Why it was not saved</th></tr></thead>
            <tbody className="divide-y divide-amber-100">{slice.map((p) => <tr key={p.rowNumber}><td className="px-3 py-2">{p.rowNumber}. {p.name}</td><td className="px-3 py-2 text-amber-900">{p.message}</td></tr>)}</tbody></table>
          <PaginationButtons info={{ page, pageSize: PAGE, totalItems: skipped.length, totalPages: Math.max(1, Math.ceil(skipped.length / PAGE)) }} onPage={setPage} noun="rows" />
        </div>
      ) : <p className="text-sm text-emerald-700">Every row with a usable price was saved.</p>}
      <div className="flex justify-end"><Button onClick={onClose}>Close</Button></div>
    </div>
  );
}
