import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight, CheckCircle2, CircleAlert, CircleSlash, Download, FileQuestion, PenLine } from "lucide-react";
import { getCurrentUser } from "@/lib/auth/current-user";
import { loadPriceActor } from "@/lib/pricing/guard";
import { hasPricePermission } from "@/lib/pricing/access";
import { resolveProfitPeriod } from "@/lib/profitability/report";
import { getInvoicedRevenueReport, MAX_INVOICES, MAX_VARIANCE_ROWS, type InvoicedRevenueReport } from "@/lib/invoiced-revenue/report";
import { BASIS_LABELS, IS_LOST_SALE, LOST_CATEGORY_LABELS, NOT_COMPARED_LABELS } from "@/lib/invoiced-revenue/core";
import { Trail } from "@/components/system/trail";
import { PageHeader } from "@/components/system/page-header";
import Sidebar from "../../components/sidebar";

/**
 * Milestone 53 -- invoiced revenue: what SAP actually invoiced, excluding VAT, by basis and currency; prices invoiced
 * against the order; gross profit only where costs are known (prices permission); and the lost-sales categories.
 * Managers and administrators, like the other management reports.
 */
export const instant = false;

const fmt = (v: string | null | undefined) => (v === null || v === undefined ? "—" : Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const fmtPrice = (v: string | null | undefined) => (v === null || v === undefined ? "—" : Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 }));
const n = (v: number) => v.toLocaleString("en-US");

