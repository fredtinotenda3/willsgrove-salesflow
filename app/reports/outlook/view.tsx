import Link from "next/link";
import type { ReactNode } from "react";
import { Download } from "lucide-react";
import { ForecastChart, type ForecastChartPoint } from "@/components/charts/forecast";
import { formatMoney, formatQuantity } from "@/lib/format/analytics";
import { addDays, dayLabel, mondayOf, STANDING_LABELS, type ChangeRow, type Standing } from "@/lib/outlook/analysis";
import type { BusinessOutlook } from "@/lib/outlook/queries";
import { CONFIDENCE_LABELS, METHOD_LABELS, NEXT_WEEK } from "@/lib/outlook/stats";
import { actionKey, ACTION_STATUS_LABELS } from "@/lib/management-intelligence/action-state";
import type { TrackedAction } from "@/lib/management-intelligence/actions";
import { PRIORITY_LABELS, RESPONSIBLE_FUNCTION_LABELS } from "@/lib/management-intelligence/types";
import { FindingCard, PRIORITY_BADGE } from "../management/_components/intelligence-section";

/** Milestone 71 -- the business outlook on one page. Plain tables; every figure states what it is. */
const TH = "whitespace-nowrap border-b border-[#DDE5DE] bg-[#F4F6F4] px-2 py-1.5 text-left text-[11px] font-semibold text-[#5E6B63]";
const TD = "border-b border-[#EEF1ED] px-2 py-1.5 align-top";
const R = " text-right tabular-nums";
const short = (iso: string) => dayLabel(iso).replace(/ \d{4}$/, "");
const signed = (n: number, currency: string) => `${n > 0 ? "+" : ""}${formatMoney(n, currency)}`;
const STANDING_STYLE: Record<Standing, string> = { ATTENTION: "bg-red-50 text-red-800", GOOD: "bg-emerald-50 text-emerald-900", FEW: "bg-[#F4F6F4] text-[#52605A]" };

function Section({ id, title, note, action, children }: { id: string; title: string; note?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} id={`${id}-section`} className="min-w-0 rounded-xl border border-[#E3E8E3] bg-white p-4">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 id={id} className="text-sm font-bold text-[#17251E]">{title}</h3>
        {note ? <p className="text-xs text-[#5E6B63]">{note}</p> : null}
        {action ? <div className="ml-auto">{action}</div> : null}
      </div>
      {children}
    </section>
  );
}
const Empty = ({ children }: { children: ReactNode }) => <p className="rounded-lg bg-[#F4F6F4] px-3 py-2 text-sm text-[#5E6B63]">{children}</p>;

