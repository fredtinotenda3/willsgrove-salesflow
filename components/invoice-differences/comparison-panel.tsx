"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Clock, HelpCircle, Loader2, MinusCircle } from "lucide-react";
import { DIFFERENCE_REASONS, NEEDS_ATTENTION, NOTE_REQUIRED, REASON_LABELS, STATUS_LABELS, type DifferenceReason, type LineStatus } from "@/lib/invoice-differences/core";
import type { OrderComparison, OrderLineComparison } from "@/lib/invoice-differences/service";

/**
 * Milestone 51 -- "Ordered, picked, invoiced" on the order page: per line the three quantities, the picking shortage
 * follow-up (from picking), and the invoicing difference with its recorded reason. People allowed to verify invoices
 * can record a reason on a line that needs one. Status is always words plus an icon, never colour alone.
 */
const ICON: Record<LineStatus, typeof CheckCircle2> = {
  NOT_PICKED: Clock,
  NOTHING_PICKED: MinusCircle,
  AWAITING_INVOICE: Clock,
  FULLY_INVOICED: CheckCircle2,
  EXPLAINED: CheckCircle2,
  UNEXPLAINED: AlertTriangle,
  OVER_INVOICED: AlertTriangle,
  REASON_OUTDATED: AlertTriangle,
  UNIT_DIFFERS: HelpCircle,
};
const TONE: Record<LineStatus, string> = {
  NOT_PICKED: "text-[#5E6B63]",
  NOTHING_PICKED: "text-[#5E6B63]",
  AWAITING_INVOICE: "text-[#5E6B63]",
  FULLY_INVOICED: "text-emerald-800",
  EXPLAINED: "text-emerald-800",
  UNEXPLAINED: "text-amber-900",
  OVER_INVOICED: "text-red-800",
  REASON_OUTDATED: "text-amber-900",
  UNIT_DIFFERS: "text-amber-900",
};
const SHORTAGE_STATUS: Record<string, string> = {
  PENDING_DECISION: "waiting for the customer's decision",
  AWAITING_SUPPLY: "waiting for supply",
  PARTIALLY_CANCELLED: "partly cancelled by the customer",
  FULLY_CANCELLED: "cancelled by the customer",
  CONFIRMED_LOST: "confirmed lost",
  RESOLVED: "resolved",
};

const q = (v: string | null) => (v === null ? "—" : Number(v).toLocaleString("en-GB", { maximumFractionDigits: 4 }));
const money = (v: string | null, c: string | null) => (v === null ? "—" : `${c ?? ""} ${Number(v).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`.trim());

/** M77: an invoiced item the customer did not order (a substitute or an extra) is settled where it is seen. */
function NotOrdered({ lineId }: { lineId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function settle() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/invoice-reconciliation/lines/${lineId}/cannot-link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note: "Not ordered: a substitute or an added product on the invoice." }) });
      const d = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string };
      if (!res.ok || !d.success) return setError(d.message ?? "Could not record this.");
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" onClick={settle} disabled={busy} className="ml-2 rounded border border-[#D9E2D3] px-1.5 py-0.5 text-[11px] font-semibold text-[#173D2E] hover:bg-[#EEF3EF] disabled:opacity-50">
        {busy ? "Saving" : "Not ordered, keep it"}
      </button>
      {error ? <span role="alert" className="ml-1 text-[11px] text-red-800">{error}</span> : null}
    </>
  );
}

