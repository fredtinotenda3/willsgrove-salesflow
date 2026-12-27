import { Trail } from "@/components/system/trail";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { loadRoutePlan } from "@/lib/maps/planner-queries";
import { DataCompletenessBadge } from "@/components/kpi/data-completeness-badge";
import Sidebar from "../../components/sidebar";
import { PagedTable } from "../../reports/director/_components/paged-table";
import { PlannerMap, RUN_COLORS } from "./planner-map";

/**
 * Milestone 18 -- route planning. Suggests how to group the orders that are
 * invoiced and waiting to be dispatched into runs, and the stop order of
 * each run, plus a shorter stop order for trips already planned. A plan to
 * act on, not an action: nothing is created or moved from this page.
 */
export const instant = false;

const card = "overflow-hidden rounded-xl border border-[#E8EBE6] bg-white";

export default async function RoutePlannerPage({ searchParams }: { searchParams: Promise<{ runs?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "SALES_MANAGER" && user.role !== "ADMINISTRATOR") redirect("/trips");
  const sp = await searchParams;
  const requested = Number(sp.runs);
  const plan = await loadRoutePlan({ runs: Number.isInteger(requested) && requested > 0 && requested <= 20 ? requested : null, includeDemo: false });
  const pinnedCount = plan.readyOrders - plan.unpinned.length;
  const totalKm = plan.runs.reduce((s, r) => s + r.km, 0);

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-65">
        <header className="sticky top-0 z-30 flex h-19 items-center border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Other pages", "Route planner"]} />
            <h1 className="mt-1 text-lg font-bold text-[#17251E]">Route planner</h1>
          </div>
        </header>
        <div className="space-y-5 p-8">
          <section className={`${card} p-5`}>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="max-w-3xl">
                <h2 className="text-sm font-bold text-[#17251E]">
                  {plan.runs.length === 0 ? "No run to suggest yet" : `${plan.runs.length} suggested run(s) for ${pinnedCount} order(s) waiting to be dispatched, about ${Math.round(totalKm)} km in total`}
                </h2>
                <p className="mt-1 text-xs text-gray-500">
                  Orders that are invoiced and not yet on a trip are grouped by direction from the depot (drops that lie the same way travel together), split into runs with a similar number of drops, and each run is put in the shortest stop order found.
                  Distances are straight-line estimates x road factor {plan.roadFactorPercent}%. Vehicle capacity and product weight are not recorded in SalesFlow, so check the load before you assign a run.
                </p>
              </div>
              <DataCompletenessBadge subject="orders waiting to be dispatched" total={plan.readyOrders} parts={[{ label: "pinned (planned)", count: pinnedCount, tone: "good" }, { label: "not pinned (left out)", count: plan.unpinned.length, tone: "missing" }]} />
            </div>
            <form className="mt-4 flex flex-wrap items-end gap-2 text-xs" action="/trips/planner">
              <label className="space-y-1">
                <span className="block text-gray-500">Number of runs</span>
                <input type="number" name="runs" min={1} max={20} defaultValue={plan.runCount || 1} className="h-9 w-24 rounded-md border border-gray-200 px-2" />
              </label>
              <button type="submit" className="h-9 rounded-md bg-[#17251E] px-3 font-semibold text-white">Re-plan</button>
              <p className="text-gray-500">Suggested: {plan.suggestedRuns} -- the {plan.freeVehicles.length} active vehicle(s) not already on a trip{plan.freeVehicles.length ? ` (${plan.freeVehicles.join(", ")})` : ""}.</p>
            </form>
          </section>

          {!plan.depot ? (
            <p className="rounded-lg bg-amber-50 p-4 text-sm text-amber-900">No default depot. <Link href="/routes-costs?tab=network" className="font-semibold underline">Add one</Link> to plan routes.</p>
          ) : plan.runs.length > 0 ? (
            <section className={`${card} p-5`}>
              <PlannerMap depot={plan.depot} runs={plan.runs} />
            </section>
          ) : null}

          {plan.runs.map((r) => (
            <section key={r.run} className={card}>
              <div className="flex items-center gap-2 px-5 py-3">
                <span className="inline-block h-3 w-3 rounded-full" style={{ background: RUN_COLORS[(r.run - 1) % RUN_COLORS.length] }} aria-hidden />
                <h3 className="text-sm font-bold text-[#17251E]">Run {r.run}: {r.drops.length} drop(s), about {r.km} km (estimated, round trip)</h3>
              </div>
              <div className="px-5 pb-3">
                <Link href={`/trips/plan?orders=${r.drops.map((d) => d.id).join(",")}`} className="rounded-md bg-[#173D2E] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#122E23]">Create trip from this run</Link>
                <span className="ml-2 text-[11px] text-gray-500">Opens Plan trip with these orders ticked; orders not yet invoiced are left out there.</span>
              </div>
              <PagedTable numbered columns={["Order · customer", "Delivery location", "Km from previous stop"]} rows={r.drops.map((d, i) => [d.label, d.detail ?? "—", String(r.legs[i])])} emptyText="No drops." note={`Back to the depot: ${r.legs[r.legs.length - 1]} km. To act on this run, use Create trip from this run above.`} />
            </section>
          ))}

          {plan.unpinned.length > 0 ? (
            <section className={card}>
              <div className="px-5 py-3">
                <h3 className="text-sm font-bold text-[#17251E]">Not planned: no confirmed pin</h3>
                <p className="text-xs text-gray-500"><Link href="/routes-costs?tab=locations&filter=unpinned" className="font-semibold text-[#1F7A4D] hover:underline">Pin these locations</Link> and they will be included.</p>
              </div>
              <PagedTable numbered columns={["Order", "Customer", "Delivery location"]} rows={plan.unpinned.map((u) => [u.reference, u.customer, u.location])} emptyText="" />
            </section>
          ) : null}

          <section className={card}>
            <div className="px-5 py-3">
              <h3 className="text-sm font-bold text-[#17251E]">Trips already planned</h3>
              <p className="text-xs text-gray-500">Current stop order against the shortest order found (both estimated). Open a trip to apply a suggestion.</p>
            </div>
            <PagedTable
              numbered
              columns={["Trip", "Planned departure", "Vehicle · driver", "Current km", "Suggested km", "Shorter by"]}
              rows={plan.plannedTrips.map((t) => [t.reference, t.plannedDepartureAt ? t.plannedDepartureAt.slice(0, 10) : "—", `${t.vehicle} · ${t.driver}`, t.suggestion ? String(t.suggestion.currentKm) : t.problem ?? "—", t.suggestion ? String(t.suggestion.suggestedKm) : "—", t.suggestion ? (t.suggestion.sameOrder ? "already shortest" : `${t.suggestion.differenceKm} km`) : "—"])}
              emptyText="No trip is planned."
            />
          </section>
        </div>
      </main>
    </div>
  );
}
