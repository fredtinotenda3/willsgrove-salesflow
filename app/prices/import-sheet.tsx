"use client";

import { useMemo, useState } from "react";
import { CheckCircle2, FileSpreadsheet, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PaginationButtons } from "@/app/components/pagination";
import { api, money } from "./api";
import { ProductPicker, type PickedProduct } from "./product-picker";
import type { PriceListOption } from "./prices-client";

type Candidate = { productId: string; code: string; name: string; unit: string | null; score: number };
type Planned = {
  rowNumber: number;
  name: string;
  code: string | null;
  price: string;
  status: "MATCHED" | "SUGGESTED" | "CHOOSE";
  productId: string | null;
  product: { id: string; code: string; name: string; unit: string | null } | null;
  candidates: Candidate[];
  reason: string | null;
  current: { price: string; from: string } | null;
  alsoProducts: { id: string; code: string; name: string; unit: string | null }[];
};
type Plan = { fileName: string; rows: Planned[]; counts: Record<Planned["status"], number>; problems: { rowNumber: number; message: string }[] };
type Outcome = { name: string; status: "CREATED" | "CHANGED" | "UNCHANGED" | "FAILED"; message?: string };
type Applied = { outcomes: Outcome[]; created: number; changed: number; unchanged: number; failed: number };
type Choice = PickedProduct | "skip";
type View = "attention" | "suggested" | "matched" | "all";

const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Harare" });
const label = "text-xs font-medium text-gray-600";
const field = "h-9 rounded-md border border-gray-200 bg-white px-3 text-sm";
const th = "px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500";
const PAGE = 10;

