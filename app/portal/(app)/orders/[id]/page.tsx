import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, CheckCircle2, Circle, XCircle } from "lucide-react";
import { isValidId } from "@/lib/http";
import { requirePortalPage } from "@/lib/portal/guard";
import { getOrder } from "@/lib/portal/ordering";
import { loadReceiving } from "@/lib/portal/receiving";
import { AgreeDelivery } from "../../../_components/agree-delivery";
import { InvoiceCompare } from "../../../_components/invoice-compare";
import { ProductPicture } from "@/components/product-picture";
import { portalDate, portalDateTime, portalMoney, portalQuantity } from "@/lib/portal/format";
import { PortalFrame } from "../../../_components/frame";
import { NewOrderButton } from "../../../_components/new-order-button";

/** Milestone 54 -- one of the customer's own orders: where it is, what was ordered, and its invoices. Another customer's order is a 404. */
export const instant = false;

export default async function PortalOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const principal = await requirePortalPage();
  const { id } = await params;
  if (!isValidId(id)) notFound();
  const [o, r] = await Promise.all([getOrder(principal, id), loadReceiving(principal, id)]);
  if (!o) notFound();
  const unconfirmed = r?.delivered.find((d) => d.confirmedAt === null);
  const canReorder = o.lines.some((l) => l.reorderable);
  return (
    <PortalFrame principal={principal} active="orders">
      <Link href="/portal/orders" className="text-sm font-semibold text-[#1F7A4D] hover:underline">
        ← My orders
      </Link>
      <div className="mt-2 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[#17251E]">Order {o.reference}</h1>
          <p className="text-sm text-[#5E6B63]">
            {o.customerPoReference ? `PO ${o.customerPoReference} · ` : ""}
            {portalDate(o.date)}
            {o.requestedDeliveryDate ? ` · delivery wanted ${portalDate(o.requestedDeliveryDate)}` : ""}
          </p>
          {o.upload ? (
            <p className="text-sm text-[#5E6B63]">
              From your file{" "}
              <a href={`/api/portal/documents/${o.upload.documentId}`} className="font-semibold text-[#1F7A4D] hover:underline">
                {o.upload.fileName}
              </a>
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <a href={`/api/portal/orders/${o.id}/pdf`} target="_blank" rel="noopener" className="flex min-h-11 items-center gap-2 rounded-lg border border-[#D9DED7] bg-white px-4 py-2.5 font-semibold text-[#3D4A42] hover:bg-[#F1F5F1]">
            Download PDF
          </a>
          {canReorder && o.tracking.stopped !== "REJECTED" ? <NewOrderButton fromOrderId={o.id} /> : null}
        </div>
      </div>

      <section id="correct" aria-labelledby="where" className="mt-4 rounded-2xl border border-[#E1E7E2] bg-white p-5">
        <h2 id="where" className="font-bold text-[#17251E]">
          Where it is: <span className="font-semibold">{o.tracking.current}</span>
        </h2>
        {o.tracking.stopped === "REJECTED" ? (
          <p role="note" className="mt-3 flex gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span className="flex flex-1 flex-wrap items-center gap-3">
              <span>
                Willsgrove did not accept this order{o.rejectionReason ? `: ${o.rejectionReason}` : "."}
                {o.returnedLines.length > 0 ? ` Lines to correct: ${o.returnedLines.join(", ")}.` : ""}
              </span>
              {canReorder ? <NewOrderButton fromOrderId={o.id} label="Correct and send again" /> : null}
            </span>
          </p>
        ) : null}
        <ol className="mt-4 space-y-2">
          {o.tracking.steps.map((s) => (
            <li key={s.key} className="flex items-center gap-2 text-sm">
              {s.done ? <CheckCircle2 className="h-4 w-4 text-emerald-700" aria-hidden /> : <Circle className="h-4 w-4 text-[#A3ADA6]" aria-hidden />}
              <span className={s.done ? "font-semibold text-[#17251E]" : "text-[#5E6B63]"}>{s.label}</span>
              <span className="text-[#5E6B63]">{s.done ? portalDateTime(s.at) : "not yet"}</span>
            </li>
          ))}
          {o.tracking.stopped ? (
            <li className="flex items-center gap-2 text-sm font-semibold text-red-800">
              <XCircle className="h-4 w-4" aria-hidden />
              {o.tracking.current}
            </li>
          ) : null}
        </ol>
      </section>

      {r && unconfirmed && r.toConfirm.length === 0 ? (
        <section className="mt-4 flex flex-wrap items-center gap-3 rounded-2xl border-2 border-[#C2410C] bg-[#FFF4EC] p-5">
          <p className="mr-auto font-bold text-[#7C2D12]">Willsgrove recorded this order as delivered on {portalDate(unconfirmed.at)}. Did everything arrive in good order?</p>
          <AgreeDelivery orderId={o.id} />
          {r.claimable.length > 0 ? <Link href={`/portal/orders/${o.id}/receive`} className="flex min-h-11 items-center rounded-lg border border-[#C2410C] bg-white px-4 py-2.5 font-semibold text-[#9A3412] hover:bg-[#FFF8F1]">No, something was wrong</Link> : null}
        </section>
      ) : null}

      {r?.comparison ? (
        <section id="invoice" aria-labelledby="compare" className="mt-6 rounded-2xl border border-[#E1E7E2] bg-white p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h2 id="compare" className="font-bold text-[#17251E]">Your order against invoice {r.comparison.invoiceNumbers.join(", ")}</h2>
            {r.toConfirm.length > 0 || r.claimable.length > 0 ? (
              <Link href={`/portal/orders/${o.id}/receive`} className="flex min-h-11 items-center rounded-lg bg-[#173D2E] px-4 py-2.5 font-semibold text-white hover:bg-[#1F4D3A]">{r.toConfirm.length > 0 ? "Confirm delivery or claim" : "Claim on this invoice"}</Link>
            ) : r.delivered.length === 0 ? <span className="text-sm text-[#5E6B63]">You can claim once the goods are on their way.</span> : null}
          </div>
          <InvoiceCompare comparison={r.comparison} currency={o.currency} showPrices={principal.pricesVisible} />
        </section>
      ) : null}

      {r && r.claims.length > 0 ? (
        <section aria-labelledby="claims" className="mt-6 rounded-2xl border border-[#E1E7E2] bg-white p-5">
          <h2 id="claims" className="font-bold text-[#17251E]">Your claims</h2>
          <ul className="mt-2 divide-y divide-[#EEF2EE]">
            {r.claims.map((c) => (
              <li key={c.id} className="py-3 text-sm">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-[#17251E]">{c.reference}</span>
                  <span className="text-[#5E6B63]">{portalDate(c.date)}</span>
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${c.status.tone === "good" ? "bg-[#DDEBE0] text-[#173D2E]" : c.status.tone === "bad" ? "bg-red-100 text-red-900" : "bg-amber-100 text-amber-950"}`}>{c.status.label}</span>
                  {c.photos > 0 ? <span className="text-[#5E6B63]">{c.photos} photo{c.photos === 1 ? "" : "s"}</span> : null}
                </p>
                <ul className="mt-1 text-[#3D4A42]">
                  {c.lines.map((l, i) => (
                    <li key={i}>{l.name}: {l.quantity ? `${portalQuantity(l.quantity)}, ` : ""}{l.reason}{l.note ? ` (${l.note})` : ""}</li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="lines" className="mt-6 overflow-x-auto rounded-2xl border border-[#E1E7E2] bg-white">
        <h2 id="lines" className="px-5 pt-4 font-bold text-[#17251E]">
          What was ordered
        </h2>
        <table className="mt-2 w-full text-sm">
          <thead className="bg-[#F8FAF8] text-left text-xs uppercase tracking-wide text-[#5E6B63]">
            <tr>
              <th scope="col" className="w-10 text-center">#</th>
              <th scope="col" className="px-5 py-2">Product</th>
              <th scope="col" className="px-5 py-2 text-right">Quantity</th>
              {principal.pricesVisible ? (
                <>
                  <th scope="col" className="px-5 py-2 text-right">Price excl. VAT</th>
                  <th scope="col" className="px-5 py-2 text-right">Value excl. VAT</th>
                </>
              ) : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EEF2EE]">
            {o.lines.map((l, i) => (
              <tr key={i} id={`line-${l.lineNumber}`} className={o.returnedLines.includes(l.lineNumber) ? "bg-amber-100" : undefined}>
                <td className="text-center text-[#5E6B63]">{i + 1}</td>
                <td className="px-5 py-2">
                  <span className="flex items-center gap-3">
                    <ProductPicture name={l.name} size={26} className="rounded-md" />
                    <span className="font-medium text-[#17251E]">
                      {l.name}
                      {l.written ? (
                        <span className={`ml-2 inline-block w-fit rounded px-1.5 text-xs font-semibold ${l.written.state === "WAITING" ? "bg-amber-100 text-amber-950" : "bg-[#E8F1EA] text-[#173D2E]"}`}>
                          Your price {portalMoney(l.written.price, o.currency, 4)}: {l.written.state === "WAITING" ? "waiting for Willsgrove to confirm" : l.written.state === "CONFIRMED" ? "confirmed" : "another price was agreed"}
                        </span>
                      ) : null}
                    </span>
                  </span>
                </td>
                <td className="whitespace-nowrap px-5 py-2 text-right tabular-nums">
                  {portalQuantity(l.quantity)} {l.unit}
                </td>
                {principal.pricesVisible ? (
                  <>
                    <td className="whitespace-nowrap px-5 py-2 text-right tabular-nums">{l.unitPrice === null ? <span className="text-[#5E6B63]">not priced yet</span> : portalMoney(l.unitPrice, o.currency)}</td>
                    <td className="whitespace-nowrap px-5 py-2 text-right tabular-nums">{l.value === null ? <span className="text-[#5E6B63]">—</span> : portalMoney(l.value, o.currency)}</td>
                  </>
                ) : null}
              </tr>
            ))}
          </tbody>
          {principal.pricesVisible ? (
            <tfoot>
              <tr className="border-t border-[#E1E7E2] font-semibold">
                <td className="px-5 py-2" colSpan={4}>
                  Ordered value excl. VAT (not an invoice)
                </td>
                <td className="whitespace-nowrap px-5 py-2 text-right tabular-nums">{o.value === null ? <span className="font-normal text-[#5E6B63]">not shown: a line has no price yet</span> : portalMoney(o.value, o.currency)}</td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      </section>

      <section aria-labelledby="invoices" className="mt-6 rounded-2xl border border-[#E1E7E2] bg-white p-5">
        <h2 id="invoices" className="font-bold text-[#17251E]">
          Invoices
        </h2>
        {o.invoices.length === 0 ? (
          <p className="mt-2 text-sm text-[#5E6B63]">No invoice yet. Invoices appear here once Willsgrove has checked them.</p>
        ) : (
          <ul className="mt-2 space-y-1 text-sm">
            {o.invoices.map((inv) => (
              <li key={inv.number}>
                Invoice <span className="font-semibold">{inv.number}</span> · {portalDate(inv.date)}
                {principal.pricesVisible ? ` · ${inv.net === null ? "amount not confirmed" : `${portalMoney(inv.net, inv.currency)} excl. VAT`}` : ""}
              </li>
            ))}
          </ul>
        )}
      </section>
    </PortalFrame>
  );
}