function Movers({ title, rows, currency }: { title: string; rows: ChangeRow[]; currency: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead><tr><th scope="col" className={TH}>{title}</th><th scope="col" className={TH + R}>Before</th><th scope="col" className={TH + R}>Now</th><th scope="col" className={TH + R}>Change</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.key}><td className={TD}>{r.name}</td><td className={TD + R}>{formatMoney(r.before, currency)}</td><td className={TD + R}>{formatMoney(r.now, currency)}</td><td className={`${TD}${R} font-semibold`}>{signed(r.change, currency)}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

export function OutlookView({ data: d, tracked, assignees }: { data: BusinessOutlook; tracked: TrackedAction[]; assignees: { id: string; name: string; role: string }[] }) {
  const c = d.currency;
  const f = d.sales.forecast;
  const byKey = new Map(tracked.map((t) => [t.findingKey, t]));
  const thisWeek = mondayOf(d.today);
  const last = d.sales.weeks.at(-1);
  const points: ForecastChartPoint[] = d.sales.weeks.map((w, i) => ({ label: short(w.week), actual: w.amount, expected: f.ok && i === d.sales.weeks.length - 1 ? w.amount : null, range: f.ok && i === d.sales.weeks.length - 1 ? [w.amount, w.amount] : null }));
  if (f.ok && last) f.points.forEach((p, i) => points.push({ label: short(addDays(thisWeek, 7 * i)), actual: null, expected: p.expected, range: [p.low, p.high] }));

  return (
    <div className="space-y-4 p-4 sm:p-6">
      {d.staleInvoices ? <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">{d.staleInvoices} <Link href="/invoice-reconciliation/uploads" className="font-semibold underline">Upload invoices</Link></p> : null}
      {d.staleOrders ? <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">{d.staleOrders}</p> : null}
      {d.truncated ? <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">There are too many records to read at once. The oldest weeks are left out, so forecasts are not shown.</p> : null}

      <Section id="todo" title="What to do" note={c === "USD" ? "Open a line for the records, the calculation and how sure it is" : undefined}>
        {c !== "USD" ? <Empty>Recommendations use the USD figures. Choose USD to see them.</Empty> : (
          <>
            {d.intelligence.findings.length === 0 ? <Empty>Nothing in the records calls for action now.</Empty> : (
              <div className="divide-y divide-[#EEF1ED] border-y border-[#EEF1ED]">
                {d.intelligence.findings.map((x) => {
                  const t = byKey.get(actionKey(x.reportId, x.key));
                  return (
                    <details key={x.key} className="group">
                      <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-1 py-2 text-sm hover:bg-[#F4F6F4]">
                        <span className={`w-16 rounded-full px-2 py-0.5 text-center text-[11px] font-semibold ${PRIORITY_BADGE[x.priority]}`}>{PRIORITY_LABELS[x.priority]}</span>
                        <span className="min-w-[12rem] flex-1 font-semibold text-[#17251E]">{x.title}</span>
                        <span className="text-xs text-[#5E6B63]">{RESPONSIBLE_FUNCTION_LABELS[x.responsibleFunction]} · {ACTION_STATUS_LABELS[t?.status ?? "OPEN"]}</span>
                      </summary>
                      <div className="pb-3"><FindingCard finding={x} tracked={t} assignees={assignees} /></div>
                    </details>
                  );
                })}
              </div>
            )}
            {d.intelligence.insufficientEvidence.length > 0 ? <ul className="mt-2 list-disc pl-5 text-xs text-[#5E6B63]">{d.intelligence.insufficientEvidence.map((n) => <li key={n}>No advice on this point: {n}</li>)}</ul> : null}
          </>
        )}
      </Section>

      <Section id="sales" title="Invoiced sales by week" note={`SAP invoices before VAT, ${c}, complete weeks only`}>
        {d.sales.weeks.length === 0 ? <Empty>No complete week with a SAP invoice in {c}.</Empty> : (
          <>
            {f.ok ? (
              <dl className="mb-3 flex flex-wrap gap-x-8 gap-y-2">
                {[
                  ["This week, expected", formatMoney(f.points[0]!.expected, c), `between ${formatMoney(f.points[0]!.low, c)} and ${formatMoney(f.points[0]!.high, c)}`],
                  ["This week and the next 3", formatMoney(f.total.expected, c), f.total.low === null ? "too few weeks for a range" : `between ${formatMoney(f.total.low, c)} and ${formatMoney(f.total.high, c)}`],
                  ["Confidence", CONFIDENCE_LABELS[f.confidence], `missed by ${f.missPercent}% on average in ${f.tests} past weeks`],
                ].map(([label, value, sub]) => <div key={label}><dt className="text-[11px] font-semibold text-[#5E6B63]">{label}</dt><dd className="text-lg font-bold tabular-nums text-[#17251E]">{value}</dd><dd className="text-xs text-[#5E6B63]">{sub}</dd></div>)}
              </dl>
            ) : <p className="mb-3 text-sm text-[#5E6B63]">No forecast: {f.reason}</p>}
            <ForecastChart points={points} currency={c} />
            <details className="mt-2 text-xs text-[#5E6B63]">
              <summary className="cursor-pointer font-semibold">Figures and method</summary>
              {f.ok ? <p className="mt-1">Method: {METHOD_LABELS[f.method]}. It was chosen because it missed least when each past week was forecast from the weeks before it.</p> : null}
              {d.sales.notProven > 0 ? <p className="mt-1">{d.sales.notProven} imported invoice(s) are left out because SAP&apos;s figures do not show whether they include VAT.</p> : null}
              <table className="mt-2"><thead><tr><th scope="col" className={TH}>Week of</th><th scope="col" className={TH + R}>Invoiced or expected</th></tr></thead>
                <tbody>
                  {d.sales.weeks.map((w) => <tr key={w.week}><td className={TD}>{dayLabel(w.week)}</td><td className={TD + R}>{formatMoney(w.amount, c)}</td></tr>)}
                  {f.ok ? f.points.map((p, i) => <tr key={i}><td className={TD}>{dayLabel(addDays(thisWeek, 7 * i))} (expected)</td><td className={TD + R}>{formatMoney(p.expected, c)}</td></tr>) : null}
                </tbody>
              </table>
            </details>
          </>
        )}
      </Section>

      <Section id="products" title="What customers will probably order next week" note={`Week of ${short(addDays(thisWeek, 7))}, from orders of past weeks. Shortage is what we usually cannot supply.`} action={d.products.length ? <a href={`/api/reports/outlook/export?currency=${c}`} className="inline-flex items-center gap-1.5 rounded-lg border border-[#C9D5C3] px-3 py-1.5 text-xs font-semibold text-[#173D2E]"><Download size={13} aria-hidden /> CSV</a> : undefined}>
        {d.products.length === 0 ? <Empty>No products to show. {d.staleOrders ?? ""}</Empty> : (
          <div className="max-h-[420px] overflow-auto">
            <table className="w-full min-w-[760px] text-xs">
              <thead className="sticky top-0"><tr><th scope="col" className={TH}>Product</th><th scope="col" className={TH}>Unit</th><th scope="col" className={TH + R}>Last week</th><th scope="col" className={TH + R}>Expected</th><th scope="col" className={TH + R}>Range</th><th scope="col" className={TH + R}>Usually missing</th><th scope="col" className={TH + R}>Expected shortage</th><th scope="col" className={TH + R}>Its value</th><th scope="col" className={TH}>Confidence</th></tr></thead>
              <tbody>
                {d.products.map((p) => (
                  <tr key={p.key}>
                    <td className={`${TD} font-medium`}>{p.name}</td><td className={TD}>{p.unit}</td><td className={TD + R}>{formatQuantity(p.lastWeek)}</td>
                    {p.forecast.ok ? <><td className={`${TD}${R} font-semibold`}>{formatQuantity(p.forecast.points[NEXT_WEEK]!.expected, null, 1)}</td><td className={TD + R}>{formatQuantity(p.forecast.points[NEXT_WEEK]!.low, null, 1)} to {formatQuantity(p.forecast.points[NEXT_WEEK]!.high, null, 1)}</td></> : <td className={`${TD} text-right text-[#5E6B63]`} colSpan={2}>{p.forecast.reason}</td>}
                    <td className={TD + R}>{p.missingRate === null ? "too few orders" : `${Math.round(p.missingRate * 100)}%`}</td>
                    <td className={TD + R}>{p.expectedMissing === null ? "—" : formatQuantity(p.expectedMissing, null, 1)}</td>
                    <td className={TD + R}>{p.expectedMissing === null ? "—" : p.missingValue === null ? "no price" : formatMoney(p.missingValue, c)}</td>
                    <td className={TD}>{p.forecast.ok ? CONFIDENCE_LABELS[p.forecast.confidence] : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section id="customers" title="How each customer is doing" note="Orders, supply, claims and invoiced sales of the last 26 weeks">
        {d.customers.length === 0 ? <Empty>Not shown until orders and invoices are up to date.</Empty> : (
          <div className="max-h-[420px] overflow-auto">
            <table className="w-full min-w-[860px] text-xs">
              <thead className="sticky top-0"><tr><th scope="col" className={TH}>Customer</th><th scope="col" className={TH}>Standing</th><th scope="col" className={TH}>Why</th><th scope="col" className={TH}>Last order</th><th scope="col" className={TH + R}>Usual gap</th><th scope="col" className={TH + R}>Not supplied</th><th scope="col" className={TH + R}>Claims</th><th scope="col" className={TH + R}>Invoiced, 8 weeks</th><th scope="col" className={TH + R}>8 weeks before</th></tr></thead>
              <tbody>
                {d.customers.map((x) => (
                  <tr key={x.customerId}>
                    <td className={`${TD} font-medium`}><Link href={`/customers/${x.customerId}`} className="underline">{x.name}</Link></td>
                    <td className={TD}><span className={`whitespace-nowrap rounded-full px-2 py-0.5 font-semibold ${STANDING_STYLE[x.standing]}`}>{STANDING_LABELS[x.standing]}</span></td>
                    <td className={TD}>{x.reasons.join(". ") || (x.standing === "FEW" ? `${x.orders} order${x.orders === 1 ? "" : "s"}` : "—")}</td>
                    <td className={`${TD} whitespace-nowrap`}>{short(x.lastOrder)}</td>
                    <td className={TD + R}>{x.usualGap === null ? "—" : `${x.usualGap} days`}</td>
                    <td className={TD + R}>{x.missingPercent === null ? "—" : `${x.missingPercent}%`}</td>
                    <td className={TD + R}>{x.claims}</td>
                    <td className={TD + R}>{formatMoney(x.recent, c)}</td>
                    <td className={TD + R}>{x.earlier === null ? "—" : formatMoney(x.earlier, c)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section id="change" title="Why invoiced sales changed" note={d.change ? `${short(d.change.now.from)} to ${short(d.change.now.to)} against ${short(d.change.before.from)} to ${short(d.change.before.to)}` : undefined}>
        {!d.change ? <Empty>8 complete weeks of up-to-date invoices are needed.</Empty> : (
          <div className="grid gap-4 lg:grid-cols-3">
            <table className="w-full self-start text-xs">
              <thead><tr><th scope="col" className={TH}>Where the change is</th><th scope="col" className={TH + R}>Amount</th></tr></thead>
              <tbody>
                <tr><td className={TD}>4 weeks before</td><td className={TD + R}>{formatMoney(d.change.before.net, c)}</td></tr>
                {([["Quantities", d.change.parts.quantity], ["Prices", d.change.parts.price], ["Products not sold before", d.change.parts.started], ["Products no longer sold", d.change.parts.stopped], ["Invoices without line values", d.change.parts.notSplit]] as const).filter(([, v]) => v !== 0).map(([label, v]) => <tr key={label}><td className={`${TD} pl-5`}>{label}</td><td className={TD + R}>{signed(v, c)}</td></tr>)}
                <tr><td className={`${TD} font-bold`}>Last 4 weeks</td><td className={`${TD}${R} font-bold`}>{formatMoney(d.change.now.net, c)}{d.change.percent !== null ? ` (${d.change.percent > 0 ? "+" : ""}${d.change.percent}%)` : ""}</td></tr>
              </tbody>
            </table>
            <Movers title="Customer" rows={d.change.customers} currency={c} />
            <Movers title="Product" rows={d.change.products} currency={c} />
          </div>
        )}
      </Section>

      <div className="grid gap-4 xl:grid-cols-2">
        <Section id="dependence" title="Largest customers" note="Share of invoiced sales, last 13 weeks">
          {!d.dependence ? <Empty>No invoiced sales in the last 13 weeks.</Empty> : (
            <>
              <table className="w-full text-xs"><thead><tr><th scope="col" className={TH}>Customer</th><th scope="col" className={TH + R}>Invoiced</th><th scope="col" className={TH + R}>Share</th></tr></thead>
                <tbody>{d.dependence.top.map((t) => <tr key={t.customerId ?? t.name}><td className={TD}>{t.name}</td><td className={TD + R}>{formatMoney(t.net, c)}</td><td className={TD + R}>{t.share}%</td></tr>)}</tbody></table>
              <p className="mt-2 text-xs text-[#5E6B63]">These {d.dependence.top.length} are {d.dependence.topFiveShare}% of sales from {d.dependence.customers} customers. Branches of one chain count separately.</p>
            </>
          )}
        </Section>
        <Section id="trips" title="Trip costs against sales carried" note="By week of departure, USD">
          {!d.trips ? <Empty>Trips are costed in USD. Choose USD to see them.</Empty> : d.trips.every((t) => t.trips === 0) ? <Empty>No trip left in the last 12 complete weeks.</Empty> : (
            <div className="max-h-[260px] overflow-auto">
              <table className="w-full min-w-[420px] text-xs"><thead className="sticky top-0"><tr><th scope="col" className={TH}>Week of</th><th scope="col" className={TH + R}>Trips</th><th scope="col" className={TH + R}>Sales carried</th><th scope="col" className={TH + R}>Trip costs</th><th scope="col" className={TH + R}>Costs per $100</th><th scope="col" className={TH + R}>After trip costs</th></tr></thead>
                <tbody>{[...d.trips].reverse().filter((t) => t.trips > 0).map((t) => <tr key={t.week}><td className={TD}>{short(t.week)}</td><td className={TD + R}>{t.trips}</td><td className={TD + R}>{formatMoney(t.sales, "USD")}</td><td className={TD + R}>{formatMoney(t.cost, "USD")}</td><td className={TD + R}>{t.costPercentOfSales === null ? "—" : formatMoney(t.costPercentOfSales, "USD")}</td><td className={TD + R}>{formatMoney(t.deliveryAdjusted, "USD")}</td></tr>)}</tbody></table>
              <p className="mt-2 text-xs text-[#5E6B63]">Trips without known costs or prices are counted but add no money. The cost of the goods is not deducted here; <Link href="/reports/profitability" className="underline">Profitability</Link> has it.</p>
            </div>
          )}
        </Section>
      </div>

      <Section id="prices" title="Invoice prices far from usual" note="Last 14 days, against the 12 weeks before. A special price looks the same as a mistake.">
        {d.oddPrices.length === 0 ? <Empty>None found. A product needs 8 earlier invoice lines to be checked.</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-xs"><thead><tr><th scope="col" className={TH}>Invoice</th><th scope="col" className={TH}>Date</th><th scope="col" className={TH}>Customer</th><th scope="col" className={TH}>Product</th><th scope="col" className={TH + R}>Price</th><th scope="col" className={TH + R}>Usual</th><th scope="col" className={TH + R}>Difference</th><th scope="col" className={TH + R}>On this line</th></tr></thead>
              <tbody>{d.oddPrices.map((o, i) => <tr key={`${o.saleId}:${i}`}><td className={TD}><Link href={`/invoice-reconciliation/${o.saleId}`} className="font-semibold underline">{o.invoice}</Link></td><td className={TD}>{short(o.date)}</td><td className={TD}>{o.customer}</td><td className={TD}>{o.product} ({o.unit || "no unit"})</td><td className={TD + R}>{formatMoney(o.price, c)}</td><td className={TD + R}>{formatMoney(o.usual, c)}</td><td className={TD + R}>{o.percent > 0 ? "+" : ""}{o.percent}%</td><td className={TD + R}>{signed(o.effect, c)}</td></tr>)}</tbody></table>
          </div>
        )}
      </Section>
    </div>
  );
}
