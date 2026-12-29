import Link from "next/link";
import { notFound } from "next/navigation";
import { isValidId } from "@/lib/http";
import { requirePortalPage } from "@/lib/portal/guard";
import { getPortalQuotation } from "@/lib/portal/quotations";
import { portalDate, portalMoney, portalQuantity } from "@/lib/portal/format";
import { ProductPicture } from "@/components/product-picture";
import { productRowStyle } from "@/lib/ui/product-tint";
import { PortalFrame } from "../../../_components/frame";
import { QuotationAnswer } from "../../../_components/quotation-answer";
import { QuotationState } from "../../../_components/quotation-state";

/** Milestone 70 -- one quotation, to accept or decline. */
export const instant = false;

export default async function PortalQuotationPage({ params }: { params: Promise<{ id: string }> }) {
  const principal = await requirePortalPage();
  const { id } = await params;
  if (!isValidId(id)) notFound();
  const q = await getPortalQuotation(principal, id);
  if (!q) notFound();
  const row = (label: string, value: string, strong = false) => <div className={`flex justify-between gap-8 ${strong ? "border-t border-[#E1E7E2] pt-1.5 text-lg font-bold" : ""}`}><dt>{label}</dt><dd className="tabular-nums">{portalMoney(value, q.currency)}</dd></div>;
  return (
    <PortalFrame principal={principal} active="quotations">
      <Link href="/portal/quotations" className="text-sm font-semibold text-[#1F7A4D] hover:underline">← Quotations</Link>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-bold text-[#17251E]">Quotation {q.number}</h1>
        <QuotationState state={q.state} />
      </div>
      <p className="text-sm text-[#5E6B63]">{portalDate(q.date)} · valid until {portalDate(q.validUntil)}</p>
      {q.order ? <p className="mt-2 text-sm">It is now order <Link href={`/portal/orders/${q.order.id}`} className="font-semibold text-[#1F7A4D] hover:underline">{q.order.reference}</Link>.</p> : null}
      <section className="mt-4 overflow-x-auto rounded-lg border border-[#E1E7E2] bg-white">
        <table className="w-full text-sm">
          <thead className="bg-[#F8FAF8] text-left text-xs text-[#5E6B63]"><tr><th scope="col" className="w-10 text-center">#</th><th scope="col" className="px-3 py-2">Product</th><th scope="col" className="px-3 py-2 text-right">Quantity</th><th scope="col" className="px-3 py-2 text-right">Price before VAT</th><th scope="col" className="px-3 py-2 text-right">Total</th></tr></thead>
          <tbody className="divide-y divide-[#EEF2EE]">
            {q.lines.map((l) => (
              <tr key={l.number} style={productRowStyle(l.name)}>
                <td className="text-center text-[#5E6B63]">{l.number}</td>
                <td className="px-3 py-1.5"><span className="flex items-center gap-2 font-medium text-[#17251E]"><ProductPicture name={l.name} size={18} className="rounded-md" />{l.name}</span></td>
                <td className="whitespace-nowrap px-3 text-right tabular-nums">{portalQuantity(l.quantity)} {l.unit}</td>
                <td className="whitespace-nowrap px-3 text-right tabular-nums">{portalMoney(l.price, q.currency, 4)}</td>
                <td className="whitespace-nowrap px-3 text-right tabular-nums">{portalMoney(l.total, q.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <dl className="ml-auto mt-4 max-w-sm space-y-1 text-sm text-[#17251E]">
        {row("Before VAT", q.subtotal)}
        {Number(q.discount) > 0 ? row("Discount", `-${q.discount}`) : null}
        {row("VAT", q.vat)}
        {row("Total", q.total, true)}
        {q.vatUnknown ? <p className="text-xs text-amber-900">The VAT of one or more products is not set, so it is not in this total.</p> : null}
      </dl>
      {q.notes ? <p className="mt-4 whitespace-pre-wrap rounded-lg border border-[#E1E7E2] bg-white p-4 text-sm">{q.notes}</p> : null}
      {q.state === "OPEN" ? <QuotationAnswer id={q.id} /> : null}
    </PortalFrame>
  );
}
