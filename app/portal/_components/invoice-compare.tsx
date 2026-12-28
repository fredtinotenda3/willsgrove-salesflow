import { ProductPicture } from "@/components/product-picture";
import type { Receiving } from "@/lib/portal/receiving";
import type { RowStatus } from "@/lib/insights/core";
import { portalMoney, portalQuantity } from "@/lib/portal/format";

const LOOK: Record<RowStatus, { label: string; cls: string }> = {
  MATCHED: { label: "As ordered", cls: "bg-[#DDEBE0] text-[#173D2E]" },
  SHORT: { label: "Less than ordered", cls: "bg-orange-100 text-orange-950" },
  NOT_INVOICED: { label: "Not supplied", cls: "bg-red-100 text-red-900" },
  EXCESS: { label: "More than ordered", cls: "bg-sky-100 text-sky-950" },
  PRICE: { label: "Other price", cls: "bg-amber-100 text-amber-950" },
  ADDITIONAL: { label: "Not on your order", cls: "bg-violet-100 text-violet-950" },
  UNIT: { label: "Other unit", cls: "bg-gray-200 text-gray-900" },
  NO_PRICE: { label: "As ordered", cls: "bg-[#DDEBE0] text-[#173D2E]" },
};
const ORDER: RowStatus[] = ["NOT_INVOICED", "SHORT", "PRICE", "EXCESS", "ADDITIONAL", "UNIT", "NO_PRICE", "MATCHED"];

/** Milestone 68 -- the invoice as a picture: for every product, what was ordered and what was invoiced. Differences come first. */
export function InvoiceCompare({ comparison, currency, showPrices }: { comparison: NonNullable<Receiving["comparison"]>; currency: string; showPrices: boolean }) {
  const rows = [...comparison.rows].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
  const counts = new Map<string, { cls: string; n: number }>();
  for (const r of rows) counts.set(LOOK[r.status].label, { cls: LOOK[r.status].cls, n: (counts.get(LOOK[r.status].label)?.n ?? 0) + 1 });
  const s = comparison.summary;
  const top = s ? Math.max(Number(s.orderValue), Number(s.invoiceValue), 1) : 1;
  return (
    <div>
      <ul className="flex flex-wrap gap-2" aria-label="Summary">
        {[...counts].map(([label, c]) => <li key={label} className={`rounded-full px-3 py-1 text-sm font-semibold ${c.cls}`}>{c.n} {label.toLowerCase()}</li>)}
      </ul>
      {s ? (
        <dl className="mt-4 space-y-1.5 text-sm">
          {([["Ordered", s.orderValue, "#A9B8AE"], ["Invoiced", s.invoiceValue, "#1F7A4D"]] as const).map(([label, value, colour]) => (
            <div key={label} className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2">
              <dt className="text-[#5E6B63]">{label}</dt>
              <dd className="flex items-center gap-2">
                <span aria-hidden className="h-5 rounded-r" style={{ width: `${(Number(value) / top) * 70}%`, minWidth: 2, background: colour }} />
                <span className="whitespace-nowrap font-semibold tabular-nums text-[#17251E]">{portalMoney(value, currency)}</span>
              </dd>
            </div>
          ))}
          <p className="text-xs text-[#5E6B63]">Before VAT.</p>
        </dl>
      ) : null}
      <ol className="mt-4 divide-y divide-[#EEF2EE] border-t border-[#EEF2EE]">
        {rows.map((r, i) => {
          const max = Math.max(Number(r.ordered ?? 0), Number(r.invoiced), 0.0001);
          return (
            <li key={i} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-2 text-sm sm:grid-cols-[minmax(0,17rem)_minmax(0,1fr)_auto]">
              <span className="flex min-w-0 items-center gap-2">
                <ProductPicture name={r.product} size={26} className="rounded-md" />
                <span className="font-medium text-[#17251E]">{r.product}</span>
              </span>
              <span className="col-span-2 row-start-2 sm:col-span-1 sm:row-start-auto">
                {([["Ordered", r.ordered, "#A9B8AE"], ["Invoiced", r.invoiced, "#1F7A4D"]] as const).map(([label, q, colour]) =>
                  q === null ? null : (
                    <span key={label} className="flex items-center gap-2">
                      <span aria-hidden className="h-2.5 rounded-r" style={{ width: `${(Number(q) / max) * 50}%`, minWidth: Number(q) > 0 ? 2 : 0, background: colour }} />
                      <span className="whitespace-nowrap text-xs tabular-nums text-[#3D4A42]">{label} {portalQuantity(q)} {r.unit}{showPrices && label === "Ordered" && r.orderPrice && r.status === "PRICE" ? ` at ${portalMoney(r.orderPrice, currency)}` : ""}{showPrices && label === "Invoiced" && r.invoicePrice && r.status === "PRICE" ? ` at ${portalMoney(r.invoicePrice, currency)}` : ""}</span>
                    </span>
                  ),
                )}
              </span>
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${LOOK[r.status].cls}`}>{LOOK[r.status].label}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