function ReasonForm({ line, onDone }: { line: OrderLineComparison; onDone: () => void }) {
  const router = useRouter();
  const [reason, setReason] = useState<DifferenceReason | "">(line.latest?.reason ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/order-lines/${line.orderLineId}/invoice-difference`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason, note: note.trim() || null }) });
      const d = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string };
      if (!res.ok || !d.success) return setError(d.message ?? "Could not save.");
      onDone();
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }
  const needsNote = reason !== "" && NOTE_REQUIRED.has(reason);
  return (
    <div className="mt-2 space-y-2 rounded-lg border border-[#E8EBE6] bg-[#F7F8F6] p-3">
      <label className="block text-[11px] font-semibold text-[#5E6B63]">
        Why does the invoiced quantity differ?
        <select value={reason} onChange={(e) => setReason(e.target.value as DifferenceReason)} className="mt-0.5 w-full rounded-md border border-[#D9E2D3] bg-white px-2 py-1.5 text-xs">
          <option value="">Choose a reason…</option>
          {DIFFERENCE_REASONS.map((r) => (
            <option key={r} value={r}>
              {REASON_LABELS[r]}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-[11px] font-semibold text-[#5E6B63]">
        Note {needsNote ? "(required)" : "(optional)"}
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className="mt-0.5 w-full rounded-md border border-[#D9E2D3] bg-white px-2 py-1.5 text-xs" />
      </label>
      {error ? <p role="alert" className="text-xs text-red-800">{error}</p> : null}
      <div className="flex gap-2">
        <button type="button" onClick={save} disabled={busy || reason === "" || (needsNote && note.trim().length < 5)} className="inline-flex items-center gap-1 rounded-md bg-[#173D2E] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
          {busy ? <Loader2 size={12} className="animate-spin" /> : null} Save reason
        </button>
        <button type="button" onClick={onDone} className="rounded-md px-3 py-1.5 text-xs text-[#5E6B63] hover:underline">
          Cancel
        </button>
      </div>
    </div>
  );
}

export function InvoiceComparisonPanel({ comparison, canExplain }: { comparison: OrderComparison; canExplain: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const c = comparison;
  // M57: an invoice-first order is compared with what was ORDERED -- there is no picking column.
  const invoiceFirst = c.sentToInvoicingAt !== null;
  return (
    <section aria-labelledby="ordered-invoiced" className="rounded-xl border border-[#E8EBE6] bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8EBE6] px-5 py-3">
        <h3 id="ordered-invoiced" className="text-sm font-semibold text-[#17251E]">
          {invoiceFirst ? "Ordered vs invoiced" : "Ordered, picked, invoiced"}
        </h3>
        <p className={`text-xs ${c.needsAttention > 0 ? "font-semibold text-amber-900" : "text-[#5E6B63]"}`}>
          {c.needsAttention > 0 ? `${c.needsAttention} item${c.needsAttention === 1 ? "" : "s"} need a reason or a check` : c.hasInvoice ? "Every difference is explained" : "No SAP invoice yet"}
        </p>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-left text-xs">
          <thead className="bg-[#F7F8F6] text-[10px] uppercase tracking-wide text-[#5E6B63]">
            <tr>
              <th className="px-4 py-2">Line</th>
              <th className="px-3 py-2 text-right">Ordered</th>
              {invoiceFirst ? null : <th className="px-3 py-2 text-right">Picked</th>}
              <th className="px-3 py-2 text-right">Invoiced</th>
              <th className="px-3 py-2 text-right">{invoiceFirst ? "Ordered, not invoiced" : "Picked, not invoiced"}</th>
              <th className="px-4 py-2">Status and reason</th>
            </tr>
          </thead>
          <tbody>
            {c.lines.map((l) => {
              const Icon = ICON[l.status];
              const attention = NEEDS_ATTENTION.has(l.status);
              return (
                <tr key={l.orderLineId} className="border-t border-[#F0F2EE] align-top">
                  <td className="px-4 py-2.5">
                    <span className="font-semibold text-[#17251E]">
                      {l.lineNumber}. {l.description}
                    </span>
                    {l.sapItemCode ? <span className="ml-1 font-mono text-[#5E6B63]">{l.sapItemCode}</span> : null}
                    {l.shortage && Number(l.shortage.unavailable) > 0 ? (
                      <span className="mt-0.5 block text-[11px] text-[#5E6B63]">
                        Short at picking: {q(l.shortage.unavailable)} {l.unit} -- {SHORTAGE_STATUS[l.shortage.status] ?? l.shortage.status.toLowerCase()}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{q(l.ordered)} {l.unit}</td>
                  {invoiceFirst ? null : <td className="px-3 py-2.5 text-right tabular-nums">{q(l.picked)}</td>}
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {q(l.invoiced)}
                    {l.invoiceUnits.length > 0 && l.invoiceUnits.some((u) => u.toUpperCase() !== (l.unit ?? "").toUpperCase()) ? <span className="ml-1 text-amber-900">({l.invoiceUnits.join(", ")})</span> : null}
                  </td>
                  <td className={`px-3 py-2.5 text-right tabular-nums ${l.invoiceGap !== "0" && (invoiceFirst || l.picked !== null) ? "font-semibold" : ""}`}>{l.picked === null && !invoiceFirst ? "—" : q(l.invoiceGap)}</td>
                  <td className="px-4 py-2.5">
                    <span className={`inline-flex items-center gap-1 font-semibold ${TONE[l.status]}`}>
                      <Icon size={13} aria-hidden /> {STATUS_LABELS[l.status]}
                    </span>
                    {l.latest ? (
                      <span className="mt-0.5 block text-[11px] text-[#5E6B63]">
                        {REASON_LABELS[l.latest.reason]}
                        {l.latest.note ? ` -- ${l.latest.note}` : ""} · {l.latest.byName}, {new Date(l.latest.at).toLocaleDateString("en-GB", { timeZone: "Africa/Harare" })}
                        {l.historyCount > 1 ? ` · ${l.historyCount - 1} earlier` : ""}
                      </span>
                    ) : null}
                    {canExplain && !c.comparedAt && (attention || l.status === "EXPLAINED") && open !== l.orderLineId && l.status !== "UNIT_DIFFERS" ? (
                      <button type="button" onClick={() => setOpen(l.orderLineId)} className="mt-1 block text-[11px] font-semibold text-[#28583F] hover:underline">
                        {l.latest ? "Change reason" : "Record reason"}
                      </button>
                    ) : null}
                    {open === l.orderLineId ? <ReasonForm line={l} onDone={() => setOpen(null)} /> : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {c.extras.length > 0 ? (
        <div className="border-t border-[#E8EBE6] px-5 py-3">
          <p className="flex items-center gap-1 text-xs font-semibold text-amber-900">
            <MinusCircle size={13} aria-hidden /> On the invoice but not on this order
          </p>
          <ul className="mt-1 space-y-0.5 text-xs text-[#17251E]">
            {c.extras.map((e) => (
              <li key={`${e.invoiceId}-${e.lineNumber}`}>
                <Link href={`/invoice-reconciliation/${e.invoiceId}`} className="font-mono hover:underline">
                  {e.sapDocNum}
                </Link>{" "}
                line {e.lineNumber}: {e.sapItemCode ?? "no code"} {e.description} · {q(e.quantity)} {e.unit} ({e.why === "not matched" ? "not matched to an order line" : "matched to another order"})
                {canExplain && !c.comparedAt && e.why === "not matched" ? <NotOrdered lineId={e.invoiceLineId} /> : null}
              </li>
            ))}
          </ul>
          <p className="mt-1 text-[11px] text-[#5E6B63]">An invoice with many of these is usually on the wrong order: open it and change its order. A single one that the customer did not order is settled with the button; one that answers an order line is matched on the invoice page.</p>
        </div>
      ) : null}

      {c.notOrdered.length > 0 ? (
        <div className="border-t border-[#E8EBE6] px-5 py-3">
          <p className="text-xs font-semibold text-[#17251E]">Invoiced but not ordered ({c.notOrdered.length})</p>
          <ul className="mt-1 space-y-0.5 text-xs text-[#17251E]">
            {c.notOrdered.map((e) => (
              <li key={e.invoiceLineId}>
                <Link href={`/invoice-reconciliation/${e.invoiceId}`} className="font-mono hover:underline">{e.sapDocNum}</Link> {e.sapItemCode ?? "no code"} {e.description} · {q(e.quantity)} {e.unit}
              </li>
            ))}
          </ul>
          <p className="mt-1 text-[11px] text-[#5E6B63]">A substitute or an added product. If one of these stood in for a short line above, that line is still counted as not supplied.</p>
        </div>
      ) : null}

      {c.invoices.length > 0 ? (
        <div className="border-t border-[#E8EBE6] px-5 py-3">
          <p className="text-xs font-semibold text-[#17251E]">SAP invoices for this order</p>
          <ul className="mt-1 space-y-1 text-xs">
            {c.invoices.map((i) => (
              <li key={i.id} className={i.cancelled ? "text-[#5E6B63] line-through decoration-1" : ""}>
                <Link href={`/invoice-reconciliation/${i.id}`} className="font-mono font-semibold text-[#173D2E] hover:underline">
                  {i.sapDocNum}
                </Link>{" "}
                {i.invoiceDate ?? "no date"} · {i.source === "DOCUMENT_UPLOAD" ? "uploaded and verified" : i.source === "CSV_IMPORT" ? "SAP CSV import" : "typed in SalesFlow (not an SAP document)"} · net {money(i.net, i.currencyCode)}, VAT {money(i.vat, i.currencyCode)}
                {Number(i.credited) > 0 ? ` · credited ${money(i.credited, i.currencyCode)}` : ""}
                {i.cancelled ? <span className="ml-1 no-underline">(cancelled -- not counted)</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