function Section({ id, title, intro, children }: { id: string; title: string; intro?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="rounded-xl border border-[#E8EBE6] bg-white">
      <div className="border-b border-[#E8EBE6] px-4 py-3">
        <h3 id={id} className="text-sm font-semibold text-[#17251E]">
          {title}
        </h3>
        {intro ? <p className="mt-0.5 text-xs text-[#5E6B63]">{intro}</p> : null}
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

function Basis({ icon: Icon, tone, children }: { icon: typeof CheckCircle2; tone: string; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${tone}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      {children}
    </span>
  );
}

function Revenue({ r }: { r: InvoicedRevenueReport }) {
  if (r.revenue.length === 0) return <p className="text-sm text-[#5E6B63]">No SAP invoice is dated in this period.</p>;
  return (
    <div className="space-y-4">
      {r.revenue.map((c) => (
        <div key={c.currency} className="grid gap-3 lg:grid-cols-[2fr_3fr]">
          <div className="rounded-lg border border-[#DCE7DF] bg-[#F4F9F5] px-4 py-3">
            <Basis icon={CheckCircle2} tone="text-[#1F7A4D]">
              {BASIS_LABELS.ACTUAL}
            </Basis>
            <p className="mt-1 text-2xl font-bold tabular-nums text-[#17251E]">
              {c.currency} {fmt(c.actual.net)}
            </p>
            <p className="mt-1 text-xs text-[#5E6B63]">
              VAT {fmt(c.actual.vat)} · with VAT {fmt(c.actual.gross)} · {n(c.actual.invoices)} invoice(s): {n(c.actual.verifiedUploads)} verified upload(s), {n(c.actual.sapImports)} SAP import(s)
            </p>
          </div>
          <dl className="grid gap-2 text-xs sm:grid-cols-2">
            <div className="rounded-lg border border-[#E8EBE6] px-3 py-2">
              <dt>
                <Basis icon={FileQuestion} tone="text-amber-800">
                  VAT treatment not confirmed
                </Basis>
              </dt>
              <dd className="mt-1 tabular-nums text-[#17251E]">
                {n(c.unconfirmed.invoices)} SAP import(s), {c.currency} {fmt(c.unconfirmed.value)} as stored — <span className="text-[#5E6B63]">not added</span>
              </dd>
            </div>
            <div className="rounded-lg border border-[#E8EBE6] px-3 py-2">
              <dt>
                <Basis icon={PenLine} tone="text-[#5E6B63]">
                  Recorded in SalesFlow, not a SAP invoice
                </Basis>
              </dt>
              <dd className="mt-1 tabular-nums text-[#17251E]">
                {n(c.recorded.invoices)} record(s), {c.currency} {fmt(c.recorded.value)} at order prices — <span className="text-[#5E6B63]">not added</span>
              </dd>
            </div>
            <div className="rounded-lg border border-[#E8EBE6] px-3 py-2">
              <dt>
                <Basis icon={ArrowDownRight} tone="text-[#5E6B63]">
                  SAP credit notes
                </Basis>
              </dt>
              <dd className="mt-1 tabular-nums text-[#17251E]">
                {n(c.creditNotes.count)} credit note(s), {c.currency} {fmt(c.creditNotes.amount)} — <span className="text-[#5E6B63]">shown, not subtracted: SAP records one amount with no VAT split</span>
              </dd>
            </div>
            <div className="rounded-lg border border-[#E8EBE6] px-3 py-2">
              <dt>
                <Basis icon={CircleSlash} tone="text-[#5E6B63]">
                  Cancelled in SAP
                </Basis>
              </dt>
              <dd className="mt-1 tabular-nums text-[#17251E]">{n(c.cancelled)} invoice(s) — not counted</dd>
            </div>
          </dl>
        </div>
      ))}
    </div>
  );
}

function Profit({ r }: { r: InvoicedRevenueReport }) {
  if (!r.profit) return null;
  return (
    <Section id="gp" title="Gross profit on goods" intro="Net invoiced value minus the buying cost of the goods invoiced. Trip and overhead costs are not deducted (that is the Director's contribution). A missing cost is never counted as zero.">
      {r.profit.length === 0 ? (
        <p className="text-sm text-[#5E6B63]">No invoice line with a known net value in this period.</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {r.profit.map((p) => (
            <div key={p.currency} className="rounded-lg border border-[#E8EBE6] px-4 py-3 text-xs">
              {p.complete ? (
                <Basis icon={CheckCircle2} tone="text-[#1F7A4D]">
                  Complete — every line costed
                </Basis>
              ) : (
                <Basis icon={CircleAlert} tone="text-amber-800">
                  Incomplete — {n(p.costedLines)} of {n(p.lines)} lines costed
                </Basis>
              )}
              <p className="mt-1 text-xl font-bold tabular-nums text-[#17251E]">
                {p.currency} {fmt(p.grossProfit)}
                {p.marginPercent !== null ? <span className="ml-2 text-sm font-semibold text-[#5E6B63]">{p.marginPercent}% margin</span> : null}
              </p>
              <p className="mt-1 text-[#5E6B63]">
                {p.complete ? "" : "On the costed lines only: "}revenue {fmt(p.revenueCosted)} − buying cost {fmt(p.cost)}.
                {p.costedLines < p.lines ? ` ${fmt(p.revenueUncosted)} of revenue has no cost and is left out.` : ""}
                {p.invoicesWithoutLineValues ? ` ${n(p.invoicesWithoutLineValues)} invoice(s) with a net only at invoice level are not in this figure.` : ""}
              </p>
              <p className="mt-1 text-[#5E6B63]">
                Costs: {n(p.frozenOnOrder)} frozen on the order when it was created, {n(p.fromBuyingCosts)} from buying costs in effect on the invoice date.
              </p>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

function Variance({ r }: { r: InvoicedRevenueReport }) {
  const v = r.variance;
  return (
    <Section id="pv" title="Prices invoiced against the order" intro="Net unit price on the SAP invoice compared with the order's price (both excluding VAT), for invoice lines matched to an order line in the same unit and currency. Within half a cent per unit counts as the same.">
      {v.summary.length === 0 ? (
        <p className="text-sm text-[#5E6B63]">No invoice line with a known net value in this period.</p>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2">
            {v.summary.map((s) => {
              const notCompared = Object.entries(s.notCompared).filter(([, c]) => (c ?? 0) > 0);
              return (
                <div key={s.currency} className="rounded-lg border border-[#E8EBE6] px-4 py-3 text-xs">
                  <p className="font-semibold text-[#17251E]">
                    {s.currency}: {n(s.compared)} line(s) compared, {n(s.same)} at the order price
                  </p>
                  <p className="mt-1">
                    <Basis icon={ArrowDownRight} tone="text-red-800">
                      Below the order: {n(s.below.lines)} line(s), {fmt(s.below.value)}
                    </Basis>
                  </p>
                  <p className="mt-0.5">
                    <Basis icon={ArrowUpRight} tone="text-[#1F7A4D]">
                      Above the order: {n(s.above.lines)} line(s), +{fmt(s.above.value)}
                    </Basis>
                  </p>
                  {notCompared.length ? (
                    <p className="mt-1 text-[#5E6B63]">Not compared: {notCompared.map(([why, c]) => `${n(c!)} ${NOT_COMPARED_LABELS[why as keyof typeof NOT_COMPARED_LABELS]}`).join("; ")}.</p>
                  ) : null}
                </div>
              );
            })}
          </div>
          {v.rows.length ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1000px] text-left text-xs">
                <caption className="pb-2 text-left text-[11px] text-[#5E6B63]">Largest differences first (up to {MAX_VARIANCE_ROWS}). Price list price is the customer&apos;s price in effect on the invoice date.</caption>
                <thead className="bg-[#F7F8F6] text-[10px] uppercase tracking-wide text-[#5E6B63]">
                  <tr>
                    <th className="px-3 py-2">Invoice</th>
                    <th className="px-3 py-2">Customer / order</th>
                    <th className="px-3 py-2">Product</th>
                    <th className="px-3 py-2 text-right">Qty</th>
                    <th className="px-3 py-2 text-right">Invoiced</th>
                    <th className="px-3 py-2 text-right">Order</th>
                    <th className="px-3 py-2 text-right">Price list</th>
                    <th className="px-3 py-2 text-right">Per unit</th>
                    <th className="px-3 py-2 text-right">Difference</th>
                  </tr>
                </thead>
                <tbody>
                  {v.rows.map((row) => (
                    <tr key={row.lineId} className="border-t border-[#F0F2EE] align-top">
                      <td className="px-3 py-2">
                        <Link href={`/invoice-reconciliation/${row.invoiceId}`} className="font-semibold text-[#173D2E] hover:underline">
                          {row.sapDocNum}
                        </Link>
                        <span className="block text-[11px] text-[#5E6B63]">{row.invoiceDate ?? "no date"}</span>
                      </td>
                      <td className="px-3 py-2">
                        {row.customer}
                        {row.orderId ? (
                          <Link href={`/orders/${row.orderId}`} className="block text-[11px] text-[#173D2E] hover:underline">
                            {row.orderReference}
                          </Link>
                        ) : null}
                      </td>
                      <td className="px-3 py-2">
                        {row.description}
                        {row.code ? <span className="block text-[11px] text-[#5E6B63]">{row.code}</span> : null}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {row.quantity} {row.unit ?? ""}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{fmtPrice(row.comparison.invoicedUnitPrice)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{fmtPrice(row.comparison.orderUnitPrice)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{fmtPrice(row.priceListPrice)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{fmtPrice(row.comparison.perUnit)}</td>
                      <td className="px-3 py-2 text-right">
                        <Basis icon={row.comparison.direction === "BELOW" ? ArrowDownRight : ArrowUpRight} tone={row.comparison.direction === "BELOW" ? "text-red-800" : "text-[#1F7A4D]"}>
                          {row.comparison.direction === "BELOW" ? "Below" : "Above"} {row.currency} {fmt(row.comparison.value)}
                        </Basis>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-[#5E6B63]">Every compared line was invoiced at the order price.</p>
          )}
        </div>
      )}
    </Section>
  );
}

function Lost({ r }: { r: InvoicedRevenueReport }) {
  const l = r.lost;
  return (
    <Section
      id="ls"
      title="Lost sales and other shortfalls"
      intro="Raised in this period. Only goods that could not be supplied are lost sales; cancellations, substitutions, corrections and open questions are shown on their own and never added to lost sales. Valued at the invoiced net price of the same order line where one exists, otherwise the order's price (an estimate)."
    >
      {l.buckets.length === 0 ? (
        <p className="text-sm text-[#5E6B63]">Nothing was short, cancelled or explained at invoicing in this period.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-xs">
            <thead className="bg-[#F7F8F6] text-[10px] uppercase tracking-wide text-[#5E6B63]">
              <tr>
                <th className="px-3 py-2">Category</th>
                <th className="px-3 py-2">Lost sale?</th>
                <th className="px-3 py-2 text-right">Lines</th>
                <th className="px-3 py-2 text-right">Value</th>
                <th className="px-3 py-2">Valued at</th>
              </tr>
            </thead>
            <tbody>
              {l.buckets.map((b) => (
                <tr key={`${b.category}|${b.currency}`} className="border-t border-[#F0F2EE]">
                  <td className="px-3 py-2">{LOST_CATEGORY_LABELS[b.category]}</td>
                  <td className="px-3 py-2">{IS_LOST_SALE[b.category] ? <Basis icon={CircleAlert} tone="text-red-800">Yes</Basis> : <span className="text-[#5E6B63]">No</span>}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{n(b.lines)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                    {b.currency} {fmt(b.value)}
                  </td>
                  <td className="px-3 py-2 text-[#5E6B63]">
                    {[b.atInvoicedPrice ? `${n(b.atInvoicedPrice)} at the invoiced price (actual)` : "", b.atOrderPrice ? `${n(b.atOrderPrice)} at the order price (estimate)` : "", b.unpricedLines ? `${n(b.unpricedLines)} without any price, not valued` : ""].filter(Boolean).join("; ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-[#5E6B63]">
        {l.unresolvedLines > 0 ? (
          <>
            {n(l.unresolvedLines)} invoiced line(s) still have a difference nobody has explained —{" "}
            <Link href="/invoice-reconciliation/differences" className="font-semibold text-[#1F7A4D] hover:underline">
              Ordered vs invoiced
            </Link>
            . They are not counted above until someone records why.
          </>
        ) : (
          "No unexplained difference between ordered and invoiced quantities on recently invoiced orders."
        )}
        {l.reasonsWithoutQuantity ? ` ${n(l.reasonsWithoutQuantity)} reason(s) recorded without a picked quantity are not valued.` : ""}
      </p>
    </Section>
  );
}

function Ranking({ title, rows }: { title: string; rows: { key: string; label: ReactNode; sub?: string; currency: string; value: string }[] }) {
  return (
    <div className="rounded-lg border border-[#E8EBE6]">
      <h4 className="border-b border-[#E8EBE6] px-3 py-2 text-xs font-semibold text-[#17251E]">{title}</h4>
      {rows.length === 0 ? (
        <p className="px-3 py-3 text-xs text-[#5E6B63]">None.</p>
      ) : (
        <ol className="divide-y divide-[#F0F2EE] text-xs">
          {rows.map((r) => (
            <li key={r.key} className="flex items-baseline justify-between gap-3 px-3 py-1.5">
              <span>
                {r.label}
                {r.sub ? <span className="block text-[11px] text-[#5E6B63]">{r.sub}</span> : null}
              </span>
              <span className="whitespace-nowrap tabular-nums font-semibold text-[#17251E]">
                {r.currency} {fmt(r.value)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export default async function InvoicedRevenuePage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "SALES_MANAGER" && user.role !== "ADMINISTRATOR") redirect("/reports");
  const sp = await searchParams;
  const period = resolveProfitPeriod(sp.from, sp.to, new Date());
  const actor = await loadPriceActor(user.id);
  const canSeeCosts = actor !== null && hasPricePermission(actor);

  let r: InvoicedRevenueReport | null = null;
  try {
    r = await getInvoicedRevenueReport({ from: period.from, to: period.to, canSeeCosts });
  } catch (error) {
    console.error("Invoiced revenue report failed:", error);
  }
  const exportHref = `/api/reports/invoiced-revenue/export?${new URLSearchParams({ from: period.from, to: period.to }).toString()}`;

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-[260px]">
        <header className="sticky top-0 z-30 flex h-[76px] items-center border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Results", "Invoiced revenue"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Invoiced revenue</h2>
          </div>
        </header>
        <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
          <PageHeader
            title="What SAP invoiced, excluding VAT"
            purpose="By invoice date. Revenue counts only SAP invoices whose own figures show the net; everything else is shown beside it and never added. Currencies are never added together. An order is never revenue."
          />
          <form className="flex flex-wrap items-end gap-3 rounded-xl border border-[#E8EBE6] bg-white px-4 py-3 text-xs" method="get">
            <label className="flex flex-col gap-1 font-semibold text-[#17251E]">
              From
              <input type="date" name="from" defaultValue={period.from} className="rounded-lg border border-[#D9DED7] px-2 py-1.5 font-normal" />
            </label>
            <label className="flex flex-col gap-1 font-semibold text-[#17251E]">
              To
              <input type="date" name="to" defaultValue={period.to} className="rounded-lg border border-[#D9DED7] px-2 py-1.5 font-normal" />
            </label>
            <button type="submit" className="min-h-9 rounded-lg bg-[#173D2E] px-4 py-2 font-semibold text-white">
              Show
            </button>
            <a href={exportHref} className="ml-auto inline-flex min-h-9 items-center gap-2 rounded-lg border border-[#D9DED7] bg-white px-4 py-2 font-semibold text-[#17251E] hover:bg-[#F7F8F6]">
              <Download className="h-4 w-4" aria-hidden />
              Export lines (CSV)
            </a>
          </form>

          {!r ? (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              This report could not be loaded. Try again.
            </p>
          ) : (
            <>
              {r.truncated ? (
                <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                  More than {n(MAX_INVOICES)} invoices are dated in this period; only the first {n(MAX_INVOICES)} are counted. Choose a shorter period.
                </p>
              ) : null}
              <Section id="rev" title={`Invoiced ${period.from} to ${period.to}`}>
                <Revenue r={r} />
              </Section>
              <Profit r={r} />
              <Variance r={r} />
              <Lost r={r} />
              <Section id="who" title="Who and what" intro="Customers by net invoiced value; products by net line value (only invoices whose line values are known to be net).">
                <div className="grid gap-4 md:grid-cols-2">
                  <Ranking title="Customers" rows={r.customers.slice(0, 20).map((c) => ({ key: `${c.currency}|${c.customerId ?? c.customer}`, label: c.customer, sub: `${n(c.invoices)} invoice(s)`, currency: c.currency, value: c.net }))} />
                  <Ranking
                    title="Products"
                    rows={r.products.slice(0, 20).map((p) => ({ key: `${p.currency}|${p.code ?? p.description}`, label: p.description, sub: [p.code, p.quantity !== null ? `${p.quantity} ${p.unit ?? ""}` : `${n(p.lines)} line(s), mixed units`].filter(Boolean).join(" · "), currency: p.currency, value: p.net }))}
                  />
                </div>
              </Section>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