/**
 * Import a price sheet in three steps: choose the file and where it goes,
 * review the matches, see the result. Nothing is saved until Apply, and only
 * rows with a confirmed product are saved. A suggestion is never applied
 * until a person accepts it.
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
  const targetName = isBuying ? "Buying costs" : (lists.find((l) => l.id === target)?.name ?? "price list");

  async function readSheet() {
    if (!file) return;
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.set("file", file);
    form.set("target", JSON.stringify(isBuying ? { kind: "BUYING" } : { kind: "SELLING", priceListId: target }));
    let r: { ok: boolean; message: string; data: Partial<Plan> };
    try {
      const response = await fetch("/api/prices/sheet/plan", { method: "POST", body: form });
      const data = (await response.json()) as Partial<Plan> & { success?: boolean; message?: string };
      r = { ok: response.ok && data.success === true, message: data.message ?? "The sheet could not be read.", data };
    } catch {
      r = { ok: false, message: "Could not reach the server.", data: {} };
    }
    setBusy(false);
    if (!r.ok || !r.data.rows) return setError(r.message);
    const loaded = r.data as Plan;
    setPlan(loaded);
    const initial: Record<number, Choice> = {};
    // Matched rows, and the closest-product suggestions, start accepted (ticked, and changeable) so one click saves them; rows with no clear product wait for a choice.
    for (const row of loaded.rows) {
      const c = row.candidates.find((x) => x.productId === row.productId);
      if (row.status === "MATCHED" && row.product) initial[row.rowNumber] = { id: row.product.id, code: row.product.code, name: row.product.name, unit: row.product.unit };
      else if (row.status === "SUGGESTED" && c) initial[row.rowNumber] = { id: c.productId, code: c.code, name: c.name, unit: c.unit };
    }
    setChoices(initial);
    setView(loaded.counts.CHOOSE > 0 ? "attention" : "suggested");
    setPage(1);
  }

  const rows = useMemo(() => plan?.rows ?? [], [plan]);
  const visible = useMemo(() => {
    if (view === "all") return rows;
    if (view === "matched") return rows.filter((r) => r.status === "MATCHED");
    if (view === "suggested") return rows.filter((r) => r.status === "SUGGESTED");
    // "Needs you": everything not yet confirmed and not skipped.
    return rows.filter((r) => choices[r.rowNumber] === undefined);
  }, [rows, view, choices]);
  // Two sheet rows can point to the same product. The first row (sheet order) keeps it; later ones are not saved and are marked.
  const dupeRows = new Set<number>();
  {
    const seen = new Set<string>();
    for (const r of rows) {
      const c = choices[r.rowNumber];
      if (!c || c === "skip") continue;
      if (seen.has(c.id)) dupeRows.add(r.rowNumber);
      else seen.add(c.id);
    }
  }

  const savable = (c: Choice | undefined): c is PickedProduct => c !== undefined && c !== "skip";
  const chosenCount = Object.entries(choices).filter(([n, c]) => savable(c) && !dupeRows.has(Number(n))).length;
  // A product with no selling unit still gets its cost; the unit is read from the name (or left UNSET) and can be corrected later.
  const noUnit = isBuying ? Object.values(choices).filter((c) => c !== "skip" && !c.unit).length : 0;
  const skipped = Object.values(choices).filter((c) => c === "skip").length;
  const waiting = rows.length - Object.keys(choices).length;
  const choose = (rowNumber: number, c: Choice | null) => setChoices((prev) => { const next = { ...prev }; if (c === null) delete next[rowNumber]; else next[rowNumber] = c; return next; });
  const acceptSuggestions = (only: Planned[]) => setChoices((prev) => { const next = { ...prev }; for (const r of only) { if (r.status !== "SUGGESTED" || next[r.rowNumber] !== undefined) continue; const c = r.candidates.find((x) => x.productId === r.productId) ?? r.candidates[0]; if (c) next[r.rowNumber] = { id: c.productId, code: c.code, name: c.name, unit: c.unit }; } return next; });

  async function apply() {
    if (!plan) return;
    const payload = plan.rows.flatMap((r) => { const c = choices[r.rowNumber]; return savable(c) && !dupeRows.has(r.rowNumber) ? [{ name: r.name, price: r.price, productId: c.id }] : []; });
    setBusy(true);
    setError(null);
    const r = await api<Applied>("/api/prices/sheet/apply", "POST", { target: isBuying ? { kind: "BUYING" } : { kind: "SELLING", priceListId: target }, effectiveFrom: from, saveAliases, rows: payload });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setApplied(r.data);
    toast.success(`${r.data.created + r.data.changed} prices saved`);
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
          <DialogTitle>Import a price sheet</DialogTitle>
          <DialogDescription>{applied ? "Done." : plan ? `${plan.fileName} → ${targetName}. Check the matches, then save.` : "Upload a .csv or .xlsx with a product name column and a price column."}</DialogDescription>
        </DialogHeader>

        {!plan && !applied ? (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void readSheet(); }}>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1"><span className={label}>Where do these prices go?</span>
                <select value={target} onChange={(e) => setTarget(e.target.value)} className={`${field} block w-full`} aria-label="Destination">
                  {lists.map((l) => <option key={l.id} value={l.id}>Selling prices: {l.name} ({l.code})</option>)}
                  <option value="BUYING">Buying costs (what Willsgrove pays)</option>
                </select></label>
              <label className="space-y-1"><span className={label}>Prices apply from</span><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} required aria-label="Prices apply from" /></label>
            </div>
            <label className="block space-y-1"><span className={label}>Price sheet</span>
              <span className="flex items-center gap-3 rounded-lg border border-dashed border-gray-300 bg-gray-50 px-4 py-6 text-sm text-gray-600"><FileSpreadsheet size={20} className="text-gray-400" />
                <input type="file" accept=".csv,.xlsx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} aria-label="Price sheet file" /></span></label>
            <p className="text-xs text-gray-500">Columns are found by their headings: a name (Product, Name, Item) and a price (Price, Cost, Buying Cost, Nett Cost). A code column is optional. Rows with a price of zero, or with no price, are skipped and listed. Prices are taken as written, in USD, with no VAT change.</p>
            {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
            <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!file || busy}>{busy ? <Loader2 size={14} className="animate-spin" /> : null}Read sheet</Button></div>
          </form>
        ) : null}

        {plan && !applied ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              {viewButton("attention", "Needs you", waiting)}
              {viewButton("suggested", "Suggested", plan.counts.SUGGESTED)}
              {viewButton("matched", "Matched", plan.counts.MATCHED)}
              {viewButton("all", "All rows", rows.length)}
              <Button size="sm" variant="outline" className="ml-auto" onClick={() => acceptSuggestions(rows)} disabled={plan.counts.SUGGESTED === 0}>Accept every suggestion</Button>
            </div>
            <p className="text-xs text-gray-500"><strong>Matched</strong> rows have the same name as a product, the same description written another way (R/G = Royal Gala, P/KG = Per Kg, 1/2 = Half), or a name you confirmed before. Every product whose description means the same gets the price too; it is listed under the row. <strong>Suggested</strong> rows are the closest product and start accepted: look them over and press Change on any that is wrong. Everything else needs you to choose a product or skip the row; rows left unchosen are not saved.</p>
            {plan.problems.length > 0 ? (
              <details className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900"><summary className="cursor-pointer font-semibold">{plan.problems.length} rows were left out of the sheet</summary>
                <ul className="mt-2 max-h-32 list-disc space-y-0.5 overflow-auto pl-5">{plan.problems.map((p) => <li key={p.rowNumber}>Row {p.rowNumber}: {p.message}</li>)}</ul></details>
            ) : null}
            <div className="overflow-x-auto rounded-lg border border-gray-200">
              <table className="w-full text-sm">
                <thead className="bg-gray-50"><tr><th className={th}>Sheet name</th><th className={`${th} text-right`}>New price</th><th className={`${th} text-right`}>Now</th><th className={th}>Product</th></tr></thead>
                <tbody className="divide-y divide-gray-100">
                  {shown.map((r) => {
                    const c = choices[r.rowNumber];
                    return (
                      <tr key={r.rowNumber} className="align-top">
                        <td className="px-3 py-2"><div className="font-medium text-[#17251E]">{r.name}</div>{r.code ? <div className="text-xs text-gray-400">{r.code}</div> : null}{r.status === "CHOOSE" && r.reason ? <div className="mt-0.5 text-xs text-gray-400">{r.reason}</div> : null}</td>
                        <td className="px-3 py-2 text-right font-semibold tabular-nums">{money(r.price)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-gray-500">{c && c !== "skip" && r.product && c.id === r.product.id && r.current ? money(r.current.price) : "—"}</td>
                        <td className="min-w-72 px-3 py-2">
                          {c === "skip" ? (
                            <div className="flex items-center gap-2 text-xs text-gray-500">Skipped <button type="button" className="font-semibold text-[#28583F] underline" onClick={() => choose(r.rowNumber, null)}>Undo</button></div>
                          ) : c ? (
                            <div className="flex items-center justify-between gap-2"><span className="flex min-w-0 items-center gap-1.5"><CheckCircle2 size={14} className="shrink-0 text-emerald-600" /><span className="truncate">{c.name}</span><span className="shrink-0 text-xs text-gray-400">{c.unit ?? ""}</span>{dupeRows.has(r.rowNumber) ? <span className="shrink-0 text-xs font-semibold text-amber-700">same product as an earlier row: not saved</span> : isBuying && !c.unit ? <span className="shrink-0 text-xs text-amber-700">unit from name</span> : null}</span><button type="button" className="shrink-0 text-xs font-semibold text-[#28583F] underline" onClick={() => choose(r.rowNumber, null)}>Change</button></div>
                          ) : null}
                          {c && c !== "skip" && r.product && c.id === r.product.id && r.alsoProducts.length > 0 ? (
                            <div className="mt-1 text-[11px] text-sky-800">Same description, also gets this price: {r.alsoProducts.map((p) => `${p.name} (${p.code})`).join(", ")}</div>
                          ) : null}
                          {c === "skip" || c ? null : searching === r.rowNumber ? (
                            <div className="space-y-1"><ProductPicker value={null} onChange={(p) => { if (p) { choose(r.rowNumber, p); setSearching(null); } }} label="Search products" autoFocus /><button type="button" className="text-xs text-gray-500 underline" onClick={() => setSearching(null)}>Back to suggestions</button></div>
                          ) : (
                            <div className="space-y-1.5">
                              {r.candidates.slice(0, 3).map((cand, i) => (
                                <button key={cand.productId} type="button" onClick={() => choose(r.rowNumber, { id: cand.productId, code: cand.code, name: cand.name, unit: cand.unit })} className="flex w-full items-center justify-between gap-2 rounded-md border border-gray-200 px-2.5 py-1.5 text-left text-xs hover:border-[#28583F] hover:bg-emerald-50/40">
                                  <span className="truncate">{cand.name}{cand.unit ? <span className="text-gray-400"> · {cand.unit}</span> : null}</span>
                                  <span className="shrink-0 font-semibold text-[#28583F]">{i === 0 && r.status === "SUGGESTED" ? "Accept" : "Use"}</span>
                                </button>
                              ))}
                              <div className="flex gap-3 text-xs"><button type="button" className="font-semibold text-[#28583F] underline" onClick={() => setSearching(r.rowNumber)}>Search another product</button><button type="button" className="text-gray-500 underline" onClick={() => choose(r.rowNumber, "skip")}>Skip this row</button></div>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {shown.length === 0 ? <tr><td colSpan={4} className="px-3 py-8 text-center text-sm text-gray-500">{view === "attention" ? "Nothing needs you. Every row is matched, accepted or skipped." : "No rows here."}</td></tr> : null}
                </tbody>
              </table>
              <PaginationButtons info={{ page, pageSize: PAGE, totalItems: visible.length, totalPages: pages }} onPage={setPage} noun="rows" />
            </div>
            <label className="flex items-center gap-2 text-xs text-gray-600"><input type="checkbox" checked={saveAliases} onChange={(e) => setSaveAliases(e.target.checked)} /> Remember these matches, so the next sheet with the same names matches by itself</label>
            {dupeRows.size > 0 ? <p className="text-sm text-amber-700">{dupeRows.size} sheet row(s) point to a product that an earlier row already uses. Only the first is saved; the marked ones are left out (change or skip them if the earlier row is the wrong one).</p> : null}
            {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-3">
              <p className="text-sm text-gray-600"><strong className="text-[#17251E]">{chosenCount}</strong> will be saved · {skipped} skipped · {waiting} still need a choice (they will not be saved){noUnit > 0 ? ` · ${noUnit} products have no selling unit yet; their cost is saved with the best unit read from the name (EA if it does not say)` : ""}</p>
              <div className="flex gap-2"><Button variant="ghost" onClick={() => { setPlan(null); setChoices({}); }}>Start over</Button><Button onClick={() => void apply()} disabled={busy || chosenCount === 0}>{busy ? <Loader2 size={14} className="animate-spin" /> : null}Save {chosenCount} {isBuying ? "costs" : "prices"}</Button></div>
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
  const problems = applied.outcomes.filter((o) => o.status === "FAILED");
  const slice = problems.slice((page - 1) * PAGE, page * PAGE);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[["Added", applied.created], ["Changed", applied.changed], ["Already the same", applied.unchanged], ["Not saved", applied.failed]].map(([t, n]) => (
          <div key={String(t)} className="rounded-lg border border-gray-200 px-4 py-3"><div className="text-2xl font-bold tabular-nums text-[#17251E]">{n}</div><div className="text-xs text-gray-500">{t}</div></div>
        ))}
      </div>
      {problems.length > 0 ? (
        <div className="overflow-hidden rounded-lg border border-red-200">
          <table className="w-full text-sm"><thead className="bg-red-50"><tr><th className={th}>Sheet name</th><th className={th}>Why it was not saved</th></tr></thead>
            <tbody className="divide-y divide-red-100">{slice.map((p, i) => <tr key={`${p.name}-${i}`}><td className="px-3 py-2">{p.name}</td><td className="px-3 py-2 text-red-800">{p.message}</td></tr>)}</tbody></table>
          <PaginationButtons info={{ page, pageSize: PAGE, totalItems: problems.length, totalPages: Math.max(1, Math.ceil(problems.length / PAGE)) }} onPage={setPage} noun="rows" />
        </div>
      ) : <p className="text-sm text-emerald-700">Every confirmed row was saved.</p>}
      <div className="flex justify-end"><Button onClick={onClose}>Close</Button></div>
    </div>
  );
}
