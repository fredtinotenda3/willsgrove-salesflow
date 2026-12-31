import Link from "next/link";
import { redirect } from "next/navigation";
import { Download, Upload } from "lucide-react";
import { getCurrentUser } from "@/lib/auth/current-user";
import { Trail } from "@/components/system/trail";
import { maySeeCosts } from "@/lib/insights/access";
import { parseInsightFilters } from "@/lib/insights/filters";
import { getInsight, type InsightData } from "@/lib/insights/queries";
import { isValidId } from "@/lib/http";
import { prisma } from "@/lib/prisma";
import { getOrderVsInvoiceTrend } from "@/lib/reporting/order-vs-invoice";
import { SalesOverTimeChart } from "@/components/charts/sales-over-time";
import { salesOverTime } from "@/lib/reporting/sales-over-time";
import Sidebar from "../components/sidebar";
import { Board } from "./board";

/**
 * Milestone 59 -- Order vs invoice: what was ordered, what SAP invoiced, which products made the difference, and for
 * orders on a trip the result before and after delivery. "Settled" is the history view: settled invoices are never
 * copied or moved, they are this same record filtered to finished trips and trip-less deliveries.
 */
export const instant = false;

const VIEWS = [
  ["all", "All invoiced"],
  ["NO_TRIP", "No trip yet"],
  ["ON_TRIP", "On a trip"],
  ["settled", "Settled (history)"],
] as const;

