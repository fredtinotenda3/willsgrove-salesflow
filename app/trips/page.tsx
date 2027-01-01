import { loadPriceActor } from "@/lib/pricing/guard";
import { hasPricePermission } from "@/lib/pricing/access";
import { PageHeader } from "@/components/system/page-header";
import { Trail } from "@/components/system/trail";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { getTripCostCompleteness, listTrips, listUnsettledAdvances, type TripListFilter } from "@/lib/trips/queries";
import { TRIP_STATUS_LABELS, TRIP_STATUS_STYLES } from "@/lib/trips/constants";
import { PaginationLinks } from "@/app/components/pagination";
import { DataCompletenessBadge } from "@/components/kpi/data-completeness-badge";
import Sidebar from "../components/sidebar";
import { loadContribution } from "@/lib/contribution/queries";
import { basisLabel } from "@/lib/contribution/core";
import { AlertTriangle, ChevronRight, Route } from "lucide-react";

/**
 * Milestone 17A -- Trips & Trip Cash. A trip is one truck run carrying one or
 * more dispatches; this page lists trips (10 per page) and, above them, every
 * advance handed out and not yet settled -- money out with no accounting yet.
 * Every amount is per currency; nothing is added across currencies.
 */
export const instant = false;

const FILTERS: { value: string; label: string }[] = [
  { value: "", label: "All" },
  { value: "OPEN", label: "Open" },
  { value: "UNSETTLED", label: "Cash unsettled" },
  { value: "PLANNED", label: "Planned" },
  { value: "DEPARTED", label: "On the road" },
  { value: "COMPLETED", label: "To settle" },
  { value: "SETTLED", label: "Settled" },
  { value: "CANCELLED", label: "Cancelled" },
];

type RouteParams = { searchParams: Promise<{ page?: string; status?: string }> };

function fmt(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", timeZone: "Africa/Harare", hour: "2-digit", minute: "2-digit" });
}

