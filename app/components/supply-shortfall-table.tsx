import { formatCurrencyAmount } from "@/lib/format/currency";
import type { ShortfallRow, ShortfallTotals } from "@/lib/reporting/supply-shortfall-core";

/** M58: product, unit price, and each of ordered / supplied / short as quantity with its sales value beside it. */
const th = "border border-[#C9D2C9] bg-[#E6EEE6] px-3 py-2 text-[11px] font-bold uppercase tracking-wide text-[#17251E] whitespace-nowrap";
const td = "border border-[#D9DED9] px-3 py-2 align-middle text-[13px] text-[#17251E]";
const num = `${td} whitespace-nowrap text-right`;

const qty = (n: number) => (n === 0 ? <span className="text-gray-400">0</span> : n.toLocaleString("en-US", { maximumFractionDigits: 4 }));
const money = (currency: string, n: number) => (n === 0 ? <span className="text-gray-400">--</span> : formatCurrencyAmount(currency, n));

function price(row: ShortfallRow) {
  if (row.priceMin === null || row.priceMax === null) return <span className="font-semibold text-red-800">No price</span>;
  const min = formatCurrencyAmount(row.currency, row.priceMin);
  return row.priceMin === row.priceMax ? min : `${min} – ${formatCurrencyAmount(row.currency, row.priceMax)}`;
}

export default function SupplyShortfallTable({ rows, totals, showMoney, caption }: { rows: ShortfallRow[]; totals: ShortfallTotals[]; showMoney: boolean; caption: string }) {
  if (rows.length === 0) return <p className="px-4 py-8 text-center text-sm text-gray-600">No order lines in this period.</p>;
  return (
    <div className="max-h-[70vh] overflow-auto">
      <table className="w-full min-w-[880px] border-collapse tabular-nums">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 z-10">
          <tr>
            <th scope="col" rowSpan={2} className={`${th} min-w-44 text-left`}>Product</th>
            <th scope="col" rowSpan={2} className={`${th} w-20`}>Unit</th>
            {showMoney ? <th scope="col" rowSpan={2} className={`${th} w-32 text-right`}>Unit price</th> : null}
            <th scope="colgroup" colSpan={showMoney ? 2 : 1} className={th}>Ordered</th>
            <th scope="colgroup" colSpan={showMoney ? 2 : 1} className={`${th} !bg-[#2C6B4F]`}>Supplied (invoiced)</th>
            <th scope="colgroup" colSpan={showMoney ? 2 : 1} className={`${th} !bg-[#9A3B2E]`}>Short (lost sales)</th>
            <th scope="col" rowSpan={2} className={`${th} w-24 text-right`}>Not compared yet</th>
          </tr>
          <tr>
            {["ord", "sup", "short"].map((group) => (
              <FragmentHeads key={group} showMoney={showMoney} />
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="even:bg-[#F8FAF8]">
              <td className={td}>
                <span className="font-semibold">{r.description}</span>
                <span className="block text-[11px] text-gray-600">
                  {r.sapItemCode ?? "No SAP code"}
                  {r.otherQty > 0 ? ` · ${r.otherQty} compared, neither invoiced nor recorded short` : ""}
                  {r.unpricedQty > 0 && showMoney ? ` · ${r.unpricedQty} without a price` : ""}
                  {r.notes.length > 0 ? ` · ${r.notes.join(" · ")}` : ""}
                </span>
              </td>
              <td className={`${td} text-center`}>{r.unit || "--"}</td>
              {showMoney ? <td className={num}>{price(r)}</td> : null}
              <td className={num}>{qty(r.orderedQty)}</td>
              {showMoney ? <td className={num}>{money(r.currency, r.orderedValue)}</td> : null}
              <td className={`${num} font-semibold text-emerald-900`}>{qty(r.suppliedQty)}</td>
              {showMoney ? <td className={`${num} font-semibold text-emerald-900`}>{money(r.currency, r.suppliedValue)}</td> : null}
              <td className={`${num} font-bold ${r.shortQty > 0 ? "bg-red-50 text-red-800" : ""}`}>{qty(r.shortQty)}</td>
              {showMoney ? <td className={`${num} font-bold ${r.lostValue > 0 ? "bg-red-50 text-red-800" : ""}`}>{money(r.currency, r.lostValue)}</td> : null}
              <td className={num}>{qty(r.awaitingQty)}</td>
            </tr>
          ))}
        </tbody>
        {showMoney && totals.length > 0 ? (
          <tfoot>
            {totals.map((t) => (
              <tr key={t.currency} className="bg-[#F3F6F3] font-bold">
                <th scope="row" colSpan={3} className={`${td} text-right`}>All products, {t.currency}</th>
                <td className={num} />
                <td className={num}>{money(t.currency, t.orderedValue)}</td>
                <td className={num} />
                <td className={`${num} text-emerald-900`}>{money(t.currency, t.suppliedValue)}</td>
                <td className={num} />
                <td className={`${num} text-red-800`}>{money(t.currency, t.lostValue)}</td>
                <td className={num} />
              </tr>
            ))}
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}

function FragmentHeads({ showMoney }: { showMoney: boolean }) {
  return (
    <>
      <th scope="col" className={`${th} w-20 text-right`}>Qty</th>
      {showMoney ? <th scope="col" className={`${th} w-32 text-right`}>Sales</th> : null}
    </>
  );
}
