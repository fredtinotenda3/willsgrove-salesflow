import { AlertTriangle } from "lucide-react";
import { ProductPicture } from "@/components/product-picture";
import { formatLineAmountWithEstimate, formatOrderAmount } from "@/lib/order-display";
import { formatCurrencyAmount } from "@/lib/format/currency";
import { productRowStyle } from "@/lib/ui/product-tint";
import type { getOrderById } from "@/lib/order-queries";
import { lineModeFor, type getOrderEditPolicy } from "@/lib/order-editing";
import { LineCostCells } from "./line-cost-cells";
import { OrderLineActions } from "./order-editing";

/**
 * M58 -- the order's lines as one full-width sheet: every line on screen (no paging), gridlines, numbers aligned
 * right, a header that stays in view while scrolling, and the totals inside the sheet. A missing price or unit is
 * written in words on a red cell, because nothing can be sent or printed until it is filled in.
 */
type Order = NonNullable<Awaited<ReturnType<typeof getOrderById>>>;

const th = "sticky top-0 z-10 border border-[#C9D2C9] px-2 py-1 text-[11px] font-bold whitespace-nowrap";
const td = "border border-[#D9DED9] px-3 py-2 align-middle text-[13px] text-[#17251E]";
const num = `${td} whitespace-nowrap text-right`;
const missing = `${td} bg-red-50 text-center font-semibold text-red-800`;
const foot = "border border-[#C9D2C9] bg-[#F3F6F3] px-3 py-2 text-right text-[13px] whitespace-nowrap";

function Missing({ what }: { what: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <AlertTriangle size={12} aria-hidden /> No {what}
    </span>
  );
}

