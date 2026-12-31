import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { PagedRowsTable } from "@/app/components/excel-table";
import { XL } from "@/app/components/xl";
import { StepBars } from "@/components/money/step-bars";
import type { OrderContribution, TripContribution } from "@/lib/contribution/core";
import type { InvoiceBundle } from "@/lib/contribution/queries";
import { buildTripVisual } from "@/lib/contribution/trip-visual";
import { SettledWithoutSpendNote, TripFixList } from "./trip-fix-list";

/**
 * Milestone 89 -- the trip's money, said once. The chart goes from sales to contribution; the table has one row per order.
 * Contribution = sales (TSP) - goods cost (TPP) - write-offs - trip cost. It is before overheads, so not full profit.
 * A figure with a price or cost missing is marked partial and is never drawn as if it were final.
 */
const money = (v: number) => `${v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const usdText = (v: string | null) => (v === null ? "—" : money(Number(v)));

const LABELS: Record<string, string> = { tsp: "Sales (TSP)", tpp: "Goods cost (TPP)" };

export function ContributionChart({ trip, canSeeCosts }: { trip: TripContribution; canSeeCosts: boolean }) {
  const v = buildTripVisual(trip);
  if (!v) return <TripFixList trip={trip} canSeeCosts={canSeeCosts} />;
  return (
    <StepBars
      label="From sales to contribution"
      money={money}
      steps={v.steps.map((s) => ({
        key: s.key,
        label: LABELS[s.key] ?? s.label,
        amount: s.kind === "minus" ? -s.amount : s.amount,
        kind: s.kind === "minus" ? ("change" as const) : s.kind,
        tone: s.kind === "total" ? ("sales" as const) : s.kind === "result" ? undefined : s.key === "tpp" || s.key === "writeoff" ? ("loss" as const) : ("cost" as const),
      }))}
    />
  );
}

/** What someone must know before relying on the figure. Shown above the charts, never folded away. */
export function MoneyWarnings({ trip, invoices }: { trip: TripContribution; invoices: InvoiceBundle | undefined }) {
  const notes: string[] = [];
  if (trip.status === "PARTIAL" && trip.partial) notes.push(`Partial figure: ${trip.partial.costedLines} of ${trip.partial.totalLines} lines are costed; ${trip.partial.missingCostLines} have no purchase cost, so the complete contribution cannot be shown yet.`);
  if (trip.unaccountedUsd !== null) notes.push(`The settlement does not balance: ${money(Math.abs(Number(trip.unaccountedUsd)))} of the advance is ${Number(trip.unaccountedUsd) > 0 ? "not accounted for (a shortfall owed by the crew)" : "spent beyond the advance (owed to the crew)"}. Record the missing spend or the cash returned as a correction.`);
  if (trip.dispositionNotRecorded > 0) notes.push(`What happened to ${trip.dispositionNotRecorded} rejected line(s) is not recorded. Until it is, that stock is treated as back in stock (no cost).`);
  if (invoices && invoices.differing > 0) notes.push(`${invoices.differing} invoice${invoices.differing === 1 ? " has a total that differs" : "s have totals that differ"} from the order. See the Orders and profit tab.`);
  return (
    <>
      <div className="-mx-6 empty:hidden"><SettledWithoutSpendNote trip={trip} /></div>
      {notes.length > 0 ? (
        <ul className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
          {notes.map((n) => <li key={n} className="flex gap-2"><AlertTriangle size={14} className="mt-px shrink-0" aria-hidden />{n}</li>)}
        </ul>
      ) : null}
    </>
  );
}

const CHECK = {
  MATCHES: { text: "Matches order", style: "text-[#1F7A4D]" },
  DIFFERS: { text: "Differs from order", style: "text-red-800" },
  NO_TOTAL: { text: "No total on invoice", style: "text-amber-800" },
} as const;

const dates = (from: string | null, to: string | null) => (!from ? "—" : from === to ? from : `${from} to ${to}`);

/** One row per order: the invoice, whether it agrees with the order, and what the order earned after its share of the trip. */
export function OrdersMoney({ orders, invoices, trip }: { orders: OrderContribution[]; invoices: InvoiceBundle | undefined; trip: TripContribution }) {
  const right = `${XL.td} text-right!`;
  const dropOf = new Map<string, number>();
  for (const o of orders) if (!dropOf.has(o.stopKey)) dropOf.set(o.stopKey, dropOf.size + 1);
  const written = orders.some((o) => Number(o.writeOff ?? 0) > 0);
  const head = ["Customer", "Order", "Invoice", "Drop", "Sales", "Goods cost", ...(written ? ["Written off"] : []), "Trip cost", "Contribution"];
  return (
    <PagedRowsTable
      noun="orders"
      minWidth={940}
      colgroup={<colgroup><col style={{ width: "25%" }} /><col style={{ width: "17%" }} /><col style={{ width: "14%" }} /><col style={{ width: "5%" }} />{head.slice(4).map((h) => <col key={h} />)}</colgroup>}
      head={<tr>{head.map((h) => <th key={h} scope="col" className={XL.th}>{h}</th>)}</tr>}
      rows={orders.map((o) => {
        const inv = invoices?.rows.filter((r) => r.orderId === o.orderId) ?? [];
        const net = o.status === "COMPLETE" ? Number(o.contribution) : null;
        return (
          <tr key={o.orderId} className={XL.row}>
            <th scope="row" className={`${XL.tdLeft} font-semibold`}>{o.customerName}</th>
            <td className={XL.tdLeft}><Link href={`/orders/${o.orderId}`} className="font-semibold text-[#173D2E] hover:underline">{o.reference}</Link></td>
            <td className={XL.tdLeft}>
              {inv.length === 0 ? <span className="text-[#5E6B63]">None found</span> : inv.map((r) => {
                const c = CHECK[r.check.status as keyof typeof CHECK] ?? { text: "Cannot check", style: "text-[#5E6B63]" };
                return <span key={r.number} className="block"><span className="font-semibold">{r.number}</span><span className={`block text-[10px] ${c.style}`}>{c.text}</span></span>;
              })}
            </td>
            <td className={XL.td}>{dropOf.get(o.stopKey)}</td>
            <td className={right}>{usdText(o.tsp)}</td>
            <td className={right}>{usdText(o.tpp)}</td>
            {written ? <td className={right}>{usdText(o.writeOff)}</td> : null}
            <td className={right}>{usdText(o.tripShare)}</td>
            <td className={`${right} font-bold ${net !== null && net < 0 ? "text-red-800!" : ""}`}>
              {net !== null ? money(net) : o.status === "PARTIAL" && o.partial ? <>{usdText(o.partial.amount)}<span className="block text-[10px] font-normal text-amber-800">partial, {o.partial.missingCostLines} line(s) no cost</span></> : "Not computed"}
            </td>
          </tr>
        );
      })}
      footer={
        <tr className="bg-[#F3F6F3] font-bold">
          <td className={XL.tdLeft} colSpan={4}>Trip total</td>
          <td className={right}>{usdText(trip.tsp)}</td>
          <td className={right}>{usdText(trip.tppCosted)}</td>
          {written ? <td className={right}>{usdText(trip.writeOff)}</td> : null}
          <td className={right}>{usdText(trip.tripCost)}</td>
          <td className={`${right} ${Number(trip.contribution ?? 0) < 0 ? "text-red-800!" : ""}`}>{trip.status === "COMPLETE" ? usdText(trip.contribution) : "Not complete"}</td>
        </tr>
      }
    />
  );
}

/** How the figure is worked out and what it leaves out: for whoever asks, folded for everyone else. */
export function MoneyNotes({ trip, invoices, invoiced }: { trip: TripContribution; invoices: InvoiceBundle | undefined; /** What SAP invoiced for these orders, USD. */ invoiced: string | null }) {
  const rows = [
    "Contribution = sales (TSP) − goods cost (TPP) − write-offs − trip cost. Overheads, spoilage and shrinkage are not included, so this is not full profit.",
    invoiced !== null && trip.tsp !== null && Math.abs(Number(invoiced) - Number(trip.tsp)) >= 0.01 ? `Sales here are ${usdText(trip.tsp)}: the accepted quantity at the price on the order. SAP invoiced ${usdText(invoiced)}, so prices, extra products or rejected goods make a difference of ${money(Number(invoiced) - Number(trip.tsp))}.` : null,
    `Goods cost uses the latest dated purchase price (dates used: ${dates(trip.oldestCostDate, trip.newestCostDate)}).`,
    trip.allocationExplanation ? `Trip cost is shared like this: ${trip.allocationExplanation}` : null,
    invoices && invoices.notOnOneOrder > 0 ? `${invoices.notOnOneOrder} invoice(s) cover several orders, or an order is on several invoices, so they are not compared to a single order.` : null,
    trip.excludedOrders > 0 ? `${trip.excludedOrders} order(s) in a currency other than USD are left out; currencies are never added together.` : null,
    trip.otherCostCurrencies.length > 0 ? `Trip cash in ${trip.otherCostCurrencies.join(", ")} is not included.` : null,
    trip.orderCostLines > 0 ? `${trip.orderCostLines} line(s) use the purchase cost typed on the order, because no dated product cost in the same unit applies.` : null,
    trip.excludedCostLinesUsd ? `Other recorded costs (standard running cost and similar, ${usdText(trip.excludedCostLinesUsd)}) are not part of this figure.` : null,
    trip.note,
  ].filter((x): x is string => Boolean(x));
  return (
    <details className="rounded-xl border border-[#E8EBE6] bg-white px-5 py-3 text-xs text-[#26352D]">
      <summary className="cursor-pointer font-semibold text-[#173D2E]">How these figures are worked out</summary>
      <ul className="mt-2 list-disc space-y-1 pl-5">{rows.map((r) => <li key={r}>{r}</li>)}</ul>
      <Link href="/trips/contribution-guide" className="mt-2 inline-block font-semibold text-[#173D2E] hover:underline">Read what this number means and its limits</Link>
    </details>
  );
}
