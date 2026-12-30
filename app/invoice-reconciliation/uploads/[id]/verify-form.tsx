"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Info, Loader2, Plus, RefreshCw, Trash2, XCircle } from "lucide-react";
import type { InvoiceReading, InvoiceReadingLine } from "@/lib/invoice-documents/reading";
import { checkReading, computeMoney, fromScaled, toScaled } from "@/lib/invoice-documents/checks";
import type { CustomerProposal, NativeRecord, OrderProposal } from "@/lib/invoice-documents/service";

/**
 * Milestone 50 -- the verify screen. The document on the left, what was read on the right, editable. The checks run
 * live as you type (and again on the server when saving). The customer comes from the customer code; the order is
 * proposed only when the Reference equals that customer's PO reference, and you confirm it, choose another of that
 * customer's orders, or leave it unlinked.
 */
type Props = {
  docId: string;
  fileUrl: string;
  mimeType: string;
  initial: InvoiceReading;
  readError: string | null;
  canVerify: boolean;
};

const input = "w-full rounded-md border border-[#D9E2D3] bg-white px-2 py-1 text-xs text-[#17251E] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E]";
const blankLine = (n: number): InvoiceReadingLine => ({ lineNumber: n, itemCode: null, description: null, quantity: null, unit: null, unitPrice: null, discount: "0.00", vat: "0.00", lineTotal: null, confidence: null });
const nz = (v: string) => (v.trim() === "" ? null : v.trim());

function Field({ label, value, onChange, mono = false }: { label: string; value: string | null; onChange: (v: string | null) => void; mono?: boolean }) {
  return (
    <label className="block text-[11px] font-semibold text-[#5E6B63]">
      {label}
      <input className={`${input} mt-0.5 ${mono ? "font-mono" : ""}`} value={value ?? ""} onChange={(e) => onChange(nz(e.target.value))} />
    </label>
  );
}