export default function OrderLinesSheet({
  order,
  editPolicy,
  canSeeCosts,
  lineCosts,
}: {
  order: Order;
  editPolicy: Awaited<ReturnType<typeof getOrderEditPolicy>>;
  canSeeCosts: boolean;
  lineCosts: Map<string, { unitCost: string; source: string | null }>;
}) {
  const editable = Boolean(editPolicy?.editable);
  const columns = 8 + (canSeeCosts ? 2 : 0) + (editable ? 1 : 0);
  // Columns after "Line total": cost pair and the edit button, left empty in the total rows.
  const trailing = columns - 8;
  const totals: [string, string][] = [
    ["Subtotal", formatOrderAmount(order.subtotal ?? order.pricing.subtotal, order.currency)],
    [
      "Tax",
      order.taxTotal !== null
        ? formatOrderAmount(order.taxTotal, order.currency)
        : order.pricing.pricedLineCount === 0
          ? "--"
          : order.pricing.taxUnconfiguredLineCount === order.pricing.pricedLineCount
            ? "Not configured"
            : formatOrderAmount(order.pricing.taxTotal, order.currency),
    ],
    ["Total", formatOrderAmount(order.total ?? order.pricing.total, order.currency)],
  ];

  return (
    <section id="order-lines" aria-labelledby="order-lines-h" className="rounded-lg border border-[#C9D2C9] bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
        <h2 id="order-lines-h" className="text-sm font-bold text-[#17251E]">
          Order lines <span className="ml-1 rounded-full bg-[#E8F3EC] px-2 py-0.5 text-[11px] text-[#1F7A4D]">{order.lines.length}</span>
        </h2>
        {editPolicy?.lockedReason ? <p className="text-[11px] font-medium text-amber-800">{editPolicy.lockedReason}</p> : null}
      </div>

      {order.lines.length === 0 ? (
        <p className="border-t border-[#D9DED9] px-4 py-8 text-center text-sm text-gray-600">No lines yet. Add them below.</p>
      ) : (
        <div className="max-h-[80vh] overflow-auto">
          <table className="w-full min-w-[820px] border-collapse tabular-nums">
            <thead>
              <tr>
                <th scope="col" className={`${th} w-9`}>#</th>
                <th scope="col" className={`${th} w-9`}><span className="sr-only">Picture</span></th>
                <th scope="col" className={`${th} w-20 text-left`}>SAP item</th>
                <th scope="col" className={`${th} min-w-56 text-left`}>Product</th>
                <th scope="col" className={`${th} w-16 text-right`}>Qty</th>
                <th scope="col" className={`${th} w-16`}>Unit</th>
                <th scope="col" className={`${th} w-24 text-right`}>Unit price</th>
                <th scope="col" className={`${th} w-28 text-right`}>Line total</th>
                {canSeeCosts && <th scope="col" className={`${th} w-24 text-right`}>Unit cost</th>}
                {canSeeCosts && <th scope="col" className={`${th} w-24 text-right`}>Total cost</th>}
                {editable && <th scope="col" className={`${th} w-16`}>Edit</th>}
              </tr>
            </thead>
            <tbody>
              {order.lines.map((line, index) => {
                // SAP-reconciled lineTotal wins once it exists; before that the derived (subtotal + configured tax) total.
                const lineAmount = formatLineAmountWithEstimate(line.lineTotal, line.estimatedLineTotal, order.currency);
                const savedPrice = line.approvedUnitPrice ?? line.customerUnitPrice;
                return (
                  <tr key={line.id} id={`line-${line.lineNumber}`} style={productRowStyle(line.officialProductDescription ?? line.originalProductDescription)}>
                    <td className={`${td} text-center text-xs font-semibold text-gray-700`} title={`Line ${line.lineNumber}`}>{index + 1}</td>
                    <td className={`${td} py-1 text-center`}><ProductPicture name={line.officialProductDescription ?? line.originalProductDescription} size={20} className="rounded-md" /></td>
                    <td className={`${td} whitespace-nowrap font-mono text-xs`}>{line.productSapItemCode ?? line.sapItemCodeSnapshot ?? <span className="font-sans font-semibold text-red-800">Not matched</span>}</td>
                    <td className={td}>
                      <span className="font-semibold">{line.officialProductDescription ?? line.originalProductDescription}</span>
                      {line.officialProductDescription && line.officialProductDescription.trim().toUpperCase() !== line.originalProductDescription.trim().toUpperCase() ? <span className="ml-2 text-[11px] text-gray-600">On the PO: {line.originalProductDescription}</span> : null}
                      {line.salesNotes && <span className="ml-2 text-[11px] italic text-gray-600">{line.salesNotes}</span>}
                    </td>
                    <td className={`${num} font-semibold`}>{line.requestedQuantity}</td>
                    {line.requestedUnitCode ? <td className={`${td} text-center`}>{line.requestedUnitCode}</td> : <td className={missing}><Missing what="unit" /></td>}
                    {savedPrice !== null && Number(savedPrice) > 0 ? (
                      <td className={line.priceCheck === "TO_CONFIRM" ? `${num} bg-amber-100 font-semibold text-amber-950` : num}>
                        {formatCurrencyAmount(order.currency, savedPrice)}
                        {line.priceCheck === "TO_CONFIRM" ? (
                          <span className="ml-1.5 text-[10px] font-bold">Customer&apos;s price: confirm</span>
                        ) : line.priceCheck && line.customerWrittenPrice !== null ? (
                          <span className="ml-1.5 text-[10px] font-semibold text-emerald-800">{line.priceCheck === "CONFIRMED" ? "customer's price, confirmed" : `agreed; customer wrote ${formatCurrencyAmount(order.currency, line.customerWrittenPrice)}`}</span>
                        ) : null}
                        {line.approvedUnitPrice !== null && <span className="ml-1.5 text-[10px] font-semibold text-emerald-800">approved</span>}
                      </td>
                    ) : (
                      <td className={missing}>
                        <Missing what="price" />
                        {line.priceSource === "PRICE_LIST_CURRENT" && line.unitPrice !== null ? (
                          <span className="ml-1.5 text-[10px] font-normal">Price list today: {formatCurrencyAmount(order.currency, line.unitPrice)}</span>
                        ) : null}
                      </td>
                    )}
                    <td className={`${num} font-bold`} title={lineAmount.isEstimate ? "Calculated from this line's price plus configured tax; not yet the SAP total." : undefined}>
                      {lineAmount.text}
                    </td>
                    {canSeeCosts && (
                      <LineCostCells
                        orderId={order.id}
                        lineId={line.id}
                        lineNumber={line.lineNumber}
                        quantity={line.requestedQuantity}
                        currency={order.currency}
                        unitCost={lineCosts.get(line.id)?.unitCost ?? null}
                        source={lineCosts.get(line.id)?.source ?? null}
                      />
                    )}
                    {editable && editPolicy && (
                      <td className={`${td} text-center`}>
                        <OrderLineActions
                          orderId={order.id}
                          currency={order.currency}
                          lockedReason={editPolicy.lockedReason}
                          mode={lineModeFor(editPolicy, line.id)}
                          line={{
                            id: line.id,
                            lineNumber: line.lineNumber,
                            originalProductDescription: line.originalProductDescription,
                            productId: line.productId,
                            productName: line.officialProductDescription,
                            sapItemCodeSnapshot: line.sapItemCodeSnapshot,
                            requestedQuantity: line.requestedQuantity,
                            requestedUnitCode: line.requestedUnitCode,
                            customerUnitPrice: line.customerUnitPrice,
                            salesNotes: line.salesNotes,
                          }}
                        />
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              {totals.map(([label, value]) => (
                <tr key={label} className={label === "Total" ? "font-bold" : ""}>
                  <th scope="row" colSpan={7} className={`${foot} font-semibold`}>{label}</th>
                  <td className={foot}>{value}</td>
                  {trailing > 0 ? <td colSpan={trailing} className={foot} /> : null}
                </tr>
              ))}
            </tfoot>
          </table>
        </div>
      )}
      {order.pricing.gapsExplanation && order.total === null ? <p className="border-t border-[#D9DED9] px-4 py-2 text-[11px] font-medium text-amber-800">{order.pricing.gapsExplanation}</p> : null}
    </section>
  );
}
