import Link from "next/link";
import { requirePortalPage } from "@/lib/portal/guard";
import { listPortalQuotations } from "@/lib/portal/quotations";
import { portalDate, portalMoney } from "@/lib/portal/format";
import { PortalFrame } from "../../_components/frame";
import { QuotationState } from "../../_components/quotation-state";

/** Milestone 70 -- the customer's quotations. */
export const instant = false;

export default async function PortalQuotationsPage() {
  const principal = await requirePortalPage();
  const quotations = await listPortalQuotations(principal);
  return (
    <PortalFrame principal={principal} active="quotations">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-bold text-[#17251E]">Quotations</h1>
        <Link href="/portal/messages" className="flex min-h-9 items-center rounded-lg bg-[#173D2E] px-4 font-semibold text-white hover:bg-[#1F4D3A]">Ask for a quotation</Link>
      </div>
      {quotations.length === 0 ? (
        <p className="rounded-lg border border-[#E1E7E2] bg-white p-6 text-[#3D4A42]">No quotations yet. Ask for one and write one product per line, for example &ldquo;20 kg tomatoes&rdquo;.</p>
      ) : (
        <ul className="divide-y divide-[#EEF2EE] rounded-lg border border-[#E1E7E2] bg-white">
          {quotations.map((q) => (
            <li key={q.id}>
              <Link href={`/portal/quotations/${q.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1.5 text-sm hover:bg-[#F8FAF8]">
                <span className="font-semibold text-[#17251E]">{q.number}</span>
                <span className="text-sm text-[#5E6B63]">{portalDate(q.date)} · {q.lines} product{q.lines === 1 ? "" : "s"} · valid until {portalDate(q.validUntil)}</span>
                <QuotationState state={q.state} />
                <span className="ml-auto font-semibold tabular-nums text-[#17251E]">{portalMoney(q.total, q.currency)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </PortalFrame>
  );
}