function hours(h: number | null): string {
  if (h === null) return "—";
  if (h < 48) return `${h} h`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

export default async function TripsPage({ searchParams }: RouteParams) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const sp = await searchParams;
  const requested = Number(sp.page);
  const page = Number.isInteger(requested) && requested > 0 ? requested : 1;
  const status = FILTERS.some((f) => f.value === sp.status) && sp.status ? (sp.status as TripListFilter) : undefined;

  const [{ rows, pagination }, unsettled, completeness] = await Promise.all([listTrips(status, page), listUnsettledAdvances(), getTripCostCompleteness()]);
  // Milestone 49 (Stage 5): sales, costs and contribution only for users who hold the prices or management-report
  // permission (the trip page and the Director page use the same rule). Nobody else's request even computes them.
  const priceActor = await loadPriceActor(user.id);
  const canSeeCosts = priceActor !== null && hasPricePermission(priceActor);
  const contribution = canSeeCosts ? await loadContribution(rows.map((r) => r.id)) : { trips: [] as Awaited<ReturnType<typeof loadContribution>>["trips"] };
  const result = new Map(contribution.trips.map((t) => [t.tripId, t]));
  const usd = (v: string | null) => (v === null ? "—" : `USD ${Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
  const qs = (p: number) => `/trips?${new URLSearchParams({ ...(status ? { status } : {}), page: String(p) }).toString()}`;

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-65">
        <header className="sticky top-0 z-30 flex h-19 items-center justify-between border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Deliver", "Trips"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Trips &amp; Trip Cash</h2>
          </div>
        </header>

        <div className="space-y-6 p-8">
          <section className="flex flex-wrap items-start justify-between gap-4">
            <PageHeader title="Trips" purpose="One trip is one truck run and every order it carries. Crew cash is settled after the truck returns." />
            <Link href="/reports/fulfilment" className="rounded-lg border border-[#D5DDD6] bg-white px-4 py-2 text-xs font-semibold text-[#17251E] hover:bg-gray-50">Report</Link>
            <Link href="/trips/plan" className="rounded-lg bg-[#173D2E] px-4 py-2 text-xs font-semibold text-white hover:bg-[#122E23]">Plan trip</Link>
            <DataCompletenessBadge
              subject="trips"
              total={completeness.total}
              parts={[
                { label: "settled (actual cost)", count: completeness.settled, tone: "good" },
                { label: "provisional (advance only)", count: completeness.provisional, tone: "warn" },
                { label: "with no cost recorded", count: completeness.missing, tone: "missing" },
              ]}
            />
          </section>

          <section className="overflow-hidden rounded-xl border border-[#E8EBE6] bg-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 px-6 py-4">
              <div className="flex items-center gap-2">
                <AlertTriangle size={16} className={unsettled.rows.length > 0 ? "text-amber-600" : "text-gray-300"} />
                <h3 className="text-sm font-bold text-[#17251E]">Cash out, not yet settled</h3>
              </div>
              <p className="text-xs text-gray-500">
                {unsettled.totals.length === 0 ? "None" : unsettled.totals.map((t) => `${t.currency} ${t.amount}`).join(" · ")}
                <span className="ml-2 text-gray-500">(issued advance, per currency · overdue {unsettled.dueHours} h after return)</span>
              </p>
            </div>
            {unsettled.rows.length === 0 ? (
              <p className="px-6 py-5 text-xs text-gray-500">Every advance handed out has been settled.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-gray-50/70 text-[10px] uppercase tracking-wider text-gray-500">
                    <tr>
                      <th className="px-6 py-2.5 font-semibold">Trip</th>
                      <th className="px-6 py-2.5 font-semibold">Driver · vehicle</th>
                      <th className="px-6 py-2.5 font-semibold">Stage</th>
                      <th className="px-6 py-2.5 font-semibold">Advance issued</th>
                      <th className="px-6 py-2.5 font-semibold">Unsettled for</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {unsettled.rows.slice(0, 10).map((r) => (
                      <tr key={r.tripId} className={r.overdue ? "bg-amber-50/40" : ""}>
                        <td className="px-6 py-2.5">
                          <Link href={`/trips/${r.tripId}`} className="font-semibold text-[#173D2E] hover:underline">{r.reference}</Link>
                        </td>
                        <td className="px-6 py-2.5 text-gray-600">{r.driverName} · {r.vehicleRegistration}</td>
                        <td className="px-6 py-2.5"><span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${TRIP_STATUS_STYLES[r.status]}`}>{TRIP_STATUS_LABELS[r.status]}</span></td>
                        <td className="px-6 py-2.5 font-semibold tabular-nums text-[#17251E]">{r.issued.map((i) => `${i.currency} ${i.amount}`).join(" · ")}</td>
                        <td className="px-6 py-2.5 tabular-nums">{hours(r.ageHours)}{r.overdue ? <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">Overdue</span> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {unsettled.rows.length > 10 && (
                  <p className="border-t border-gray-100 px-6 py-3 text-xs text-gray-500">
                    {unsettled.rows.length - 10} more -- <Link href="/trips?status=UNSETTLED" className="font-semibold text-[#173D2E] hover:underline">see all unsettled trips</Link>
                  </p>
                )}
              </div>
            )}
          </section>

          <section className="overflow-hidden rounded-xl border border-[#E8EBE6] bg-white">
            <nav className="flex gap-5 overflow-x-auto border-b border-gray-100 px-6" aria-label="Trip filter">
              {FILTERS.map((f) => {
                const active = (status ?? "") === f.value;
                return (
                  <Link key={f.value} href={f.value ? `/trips?status=${f.value}` : "/trips"} className={`shrink-0 border-b-2 py-3.5 text-xs font-medium ${active ? "border-[#28583F] text-[#28583F]" : "border-transparent text-gray-500 hover:text-gray-700"}`}>
                    {f.label}
                  </Link>
                );
              })}
            </nav>
            {rows.length === 0 ? (
              <div className="px-6 py-14 text-center">
                <Route size={28} className="mx-auto text-gray-300" />
                <p className="mt-3 text-sm font-semibold text-gray-600">No trips here</p>
                <p className="mt-1 text-xs text-gray-500">Trips start when an order is dispatched with a driver, assistant and vehicle.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-gray-50/70 text-[10px] uppercase tracking-wider text-gray-500">
                    <tr>
                      <th className="px-6 py-3 font-semibold">Trip</th>
                      <th className="px-6 py-3 font-semibold">Stage</th>
                      <th className="px-6 py-3 font-semibold">Vehicle · crew</th>
                      <th className="px-6 py-3 font-semibold">Orders · drops</th>
                      <th className="px-6 py-3 font-semibold">Departed · returned</th>
                      <th className="px-6 py-3 font-semibold">Km (odometer)</th>
                      <th className="px-6 py-3 font-semibold">Advance issued</th>
                      {canSeeCosts ? (
                        <>
                          <th className="px-6 py-3 font-semibold">Sales</th>
                          <th className="px-6 py-3 font-semibold">Trip cost</th>
                          <th className="px-6 py-3 font-semibold">Goods cost</th>
                          <th className="px-6 py-3 font-semibold">Contribution per trip</th>
                        </>
                      ) : null}
                      <th className="px-6 py-3" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {rows.map((t) => (
                      <tr key={t.id} className="hover:bg-gray-50/60">
                        <td className="px-6 py-3">
                          <Link href={`/trips/${t.id}`} className="font-semibold text-[#173D2E] hover:underline">{t.reference}</Link>
                          {t.plannedDepartureAt && <p className="text-[10px] text-gray-500">Planned {fmt(t.plannedDepartureAt)}</p>}
                        </td>
                        <td className="px-6 py-3">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${TRIP_STATUS_STYLES[t.status]}`}>{TRIP_STATUS_LABELS[t.status]}</span>
                          {t.pendingApproval && <p className="mt-1 text-[10px] font-semibold text-amber-700">Cash awaiting approval</p>}
                          {t.settlementOverdue && <p className="mt-1 text-[10px] font-semibold text-amber-700">Settlement overdue</p>}
                          {t.vehicleOnAnotherTrip && <p className="mt-1 text-[10px] font-semibold text-red-700">Vehicle also on {t.vehicleOnAnotherTrip}</p>}
                        </td>
                        <td className="px-6 py-3 text-gray-600">
                          <p className="font-medium text-[#17251E]">{t.vehicleRegistration}</p>
                          <p className="text-[10px] text-gray-500">{t.driverName} · {t.assistantName}</p>
                        </td>
                        <td className="px-6 py-3 tabular-nums">{t.orders} · {t.drops}</td>
                        <td className="px-6 py-3 text-gray-600">{fmt(t.departedAt)}<br /><span className="text-gray-500">{fmt(t.returnedAt)}</span></td>
                        <td className="px-6 py-3 tabular-nums">{t.distanceKm ?? <span className="text-gray-500">missing</span>}</td>
                        <td className="px-6 py-3 tabular-nums">{t.advanceIssued.length === 0 ? <span className="text-gray-500">none</span> : t.advanceIssued.map((a) => `${a.currency} ${a.amount}`).join(" · ")}</td>
                        {canSeeCosts && (() => {
                          const c = result.get(t.id);
                          if (!c) return <td colSpan={4} className="px-6 py-3 text-gray-500">no USD goods dispatched yet</td>;
                          return (
                            <>
                              <td className="px-6 py-3 tabular-nums">{usd(c.tsp)}{c.tspComplete ? "" : <span className="block text-[10px] text-gray-500">priced lines only</span>}</td>
                              <td className="px-6 py-3 tabular-nums">{usd(c.tripCost)}</td>
                              <td className="px-6 py-3 tabular-nums">{usd(c.tppCosted)}{c.tppComplete ? "" : <span className="block text-[10px] text-gray-500">costed lines only</span>}</td>
                              <td className="px-6 py-3 tabular-nums">
                                {c.status === "COMPLETE" ? <span className={`font-semibold ${Number(c.contribution) < 0 ? "text-[#9B3B3B]" : "text-[#17251E]"}`}>{usd(c.contribution)}</span> : c.status === "PARTIAL" && c.partial ? <span className="text-amber-800">{usd(c.partial.amount)} <span className="text-[10px]">partial, {c.partial.missingCostLines} line(s) no cost</span></span> : <span className="text-gray-500">not computed</span>}
                                <span className="block text-[10px] text-gray-500">{c.basis === "SETTLED" ? "Settled" : c.basis === "PROVISIONAL" ? "Provisional" : basisLabel(c.basis)}</span>
                              </td>
                            </>
                          );
                        })()}
                        <td className="px-6 py-3 text-right"><Link href={`/trips/${t.id}`} aria-label={`Open ${t.reference}`}><ChevronRight size={16} className="text-gray-300" /></Link></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <PaginationLinks info={pagination} hrefFor={qs} noun="trips" />
          </section>
        </div>
      </main>
    </div>
  );
}