export function VerifyForm({ docId, fileUrl, mimeType, initial, readError, canVerify }: Props) {
  const router = useRouter();
  const [r, setR] = useState<InvoiceReading>(initial);
  const [customer, setCustomer] = useState<CustomerProposal | null>(null);
  const [orders, setOrders] = useState<OrderProposal | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [recordsFor, setRecordsFor] = useState<{ orderId: string; records: NativeRecord[] } | null>(null);
  const [ack, setAck] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<null | "verify" | "reject" | "reread">(null);
  const [error, setError] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [showReject, setShowReject] = useState(false);

  const records = orderId && recordsFor?.orderId === orderId ? recordsFor.records : [];
  const checks = useMemo(() => checkReading(r), [r]);
  const money = useMemo(() => computeMoney(r), [r]);
  const set = <K extends keyof InvoiceReading>(k: K, v: InvoiceReading[K]) => setR((p) => ({ ...p, [k]: v }));
  const setLine = (i: number, k: keyof InvoiceReadingLine, v: string | null) =>
    setR((p) => ({ ...p, lines: p.lines.map((l, j) => (j === i ? { ...l, [k]: k === "lineNumber" ? (v === null ? null : Number.parseInt(v, 10) || null) : v } : l)) }));

  // Customer and order proposal: refreshed when the customer code or the reference changes.
  const key = `${r.customerCode ?? ""}|${r.reference ?? ""}|${r.customerName ?? ""}`;
  useEffect(() => {
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/invoice-documents/${docId}/proposal`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reading: r }), signal: ctrl.signal });
        const d = (await res.json()) as { success?: boolean; proposal?: { customer: CustomerProposal; orders: OrderProposal } };
        if (d.success && d.proposal) {
          setCustomer(d.proposal.customer);
          setOrders(d.proposal.orders);
          setOrderId(d.proposal.orders.proposedOrderId);
        }
      } catch {
        /* aborted or offline: the proposal panel says so below */
      }
    }, 400);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh only when the identifying fields change
  }, [key, docId]);

  // SalesFlow-typed invoice records on the chosen order (they are replaced when this invoice is saved).
  useEffect(() => {
    if (!orderId) return;
    const ctrl = new AbortController();
    fetch(`/api/invoice-documents/${docId}/proposal`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reading: r, orderId }), signal: ctrl.signal })
      .then((res) => res.json())
      .then((d: { success?: boolean; records?: NativeRecord[] }) => setRecordsFor({ orderId, records: d.success ? (d.records ?? []) : [] }))
      .catch(() => undefined);
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the chosen order matters here
  }, [orderId, docId]);

  async function post(path: string, body: unknown) {
    const res = await fetch(`/api/invoice-documents/${docId}/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { res, data: (await res.json().catch(() => ({}))) as { success?: boolean; message?: string; sapInvoiceId?: string } };
  }

  async function verify() {
    setError(null);
    setBusy("verify");
    try {
      const { res, data } = await post("verify", { reading: r, orderId, acknowledgeMismatches: ack, note: nz(note) });
      if (!res.ok || !data.success) return setError(data.message ?? "Could not save.");
      router.push(`/invoice-reconciliation/${data.sapInvoiceId}`);
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(null);
    }
  }

  async function reject() {
    setError(null);
    setBusy("reject");
    try {
      const { res, data } = await post("reject", { reason: rejectReason });
      if (!res.ok || !data.success) return setError(data.message ?? "Could not reject.");
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  async function reread() {
    setBusy("reread");
    try {
      const { res, data } = await post("read", {});
      if (!res.ok || !data.success) return setError(data.message ?? "Could not read it again.");
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  const needsAck = checks.mismatches.length > 0;
  const canSave = canVerify && checks.blocking.length === 0 && (!needsAck || (ack && note.trim().length >= 10)) && customer?.found === true && !records.some((x) => !x.replaceable);
  const fmt = (v: string | null) => (v === null ? "—" : fromScaled(toScaled(v)!));

  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <section aria-label="Original document" className="rounded-xl border border-[#E8EBE6] bg-white p-2 xl:sticky xl:top-24 xl:h-[calc(100vh-8rem)]">
        {mimeType === "application/pdf" ? (
          <object data={fileUrl} type="application/pdf" className="h-[70vh] w-full rounded-lg xl:h-full" aria-label="The uploaded invoice">
            <p className="p-4 text-sm">
              Your browser cannot show the PDF here.{" "}
              <a href={fileUrl} target="_blank" rel="noreferrer" className="font-semibold text-[#28583F] underline">
                Open it in a new tab
              </a>
              .
            </p>
          </object>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- a private, authorised file stream, not a static asset
          <img src={fileUrl} alt="The uploaded invoice" className="max-h-full w-full rounded-lg object-contain" />
        )}
      </section>

      <div className="space-y-5">
        {readError ? (
          <p className="flex gap-2 rounded-lg border border-orange-200 bg-orange-50 px-4 py-3 text-sm text-orange-900">
            <Info size={16} className="mt-0.5 shrink-0" aria-hidden /> {readError}
          </p>
        ) : null}

        <section aria-labelledby="hdr" className="space-y-3 rounded-xl border border-[#E8EBE6] bg-white p-4">
          <div className="flex items-center justify-between">
            <h3 id="hdr" className="text-sm font-semibold text-[#17251E]">
              Invoice
            </h3>
            {canVerify ? (
              <button type="button" onClick={reread} disabled={busy !== null} className="inline-flex items-center gap-1 text-xs font-semibold text-[#28583F] hover:underline disabled:opacity-50">
                {busy === "reread" ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />} Read again
              </button>
            ) : null}
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <label className="block text-[11px] font-semibold text-[#5E6B63]">
              Document type
              <select className={`${input} mt-0.5`} value={r.documentType} onChange={(e) => set("documentType", e.target.value as InvoiceReading["documentType"])}>
                <option value="FISCAL_TAX_INVOICE">Fiscal tax invoice</option>
                <option value="TAX_INVOICE">Tax invoice</option>
                <option value="CREDIT_NOTE">Credit note</option>
                <option value="OTHER">Something else</option>
              </select>
            </label>
            <Field label="Invoice number" value={r.invoiceNumber} onChange={(v) => set("invoiceNumber", v)} mono />
            <Field label="Date (dd/mm/yyyy)" value={r.invoiceDate} onChange={(v) => set("invoiceDate", v)} />
            <Field label="Reference (customer PO)" value={r.reference} onChange={(v) => set("reference", v)} mono />
            <Field label="Customer code" value={r.customerCode} onChange={(v) => set("customerCode", v)} mono />
            <Field label="Currency" value={r.currency} onChange={(v) => set("currency", v?.toUpperCase() ?? null)} />
            <div className="col-span-2 sm:col-span-3">
              <Field label="Customer name as printed" value={r.customerName} onChange={(v) => set("customerName", v)} />
            </div>
            <div className="col-span-2 sm:col-span-3">
              <Field label="Address as printed" value={r.customerAddress} onChange={(v) => set("customerAddress", v)} />
            </div>
            <Field label="Sub total (ex VAT)" value={r.subTotal} onChange={(v) => set("subTotal", v)} mono />
            <Field label="VAT total" value={r.vatTotal} onChange={(v) => set("vatTotal", v)} mono />
            <Field label="Discount" value={r.discountTotal} onChange={(v) => set("discountTotal", v)} mono />
            <Field label="Total (incl. VAT)" value={r.total} onChange={(v) => set("total", v)} mono />
            <div className="col-span-2">
              <Field label="Fiscal verification code" value={r.fiscalVerificationCode} onChange={(v) => set("fiscalVerificationCode", v)} mono />
            </div>
          </div>
        </section>

        <section aria-labelledby="lines" className="rounded-xl border border-[#E8EBE6] bg-white">
          <div className="flex items-center justify-between border-b border-[#E8EBE6] px-4 py-2.5">
            <h3 id="lines" className="text-sm font-semibold text-[#17251E]">
              Lines ({r.lines.length})
            </h3>
            <button type="button" onClick={() => setR((p) => ({ ...p, lines: [...p.lines, blankLine(p.lines.length + 1)] }))} className="inline-flex items-center gap-1 text-xs font-semibold text-[#28583F] hover:underline">
              <Plus size={12} /> Add line
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-left text-xs">
              <thead className="bg-[#F7F8F6] text-[10px] uppercase tracking-wide text-[#5E6B63]">
                <tr>
                  <th className="px-2 py-2">#</th>
                  <th className="px-2 py-2">Item</th>
                  <th className="px-2 py-2">Description</th>
                  <th className="px-2 py-2">Qty</th>
                  <th className="px-2 py-2">Unit</th>
                  <th className="px-2 py-2">Price</th>
                  <th className="px-2 py-2">Disc.</th>
                  <th className="px-2 py-2">VAT</th>
                  <th className="px-2 py-2">Total</th>
                  <th className="px-2 py-2 text-right">Net</th>
                  <th className="px-2 py-2" />
                </tr>
              </thead>
              <tbody>
                {r.lines.map((l, i) => {
                  const flagged = [...checks.blocking, ...checks.mismatches, ...checks.notes].some((c) => c.line === (l.lineNumber ?? i + 1));
                  return (
                    <tr key={i} className={`border-t border-[#F0F2EE] ${flagged ? "bg-amber-50/60" : ""}`}>
                      <td className="w-10 px-1 py-1"><input aria-label={`Line ${i + 1} number`} className={input} value={l.lineNumber ?? ""} onChange={(e) => setLine(i, "lineNumber", nz(e.target.value))} /></td>
                      <td className="w-20 px-1 py-1"><input aria-label={`Line ${i + 1} item code`} className={`${input} font-mono`} value={l.itemCode ?? ""} onChange={(e) => setLine(i, "itemCode", nz(e.target.value))} /></td>
                      <td className="min-w-[200px] px-1 py-1"><input aria-label={`Line ${i + 1} description`} className={input} value={l.description ?? ""} onChange={(e) => setLine(i, "description", nz(e.target.value))} /></td>
                      <td className="w-20 px-1 py-1"><input aria-label={`Line ${i + 1} quantity`} className={`${input} text-right tabular-nums`} value={l.quantity ?? ""} onChange={(e) => setLine(i, "quantity", nz(e.target.value))} /></td>
                      <td className="w-16 px-1 py-1"><input aria-label={`Line ${i + 1} unit`} className={input} value={l.unit ?? ""} onChange={(e) => setLine(i, "unit", nz(e.target.value)?.toUpperCase() ?? null)} /></td>
                      <td className="w-20 px-1 py-1"><input aria-label={`Line ${i + 1} price`} className={`${input} text-right tabular-nums`} value={l.unitPrice ?? ""} onChange={(e) => setLine(i, "unitPrice", nz(e.target.value))} /></td>
                      <td className="w-16 px-1 py-1"><input aria-label={`Line ${i + 1} discount`} className={`${input} text-right tabular-nums`} value={l.discount ?? ""} onChange={(e) => setLine(i, "discount", nz(e.target.value))} /></td>
                      <td className="w-16 px-1 py-1"><input aria-label={`Line ${i + 1} VAT`} className={`${input} text-right tabular-nums`} value={l.vat ?? ""} onChange={(e) => setLine(i, "vat", nz(e.target.value))} /></td>
                      <td className="w-20 px-1 py-1"><input aria-label={`Line ${i + 1} total`} className={`${input} text-right tabular-nums`} value={l.lineTotal ?? ""} onChange={(e) => setLine(i, "lineTotal", nz(e.target.value))} /></td>
                      <td className="w-20 px-2 py-1 text-right tabular-nums text-[#5E6B63]">{money.lines[i] ? fmt(money.lines[i]!.net) : "—"}</td>
                      <td className="w-8 px-1 py-1">
                        <button type="button" aria-label={`Remove line ${i + 1}`} onClick={() => setR((p) => ({ ...p, lines: p.lines.filter((_, j) => j !== i) }))} className="rounded p-1 text-[#5E6B63] hover:bg-red-50 hover:text-red-700">
                          <Trash2 size={13} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="border-t border-[#E8EBE6] text-xs font-semibold">
                <tr>
                  <td colSpan={7} className="px-2 py-2 text-right text-[#5E6B63]">From the lines</td>
                  <td className="px-2 py-2 text-right tabular-nums">{fmt(money.tax)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{fmt(money.gross)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{fmt(money.net)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        </section>

        <section aria-labelledby="chk" className="space-y-2 rounded-xl border border-[#E8EBE6] bg-white p-4">
          <h3 id="chk" className="text-sm font-semibold text-[#17251E]">
            Checks
          </h3>
          {checks.blocking.length + checks.mismatches.length + checks.notes.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-emerald-800">
              <CheckCircle2 size={15} aria-hidden /> Every number agrees.
            </p>
          ) : null}
          <ul className="space-y-1 text-xs">
            {checks.blocking.map((c, i) => (
              <li key={`b${i}`} className="flex gap-2 text-red-800"><XCircle size={13} className="mt-0.5 shrink-0" aria-hidden /><span><span className="font-semibold">Must fix: </span>{c.message}</span></li>
            ))}
            {checks.mismatches.map((c, i) => (
              <li key={`m${i}`} className="flex gap-2 text-amber-900"><AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden /><span><span className="font-semibold">Does not add up: </span>{c.message}</span></li>
            ))}
            {checks.notes.map((c, i) => (
              <li key={`n${i}`} className="flex gap-2 text-[#5E6B63]"><Info size={13} className="mt-0.5 shrink-0" aria-hidden /><span>{c.message}</span></li>
            ))}
          </ul>
          {needsAck ? (
            <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5" />
                <span>I checked these against the document and it really prints them this way.</span>
              </label>
              <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000} placeholder="Why (at least 10 characters)" aria-label="Why the numbers are accepted" className={input} />
            </div>
          ) : null}
        </section>

        <section aria-labelledby="match" className="space-y-3 rounded-xl border border-[#E8EBE6] bg-white p-4">
          <h3 id="match" className="text-sm font-semibold text-[#17251E]">
            Customer and order
          </h3>
          {!customer ? (
            <p className="text-xs text-[#5E6B63]">Looking up the customer code…</p>
          ) : !customer.found ? (
            <p className="text-xs text-red-800">
              {customer.code ? `Customer code ${customer.code} is not in SalesFlow. Check the code, or import it from the SAP customer master.` : "Enter the customer code printed on the invoice."}
            </p>
          ) : (
            <div className="text-xs">
              <p>
                <span className="font-semibold">{customer.name}</span> <span className="font-mono text-[#5E6B63]">{customer.code}</span>
                {customer.currencyCode ? <span className="text-[#5E6B63]"> · billed in {customer.currencyCode}</span> : null}
              </p>
              {customer.nameAgrees === false ? (
                <p className="mt-1 flex gap-1 text-amber-900">
                  <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden /> The printed name differs from this customer&apos;s name in SalesFlow. The customer code decides; check it is the right branch.
                </p>
              ) : null}
            </div>
          )}
          {orders && customer?.found ? (
            <fieldset className="space-y-1.5">
              <legend className="text-[11px] font-semibold text-[#5E6B63]">
                {orders.strength === "strong"
                  ? "One order of this customer has this PO reference (proposed):"
                  : orders.strength === "ambiguous"
                    ? "Several orders have this PO reference: choose the right one."
                    : "No open order of this customer was found by the PO number. Choose one only if you are sure, or leave it unlinked: it is linked by itself when an order with this PO arrives."}
              </legend>
              {orders.notice ? <p className="text-xs text-amber-900">{orders.notice}</p> : null}
              <label className="flex items-center gap-2 text-xs">
                <input type="radio" name="order" checked={orderId === null} onChange={() => setOrderId(null)} /> Do not link an order (reconcile by hand later)
              </label>
              {orders.options.map((o) => (
                <label key={o.id} className="flex items-center gap-2 text-xs">
                  <input type="radio" name="order" checked={orderId === o.id} onChange={() => setOrderId(o.id)} />
                  <span className="font-semibold">{o.reference}</span>
                  <span className="text-[#5E6B63]">
                    PO {o.customerPoReference ?? "none"} · {o.status.replaceAll("_", " ").toLowerCase()} · {new Date(o.createdAt).toLocaleDateString("en-GB", { timeZone: "Africa/Harare" })}
                  </span>
                  {o.matchesReference ? <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">PO matches</span> : null}
                </label>
              ))}
            </fieldset>
          ) : null}
          {records.length > 0 ? (
            <div className="rounded-lg border border-[#E8EBE6] bg-[#F7F8F6] p-3 text-xs">
              {records.map((x) =>
                x.replaceable ? (
                  <p key={x.id}>
                    SalesFlow invoice record <span className="font-mono">{x.sapDocNum}</span> on this order will be replaced by this SAP invoice (kept for the audit trail, no longer counted).
                  </p>
                ) : (
                  <p key={x.id} className="text-red-800">
                    SalesFlow invoice record <span className="font-mono">{x.sapDocNum}</span> cannot be replaced: {x.whyNot}. Leave the order unlinked and reconcile it by hand.
                  </p>
                ),
              )}
            </div>
          ) : null}
        </section>

        {error ? (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {error}
          </p>
        ) : null}

        {canVerify ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button type="button" onClick={() => setShowReject((v) => !v)} className="text-xs font-semibold text-red-700 hover:underline">
              Reject this document
            </button>
            <button type="button" onClick={verify} disabled={!canSave || busy !== null} className="inline-flex items-center gap-2 rounded-lg bg-[#173D2E] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#28583F] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E] focus-visible:ring-offset-2">
              {busy === "verify" ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <CheckCircle2 size={16} aria-hidden />}
              Verify and save
            </button>
          </div>
        ) : (
          <p className="rounded-lg border border-[#E8EBE6] bg-white px-4 py-3 text-xs text-[#5E6B63]">
            A sales manager, an administrator or someone allowed to verify invoices must check and save this invoice.
          </p>
        )}
        {showReject && canVerify ? (
          <div className="space-y-2 rounded-lg border border-red-200 bg-red-50 p-3">
            <textarea value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} rows={2} maxLength={500} placeholder="Why it is rejected (at least 10 characters)" aria-label="Why the document is rejected" className={input} />
            <button type="button" onClick={reject} disabled={rejectReason.trim().length < 10 || busy !== null} className="rounded-lg bg-red-700 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">
              {busy === "reject" ? "Rejecting…" : "Reject"}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