export default async function InsightsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const params = await searchParams;
  const filters = parseInsightFilters((k) => params[k]);
  const canSeeCosts = await maySeeCosts(user.id);
  let data: InsightData | null = null;
  try {
    data = await getInsight(filters, { includeCosts: canSeeCosts });
  } catch (error) {
    console.error("Order vs invoice page failed:", error);
  }
  // Milestone 68: demand over time for the same dates, customer and currency; a product or category narrows only the graph.
  const category = params.category?.trim().slice(0, 80) || null;
  const productId = params.product && isValidId(params.product) ? params.product : null;
  const days = (Date.parse(filters.to) - Date.parse(filters.from)) / 86_400_000;
  const [trend, options] = await Promise.all([
    getOrderVsInvoiceTrend({ dateFrom: filters.from, dateTo: filters.to, period: days <= 45 ? "day" : days <= 200 ? "week" : "month", currency: filters.currency, customerId: filters.customerId, productId, category }),
    prisma.product.findMany({ where: { isDemo: false, status: "ACTIVE", orderLines: { some: {} } }, orderBy: { itemName: "asc" }, take: 1000, select: { id: true, itemName: true, category: true } }),
  ]).catch((error) => {
    console.error("Order vs invoice trend failed:", error);
    return [null, []] as const;
  });
  const categories = [...new Set(options.flatMap((o) => (o.category ? [o.category] : [])))].sort();
  const query = (stage: string) => new URLSearchParams({ from: filters.from, to: filters.to, currency: filters.currency, stage, ...(filters.customerId ? { customer: filters.customerId } : {}) }).toString();
  const field = "rounded-lg border border-[#C9D5C3] bg-white px-2 py-1.5 text-xs text-[#17251E]";

  return (
    <div className="min-h-screen bg-[#F4F6F4]">
      <Sidebar />
      <main className="min-h-screen md:pl-[260px]">
        <header className="bg-gradient-to-r from-[#0F2A20] to-[#1F5E3D] px-4 py-4 pl-20 text-white sm:px-8 md:pl-8">
          <div className="[&_*]:!text-[#CFE9D9]"><Trail parts={["Results", "Order vs invoice"]} /></div>
          <h2 className="mt-1 text-xl font-bold">Order vs invoice reconciliation</h2>
          <p className="text-xs text-[#CFE9D9]">From customer demand to invoiced sales, and what is left after delivery</p>
        </header>
        <div className="space-y-4 p-4 sm:p-6">
          <form method="get" className="flex flex-wrap items-end gap-3 rounded-xl border border-[#E3E8E3] bg-white p-3">
            <input type="hidden" name="stage" value={filters.stage} />
            <label className="grid text-[11px] font-semibold text-[#5E6B63]">Invoices from<input type="date" name="from" defaultValue={filters.from} className={field} /></label>
            <label className="grid text-[11px] font-semibold text-[#5E6B63]">to<input type="date" name="to" defaultValue={filters.to} className={field} /></label>
            <label className="grid text-[11px] font-semibold text-[#5E6B63]">Currency
              <select name="currency" defaultValue={filters.currency} className={field}><option>USD</option><option>ZWG</option></select>
            </label>
            <label className="grid text-[11px] font-semibold text-[#5E6B63]">Customer
              <select name="customer" defaultValue={filters.customerId ?? ""} className={`${field} max-w-[280px]`}>
                <option value="">All customers</option>
                {data?.customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <button type="submit" className="rounded-lg bg-[#173D2E] px-4 py-2 text-xs font-semibold text-white">Show</button>
            <span className="ml-auto flex gap-2">
              <Link href="/invoice-reconciliation/uploads" className="inline-flex items-center gap-1.5 rounded-lg border border-[#C9D5C3] px-3 py-2 text-xs font-semibold text-[#173D2E]"><Upload size={13} aria-hidden /> Upload invoices</Link>
              <a href={`/api/insights/export?${query(filters.stage)}`} className="inline-flex items-center gap-1.5 rounded-lg border border-[#C9D5C3] px-3 py-2 text-xs font-semibold text-[#173D2E]"><Download size={13} aria-hidden /> CSV</a>
            </span>
          </form>
          <nav aria-label="Trip stage" className="flex flex-wrap gap-2">
            {VIEWS.map(([stage, label]) => (
              <Link key={stage} href={`/insights?${query(stage)}`} aria-current={filters.stage === stage ? "page" : undefined} className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${filters.stage === stage ? "border-[#173D2E] bg-[#173D2E] text-white" : "border-[#C9D5C3] bg-white text-[#173D2E]"}`}>{label}</Link>
            ))}
          </nav>
          {trend ? (
            <section aria-label="Ordered against invoiced over time" className="rounded-xl border border-[#E3E8E3] bg-white p-4">
              <form method="get" className="mb-3 flex flex-wrap items-center gap-2">
                <h3 className="mr-auto text-sm font-bold text-[#17251E]">Ordered against invoiced <span className="font-normal text-[#5E6B63]">by the day of the order, before VAT, {filters.currency}</span></h3>
                {Object.entries({ from: filters.from, to: filters.to, currency: filters.currency, stage: filters.stage, customer: filters.customerId ?? "" }).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
                <select name="category" aria-label="Category" defaultValue={category ?? ""} className={field}><option value="">All categories</option>{categories.map((c) => <option key={c}>{c}</option>)}</select>
                <select name="product" aria-label="Product" defaultValue={productId ?? ""} className={`${field} max-w-[220px]`}><option value="">All products</option>{options.map((o) => <option key={o.id} value={o.id}>{o.itemName}</option>)}</select>
                <button type="submit" className="rounded-lg border border-[#C9D5C3] px-3 py-1.5 text-xs font-semibold text-[#173D2E]">Show</button>
              </form>
              <SalesOverTimeChart sales={salesOverTime(trend, null)} />
            </section>
          ) : null}
          {!data ? (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">These figures could not be loaded. Try again.</p>
          ) : data.orders.length === 0 ? (
            <p className="rounded-xl border border-[#E3E8E3] bg-white px-4 py-8 text-center text-sm text-[#5E6B63]">No invoiced order for this selection. Upload the SAP invoices and verify them, or widen the dates.</p>
          ) : (
            <>
              {data.truncated ? <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">Too many orders: only the newest 400 are included. Narrow the dates.</p> : null}
              <Board data={data} currency={filters.currency} canSeeCosts={canSeeCosts} />
            </>
          )}
        </div>
      </main>
    </div>
  );
}
